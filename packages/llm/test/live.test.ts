import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { request, type Server } from 'node:http';
import { connect, createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InferenceDeniedError, setStopProbe } from '@wma/shared';
import { z } from 'zod';
import {
  codexAt,
  codexGate,
  codexService,
  createLiveClient,
  GATE_NAMES,
  type AccessSnapshot,
  type CodexPort,
  type LivePermission,
  type OperationRecord,
  type OperationStore,
} from '../src';

/** Everything is made up here: the account, the CLI and the far end of the gate. */
const schema = z.object({ a: z.number() });
const empty = { hasCredits: false, unlimited: false, balance: '0' };
const seen = (credits: unknown = empty, type = 'chatgpt'): AccessSnapshot => ({
  account: { account: { type, planType: 'plus' }, requiresOpenaiAuth: true },
  limits: { rateLimits: { credits }, rateLimitsByLimitId: null },
  taken_at: new Date(),
});
const store = (): OperationStore => {
  const m = new Map<string, OperationRecord>();
  return {
    withSlot: (fn) => fn(),
    read: async (k) => structuredClone(m.get(k) ?? null),
    write: async (k, _p, r) => void m.set(k, structuredClone(r)),
    quotaPause: async () => null,
  };
};
const req = (over = {}) => ({ prompt: 't/1', system: 'S', user: 'U', schema, ...over });
const reasonOf = (p: Promise<unknown>) =>
  p.then(
    () => 'none',
    (e: unknown) => (e instanceof InferenceDeniedError ? e.reason : String(e)),
  );

beforeEach(() => {
  vi.stubEnv('WMA_MODE', 'read');
  vi.stubEnv('WMA_HOME', '/nowhere');
});
afterEach(() => {
  vi.unstubAllEnvs();
  setStopProbe(null);
});

describe('the live client', () => {
  function made(accounts: (AccessSnapshot | null)[], over: Partial<LivePermission> = {}) {
    const did: string[] = [];
    let i = 0;
    const port: CodexPort = {
      account: async () => {
        did.push('account');
        return accounts[Math.min(i++, accounts.length - 1)]!;
      },
      run: async () => {
        did.push('run');
        return { ok: true, reply: { a: 1 }, usage: null };
      },
    };
    const permission: LivePermission = {
      statement: async () => ({ automatic_reload: 'off', said_at: new Date() }),
      take: async () => (did.push('take'), null),
      settle: async (r) => void did.push(`settle ${r.reason ?? 'done'}`),
      credits: async () => void did.push('credits'),
      ...over,
    };
    return { llm: createLiveClient(port, permission, { model: 'm' }), did };
  }

  it('looks at the account, counts, runs, and looks again', async () => {
    const { llm, did } = made([seen()]);
    const operations = store();
    expect((await llm.generateStructured(req({ operations }))).output).toEqual({ a: 1 });
    expect(did).toEqual(['account', 'take', 'run', 'settle done', 'account']);
    // The same again asks nobody.
    await llm.generateStructured(req({ operations }));
    expect(did).toHaveLength(5);
  });

  it('asks whether the statement is about this account, and never says who that is', async () => {
    const who = (email: string): AccessSnapshot => ({
      ...seen(),
      account: { account: { type: 'chatgpt', planType: 'plus', email }, requiresOpenaiAuth: true },
    });
    const digests: string[] = [];
    const sameAccount = async (d: string) => (digests.push(d), digests.length < 3);
    const { llm, did } = made([who('a@example.com')], { sameAccount });
    await llm.generateStructured(req({ operations: store() }));
    expect(digests[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(await reasonOf(llm.generateStructured(req({ operations: store() })))).toBe(
      'billing_unverified',
    );
    expect(did.filter((d) => d === 'run')).toHaveLength(1);
  });

  it.each<[string, AccessSnapshot | null, string]>([
    ['credits', seen({ ...empty, balance: '5' }), 'paid_overflow'],
    ['an API key', seen(empty, 'apiKey'), 'login_not_subscription'],
    ['nobody signed in', null, 'billing_unverified'],
    ['no word on credits', seen(null), 'billing_unverified'],
  ])('%s: nothing is counted or run', async (_n, account, reason) => {
    const { llm, did } = made([account]);
    expect(await reasonOf(llm.generateStructured(req({ operations: store() })))).toBe(reason);
    expect(did).toEqual(reason === 'paid_overflow' ? ['account', 'credits'] : ['account']);
  });

  it('credits that appear during a call end the permission', async () => {
    const { llm, did } = made([seen(), seen({ ...empty, hasCredits: true })]);
    await llm.generateStructured(req({ operations: store() }));
    expect(did.at(-1)).toBe('credits');
  });

  it('without a permission not even the account is asked', async () => {
    const { llm, did } = made([seen()], { statement: async () => null });
    expect(await reasonOf(llm.generateStructured(req({ operations: store() })))).toBe(
      'billing_unverified',
    );
    expect(did).toEqual([]);
  });

  it('a permission that is used up allows no call', async () => {
    const { llm, did } = made([seen()], { take: async () => 'limit_reached' });
    expect(await reasonOf(llm.generateStructured(req({ operations: store() })))).toBe(
      'limit_reached',
    );
    expect(did).toEqual(['account']);
  });

  it('cannot be made in another mode, or with STOP set', () => {
    setStopProbe(() => true);
    expect(() => made([seen()])).toThrow('capability denied');
    setStopProbe(null);
    vi.stubEnv('WMA_MODE', 'record');
    expect(() => made([seen()])).toThrow('capability denied');
  });
});

const listening = async (s: Server | ReturnType<typeof createServer>) => {
  s.listen(0, '127.0.0.1');
  await once(s, 'listening');
  return (s.address() as AddressInfo).port;
};

describe('the service around the CLI', () => {
  let dir: string;
  let server: Server;
  let url: string;
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'woma-live-'));
    vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH}`);
    vi.stubEnv('OPENAI_API_KEY', 'sk-secret');
    server = codexService({ also: { CODEX_HOME: dir } });
    url = `http://127.0.0.1:${await listening(server)}`;
  });
  afterEach(() => {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const cli = (body: string) => {
    const file = join(dir, 'codex');
    writeFileSync(
      file,
      `#!${process.execPath}\nconst fs = require('node:fs'); const args = process.argv.slice(2);\n${body}\n`,
    );
    chmodSync(file, 0o755);
  };
  const wire = { stdin: 'hello', schema: { type: 'object' }, model: 'm-1' };

  it('runs one fixed command with the sign-in and no key', async () => {
    cli(`fs.writeFileSync(${JSON.stringify(join(dir, 'seen'))}, JSON.stringify({ args, env: process.env, stdin: fs.readFileSync(0, 'utf8') }));
fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], '{"a":1}');`);
    expect(await codexAt(url).run(wire)).toMatchObject({ ok: true, reply: { a: 1 } });
    const s = JSON.parse(readFileSync(join(dir, 'seen'), 'utf8')) as {
      args: string[];
      env: Record<string, string>;
      stdin: string;
    };
    expect([s.stdin, s.env.CODEX_HOME, s.args[0]]).toEqual(['hello', dir, 'exec']);
    expect(JSON.stringify(s.env)).not.toContain('sk-secret');
  });

  it('reads the account and its limits, and sends no content for it', async () => {
    cli(`if (args[0] !== 'app-server') process.exit(9);
require('node:readline').createInterface({ input: process.stdin }).on('line', (l) => {
  const m = JSON.parse(l);
  const result = { 1: {}, 2: { account: { type: 'chatgpt' } }, 3: { rateLimits: {} } }[m.id];
  if (result) console.log(JSON.stringify({ id: m.id, result }));
});`);
    expect(await codexAt(url).account()).toMatchObject({
      account: { account: { type: 'chatgpt' } },
      limits: { rateLimits: {} },
      taken_at: expect.any(Date) as Date,
    });
    cli('process.exit(1);');
    expect(await codexAt(url, 1).account()).toBeNull();
  });

  it('asks for the account again when an answer was lost, and not for ever', async () => {
    const half = { ...seen(), limits: null };
    const answers = [half, null, seen()];
    let asked = 0;
    const flaky = codexService({ also: {}, account: async () => answers[asked++] ?? half });
    const at = `http://127.0.0.1:${await listening(flaky)}`;
    expect((await codexAt(at, 1).account())?.limits).toBeTruthy();
    expect(asked).toBe(3);
    expect((await codexAt(at, 1).account())?.limits).toBeNull();
    expect(asked).toBe(6);
    flaky.close();
  });

  it('refuses other questions, other fields, a flag for a model, and everything under STOP', async () => {
    cli(`fs.writeFileSync(${JSON.stringify(join(dir, 'ran'))}, '');`);
    const post = async (path: string, body: unknown) =>
      (await fetch(`${url}${path}`, { method: 'POST', body: JSON.stringify(body) })).status;
    expect(await post('/exec', wire)).toBe(404);
    expect(await post('/run', { ...wire, args: ['--oss'] })).toBe(400);
    expect(await post('/run', { ...wire, model: '--oss' })).toBe(400);
    setStopProbe(() => true);
    expect(await post('/run', wire)).toBe(403);
    expect(await post('/account', {})).toBe(403);
    expect(() => readFileSync(join(dir, 'ran'))).toThrow();
  });

  it('ends the CLI when the caller goes away', async () => {
    cli(
      `fs.writeFileSync(${JSON.stringify(join(dir, 'pid'))}, String(process.pid)); setInterval(() => {}, 1000);`,
    );
    const gone = new AbortController();
    const run = codexAt(url).run(wire, gone.signal);
    const pid = await vi.waitFor(
      () => Number(readFileSync(join(dir, 'pid'), 'utf8')) || Promise.reject(new Error('not yet')),
      5_000,
    );
    gone.abort();
    expect(await run).toEqual({ ok: false, reason: 'cancelled' });
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), 5_000);
  });
});

describe('the gate', () => {
  it('opens a line to the two names on the usual port, and to nothing else', async () => {
    expect(GATE_NAMES).toEqual(['auth.openai.com', 'chatgpt.com']);
    const far = createServer((c) => c.on('data', (d) => c.write(`far:${d}`)));
    const port = await listening(far);
    const asked: string[] = [];
    const gate = codexGate(undefined, (host) => (asked.push(host), connect(port, '127.0.0.1')));
    const at = await listening(gate);
    const open = (path: string) =>
      new Promise<number | string>((resolve) => {
        const r = request({ port: at, host: '127.0.0.1', method: 'CONNECT', path });
        r.on('connect', (res, socket) => {
          if (res.statusCode !== 200) return resolve(res.statusCode!);
          socket.on('data', (d) => (socket.destroy(), resolve(String(d))));
          socket.write('hi');
        });
        r.end();
      });
    expect(await open('chatgpt.com:443')).toBe('far:hi');
    for (const no of [
      'api.openai.com:443',
      'chatgpt.com:80',
      'chatgpt.com.example:443',
      'x.chatgpt.com:443',
      '127.0.0.1:443',
    ])
      expect(await open(no)).toBe(403);
    expect((await fetch(`http://127.0.0.1:${at}/`)).status).toBe(403);
    expect(asked).toEqual(['chatgpt.com']);
    gate.closeAllConnections();
    gate.close();
    far.close();
  });
});
