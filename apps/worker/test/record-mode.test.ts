import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHttp } from '@wma/discovery';
import { exchangeCode, fetchUserInfo, getGoogleAuth, createGmailSender } from '@wma/google';
import { createAnthropicClient, createLlmClient, spawnRunner } from '@wma/llm';
import { CapabilityDeniedError } from '@wma/shared';
import type { TenantHandle } from '@wma/db';
import { createBoss } from '../src/boss';
import { startFormsServerFromEnv } from '../src/demo/forms-server';
import { decideWorkerStart } from '../src/runtime/decide';
import { launchSharedBrowser } from '../src/submission/browser';

const root = resolve(import.meta.dirname, '..');
const SPY = resolve(import.meta.dirname, '../../../tests/personal/egress-spy.mjs');
const scratch = mkdtempSync(join(tmpdir(), 'woma-worker-record-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

/** Real-looking but fake provider configuration: none of it may activate anything. */
const FAKE_PROVIDERS = {
  ANTHROPIC_API_KEY: 'sk-ant-api03-not-a-real-key-000000000000',
  LLM_BACKEND: 'claude-code',
  GOOGLE_CLIENT_ID: '000000000000-fake.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'GOCSPX-fake-secret',
  DEMO_LOGIN_TOKEN: 'fake-demo-token',
  DEMO_FORMS_PORT: '4310',
  VAULT_MASTER_KEY: Buffer.alloc(32, 9).toString('base64'),
  DATABASE_URL: 'postgres://wma:wma@127.0.0.1:1/none',
};

describe('worker start decision (00-C)', () => {
  it.each([
    ['Record', { WMA_MODE: 'record' }, 0],
    ['Record with fake provider credentials', { WMA_MODE: 'record', ...FAKE_PROVIDERS }, 0],
    ['missing mode', {}, 1],
    ['misspelled mode', { WMA_MODE: 'recorder' }, 1],
    ['future mode', { WMA_MODE: 'autonomous' }, 1],
    ['legacy inside a personal configuration', { WMA_MODE: 'legacy', WMA_HOME: scratch }, 1],
    ['legacy with the stop flag', { WMA_MODE: 'legacy', WMA_STOP: '1' }, 0],
  ] as const)('%s never starts the legacy body', (_n, env, code) => {
    const d = decideWorkerStart(env as NodeJS.ProcessEnv);
    expect(d).toMatchObject({ start: 'none', exitCode: code });
  });

  it('a stop file wins over an opted-in legacy mode', () => {
    const stopFile = join(scratch, 'STOP');
    writeFileSync(stopFile, '');
    expect(decideWorkerStart({ WMA_MODE: 'legacy', WMA_STOP_FILE: stopFile })).toMatchObject({
      start: 'none',
      exitCode: 0,
    });
    rmSync(stopFile);
    expect(decideWorkerStart({ WMA_MODE: 'legacy', WMA_STOP_FILE: stopFile })).toEqual({
      start: 'legacy',
    });
  });
});

describe('external clients are never constructed in Record mode (00-C, 00-H)', () => {
  let saved: NodeJS.ProcessEnv;
  beforeEach(() => {
    saved = { ...process.env };
    Object.assign(process.env, FAKE_PROVIDERS, { WMA_MODE: 'record' });
  });
  afterEach(() => {
    process.env = saved;
  });
  const handle = { tenantId: '00000000-0000-4000-8000-000000000000' } as TenantHandle;

  it.each([
    ['model client', () => createLlmClient(), 'model_call'],
    ['Anthropic client', () => createAnthropicClient(), 'model_call'],
    ['pg-boss consumer', () => createBoss('postgres://127.0.0.1:1/x'), 'workflow_dispatch'],
    ['discovery HTTP', () => createHttp(), 'external_read'],
  ])('%s', (_n, make, cap) => {
    expect(make).toThrow(CapabilityDeniedError);
    try {
      make();
    } catch (e) {
      expect((e as CapabilityDeniedError).capability).toBe(cap);
    }
  });

  it.each([
    [
      'subscription CLI',
      () =>
        spawnRunner({ command: 'claude', args: [], env: {}, input: '', timeoutMs: 10 } as never),
    ],
    ['Google OAuth exchange', () => exchangeCode('code', 'verifier')],
    ['Google userinfo', () => fetchUserInfo('token')],
    ['Google API auth', () => getGoogleAuth(handle, handle.tenantId)],
    [
      'Gmail sender',
      () =>
        createGmailSender(handle).send({
          userId: handle.tenantId,
          to: 'x@example.test',
          subject: 's',
          text: 't',
        } as never),
    ],
    ['browser automation', () => launchSharedBrowser()],
    ['demo forms server', () => startFormsServerFromEnv({ DEMO_FORMS_PORT: '4310' })],
  ])('%s', async (_n, run) => {
    const attempt = async (): Promise<unknown> => (run as () => Promise<unknown>)();
    await expect(attempt()).rejects.toBeInstanceOf(CapabilityDeniedError);
  });
});

describe('worker entrypoint in Record mode (00-C, 00-H)', () => {
  function runEntry(env: Record<string, string>) {
    const reportFile = join(scratch, `egress-${Math.random().toString(16).slice(2)}.json`);
    const r = spawnSync(process.execPath, ['--import', 'tsx', '--import', SPY, 'src/main.ts'], {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: scratch, WMA_EGRESS_REPORT: reportFile, ...env },
      encoding: 'utf8',
      input: '',
      timeout: 30_000,
    });
    const report = JSON.parse(readFileSync(reportFile, 'utf8')) as Record<string, string[]>;
    return { ...r, report };
  }

  it('exits cleanly with fake credentials and makes no network, DNS or process call', () => {
    const r = runEntry({ WMA_MODE: 'record', WMA_HOME: scratch, ...FAKE_PROVIDERS });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Record mode has no background work');
    expect(r.stdout).not.toContain('worker started');
    expect(r.report).toEqual({ connections: [], lookups: [], processes: [], fetches: [] });
  });

  it('a missing mode exits non-zero before constructing anything', () => {
    const r = runEntry({ ...FAKE_PROVIDERS, WMA_HOME: scratch });
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('WMA_MODE is not set');
    expect(r.report.connections).toEqual([]);
  });

  it('the stop flag keeps even a legacy worker from starting', () => {
    const r = runEntry({ WMA_MODE: 'legacy', WMA_STOP: '1', ...FAKE_PROVIDERS });
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('stop flag present');
    expect(r.report).toEqual({ connections: [], lookups: [], processes: [], fetches: [] });
  });
});
