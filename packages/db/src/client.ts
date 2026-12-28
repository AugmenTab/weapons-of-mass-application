import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from './schema';

export type Database = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * A tenant-bound handle. Every `run` executes inside a transaction whose first statement is
 * `set local app.tenant_id`, so Postgres row-level security applies to everything it does.
 */
export interface TenantHandle {
  readonly tenantId: string;
  run<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Run several repository calls in one transaction (one `set local`). */
  transaction<T>(fn: (handle: TenantHandle) => Promise<T>): Promise<T>;
}

export interface SessionIdentity {
  tenantId: string;
  userId: string;
  expiresAt: Date;
}

export interface RosterEntry {
  tenantId: string;
  userId: string;
  /** UTC hour 0-23. */
  runHour: number;
}

export interface DigestRosterEntry {
  tenantId: string;
  userId: string;
  /** Local hour 0-23 in `timezone`. */
  digestHour: number;
  /** IANA zone. */
  timezone: string;
}

export interface Db {
  readonly pool: pg.Pool;
  forTenant(tenantId: string): TenantHandle;
  /** Creates a tenant row and returns its id (the insert itself runs under the new tenant's policy). */
  createTenant(): Promise<string>;
  /** Pre-tenant lookup of a session id (the only way to learn a tenant from a cookie). */
  resolveSession(sessionId: string): Promise<SessionIdentity | null>;
  /** Pre-tenant lookup of a user by Google subject only (never by email), for sign-in. */
  findUserIdentity(googleSub: string): Promise<{ tenantId: string; userId: string } | null>;
  /** Pre-tenant lookup of a CAPTCHA request by the sha256 of its token (the public /captcha page). */
  resolveCaptchaToken(tokenHash: string): Promise<{ tenantId: string; requestId: string } | null>;
  /** Pre-tenant lookup of an interview slot by the sha256 of its token (the public /confirm page). */
  resolveSlotToken(tokenHash: string): Promise<{ tenantId: string; slotId: string } | null>;
  /** Digest scheduler enumeration: every user with an approved profile, their hour and zone. */
  digestRoster(): Promise<DigestRosterEntry[]>;
  /** Pre-tenant check whether a user with this email already exists (account conflict). */
  emailExists(email: string): Promise<boolean>;
  /**
   * Scheduler enumeration: every user with an approved profile and the UTC hour their run starts.
   * Goes through a SECURITY DEFINER function so the worker needs no privilege beyond wma_app.
   */
  runRoster(): Promise<RosterEntry[]>;
  /** Tenants that own runs dated before `cutoff` (`YYYY-MM-DD`); the nightly cleanup visits them. */
  tenantsWithRunsBefore(cutoff: string): Promise<string[]>;
  /** Tenants with undispatched `pending_jobs` rows (the reconciler opens one handle per tenant). */
  tenantsWithPendingJobs(): Promise<string[]>;
  /** Number of tenants flagged `demo` (startup check; more than one is a configuration error). */
  demoTenantCount(): Promise<number>;
  /** The single demo tenant's user, or null unless exactly one tenant is flagged (demo sign-in). */
  demoUser(): Promise<{ tenantId: string; userId: string } | null>;
  /** Record mode: the installation owner when the secret hash matches, else null. */
  verifyLocalOwner(secretHash: string): Promise<{ tenantId: string; userId: string } | null>;
  /** Record mode: the installation owner's identifiers, or null before provisioning. */
  localOwner(): Promise<{ tenantId: string; userId: string } | null>;
  /** Record mode: audit one denied capability probe (category and time only). */
  recordDenial(surface: 'api' | 'worker' | 'startup', category: string): Promise<void>;
  /** Record mode: denied probes per category since `since` (sanitized aggregate for status). */
  denialSummary(since?: Date): Promise<Array<{ category: string; count: number }>>;
  close(): Promise<void>;
}

async function setTenant(tx: Tx, tenantId: string): Promise<void> {
  // `SET LOCAL` cannot take bind parameters; the id is validated as a uuid above.
  // The second one says that this code tells a supporting page from a listing (0035).
  await tx.execute(
    sql.raw(`set local app.tenant_id = '${tenantId}'; set local app.knows_purpose = 'on'`),
  );
}

function makeHandle(db: Database, tenantId: string): TenantHandle {
  return {
    tenantId,
    run: (fn) =>
      db.transaction(async (tx) => {
        await setTenant(tx, tenantId);
        return fn(tx);
      }),
    transaction: (fn) =>
      db.transaction(async (tx) => {
        await setTenant(tx, tenantId);
        return fn(makeInTxHandle(tx, tenantId));
      }),
  };
}

function makeInTxHandle(tx: Tx, tenantId: string): TenantHandle {
  const self: TenantHandle = {
    tenantId,
    run: (fn) => fn(tx),
    transaction: (fn) => tx.transaction(async (inner) => fn(makeInTxHandle(inner as Tx, tenantId))),
  };
  return self;
}

/** `url` must connect as the non-owner application role (wma_app) for RLS to apply. */
export function createDb(url: string): Db {
  const pool = new pg.Pool({ connectionString: url });
  // When the database goes away, idle connections report it here, and an event nobody listens to
  // ends the process. The pool drops them by itself, and the next query says what is wrong.
  pool.on('error', () => undefined);
  const db = drizzle(pool, { schema });
  const forTenant = (tenantId: string): TenantHandle => {
    if (!UUID_RE.test(tenantId)) throw new TypeError('forTenant: tenantId must be a uuid');
    return makeHandle(db, tenantId.toLowerCase());
  };
  return {
    pool,
    forTenant,
    async createTenant() {
      const id = randomUUID();
      await forTenant(id).run((tx) => tx.insert(schema.tenants).values({ id }));
      return id;
    },
    async resolveSession(sessionId) {
      const r = await pool.query<{ tenant_id: string; user_id: string; expires_at: Date }>(
        'select * from wma_resolve_session($1)',
        [sessionId],
      );
      const row = r.rows[0];
      return row
        ? { tenantId: row.tenant_id, userId: row.user_id, expiresAt: row.expires_at }
        : null;
    },
    async findUserIdentity(googleSub) {
      const r = await pool.query<{ tenant_id: string; user_id: string }>(
        'select * from wma_find_user_by_sub($1)',
        [googleSub],
      );
      const row = r.rows[0];
      return row ? { tenantId: row.tenant_id, userId: row.user_id } : null;
    },
    async resolveCaptchaToken(tokenHash) {
      const r = await pool.query<{ tenant_id: string; request_id: string }>(
        'select * from wma_resolve_captcha_token($1)',
        [tokenHash],
      );
      const row = r.rows[0];
      return row ? { tenantId: row.tenant_id, requestId: row.request_id } : null;
    },
    async resolveSlotToken(tokenHash) {
      const r = await pool.query<{ tenant_id: string; slot_id: string }>(
        'select * from wma_resolve_slot_token($1)',
        [tokenHash],
      );
      const row = r.rows[0];
      return row ? { tenantId: row.tenant_id, slotId: row.slot_id } : null;
    },
    async digestRoster() {
      const r = await pool.query<{
        tenant_id: string;
        user_id: string;
        digest_hour: number;
        timezone: string;
      }>('select * from wma_digest_roster()');
      return r.rows.map((x) => ({
        tenantId: x.tenant_id,
        userId: x.user_id,
        digestHour: x.digest_hour,
        timezone: x.timezone,
      }));
    },
    async emailExists(email) {
      const r = await pool.query<{ exists: boolean }>('select wma_email_exists($1) as exists', [
        email,
      ]);
      return r.rows[0]?.exists === true;
    },
    async runRoster() {
      const r = await pool.query<{ tenant_id: string; user_id: string; run_hour: number }>(
        'select * from wma_run_roster()',
      );
      return r.rows.map((x) => ({
        tenantId: x.tenant_id,
        userId: x.user_id,
        runHour: x.run_hour,
      }));
    },
    async tenantsWithRunsBefore(cutoff) {
      const r = await pool.query<{ tenant_id: string }>(
        'select distinct tenant_id from wma_stale_runs($1::date)',
        [cutoff],
      );
      return r.rows.map((x) => x.tenant_id);
    },
    async tenantsWithPendingJobs() {
      const r = await pool.query<{ tenant_id: string }>('select * from wma_pending_job_tenants()');
      return r.rows.map((x) => x.tenant_id);
    },
    async demoTenantCount() {
      const r = await pool.query<{ n: number }>('select wma_demo_tenant_count() as n');
      return Number(r.rows[0]?.n ?? 0);
    },
    async demoUser() {
      const r = await pool.query<{ tenant_id: string; user_id: string }>(
        'select * from wma_demo_user()',
      );
      const row = r.rows[0];
      return row ? { tenantId: row.tenant_id, userId: row.user_id } : null;
    },
    async verifyLocalOwner(secretHash) {
      const r = await pool.query<{ tenant_id: string; user_id: string }>(
        'select * from wma_local_owner_verify($1)',
        [secretHash],
      );
      const row = r.rows[0];
      return row ? { tenantId: row.tenant_id, userId: row.user_id } : null;
    },
    async localOwner() {
      const r = await pool.query<{ tenant_id: string; user_id: string }>(
        'select * from wma_local_owner()',
      );
      const row = r.rows[0];
      return row ? { tenantId: row.tenant_id, userId: row.user_id } : null;
    },
    async recordDenial(surface, category) {
      await pool.query('insert into capability_denials (surface, category) values ($1, $2)', [
        surface,
        category,
      ]);
    },
    async denialSummary(since) {
      const r = await pool.query<{ category: string; n: string }>(
        'select category, count(*) as n from capability_denials where at >= $1 group by category order by category',
        [since ?? new Date(0)],
      );
      return r.rows.map((x) => ({ category: x.category, count: Number(x.n) }));
    },
    close: () => pool.end(),
  };
}
