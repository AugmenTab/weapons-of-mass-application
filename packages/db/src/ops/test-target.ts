/**
 * Guard for destructive test-database tooling (reset, drop, recreate, migrate a test database).
 *
 * A destructive connection is opened only when every check passes: the database name is an
 * approved test name, the container carries the disposable test marker and not the personal
 * marker, the URL points at loopback, and the URL resolves to exactly the port that container
 * publishes. A personal instance's port or owner role is refused outright. The function is pure
 * so the refusal paths are unit tested without Docker or a database.
 */

export const TEST_DB_NAME_RE = /^wma_test(?:_[a-z0-9]{1,32})?$/;
export const DISPOSABLE_LABEL = 'woma.disposable';
export const ROLE_LABEL = 'woma.role';
export const PERSONAL_LABEL = 'woma.personal';
export const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** The subset of `docker inspect` the guard needs. */
export interface ContainerFacts {
  name: string;
  running: boolean;
  labels: Record<string, string>;
  /** Host bindings published for the container's 5432/tcp. */
  bindings: Array<{ hostIp: string; hostPort: string }>;
}

/** What is known about a personal instance on this machine, when one is configured. */
export interface PersonalFacts {
  pgPort?: number;
  ownerUser?: string;
  database?: string;
}

export interface ResetRequest {
  /** Database to drop/recreate. */
  db: string;
  /** URL the migration (and the tests) will use. */
  url: string;
  container: ContainerFacts | null;
  personal?: PersonalFacts | null;
}

export type ResetVerdict = { ok: true } | { ok: false; reasons: string[] };

export function assessResetTarget(req: ResetRequest): ResetVerdict {
  const reasons: string[] = [];

  if (!TEST_DB_NAME_RE.test(req.db)) {
    reasons.push(
      `database name '${req.db}' is not an approved test name (wma_test or wma_test_<suffix>)`,
    );
  }

  const c = req.container;
  if (!c) {
    reasons.push('the test container was not found');
  } else {
    if (!c.running) reasons.push(`container ${c.name} is not running`);
    if (c.labels[DISPOSABLE_LABEL] !== '1' || c.labels[ROLE_LABEL] !== 'test') {
      reasons.push(`container ${c.name} lacks the disposable test marker`);
    }
    if (c.labels[PERSONAL_LABEL] !== undefined) {
      reasons.push(`container ${c.name} is marked as a personal instance`);
    }
    if (c.bindings.length === 0) reasons.push(`container ${c.name} publishes no Postgres port`);
    for (const b of c.bindings) {
      if (!LOOPBACK_HOSTS.has(b.hostIp)) {
        reasons.push(`container ${c.name} publishes Postgres on a non-loopback address`);
      }
    }
  }

  let url: URL | null = null;
  try {
    url = new URL(req.url);
  } catch {
    reasons.push('the test database URL does not parse');
  }
  if (url) {
    if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
      reasons.push('the test database URL is not a postgres URL');
    }
    if (!LOOPBACK_HOSTS.has(url.hostname)) reasons.push('the test database URL is not loopback');
    const urlDb = decodeURIComponent(url.pathname.replace(/^\//, ''));
    if (urlDb !== req.db) reasons.push('the test database URL names a different database');
    const port = url.port || '5432';
    if (c && !c.bindings.some((b) => b.hostPort === port)) {
      reasons.push('the test database URL does not resolve to the test container');
    }
    const p = req.personal;
    if (p) {
      if (p.pgPort !== undefined && String(p.pgPort) === port) {
        reasons.push('the test database URL points at the personal instance port');
      }
      if (p.ownerUser && decodeURIComponent(url.username) === p.ownerUser) {
        reasons.push('the test database URL uses the personal owner role');
      }
      if (p.database && p.database === urlDb) {
        reasons.push('the test database URL names the personal database');
      }
    }
  }

  return reasons.length ? { ok: false, reasons } : { ok: true };
}

/** Parses the relevant part of one `docker inspect` JSON element. */
export function containerFactsFromInspect(raw: unknown): ContainerFacts | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as {
    Name?: string;
    State?: { Running?: boolean };
    Config?: { Labels?: Record<string, string> | null };
    NetworkSettings?: {
      Ports?: Record<string, Array<{ HostIp: string; HostPort: string }> | null>;
    };
  };
  const ports = r.NetworkSettings?.Ports?.['5432/tcp'] ?? [];
  return {
    name: (r.Name ?? '').replace(/^\//, ''),
    running: r.State?.Running === true,
    labels: r.Config?.Labels ?? {},
    bindings: (ports ?? []).map((p) => ({ hostIp: p.HostIp || '0.0.0.0', hostPort: p.HostPort })),
  };
}
