/**
 * Coordination between a backup and the running API, through files in the instance's run
 * directory (no network, no extra service):
 *
 * - backup.lock: one backup of an instance at a time. Created exclusively; a lock whose process
 *   is gone is taken over. Only the run holding it raises and lowers the maintenance flag.
 * - maintenance: while present the API admits no new state-changing request. It holds the owning
 *   run's token, so a run only ever removes its own flag.
 * - inflight: the API's count of state-changing requests in progress, with its pid. A backup
 *   raises the flag, then waits for this count to reach zero before taking its snapshot.
 *
 * Admission and the drain cannot miss each other: the API publishes its count before it checks
 * the flag a second time, and the backup raises the flag before it reads the count. Whichever
 * runs second sees the other.
 */
import { randomBytes } from 'node:crypto';
import {
  copyFileSync,
  constants,
  existsSync,
  linkSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';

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

interface LockBody {
  pid: number;
  token: string;
  at: string;
}

export interface BackupLock {
  token: string;
  release(): void;
}

/** A lock file nobody finished writing is stale once it is this old. */
const UNREADABLE_LOCK_MS = 10_000;

/**
 * Takes the instance's backup lock, waiting up to `waitMs` for another run to finish. A lock
 * left by a process that no longer exists is taken over.
 */
export async function acquireBackupLock(
  file: string,
  opts: { waitMs?: number; pollMs?: number } = {},
): Promise<BackupLock> {
  const waitMs = opts.waitMs ?? 30 * 60_000;
  const pollMs = opts.pollMs ?? 200;
  const token = randomBytes(16).toString('hex');
  const body = JSON.stringify({ pid: process.pid, token, at: new Date().toISOString() });
  const started = Date.now();
  for (;;) {
    try {
      writeFileSync(file, body, { mode: 0o600, flag: 'wx' });
      return {
        token,
        release: () => {
          if (readJson<LockBody>(file)?.token === token) rmSync(file, { force: true });
        },
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    let raw: string | null = null;
    try {
      raw = readFileSync(file, 'utf8');
    } catch {
      continue; // released between our attempt and the read: try again at once
    }
    const holder = readJson<LockBody>(file);
    const stale = holder
      ? !processAlive(holder.pid)
      : Date.now() - safeMtime(file) > UNREADABLE_LOCK_MS;
    // Remove a stale lock only if it is still the one we judged (another waiter may have
    // replaced it meanwhile).
    if (stale && safeRead(file) === raw) {
      rmSync(file, { force: true });
      continue;
    }
    if (Date.now() - started >= waitMs) {
      throw new QuiesceError(
        `another backup of this instance is running${holder ? ` (process ${holder.pid})` : ''}; try again when it has finished`,
      );
    }
    await sleep(pollMs);
  }
}

function safeMtime(file: string): number {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return Date.now();
  }
}

function safeRead(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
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
}

/**
 * Writer side, in the API: admits state-changing requests while no backup holds the flag and
 * publishes how many are in progress.
 */
export class WriteGate {
  private inflight = 0;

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
    const body: InflightBody = { pid: process.pid, inflight: this.inflight };
    writeAtomic(this.countFile, JSON.stringify(body));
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
    if (!c || c.inflight <= 0 || !processAlive(c.pid)) return;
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
