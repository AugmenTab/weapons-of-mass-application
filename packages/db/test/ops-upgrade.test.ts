import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runMigrations } from '../src/migrate';
import { createScratchDatabase, type ScratchDatabase } from '../src/ops/scratch-db';

const testOwnerUrl = process.env.TEST_DATABASE_URL ?? 'postgres://wma:wma@127.0.0.1:55432/wma_test';
const DRIZZLE = resolve(import.meta.dirname, '../drizzle');
/** The last migration on fork main before phase 00. */
export const PRE_PHASE_TAG = '0019_interview_booked_via';

/** A migrations folder truncated at `tag`, so a database can be built at an earlier schema. */
export function migrationsUpTo(tag: string): { dir: string; cleanup(): void } {
  const dir = mkdtempSync(join(tmpdir(), 'woma-migrations-'));
  cpSync(DRIZZLE, dir, { recursive: true });
  const journalFile = join(dir, 'meta', '_journal.json');
  const journal = JSON.parse(readFileSync(journalFile, 'utf8')) as {
    entries: Array<{ tag: string }>;
  };
  const idx = journal.entries.findIndex((e) => e.tag === tag);
  if (idx < 0) throw new Error(`unknown migration ${tag}`);
  journal.entries = journal.entries.slice(0, idx + 1);
  writeFileSync(journalFile, JSON.stringify(journal));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

let scratch: ScratchDatabase;
let owner: pg.Pool;
const ids = {
  tenant: '11111111-1111-4111-8111-111111111111',
  user: '22222222-2222-4222-8222-222222222222',
};

beforeAll(async () => {
  scratch = await createScratchDatabase(testOwnerUrl, { migrate: false });
  owner = new pg.Pool({ connectionString: scratch.ownerUrl });
  const old = migrationsUpTo(PRE_PHASE_TAG);
  const c = await owner.connect();
  try {
    await c.query("select set_config('wma.app_password', 'wma_app', false)");
    await migrate(drizzle(c), { migrationsFolder: old.dir });
  } finally {
    c.release();
    old.cleanup();
  }
  // Earlier rows: a Google-era tenant with a job, an application and queued work.
  await owner.query('insert into tenants (id) values ($1)', [ids.tenant]);
  await owner.query(
    "insert into users (id, tenant_id, email, google_sub, display_name) values ($1, $2, 'legacy@example.test', '1234567890', 'Legacy')",
    [ids.user, ids.tenant],
  );
  await owner.query(
    "insert into pending_jobs (tenant_id, user_id, kind, dedupe_key) values ($1, $2, 'submit-application', 'legacy-1')",
    [ids.tenant, ids.user],
  );
}, 120_000);
afterAll(async () => {
  await owner.end();
  await scratch.drop();
});

describe('upgrade from the pre-phase schema (00-F)', () => {
  it('applies the phase migrations additively and keeps earlier rows', async () => {
    await runMigrations({ url: scratch.ownerUrl, appPassword: 'wma_app' });
    const u = await owner.query('select email, google_sub, identity_kind, timezone from users');
    expect(u.rows).toEqual([
      {
        email: 'legacy@example.test',
        google_sub: '1234567890',
        identity_kind: 'google',
        timezone: 'America/Los_Angeles',
      },
    ]);
    const p = await owner.query('select kind, dispatched_at from pending_jobs');
    expect(p.rows).toEqual([{ kind: 'submit-application', dispatched_at: null }]);
    // The Google lookup still resolves the existing account.
    const app = new pg.Client({ connectionString: scratch.appUrl });
    await app.connect();
    const found = await app.query('select * from wma_find_user_by_sub($1)', ['1234567890']);
    await app.end();
    expect(found.rows).toEqual([{ tenant_id: ids.tenant, user_id: ids.user }]);
  });

  it('a repeated migration is a no-op', async () => {
    const before = await owner.query('select count(*)::int as n from drizzle.__drizzle_migrations');
    await runMigrations({ url: scratch.ownerUrl, appPassword: 'wma_app' });
    const after = await owner.query('select count(*)::int as n from drizzle.__drizzle_migrations');
    expect(after.rows[0].n).toBe(before.rows[0].n);
    const users = await owner.query('select count(*)::int as n from users');
    expect(users.rows[0].n).toBe(1);
  });
});
