import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createUser, insertPendingJob } from '@wma/db';
import { personalEnv, testAppUrl, type PersonalEnv } from './personal-support';

const API = resolve(import.meta.dirname, '..');
const WORKER = resolve(import.meta.dirname, '../../worker');
const SPY = resolve(import.meta.dirname, '../../../tests/personal/egress-spy.mjs');
const scratch = mkdtempSync(join(tmpdir(), 'woma-api-startup-'));

const FAKE_PROVIDERS = {
  ANTHROPIC_API_KEY: 'sk-ant-api03-not-a-real-key-000000000000',
  LLM_BACKEND: 'codex',
  GOOGLE_CLIENT_ID: '000000000000-fake.apps.googleusercontent.com',
  GOOGLE_CLIENT_SECRET: 'GOCSPX-fake-secret',
  GOOGLE_REDIRECT_URI: 'http://localhost:3000/auth/google/callback',
  DEMO_LOGIN_TOKEN: 'fake-demo-token',
  DEMO_FORMS_PORT: '4310',
  SESSION_SECRET: 'fake-session-secret-0000000000',
  // Real-looking scheduler/mail/inference endpoints that must never be contacted.
  DATABASE_URL: 'postgres://wma:wma@db.example.test:5432/wma',
  MAIL_BRIDGE_URL: 'imap://mail.example.test:1143',
  INFERENCE_URL: 'https://inference.example.test/v1',
};

async function freePort(): Promise<number> {
  return new Promise((res) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => res(port));
    });
  });
}

let env: PersonalEnv;
let tenantId: string;
const SEEDED = ['submit-application', 'mail-sync', 'follow-up.reconcile', 'simulated-recruiter'];

beforeAll(async () => {
  env = personalEnv();
  tenantId = await env.db.createTenant();
  const handle = env.db.forTenant(tenantId);
  const u = await createUser(handle, {
    email: `startup-${tenantId}@example.test`,
    googleSub: `sub-startup-${tenantId}`,
    displayName: 'Synthetic',
  });
  // Synthetic pending submission, recruiter mail, retry and reconciliation work.
  for (const kind of SEEDED) {
    await insertPendingJob(handle, {
      userId: u.id,
      kind,
      payload: { synthetic: true, attempt: 2 },
      dedupeKey: `synthetic-${kind}`,
    });
  }
});
afterAll(async () => {
  await env.owner.query('delete from tenants where id = $1', [tenantId]);
  await env.close();
  rmSync(scratch, { recursive: true, force: true });
});

async function runPersonalApi(port: number, reportFile: string) {
  const child = spawn(process.execPath, ['--import', 'tsx', '--import', SPY, 'src/main.ts'], {
    cwd: API,
    env: {
      PATH: process.env.PATH,
      HOME: scratch,
      ...FAKE_PROVIDERS,
      WMA_MODE: 'record',
      WMA_HOME: join(scratch, 'home'),
      WMA_APP_DATABASE_URL: testAppUrl,
      WMA_API_PORT: String(port),
      WMA_WEB_DIST: join(scratch, 'no-dist'),
      WMA_EGRESS_REPORT: reportFile,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(`${base}/health`);
      if (r.ok) break;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return {
    base,
    output: () => out,
    async stop() {
      const done = new Promise<number | null>((res) => child.on('exit', (c) => res(c)));
      child.kill('SIGTERM');
      return done;
    },
  };
}

describe('Record-mode cold start, restart and shutdown (00-C, 00-H)', () => {
  it('starts with fake provider settings, contacts nothing, consumes no queued work', async () => {
    for (const round of [1, 2]) {
      const port = await freePort();
      const reportFile = join(scratch, `egress-${round}.json`);
      const api = await runPersonalApi(port, reportFile);
      const health = await fetch(`${api.base}/health`);
      expect(await health.json()).toEqual({ status: 'ok', mode: 'record' });
      // Old run/search/admin/demo, confirmation, CAPTCHA and provider auth paths.
      for (const p of [
        '/api/runs',
        '/api/search?q=x',
        '/api/admin/mail-sync',
        '/auth/demo',
        '/auth/google/start',
        '/confirm/tok',
        '/captcha/tok',
      ]) {
        for (const method of ['GET', 'POST']) {
          const r = await fetch(`${api.base}${p}`, {
            method,
            headers: { origin: api.base, 'x-demo-token': 'fake-demo-token' },
          });
          expect(r.status, `${method} ${p}`).toBe(404);
        }
      }
      // No configuration leaks from any reachable endpoint.
      const body = await (await fetch(`${api.base}/health`)).text();
      for (const v of Object.values(FAKE_PROVIDERS)) expect(body).not.toContain(v);
      expect(await api.stop()).toBe(0);
      expect(api.output()).toContain('Record mode');
      expect(api.output()).not.toMatch(/sk-ant|GOCSPX|fake-demo-token|example\.test/);
      const report = JSON.parse(readFileSync(reportFile, 'utf8'));
      expect(report).toEqual({ connections: [], lookups: [], processes: [], fetches: [] });
    }
    // The worker in Record mode, started after the API restarts, also does nothing.
    const w = spawnSync(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
      cwd: WORKER,
      env: { PATH: process.env.PATH, HOME: scratch, ...FAKE_PROVIDERS, WMA_MODE: 'record' },
      encoding: 'utf8',
      timeout: 30_000,
    });
    expect(w.status).toBe(0);
    const rows = await env.owner.query(
      'select kind, dispatched_at, payload from pending_jobs where tenant_id = $1 order by kind',
      [tenantId],
    );
    expect(rows.rows).toHaveLength(SEEDED.length);
    for (const r of rows.rows) {
      expect(r.dispatched_at).toBeNull();
      expect(r.payload).toEqual({ synthetic: true, attempt: 2 });
    }
  }, 90_000);

  it('refuses owner credentials and non-loopback databases in Record mode', async () => {
    for (const url of [
      'postgres://wma:wma@127.0.0.1:55432/wma_test',
      'postgres://wma_app:x@db.example.test:5432/wma',
    ]) {
      const r = spawnSync(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
        cwd: API,
        env: {
          PATH: process.env.PATH,
          HOME: scratch,
          WMA_MODE: 'record',
          WMA_HOME: join(scratch, 'home'),
          WMA_APP_DATABASE_URL: url,
        },
        encoding: 'utf8',
        timeout: 30_000,
      });
      expect(r.status).not.toBe(0);
      expect(r.stderr).toMatch(/application role only|must be on loopback/);
    }
  }, 60_000);
});
