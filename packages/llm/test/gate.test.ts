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
import {
  createLlmClient,
  operationKey,
  type CodexAccess,
  type CodexRunner,
  type LlmClientOptions,
  type OperationRecord,
  type OperationStore,
} from '../src';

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
const client = (over: LlmClientOptions = {}) =>
  createLlmClient({ access: async () => PLAN, ...over });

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

  it('no other provider can be reached: no SDK, no other executable, no address', () => {
    const src = resolve(import.meta.dirname, '../src');
    const code = readdirSync(src)
      .map((f) => readFileSync(join(src, f), 'utf8'))
      .join('\n');
    expect(code).not.toMatch(/@anthropic-ai|https?:\/\/|\bfetch\(|createAnthropic|'claude'|'grok'/);
    expect(readFileSync(resolve(src, '../package.json'), 'utf8')).not.toMatch(/anthropic|openai/);
  });
});

describe('denied before construction', () => {
  it('Record mode, whatever is configured', () => {
    Object.assign(process.env, {
      WMA_MODE: 'record',
      LLM_BACKEND: 'codex',
      ANTHROPIC_API_KEY: 'sk-ant-x',
      OPENAI_API_KEY: 'sk-x',
    });
    expect(() => client()).toThrow(CapabilityDeniedError);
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
