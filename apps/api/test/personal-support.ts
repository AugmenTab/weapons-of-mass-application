import pg from 'pg';
import { createDb, type Db } from '@wma/db';
import {
  createScratchDatabase,
  hashOwnerSecret,
  newOwnerSecret,
  provisionLocalOwner,
} from '@wma/db/ops';
import { resolveRuntime } from '@wma/shared';
import { createPersonalApp, type PersonalAppOptions } from '../src/personal/app';

export const testOwnerUrl =
  process.env.TEST_DATABASE_URL ?? 'postgres://wma:wma@127.0.0.1:55432/wma_test';
export const testAppUrl = (() => {
  const u = new URL(testOwnerUrl);
  u.username = 'wma_app';
  u.password = process.env.APP_DB_PASSWORD || 'wma_app';
  return u.toString();
})();

export const ORIGIN = 'http://127.0.0.1:4317';
export const recordRuntime = () => resolveRuntime({ WMA_MODE: 'record' });

export interface PersonalEnv {
  db: Db;
  owner: pg.Pool;
  close(): Promise<void>;
}

export function personalEnv(): PersonalEnv {
  const owner = new pg.Pool({ connectionString: testOwnerUrl });
  const db = createDb(testAppUrl);
  return {
    db,
    owner,
    async close() {
      await db.close();
      await owner.end();
    },
  };
}

export function makePersonalApp(env: PersonalEnv, over: Partial<PersonalAppOptions> = {}) {
  return createPersonalApp({
    db: env.db,
    runtime: recordRuntime(),
    origins: [ORIGIN],
    ...over,
  });
}

/** A same-origin browser request to the personal app. */
export function req(
  path: string,
  init: { method?: string; body?: unknown; cookie?: string; headers?: Record<string, string> } = {},
): Request {
  const headers: Record<string, string> = { host: '127.0.0.1:4317', ...init.headers };
  const method = init.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD' && !('origin' in headers)) headers.origin = ORIGIN;
  if (init.cookie) headers.cookie = init.cookie;
  let body: RequestInit['body'];
  if (init.body instanceof FormData) body = init.body;
  else if (init.body !== undefined) {
    body = JSON.stringify(init.body);
    headers['content-type'] = 'application/json';
  }
  return new Request(`${ORIGIN}${path}`, { method, headers, body });
}

/** A whole personal instance on its own database, with its one owner signed in. */
export async function personalInstance(now: () => Date, filesDir?: string) {
  const scratch = await createScratchDatabase(testOwnerUrl);
  const db = createDb(scratch.appUrl);
  const owner = new pg.Pool({ connectionString: scratch.ownerUrl });
  const secret = newOwnerSecret();
  await provisionLocalOwner(scratch.ownerUrl, { secretHash: hashOwnerSecret(secret) });
  const app = createPersonalApp({ db, runtime: recordRuntime(), origins: [ORIGIN], now, filesDir });
  const signin = await app.request(req('/auth/local/signin', { method: 'POST', body: { secret } }));
  const cookie = signin.headers
    .getSetCookie()
    .find((c) => c.startsWith('wma_session='))!
    .split(';')[0]!;
  const { rows } = await owner.query<{ id: string; tenant_id: string }>(
    'select id, tenant_id from users',
  );
  return {
    app,
    db,
    owner,
    cookie,
    me: { handle: db.forTenant(rows[0]!.tenant_id), userId: rows[0]!.id },
    async call(method: string, path: string, body?: unknown, headers?: Record<string, string>) {
      const r = await app.request(req(path, { method, body, cookie, headers }));
      const text = await r.text();
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: r.status, text, body: JSON.parse(text || '{}') as any };
    },
    async close() {
      await db.close();
      await owner.end();
      await scratch.drop();
    },
  };
}
