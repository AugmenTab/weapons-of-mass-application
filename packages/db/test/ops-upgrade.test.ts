import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applications,
  createDb,
  createUser,
  discovery,
  leads,
  reports,
  verification,
  type TenantHandle,
} from '../src';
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

/** Relations, checks and answers, two of each from one moment. */
async function seedRecords(pool: pg.Pool, o: { id: string; userId: string }) {
  const { rows } = await pool.query<{ id: string }>(
    `insert into organizations (tenant_id, user_id, name) values ($1,$2,'Juniper Example'), ($1,$2,'Alder Example') returning id`,
    [o.id, o.userId],
  );
  const [a, b] = rows.map((r) => r.id);
  for (const [sql, values] of [
    ['organization_relations (tenant_id, user_id, body, from_id, to_id)', '$3,$4'],
    ['verification_checks (tenant_id, user_id, body, topic, organization_id)', "'identity',$3"],
    [
      'verification_answers (tenant_id, user_id, body, question_key, decided_on)',
      "'x','2026-12-20'",
    ],
  ] as const)
    await pool.query(
      `insert into ${sql} values ($1,$2,'{"n":1}',${values}), ($1,$2,'{"n":2}',${values})`,
      [
        o.id,
        o.userId,
        ...(values.includes('$3') ? [a] : []),
        ...(values.includes('$4') ? [b] : []),
      ],
    );
}

/** A finished pass, and one that broke off after 24 openings. A form open at that moment left no trace. */
async function seedPasses(pool: pg.Pool, o: { id: string; handle: TenantHandle; userId: string }) {
  for (const [slot, hour] of [
    ['old-1', '14'],
    ['old-2', '15'],
  ] as const) {
    const deps = { now: () => new Date(`2026-12-21T${hour}:00:00Z`) };
    const { run } = await discovery.claimRun(o.handle, o.userId, slot, deps);
    await discovery.finishRun(o.handle, o.userId, run!, 'finished', deps);
    const { rows } = await pool.query<{ id: string }>(
      `insert into application_runs (tenant_id, user_id, discovery_run_id, started_at, finished_at, lease_token, lease_until)
       select tenant_id, user_id, id, '2026-12-21T16:00:00Z', case when $1 = 'old-1' then now() end,
              case when $1 = 'old-2' then gen_random_uuid() end, '2026-12-21T16:15:00Z'
         from discovery_runs where tenant_id = $2 and slot = $1 returning id`,
      [slot, o.id],
    );
    await pool.query(
      `insert into application_visits (tenant_id, user_id, run_id, lead_id, result, at)
       select l.tenant_id, l.user_id, $1, l.id, 'needs_you', '2026-12-21T16:01:00Z'
         from leads l, generate_series(1, 24) where l.tenant_id = $2 and l.request_key = 'old-lead-1'`,
      [rows[0]!.id, o.id],
    );
  }
}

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
  // Today's code asks whether the owner turned it down. An empty stand-in answers.
  await pool.query(
    `create table posting_rejections (id uuid, tenant_id uuid, user_id uuid, lead_id uuid, withdrawn_at timestamptz);
     grant select on posting_rejections to wma_app`,
  );
  const e = await leads.evaluate(o.handle, o.userId, lead.id, '2026-12-21', deps);
  await pool.query('drop table posting_rejections');
  // Through SQL, because today's code knows newer columns.
  const { rows } = await pool.query<{ id: string }>(
    `insert into verification_decisions (tenant_id, user_id, lead_id, evaluation_id, number, input, input_sha256, result, result_sha256)
     values ($1,$2,$3,$4,1,$5,$6,$7,$8) returning id`,
    [
      o.handle.tenantId,
      o.userId,
      lead.id,
      e.id,
      OLD.input,
      sha256Hex(canonicalJson({ ruleset: OLD.result.ruleset, input: OLD.input })),
      OLD.result,
      sha256Hex(canonicalJson(OLD.result)),
    ],
  );
  return { lead: lead.id, decision: rows[0]!.id };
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
    [
      'with checks and answers from before their order was recorded',
      '0029_verification_claims',
      ['discovery_runs', 'discovery_aliases'],
    ],
    ['before phase 06', '0030_verification_order', ['discovery_runs', 'discovery_aliases']],
    ['before phase 06b', '0031_discovery', []],
    ['before phase 07', '0032_by_rule', ['application_packets', 'application_attempts']],
    ['before phase 08b', '0033_applications', ['application_grants', 'application_runs']],
    [
      'before a pass kept what became of each opening',
      '0035_evidence_not_listing',
      ['application_visits'],
    ],
    ['with a pass that broke off before its forms were counted', '0036_pass_progress', []],
    ['with a pass that broke off after they were', '0037_pass_ownership', []],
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
        // Today's code asks whether an attempt is open. Empty stand-ins answer for older schemas.
        await pool.query(
          `create table if not exists application_attempts (id uuid, tenant_id uuid, user_id uuid, packet_id uuid, posting_key text, state text);
           create table if not exists application_packets (id uuid, tenant_id uuid, body jsonb);
           grant select on application_attempts, application_packets to wma_app`,
        );
        await seedOracle(o, root, deps);
        if (tag < '0033_applications')
          await pool.query('drop table application_attempts, application_packets');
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
        if (tag >= '0028_verification') await seedAttempt(pool, o);
        if (tag === '0029_verification_claims') await seedRecords(pool, o);
        const passes = tag >= '0036_pass_progress';
        if (passes) await seedPasses(pool, o);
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
          lead_attempts:
            tag >= '0029_verification_claims'
              ? {}
              : { lease_token: null, lease_until: null, requests: 0 },
          // Their order is not made up.
          organization_relations: { seq: null },
          verification_checks: { seq: null },
          verification_answers: { seq: null },
          // Rules recorded nothing before they existed.
          organizations: { rule: null },
          openings: { rule: null },
          opening_links: { rule: null },
          application_authorizations: { run_id: null, run_token: null },
        };
        for (const [t, rows] of Object.entries(before)) {
          const parse = (list: string[], extra = {}) =>
            sortRows(
              list.map((r) => ({ ...(JSON.parse(r) as Record<string, unknown>), ...extra })),
            );
          const want = parse(rows, ADDED[t]);
          // Not known for one that broke off, so all of them count as opened.
          if (t === 'application_runs')
            for (const r of want) r.forms_opened = r.finished_at === null ? 25 : 0;
          expect([t, parse(after[t]!)]).toEqual([t, want]);
        }
        if (passes) {
          const [h, u] = [handle, user.id];
          const a = await applications.claimPass(h, u, deps);
          expect(await applications.takeForm(h, u, a!, 25, deps)).toBe('spent');
          expect(await applications.finishPass(h, u, a!, {}, deps)).toBe(true);
          const next = { now: () => new Date('2026-12-22T18:00:00Z') };
          const { run } = await discovery.claimRun(h, u, 'new-1', next);
          await discovery.finishRun(h, u, run!, 'finished', next);
          const b = await applications.claimPass(h, u, next);
          expect(await applications.takeForm(h, u, b!, 25, next)).toBe('taken');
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
          expect([next.number, next.result.ruleset]).toEqual([2, 'verification/8']);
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
