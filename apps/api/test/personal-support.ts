import pg from 'pg';
import { createDb, type Db } from '@wma/db';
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
