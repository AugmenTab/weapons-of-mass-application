import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { CapabilityDeniedError, InferenceDeniedError, setStopProbe } from '@wma/shared';
import * as llm from '../src';
import {
  createLlmClient,
  type LlmClientOptions,
  type OperationRecord,
  type OperationStore,
} from '../src';
import { gatedClient, operationKey, type CodexAccess, type GateHost } from '../src/client';
import { spawnCodex, type CodexRunner } from '../src/codex';

const schema = z.object({ a: z.number(), note: z.string().nullable() });
const PLAN: CodexAccess = { login: 'chatgpt', billing: 'included_only', config: 'trusted' };

/** In-memory operation state with a real one-at-a-time slot; survives a "restarted" client. */
function memoryStore() {
  const records = new Map<string, OperationRecord>();
  let tail: Promise<unknown> = Promise.resolve();
  const state = { inFlight: 0, most: 0 };
  const store: OperationStore = {
    withSlot(fn) {
      const next = tail.then(fn);
      tail = next.catch(() => undefined);
      return next;
    },
    read: async (k) => structuredClone(records.get(k) ?? null),
    write: async (k, _p, r) => void records.set(k, structuredClone(r)),
    quotaPause: async (now) =>
      [...records.values()].find(
        (r) =>
          r.status === 'paused' &&
          r.reason === 'quota_exhausted' &&
          r.attempts > 0 &&
          !r.resume_requested &&
          (!r.retry_at || r.retry_at > now),
      ) ?? null,
  };
  const resume = (k: string) => {
    const r = records.get(k)!;
    if (r.status === 'paused') r.resume_requested = true;
  };
  return { store, records, resume, state };
}

let mem: ReturnType<typeof memoryStore>;
let dir: string;
let saved: NodeJS.ProcessEnv;
const calls = () =>
  existsSync(join(dir, 'calls'))
    ? readFileSync(join(dir, 'calls'), 'utf8').trim().split('\n').length
    : 0;
const req = (user = 'USER', over = {}) => ({
  prompt: 't/v1',
  system: 'SYS',
  user,
  schema,
  operations: mem.store,
  ...over,
});
const KEY = (user = 'USER') => operationKey(req(user), undefined);
const reasonOf = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(InferenceDeniedError);
  return (e as InferenceDeniedError).report;
};

/** A stand-in `codex` on PATH that records what it was given and then behaves as asked. */
function fakeCodex(body: string) {
  const file = join(dir, 'codex');
  writeFileSync(
    file,
    `#!${process.execPath}
const fs = require('node:fs'), path = require('node:path');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(join(dir, 'calls'))}, 'x\\n');
const stdin = fs.readFileSync(0, 'utf8');
fs.writeFileSync(${JSON.stringify(join(dir, 'seen.json'))}, JSON.stringify({ args, stdin, env: process.env, cwd: process.cwd(), files: fs.readdirSync('.') }));
const reply = (v) => fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], v);
const event = (v) => process.stdout.write(JSON.stringify(v) + '\\n');
${body}
`,
  );
  chmodSync(file, 0o755);
}
const GOOD = `reply('{"a":1}'); event({type:'turn.completed',usage:{input_tokens:10,cached_input_tokens:4,output_tokens:3}});`;
/** The gate with a simulated verdict. The package does not export a way to do this. */
const client = ({ access, run, now, ...options }: LlmClientOptions & Partial<GateHost> = {}) =>
  gatedClient(options, {
    access: access ?? (async () => PLAN),
    run: run ?? spawnCodex,
    now: now ?? (() => new Date()),
  });

beforeEach(() => {
  mem = memoryStore();
  dir = mkdtempSync(join(tmpdir(), 'woma-gate-'));
  saved = { ...process.env };
  process.env.PATH = `${dir}${delimiter}${process.env.PATH}`;
  for (const k of ['LLM_BACKEND', 'JUDGE_LLM_BACKEND', 'LLM_MODEL', 'LLM_CLI_CONCURRENCY'])
    delete process.env[k];
  fakeCodex(GOOD);
});
afterEach(() => {
  process.env = saved;
  setStopProbe(null);
  rmSync(dir, { recursive: true, force: true });
});

describe('live execution as shipped', () => {
  it('is off: the billing path is unproven, so nothing is started, not even a sign-in check', async () => {
    const report = await reasonOf(createLlmClient().generateStructured(req()));
    expect(report).toEqual({
      reason: 'billing_unverified',
      calls: 0,
      attempts: 0,
      elapsed_ms: 0,
      next_retry_at: null,
    });
    expect(calls()).toBe(0);
    expect(mem.records.get(KEY())).toMatchObject({
      status: 'paused',
      reason: 'billing_unverified',
    });
  });

  it('a caller can neither run the CLI directly nor bring its own verdict or runner', async () => {
    for (const name of ['spawnCodex', 'executeCodex', 'gatedClient', 'unverifiedAccess']) {
      expect(llm).not.toHaveProperty(name);
    }
    const { exports } = JSON.parse(
      readFileSync(resolve(import.meta.dirname, '../package.json'), 'utf8'),
    ) as { exports: object };
    expect(Object.keys(exports)).toEqual(['.']);
    let ran = false;
    const forced = createLlmClient({
      access: async () => PLAN,
      run: async () => ((ran = true), { status: 'missing' }),
    } as LlmClientOptions);
    expect((await reasonOf(forced.generateStructured(req()))).reason).toBe('billing_unverified');
    expect(ran || calls() > 0).toBe(false);
  });

  it('no other provider can be reached: no SDK, no other executable, no address', () => {
    const src = resolve(import.meta.dirname, '../src');
    // The one file with an address: the way to the container of the CLI, and that container's gate.
    const wall = readFileSync(join(src, 'service.ts'), 'utf8');
    expect(wall.match(/\bfetch\(.*/g)).toEqual(['fetch(new URL(path, url), {']);
    expect(wall.match(/\bspawn\(.*/g)).toEqual(["spawn('codex', ['app-server'], {"]);
    expect(wall.match(/[\w.]+\.(?:com|org|net|io|ai)\b/g)).toEqual([
      'auth.openai.com',
      'chatgpt.com',
    ]);
    const code = readdirSync(src)
      .filter((f) => f !== 'service.ts')
      .map((f) => readFileSync(join(src, f), 'utf8'))
      .join('\n');
    expect(code).not.toMatch(/@anthropic-ai|https?:\/\/|\bfetch\(|createAnthropic|'claude'|'grok'/);
    expect(readFileSync(resolve(src, '../package.json'), 'utf8')).not.toMatch(/anthropic|openai/);
  });
});

describe('denied before construction', () => {
  it('Record mode, whatever is configured, also for the runner itself', async () => {
    Object.assign(process.env, {
      WMA_MODE: 'record',
      LLM_BACKEND: 'codex',
      ANTHROPIC_API_KEY: 'sk-ant-x',
      OPENAI_API_KEY: 'sk-x',
    });
    expect(() => client()).toThrow(CapabilityDeniedError);
    expect(() => createLlmClient()).toThrow(CapabilityDeniedError);
    const direct = spawnCodex({ args: [], env: {}, cwd: dir, stdin: '', timeoutMs: 10 });
    await expect(direct).rejects.toMatchObject({ capability: 'cli_exec' });
    expect(calls()).toBe(0);
  });

  it.each(['anthropic', 'api', 'claude-code', 'grok', 'ollama', 'nonsense'])(
    'an explicit %s backend',
    (backend) => {
      expect(() => client({ backend })).toThrow(InferenceDeniedError);
    },
  );

  it('a stale Anthropic selector, a judge-only override and an endpoint override', () => {
    for (const env of [
      { LLM_BACKEND: 'anthropic' },
      { JUDGE_LLM_BACKEND: 'claude-code' },
      { OPENAI_BASE_URL: 'http://127.0.0.1:1' },
    ]) {
      const before = { ...process.env };
      Object.assign(process.env, env);
      expect(() => client()).toThrow(InferenceDeniedError);
      process.env = before;
    }
  });
});

describe('denied before dispatch, with nothing started', () => {
  it.each<[string, Partial<CodexAccess>, string]>([
    ['billing unknown', { billing: 'unknown' }, 'billing_unverified'],
    ['credits could be spent', { billing: 'overflow_possible' }, 'paid_overflow'],
    ['signed in with an API key', { login: 'api_key' }, 'login_not_subscription'],
    ['sign-in unknown', { login: 'unknown' }, 'login_unverified'],
    ['hostile configuration', { config: 'overridden' }, 'config_untrusted'],
    ['configuration unknown', { config: 'unknown' }, 'config_untrusted'],
  ])('%s', async (_n, over, reason) => {
    const llm = client({ access: async () => ({ ...PLAN, ...over }) });
    expect((await reasonOf(llm.generateStructured(req()))).reason).toBe(reason);
    expect(calls()).toBe(0);
  });

  it('without durable state', async () => {
    expect(
      (await reasonOf(client().generateStructured(req('USER', { operations: undefined })))).reason,
    ).toBe('no_operation_store');
    expect(calls()).toBe(0);
  });

  it('a mode, setting or stop flag that changed after construction, also while waiting', async () => {
    const llm = client();
    process.env.LLM_BACKEND = 'anthropic';
    expect((await reasonOf(llm.generateStructured(req()))).reason).toBe('provider_not_permitted');
    delete process.env.LLM_BACKEND;
    let stopped = false;
    setStopProbe(() => stopped);
    const waiting: OperationStore = {
      ...mem.store,
      withSlot: (fn) => {
        stopped = true;
        return mem.store.withSlot(fn);
      },
    };
    expect(
      (await reasonOf(llm.generateStructured(req('USER', { operations: waiting })))).reason,
    ).toBe('not_authorized');
    expect(calls()).toBe(0);
  });
});

describe('one permitted run (simulated future mode)', () => {
  it('sends only the prompt, isolated from settings, secrets, tools and the workspace', async () => {
    Object.assign(process.env, {
      OPENAI_API_KEY: 'sk-secret',
      ANTHROPIC_API_KEY: 'sk-ant-secret',
      DATABASE_URL: 'postgres://secret',
    });
    const res = await client().generateStructured(req());
    expect(res).toMatchObject({
      output: { a: 1, note: null },
      usage: { input_tokens: 6, output_tokens: 3, cache_read_input_tokens: 4 },
    });
    expect(calls()).toBe(1);
    const seen = JSON.parse(readFileSync(join(dir, 'seen.json'), 'utf8')) as {
      args: string[];
      stdin: string;
      env: Record<string, string>;
      cwd: string;
      files: string[];
    };
    expect(seen.stdin).toContain('USER');
    expect(JSON.stringify(seen.env)).not.toContain('secret');
    expect(
      Object.keys(seen.env).filter(
        (k) => !['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR'].includes(k),
      ),
    ).toEqual([]);
    expect(seen.files).toEqual(['schema.json']);
    expect(existsSync(seen.cwd)).toBe(false);
    for (const flag of [
      '--ignore-user-config',
      '--ignore-rules',
      '--ephemeral',
      'read-only',
      'web_search="disabled"',
      'shell_tool',
    ]) {
      expect(seen.args).toContain(flag);
    }
    expect(seen.args.join(' ')).not.toMatch(/forced_login_method|--oss|--profile|bypass|USER/);
  });

  it('repeating a finished operation returns the stored result without running again', async () => {
    await client().generateStructured(req());
    const again = await client().generateStructured(req());
    expect(again.output).toEqual({ a: 1, note: null });
    expect(calls()).toBe(1);
  });

  it('another output contract is another operation, even with the same words', async () => {
    await client().generateStructured(req());
    fakeCodex(`reply('{"b":"x"}');`);
    const other = req('USER', { schema: z.object({ b: z.string() }) });
    expect((await client().generateStructured(other)).output).toEqual({ b: 'x' });
    // A bound that is only checked locally is part of the contract too.
    fakeCodex(`reply('{"a":7}');`);
    const bounded = req('USER', { schema: schema.extend({ a: z.number().min(5) }) });
    expect((await client().generateStructured(bounded)).output).toEqual({ a: 7, note: null });
    expect(calls()).toBe(3);
    // The same contract built again is the same operation.
    const same = z.object({ a: z.number(), note: z.string().nullable() });
    expect(KEY()).toBe(operationKey(req('USER', { schema: same }), undefined));
  });

  it('a stored reply that no longer fits pauses, and runs again only when asked', async () => {
    await client().generateStructured(req());
    // A rule in code does not show in the contract, so only checking the reply can find it.
    const stricter = req('USER', { schema: schema.refine((v) => v.a > 1) });
    expect(operationKey(stricter, undefined)).toBe(KEY());
    fakeCodex(`reply('{"a":2}');`);
    for (let i = 0; i < 2; i++) {
      expect(await reasonOf(client().generateStructured(stricter))).toMatchObject({
        reason: 'invalid_result',
        calls: 0,
      });
    }
    expect(calls()).toBe(1);
    expect(mem.records.get(KEY())).toMatchObject({ status: 'paused', output: null });
    mem.resume(KEY());
    expect((await client().generateStructured(stricter)).output).toEqual({ a: 2, note: null });
    expect(calls()).toBe(2);
  });

  it('unreported usage is unknown, not zero', async () => {
    fakeCodex(`reply('{"a":1}');`);
    expect((await client().generateStructured(req())).usage).toBeNull();
  });

  it('competing callers run one at a time, and the same operation runs once', async () => {
    let now = 0;
    let most = 0;
    const run: CodexRunner = async (i) => {
      most = Math.max(most, ++now);
      await new Promise((r) => setTimeout(r, 5));
      writeFileSync(join(i.cwd, 'reply.json'), '{"a":1}');
      now--;
      return { status: 'exited', code: 0, stdout: '' };
    };
    let runs = 0;
    const counted: CodexRunner = (i) => (runs++, run(i));
    const [a, b] = [client({ run: counted }), client({ run: counted })];
    await Promise.all(
      ['1', '2', '2', '3'].map((u, i) => (i % 2 ? a : b).generateStructured(req(u))),
    );
    expect({ most, runs }).toEqual({ most: 1, runs: 3 });
  });
});

describe('a failed run pauses and never retries or switches', () => {
  it.each([
    [
      'usage spent',
      `event({type:'turn.failed',error:{message:'You hit your usage limit SECRET'}}); process.exit(1);`,
      'quota_exhausted',
    ],
    [
      'a failing process',
      `process.stderr.write('SECRET token'); process.exit(3);`,
      'execution_failed',
    ],
    ['no reply', ``, 'invalid_result'],
    ['a reply that is not JSON', `reply('sorry SECRET');`, 'invalid_result'],
    ['a reply that breaks the schema', `reply('{"a":"SECRET"}');`, 'invalid_result'],
  ])('%s', async (_n, body, reason) => {
    fakeCodex(body);
    const report = await reasonOf(client().generateStructured(req()));
    expect(report).toMatchObject({ reason, calls: 1, attempts: 1, next_retry_at: null });
    expect(JSON.stringify([report, [...mem.records]])).not.toMatch(/SECRET/);
    // A queued retry, from a restarted worker, starts nothing.
    expect(await reasonOf(client().generateStructured(req()))).toMatchObject({
      reason,
      calls: 0,
      attempts: 1,
    });
    expect(calls()).toBe(1);
  });

  it('a missing executable', async () => {
    process.env.PATH = join(dir, 'empty');
    expect((await reasonOf(client().generateStructured(req()))).reason).toBe('executable_missing');
  });

  it('a timeout and a cancellation stop the process', async () => {
    fakeCodex(`setTimeout(() => {}, 60000);`);
    expect(
      (await reasonOf(client({ timeoutMs: 300 }).generateStructured(req('slow')))).reason,
    ).toBe('timeout');
    const ac = new AbortController();
    const p = client().generateStructured(req('stop', { signal: ac.signal }));
    setTimeout(() => ac.abort(), 200);
    expect((await reasonOf(p)).reason).toBe('cancelled');
    expect(
      (await reasonOf(client().generateStructured(req('gone', { signal: ac.signal })))).reason,
    ).toBe('cancelled');
  });

  it('spent usage holds every other operation until one explicit resume succeeds', async () => {
    fakeCodex(`event({type:'error',message:'usage limit reached'}); process.exit(1);`);
    await reasonOf(client().generateStructured(req('first')));
    expect(await reasonOf(client().generateStructured(req('second')))).toMatchObject({
      reason: 'quota_exhausted',
      calls: 0,
      attempts: 0,
    });
    fakeCodex(GOOD);
    mem.resume(KEY('first'));
    mem.resume(KEY('first'));
    await client().generateStructured(req('first'));
    await client().generateStructured(req('first'));
    await client().generateStructured(req('second'));
    expect(calls()).toBe(3);
  });

  it('a resume repeats every check', async () => {
    fakeCodex(`process.exit(1);`);
    await reasonOf(client().generateStructured(req()));
    mem.resume(KEY());
    const lapsed = client({ access: async () => ({ ...PLAN, billing: 'overflow_possible' }) });
    expect((await reasonOf(lapsed.generateStructured(req()))).reason).toBe('paid_overflow');
    expect(calls()).toBe(1);
  });

  it('a verified reset time lets it run again after that time, not before', async () => {
    const at = new Date('2026-12-23T10:00:00Z');
    mem.records.set(KEY(), {
      status: 'paused',
      reason: 'quota_exhausted',
      attempts: 1,
      elapsed_ms: 5,
      retry_at: at,
      resume_requested: false,
      output: null,
      usage: null,
    });
    const early = client({ now: () => new Date('2026-12-23T09:59:59Z') });
    expect(await reasonOf(early.generateStructured(req()))).toMatchObject({
      reason: 'quota_exhausted',
      next_retry_at: at.toISOString(),
    });
    expect(calls()).toBe(0);
    await client({ now: () => at }).generateStructured(req());
    expect(calls()).toBe(1);
  });

  it('an operation left running by a dead worker waits for the owner', async () => {
    mem.records.set(KEY(), {
      status: 'running',
      reason: null,
      attempts: 1,
      elapsed_ms: 0,
      retry_at: null,
      resume_requested: false,
      output: null,
      usage: null,
    });
    expect((await reasonOf(client().generateStructured(req()))).reason).toBe('interrupted');
    expect(calls()).toBe(0);
  });
});
