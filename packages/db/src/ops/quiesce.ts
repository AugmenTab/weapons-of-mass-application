/**
 * Coordination between a backup and the running API:
 *
 * - The backup lock: one backup of an instance at a time. It is a Postgres session advisory lock
 *   in the instance's own database, held on one connection for the backup's whole lifetime. The
 *   database releases it when that connection ends, however the backup ends (finished, failed,
 *   killed), so there is never a stale lock to recover and no takeover to race.
 * - run/maintenance: while present the API admits no new state-changing request. It holds the
 *   owning run's token, so a run only ever removes its own flag.
 * - run/inflight: the API's count of state-changing requests in progress, with its pid. A backup
 *   raises the flag, then waits for this count to reach zero before taking its snapshot. In Compose
 *   the two run in different containers, where the pid of one says nothing in the other, so the
 *   count is also written again every few seconds for as long as it is not zero.
 *
 * Admission and the drain cannot miss each other: the API publishes its count before it checks
 * the flag a second time, and the backup raises the flag before it reads the count. Whichever
 * runs second sees the other.
 */
import { randomBytes } from 'node:crypto';
import { hostname } from 'node:os';
import pg from 'pg';
import {
  copyFileSync,
  statSync,
  constants,
  existsSync,
  linkSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { inCompose } from './paths';

export class QuiesceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuiesceError';
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** True when a process with this pid exists (EPERM: it exists but belongs to someone else). */
export function processAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** Atomic replace (the reader never sees a half-written file). */
function writeAtomic(file: string, content: string): void {
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' });
  renameSync(tmp, file);
}

/**
 * Publishes `src` at `dst` only if nothing is there yet, atomically where the file system allows
 * (a hard link); never overwrites. False when `dst` already exists. `src` is left in place.
 */
export function publishExclusive(src: string, dst: string): boolean {
  try {
    linkSync(src, dst);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'EEXIST') return false;
    if (code !== 'EPERM' && code !== 'ENOTSUP' && code !== 'EXDEV' && code !== 'ENOSYS') throw e;
  }
  // No hard links here: an exclusive copy still never overwrites.
  try {
    copyFileSync(src, dst, constants.COPYFILE_EXCL);
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
    throw e;
  }
}

export interface BackupLock {
  /** Identifies this run's maintenance flag. */
  token: string;
  /** False once the lock's connection was lost (the database may then admit another backup). */
  held(): boolean;
  release(): Promise<void>;
}

/** The advisory lock key for "a backup of this instance" ('WOMABKUP'); one per database. */
export const BACKUP_LOCK_KEY = '6291332147140318544';

/**
 * Takes the instance's backup lock, waiting up to `waitMs` for another run to finish. The lock
 * lives in the database session: if this process dies, the database releases it.
 */
export async function acquireBackupLock(
  databaseUrl: string,
  opts: { waitMs?: number; pollMs?: number } = {},
): Promise<BackupLock> {
  const waitMs = opts.waitMs ?? 30 * 60_000;
  const pollMs = opts.pollMs ?? 200;
  const client = new pg.Client({ connectionString: databaseUrl, application_name: 'woma-backup' });
  let lost = false;
  client.on('error', () => {
    lost = true;
  });
  client.on('end', () => {
    lost = true;
  });
  await client.connect();
  const started = Date.now();
  try {
    for (;;) {
      const r = await client.query<{ ok: boolean }>(
        'select pg_try_advisory_lock($1::bigint) as ok',
        [BACKUP_LOCK_KEY],
      );
      if (r.rows[0]?.ok) break;
      if (Date.now() - started >= waitMs) {
        throw new QuiesceError(
          'another backup of this instance is running; try again when it has finished',
        );
      }
      await sleep(pollMs);
    }
  } catch (e) {
    await client.end().catch(() => undefined);
    throw e;
  }
  let released = false;
  return {
    token: randomBytes(16).toString('hex'),
    held: () => !lost && !released,
    release: async () => {
      if (released) return;
      released = true;
      // Ending the session releases the lock even if the unlock itself fails.
      await client
        .query('select pg_advisory_unlock($1::bigint)', [BACKUP_LOCK_KEY])
        .catch(() => undefined);
      await client.end().catch(() => undefined);
    },
  };
}

/** Raises the maintenance flag for the run holding `token`. */
export function raiseMaintenance(flagFile: string, token: string): void {
  writeAtomic(flagFile, JSON.stringify({ token, at: new Date().toISOString() }));
}

/** Lowers the flag only if it is this run's own. */
export function lowerMaintenance(flagFile: string, token: string): void {
  if (readJson<{ token: string }>(flagFile)?.token === token) rmSync(flagFile, { force: true });
}

interface InflightBody {
  pid: number;
  inflight: number;
  /** The machine or container the pid belongs to, and when this was written. */
  host?: string;
  at?: number;
}
const BEAT_MS = 5_000;
/** Without a sign for this long, a writer in another container is gone. */
const SILENT_MS = 30_000;
const writerAlive = (c: InflightBody, file: string): boolean => {
  if (c.host === hostname() || (c.host === undefined && !inCompose())) return processAlive(c.pid);
  // Written by an earlier version on the host, which said no time. Then the file has it.
  return Date.now() - (c.at ?? statSync(file).mtimeMs) < SILENT_MS;
};

/**
 * Writer side, in the API: admits state-changing requests while no backup holds the flag and
 * publishes how many are in progress.
 */
export class WriteGate {
  private inflight = 0;
  private beat: NodeJS.Timeout | null = null;

  constructor(
    private readonly flagFile: string,
    private readonly countFile: string | null,
  ) {}

  /** Admits one write, or returns false while a backup holds the maintenance flag. */
  enter(): boolean {
    if (existsSync(this.flagFile)) return false;
    this.inflight++;
    this.publish();
    // The backup may have raised the flag after the first check but before it saw our count.
    if (existsSync(this.flagFile)) {
      this.leave();
      return false;
    }
    return true;
  }

  leave(): void {
    this.inflight--;
    this.publish();
  }

  get active(): number {
    return this.inflight;
  }

  private publish(): void {
    if (!this.countFile) return;
    const body: InflightBody = {
      pid: process.pid,
      inflight: this.inflight,
      host: hostname(),
      at: Date.now(),
    };
    writeAtomic(this.countFile, JSON.stringify(body));
    if (this.inflight > 0) {
      this.beat ??= setInterval(() => this.publish(), BEAT_MS).unref();
    } else if (this.beat) {
      clearInterval(this.beat);
      this.beat = null;
    }
  }
}

/**
 * Backup side: with the flag raised, waits until the API has no state-changing request in
 * progress. No count file, or one left by a process that is gone, means nothing is in flight.
 */
export async function drainWriters(
  countFile: string,
  opts: { timeoutMs?: number; pollMs?: number } = {},
): Promise<void> {
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const pollMs = opts.pollMs ?? 50;
  const started = Date.now();
  for (;;) {
    const c = readJson<InflightBody>(countFile);
    if (!c || c.inflight <= 0 || !writerAlive(c, countFile)) return;
    if (Date.now() - started >= timeoutMs) {
      throw new QuiesceError(
        `${c.inflight} change${c.inflight === 1 ? ' is' : 's are'} still being saved after ${Math.round(timeoutMs / 1000)} s; the backup was abandoned and nothing was written`,
      );
    }
    await sleep(pollMs);
  }
}

/** Removes a leftover temporary file; never fails. */
export function removeQuietly(file: string): void {
  try {
    unlinkSync(file);
  } catch {
    /* already gone */
  }
}
