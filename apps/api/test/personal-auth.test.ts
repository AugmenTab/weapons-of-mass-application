import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, createUser, createSession, type Db } from '@wma/db';
import {
  createScratchDatabase,
  hashOwnerSecret,
  newOwnerSecret,
  provisionLocalOwner,
  rotateOwnerSecret,
  type ScratchDatabase,
} from '@wma/db/ops';
import { createPersonalApp } from '../src/personal/app';
import { SIGNIN_MAX_FAILURES } from '../src/personal/auth';
import { ORIGIN, recordRuntime, req, testOwnerUrl } from './personal-support';

let scratch: ScratchDatabase;
let db: Db;
let owner: pg.Pool;
let secret: string;
const files = mkdtempSync(join(tmpdir(), 'woma-api-auth-'));
const clock = { now: new Date('2026-12-21T16:00:00Z') };

const makeApp = () =>
  createPersonalApp({
    db,
    runtime: recordRuntime(),
    origins: [ORIGIN],
    now: () => clock.now,
    filesDir: files,
  });

function sessionCookie(res: Response): string | null {
  for (const line of res.headers.getSetCookie()) {
    const m = /^wma_session=([^;]*)/.exec(line);
    if (m && m[1]) return `wma_session=${m[1]}`;
  }
  return null;
}

async function signIn(app: ReturnType<typeof makeApp>, s: string) {
  return app.request(req('/auth/local/signin', { method: 'POST', body: { secret: s } }));
}

beforeAll(async () => {
  scratch = await createScratchDatabase(testOwnerUrl);
  db = createDb(scratch.appUrl);
  owner = new pg.Pool({ connectionString: scratch.ownerUrl });
  secret = newOwnerSecret();
}, 60_000);
afterAll(async () => {
  await db.close();
  await owner.end();
  await scratch.drop();
  rmSync(files, { recursive: true, force: true });
});

describe('local owner bootstrap (00-B)', () => {
  it('concurrent first launches provision exactly one owner, in America/Chicago', async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        provisionLocalOwner(scratch.ownerUrl, { secretHash: hashOwnerSecret(secret) }),
      ),
    );
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(new Set(results.map((r) => r.userId)).size).toBe(1);
    const again = await provisionLocalOwner(scratch.ownerUrl, {
      secretHash: hashOwnerSecret('a different secret'),
    });
    expect(again).toMatchObject({ created: false, userId: results[0]!.userId });
    const users = await owner.query(
      'select email, google_sub, timezone, identity_kind, display_name from users',
    );
    expect(users.rows).toHaveLength(1);
    const u = users.rows[0];
    expect(u.identity_kind).toBe('local');
    expect(u.timezone).toBe('America/Chicago');
    expect(u.email).toMatch(/@owner\.local\.invalid$/);
    expect(u.google_sub).toMatch(/^local:/);
    // A later provisioning never replaced the stored secret.
    expect((await signIn(makeApp(), secret)).status).toBe(200);
    // Google sign-in can never resolve to the local owner.
    expect(await db.findUserIdentity(u.google_sub)).toBeNull();
  });

  it('the application role cannot read the installation row or its secret hash', async () => {
    const priv = await owner.query(
      "select has_table_privilege('wma_app', 'local_installation', 'select') as s, has_table_privilege('wma_app', 'local_installation', 'update') as u",
    );
    expect(priv.rows[0]).toEqual({ s: false, u: false });
    await expect(db.pool.query('select secret_hash from local_installation')).rejects.toThrow();
    const r = await db.pool.query('select * from wma_local_owner()');
    expect(Object.keys(r.rows[0]).sort()).toEqual(['tenant_id', 'user_id']);
  });

  it('a Google-namespace identity cannot pose as a local owner and vice versa', async () => {
    const t = randomUUID();
    await owner.query('insert into tenants (id) values ($1)', [t]);
    await expect(
      owner.query(
        "insert into users (tenant_id, email, google_sub, identity_kind) values ($1, 'x@example.test', 'local:spoof', 'google')",
        [t],
      ),
    ).rejects.toThrow(/users_identity_namespace_check/);
    await expect(
      owner.query(
        "insert into users (tenant_id, email, google_sub, identity_kind) values ($1, 'x@example.test', 'local:abc', 'local')",
        [t],
      ),
    ).rejects.toThrow(/users_identity_namespace_check/);
    await owner.query('delete from tenants where id = $1', [t]);
  });
});

describe('local sign-in and protected session (00-A, 00-B)', () => {
  it('signs in with the secret and resolves a sanitized owner session without a profile', async () => {
    const app = makeApp();
    const res = await signIn(app, secret);
    expect(res.status).toBe(200);
    const setCookie = res.headers.getSetCookie().join('\n');
    expect(setCookie).toMatch(/HttpOnly/);
    expect(setCookie).toMatch(/SameSite=Strict/);
    const cookie = sessionCookie(res)!;
    const s = await app.request(req('/api/session', { cookie }));
    expect(s.status).toBe(200);
    const body = (await s.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      user: { display_name: 'Owner' },
      mode: 'record',
      timezone: 'America/Chicago',
    });
    expect(JSON.stringify(body)).not.toMatch(/invalid|local:|@/);
    const status = await app.request(req('/api/local-status', { cookie }));
    expect(await status.json()).toMatchObject({
      mode: 'record',
      database: 'ok',
      storage: 'ok',
      automation: null,
    });
  });

  it('rejects wrong secrets, then rate-limits repeated failures', async () => {
    const app = makeApp();
    const bad = await signIn(app, 'not-the-secret');
    expect(bad.status).toBe(401);
    expect(sessionCookie(bad)).toBeNull();
    for (let i = 1; i < SIGNIN_MAX_FAILURES; i++) await signIn(app, `wrong-${i}`);
    expect((await signIn(app, secret)).status).toBe(429);
    clock.now = new Date(clock.now.getTime() + 11 * 60 * 1000);
    expect((await signIn(app, secret)).status).toBe(200);
  });

  it('refuses a cross-site sign-in and the secret in a query string', async () => {
    const app = makeApp();
    const cross = await app.request(
      req('/auth/local/signin', {
        method: 'POST',
        body: { secret },
        headers: { origin: 'http://evil.example' },
      }),
    );
    expect(cross.status).toBe(403);
    const viaGet = await app.request(req(`/auth/local/signin?secret=${secret}`));
    expect(viaGet.status).toBe(404);
  });

  it('missing, stale, foreign-tenant and expired sessions are refused; sign-out ends access', async () => {
    const app = makeApp();
    expect((await app.request(req('/api/session'))).status).toBe(401);
    expect(
      (await app.request(req('/api/session', { cookie: 'wma_session=stale-or-forged' }))).status,
    ).toBe(401);

    // A second tenant with a valid session of its own (only a direct write could create one).
    const other = await db.createTenant();
    const h = db.forTenant(other);
    const u = await createUser(h, {
      email: `${randomUUID()}@example.test`,
      googleSub: `sub-${randomUUID()}`,
      displayName: 'Other',
    });
    const otherId = `other-${randomUUID()}`;
    await createSession(h, {
      id: otherId,
      userId: u.id,
      expiresAt: new Date(clock.now.getTime() + 3600_000),
    });
    expect(
      (await app.request(req('/api/session', { cookie: `wma_session=${otherId}` }))).status,
    ).toBe(401);

    const cookie = sessionCookie(await signIn(app, secret))!;
    expect((await app.request(req('/api/session', { cookie }))).status).toBe(200);
    const out = await app.request(req('/auth/signout', { method: 'POST', cookie }));
    expect(out.status).toBe(204);
    expect((await app.request(req('/api/session', { cookie }))).status).toBe(401);

    const later = sessionCookie(await signIn(app, secret))!;
    clock.now = new Date(clock.now.getTime() + 31 * 24 * 3600_000);
    expect((await app.request(req('/api/session', { cookie: later }))).status).toBe(401);
    await owner.query('delete from tenants where id = $1', [other]);
  });

  it('offline rotation invalidates the old secret and every session', async () => {
    const app = makeApp();
    const cookie = sessionCookie(await signIn(app, secret))!;
    const next = newOwnerSecret();
    await rotateOwnerSecret(scratch.ownerUrl, hashOwnerSecret(next));
    expect((await app.request(req('/api/session', { cookie }))).status).toBe(401);
    expect((await signIn(makeApp(), secret)).status).toBe(401);
    expect((await signIn(makeApp(), next)).status).toBe(200);
    secret = next;
  });
});
