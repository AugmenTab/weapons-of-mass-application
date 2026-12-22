import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveRuntime } from '@wma/shared';
import { createPersonalApp } from '../src/personal/app';
import { LEGACY_PREFIXES } from '../src/personal/guards';
import { makePersonalApp, personalEnv, req, type PersonalEnv } from './personal-support';

let env: PersonalEnv;
const scratch = mkdtempSync(join(tmpdir(), 'woma-api-guards-'));
beforeAll(() => {
  env = personalEnv();
});
afterAll(async () => {
  await env.close();
  rmSync(scratch, { recursive: true, force: true });
});

const counts = async () =>
  Object.fromEntries((await env.db.denialSummary()).map((r) => [r.category, r.count]));

describe('personal app boundary (00-D)', () => {
  it('health reports only status and mode', async () => {
    const res = await makePersonalApp(env).request(req('/health'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', mode: 'record' });
    expect(res.headers.get('content-security-policy')).toContain("default-src 'self'");
  });

  it('refuses to build with anything but the Record runtime', () => {
    expect(() =>
      createPersonalApp({
        db: env.db,
        runtime: resolveRuntime({ WMA_MODE: 'legacy' }),
        origins: ['http://127.0.0.1:1'],
      }),
    ).toThrow(/Record runtime/);
  });

  it.each(LEGACY_PREFIXES)(
    'legacy %s is absent for GET and POST, with or without a session, and audited as %s',
    async (prefix, category) => {
      const app = makePersonalApp(env);
      const before = (await counts())[category] ?? 0;
      for (const method of ['GET', 'POST']) {
        for (const cookie of [undefined, 'wma_session=forged-session-id']) {
          const res = await app.request(req(`${prefix}/probe`, { method, cookie }));
          expect(res.status).toBe(404);
          expect(await res.json()).toEqual({ code: 'not_found', message: 'Not found' });
        }
      }
      const bare = await app.request(req(prefix));
      expect(bare.status).toBe(404);
      expect((await counts())[category]).toBe(before + 5);
    },
  );

  it('the audit stores category and time only', async () => {
    await makePersonalApp(env).request(
      req('/auth/google/callback?code=secret-code&state=s', {
        headers: { authorization: 'Bearer tok' },
      }),
    );
    const cols = await env.owner.query(
      "select column_name from information_schema.columns where table_name = 'capability_denials' order by 1",
    );
    expect(cols.rows.map((r) => r.column_name)).toEqual(['at', 'category', 'id', 'surface']);
    const leaked = await env.owner.query(
      "select count(*)::int as n from capability_denials where category like '%secret%' or surface like '%secret%'",
    );
    expect(leaked.rows[0].n).toBe(0);
  });

  it('the application role cannot alter or delete the audit', async () => {
    await expect(env.db.pool.query('delete from capability_denials')).rejects.toThrow(
      /permission denied/,
    );
    await expect(env.db.pool.query("update capability_denials set category = 'x'")).rejects.toThrow(
      /permission denied/,
    );
  });

  it('serves only its own loopback host names (DNS rebinding)', async () => {
    const res = await makePersonalApp(env).request(
      req('/health', { headers: { host: 'attacker.example:4317' } }),
    );
    expect(res.status).toBe(421);
  });

  it('refuses cross-site and origin-less state changes', async () => {
    const app = makePersonalApp(env);
    const cross = await app.request(
      req('/api/anything', { method: 'POST', headers: { origin: 'http://evil.example' } }),
    );
    expect(cross.status).toBe(403);
    expect(((await cross.json()) as { code: string }).code).toBe('cross_origin');
    const bare = new Request('http://127.0.0.1:4317/api/anything', {
      method: 'POST',
      headers: { host: '127.0.0.1:4317' },
    });
    expect((await app.request(bare)).status).toBe(403);
    const crossSite = new Request('http://127.0.0.1:4317/api/anything', {
      method: 'POST',
      headers: { host: '127.0.0.1:4317', 'sec-fetch-site': 'cross-site' },
    });
    expect((await app.request(crossSite)).status).toBe(403);
    const sameSite = new Request('http://127.0.0.1:4317/api/anything', {
      method: 'POST',
      headers: { host: '127.0.0.1:4317', 'sec-fetch-site': 'same-origin' },
    });
    // Passes the origin guard and reaches the session check.
    expect((await app.request(sameSite)).status).toBe(401);
  });

  it('quiesces writes while a backup holds the maintenance flag', async () => {
    const flag = join(scratch, 'maintenance');
    const app = makePersonalApp(env, { maintenanceFile: flag });
    writeFileSync(flag, '');
    expect((await app.request(req('/api/anything', { method: 'POST' }))).status).toBe(503);
    expect((await app.request(req('/health'))).status).toBe(200);
    rmSync(flag);
    expect((await app.request(req('/api/anything', { method: 'POST' }))).status).toBe(401);
  });

  it('serves the built shell without remote assets and refuses path escapes', async () => {
    const dist = join(scratch, 'dist');
    mkdirSync(join(dist, 'assets'), { recursive: true });
    writeFileSync(
      join(dist, 'index.html'),
      '<!doctype html><html><head><link rel="preconnect" href="https://fonts.googleapis.com" />' +
        '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=X" />' +
        '<title>t</title></head><body></body></html>',
    );
    writeFileSync(join(dist, 'assets', 'app.js'), 'console.log(1)');
    writeFileSync(join(scratch, 'secret.txt'), 'outside');
    const app = makePersonalApp(env, { webDist: dist });
    const shell = await app.request(req('/reports/weekly'));
    const html = await shell.text();
    expect(shell.status).toBe(200);
    expect(html).toContain('<meta name="wma-mode" content="record" />');
    expect(html).not.toMatch(/googleapis|gstatic|https:/);
    expect((await app.request(req('/assets/app.js'))).headers.get('content-type')).toContain(
      'javascript',
    );
    for (const p of ['/../secret.txt', '/assets/..%2f..%2fsecret.txt', '/%2e%2e/secret.txt']) {
      const r = await app.request(req(p));
      expect(await r.text()).not.toContain('outside');
    }
    expect((await app.request(req('/api/unknown'))).status).toBe(401);
    expect((await app.request(req('/auth/unknown'))).status).toBe(404);
  });
});
