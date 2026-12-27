import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, createUser, reports, verification, type TenantHandle } from '../src';
import { canonicalJson, sha256Hex } from '../src/ledger/util';
import { runMigrations } from '../src/migrate';
import { createScratchDatabase, type ScratchDatabase } from '../src/ops/scratch-db';
import { approveAll } from './profile-fixture';
import { seedOracle } from './report-fixture';
import { addLead } from './verification-fixture';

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

const sortRows = (rows: Record<string, unknown>[]) =>
  [...rows].sort((a, b) => (String(a.id) < String(b.id) ? -1 : 1));

/** Rows as phase 04 wrote them, through SQL because today's code knows newer columns. */
async function seedLead(pool: pg.Pool, o: { id: string; userId: string }) {
  const id = async (sql: string, values: unknown[]) =>
    (await pool.query<{ id: string }>(`${sql} returning id`, [o.id, o.userId, ...values])).rows[0]!
      .id;
  const lead = await id(
    `insert into leads (tenant_id, user_id, request_key, request_sha256, label, context) values ($1,$2,'old-lead-1','x','Synthetic','{}')`,
    [],
  );
  const source = await id(
    `insert into lead_sources (tenant_id, user_id, lead_id, role, locator_kind, locator) values ($1,$2,$3,'unknown','url','https://juniper.example/1')`,
    [lead],
  );
  await id(
    `insert into lead_observations (tenant_id, user_id, source_id, sequence, request_key, request_sha256, kind, method, observed_at, body, sha256)
     values ($1,$2,$3,1,'old-look-1','x','capture','manual',now(),'Old text.','x')`,
    [source],
  );
}

/** A read that phase 05 began and never finished. */
const seedAttempt = (pool: pg.Pool, o: { id: string; userId: string }) =>
  pool.query(
    `insert into lead_attempts (tenant_id, user_id, source_id, request_key, status, tries)
     select tenant_id, user_id, id, 'old-read-1', 'started', 1 from lead_sources where tenant_id = $1 and user_id = $2`,
    [o.id, o.userId],
  );

/** A decision as `verification/1` made it: computed by the code of 6516c14 from its own test world. */
const OLD = JSON.parse(
  readFileSync(join(import.meta.dirname, 'fixtures/decision-verification-1.json'), 'utf8'),
) as { input: unknown; result: { ruleset: string } };
async function seedDecision(
  pool: pg.Pool,
  o: { handle: TenantHandle; userId: string },
  deps: { now: () => Date },
) {
  const lead = await addLead(o, deps);
  const d = await verification.verify(o.handle, o.userId, lead.id, deps);
  await pool.query(
    'update verification_decisions set input = $2, input_sha256 = $3, result = $4, result_sha256 = $5 where id = $1',
    [
      d.id,
      OLD.input,
      sha256Hex(canonicalJson({ ruleset: OLD.result.ruleset, input: OLD.input })),
      OLD.result,
      sha256Hex(canonicalJson(OLD.result)),
    ],
  );
  return { lead: lead.id, decision: d.id };
}

describe('upgrade of an instance already in use', () => {
  it.each<[string, string, string[]]>([
    [
      'before phase 03',
      '0024_reports',
      ['inference_operations', 'profile_revisions', 'leads', 'openings'],
    ],
    ['before phase 04, with an approved profile', '0026_owner_profile', ['leads', 'openings']],
    ['before phase 05, with an evaluated lead', '0027_leads', ['openings', 'verification_checks']],
    ['with an unfinished read and a decision by earlier rules', '0028_verification', []],
  ])(
    '%s: adds tables only, and every earlier row keeps every byte',
    async (_n, tag, expected) => {
      const used = await createScratchDatabase(testOwnerUrl, { migrate: false });
      const pool = new pg.Pool({ connectionString: used.ownerUrl });
      const root = mkdtempSync(join(tmpdir(), 'woma-upgrade-'));
      const old = migrationsUpTo(tag);
      try {
        const c = await pool.connect();
        try {
          await c.query("select set_config('wma.app_password', 'wma_app', false)");
          await migrate(drizzle(c), { migrationsFolder: old.dir });
        } finally {
          c.release();
        }
        const db = createDb(used.appUrl);
        const handle = db.forTenant(await db.createTenant());
        const user = await createUser(handle, {
          email: 'upgrade@example.test',
          googleSub: 'upgrade-1',
          displayName: 'Synthetic',
        });
        const o = { id: handle.tenantId, handle, userId: user.id };
        const deps = { now: () => new Date('2026-12-21T18:00:00Z'), filesDir: root };
        await seedOracle(o, root, deps);
        await reports.createReport(
          handle,
          user.id,
          {
            version: 1,
            request_key: 'upgrade-report-1',
            type: 'employment',
            start: '2026-12-06',
            end: '2026-12-12',
            zone: 'America/Chicago',
          },
          deps,
        );
        if (tag !== '0024_reports') await approveAll(o, deps.now);
        if (tag >= '0027_leads') await seedLead(pool, o);
        if (tag === '0028_verification') await seedAttempt(pool, o);
        const old1 = tag === '0028_verification' ? await seedDecision(pool, o, deps) : null;
        const everything = async () => {
          const { rows } = await pool.query<{ name: string }>(
            `select table_name as name from information_schema.tables
            where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`,
          );
          const out: Record<string, string[]> = {};
          for (const { name } of rows) {
            const r = await pool.query<{ row: string }>(
              `select to_jsonb(t)::text as row from "${name}" t order by 1`,
            );
            out[name] = r.rows.map((x) => x.row);
          }
          return out;
        };
        const before = await everything();
        expect(before.ledger_events!.length).toBeGreaterThan(12);
        await runMigrations({ url: used.ownerUrl, appPassword: 'wma_app' });
        const after = await everything();
        const added = Object.keys(after).filter((t) => !(t in before));
        expect(added.every((t) => after[t]!.length === 0)).toBe(true);
        expect(added).toEqual(expect.arrayContaining(expected));
        // A column added since says its default. Apart from those, nothing may differ.
        const ADDED: Record<string, Record<string, unknown>> = {
          lead_sources: { purpose: 'listing' },
          lead_observations: { removed: 0 },
          lead_attempts: { lease_token: null, lease_until: null, requests: 0 },
        };
        for (const [t, rows] of Object.entries(before)) {
          const parse = (list: string[], extra = {}) =>
            sortRows(
              list.map((r) => ({ ...(JSON.parse(r) as Record<string, unknown>), ...extra })),
            );
          expect([t, parse(after[t]!)]).toEqual([t, parse(rows, ADDED[t])]);
        }
        if (old1) {
          // Shown as it was made, worth nothing until it is made again, and not computed by new rules.
          const v = await verification.leadVerification(handle, user.id, old1.lead, deps);
          expect(v.decisions).toMatchObject([
            { id: old1.decision, standing: 'recheck', result: OLD.result },
          ]);
          expect(await verification.reproduceDecision(handle, user.id, old1.decision)).toEqual({
            matches: null,
            unsupported_ruleset: 'verification/1',
          });
          const next = await verification.verify(handle, user.id, old1.lead, deps);
          expect([next.number, next.result.ruleset]).toEqual([2, 'verification/5']);
        }
        await db.close();
      } finally {
        old.cleanup();
        await pool.end();
        await used.drop();
        rmSync(root, { recursive: true, force: true });
      }
    },
    120_000,
  );
});
