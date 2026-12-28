import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { MAX_MESSAGE_BYTES, readAlertFolder, type AlertFolder } from '../discovery/alerts';

/**
 * Mail is stored so that only its owner can read it, and discovery runs as somebody else. This runs
 * as the owner of the mail, without a network, and keeps a copy that the group of discovery can read
 * and nobody else. The mail folder is only read, and not while stop is on. Beside the copy lies when
 * it was made, whether it is whole, and which one it is, so that neither an old one nor half of a new
 * one is ever taken for the mailbox.
 * See deploy/personal/compose.alerts.yaml.
 */
const PLACES = ['', 'new', 'cur'];
const STATE = '.state';
/** Without a new look for this long, whoever makes the copy is gone. */
export const FRESH_MS = 180_000;
/** Between two looks: at least this, and ten times as long as a look takes, up to a minute. */
const [REST_MS, MOST_REST_MS] = [10_000, 60_000];

export class Held extends Error {}
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code;
/** Null only when nothing is there. That it cannot be looked at is an error. */
const look = (p: string) => {
  try {
    return lstatSync(p);
  } catch (e) {
    if (codeOf(e) === 'ENOENT') return null;
    throw e;
  }
};
/** What cannot be seen counts as on. */
export function stopSeen(file: string): boolean {
  try {
    statSync(file);
    return true;
  } catch (e) {
    return codeOf(e) !== 'ENOENT';
  }
}

/** The bytes and the time of a message, null when it may not be read, undefined when it is gone. */
function read(from: string): { bytes: Buffer; time: Date } | null | undefined {
  try {
    const fd = openSync(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.size > MAX_MESSAGE_BYTES) return null;
      const bytes = readFileSync(fd);
      return bytes.length > MAX_MESSAGE_BYTES ? null : { bytes, time: info.mtime };
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    return codeOf(e) === 'ENOENT' ? undefined : null;
  }
}

function copyOne(from: string, to: string, go: () => void, change: () => void): void {
  go();
  // Read each time: neither its size nor its date says that it is still the same, or still open.
  const mail = read(from);
  const there = look(to);
  if (mail === undefined) {
    if (there) change();
    return rmSync(to, { force: true });
  }
  const open = there !== null && (there.mode & 0o040) !== 0;
  // One that cannot be read stays one that cannot be read, so that discovery counts it.
  if (mail === null && there && !open) return;
  if (mail && open && Math.abs(there.mtimeMs - mail.time.getTime()) < 2)
    if (readFileSync(to).equals(mail.bytes)) return;
  const part = join(to, '..', `.part-${process.pid}`);
  rmSync(part, { force: true });
  writeFileSync(part, mail?.bytes ?? '', { mode: 0o600, flag: 'wx' });
  if (mail) utimesSync(part, mail.time, mail.time);
  chmodSync(part, mail ? 0o640 : 0o000);
  try {
    change();
    go();
  } catch (e) {
    rmSync(part, { force: true });
    throw e;
  }
  renameSync(part, to);
}

/**
 * Makes `to` hold what `from` holds, and returns how many of its folders could not be listed. Throws
 * when the folder itself cannot be read, and whatever `go` throws, which is asked before a message
 * is read and again before its copy appears. `change` is called before anything in `to` is different.
 */
export function copyAlerts(
  from: string,
  to: string,
  go: () => void = () => undefined,
  change: () => void = () => undefined,
): number {
  let closed = 0;
  // A container keeps hold of a folder that was deleted or replaced. That one has no name any more.
  if (statSync(from).nlink === 0) throw Object.assign(new Error('gone'), { code: 'GONE' });
  for (const place of PLACES) {
    go();
    const [a, b] = [join(from, place), join(to, place)];
    let names: string[] = [];
    let there = !place || look(a)?.isDirectory() === true;
    try {
      if (there)
        names = readdirSync(a, { withFileTypes: true })
          .filter((e) => !e.name.startsWith('.') && !e.isDirectory())
          .map((e) => e.name)
          .filter((n) => place || !PLACES.includes(n));
    } catch (e) {
      if (!place) throw e;
      if (codeOf(e) !== 'ENOENT') closed++;
      there = false;
    }
    if (!there) {
      if (look(b)) change();
      rmSync(b, { recursive: true, force: true });
      continue;
    }
    if (!look(b)) change();
    mkdirSync(b, { recursive: true, mode: 0o750 });
    const wanted = new Set(names);
    for (const e of readdirSync(b, { withFileTypes: true }))
      if (!e.isDirectory() && !wanted.has(e.name) && e.name !== STATE) {
        if (!e.name.startsWith('.')) change();
        rmSync(join(b, e.name), { force: true });
      }
    for (const n of names) copyOne(join(a, n), join(b, n), go, change);
  }
  return closed;
}

interface CopyState {
  /** When the look at the mail folder began. */
  at: number;
  /** Whole, and as the mail folder was. */
  ok: boolean;
  closed: number;
  /** Another one for every copy that differs from the one before. */
  copy: string;
}
function writeState(to: string, s: CopyState): void {
  const part = join(to, `${STATE}-part`);
  writeFileSync(part, JSON.stringify(s), { mode: 0o640 });
  renameSync(part, join(to, STATE));
}
function readState(folder: string): CopyState | 'missing' | 'failed' {
  try {
    const s = JSON.parse(readFileSync(join(folder, STATE), 'utf8')) as CopyState;
    return s.ok === true && typeof s.copy === 'string' ? s : 'failed';
  } catch (e) {
    return codeOf(e) === 'ENOENT' ? 'missing' : 'failed';
  }
}
/**
 * From here until a look has gone through, what lies in `to` counts for nothing. It stays that way
 * when stop, an error or the end of this process comes in between.
 */
export function withdraw(to: string): void {
  try {
    writeState(to, { at: Date.now(), ok: false, closed: 0, copy: '' });
  } catch {
    // With no room left to say so, saying nothing does it too.
    rmSync(join(to, STATE), { force: true });
  }
}
const HELD = 'stop is on, so no mail is read';
/** One look, put on record. Returns what to say about it. */
export function lookOnce(from: string, to: string, stopped: () => boolean): string {
  const at = Date.now();
  const before = readState(to);
  let copy = typeof before === 'string' ? null : before.copy;
  try {
    const go = () => {
      if (stopped()) throw new Held();
    };
    const closed = copyAlerts(from, to, go, () => {
      if (copy !== null) withdraw(to);
      copy = null;
    });
    writeState(to, { at, ok: true, closed, copy: copy ?? randomUUID() });
    return 'the folder with the job alerts is read';
  } catch (e) {
    if (e instanceof Held) return HELD;
    // What may not be read any more is not kept either.
    withdraw(to);
    for (const n of readdirSync(to))
      if (n !== STATE) rmSync(join(to, n), { recursive: true, force: true });
    // A code only: a message could carry a file name.
    return `the folder with the job alerts cannot be read (${codeOf(e) ?? 'failed'}). See operating.md`;
  }
}

function copied(folder: string): CopyState | 'missing' | 'failed' {
  const s = readState(folder);
  if (typeof s === 'string') return s;
  const age = Date.now() - s.at;
  return age < FRESH_MS && age > -FRESH_MS ? s : 'failed';
}
/** How often it is read again when another copy took its place meanwhile. */
const READS = 5;
/**
 * The alerts as discovery sees them in the stack: all from one copy that is new and whole. Without
 * one the source could not be read, whatever lies there. While a copy is being made, and right after
 * `admin resume`, there is none for a moment, so it gets `waitMs`.
 */
export async function readCopiedAlerts(
  folder: string,
  check: () => void,
  sleep: (ms: number) => Promise<void>,
  waitMs = 15_000,
): Promise<AlertFolder> {
  let status: 'failed' | 'missing' = 'failed';
  for (let reads = 0, waited = 0; reads < READS;) {
    check();
    const before = copied(folder);
    if (typeof before === 'string') {
      status = before;
      if (waited >= waitMs) break;
      await sleep(1_000);
      waited += 1_000;
      continue;
    }
    status = 'failed';
    const inbox = await readAlertFolder(folder, check);
    reads++;
    const after = copied(folder);
    if (typeof after === 'string' || after.copy !== before.copy) continue;
    const closed = inbox.closed + after.closed;
    return { ...inbox, closed, status: inbox.status === 'ok' && closed ? 'partial' : inbox.status };
  }
  return { status, messages: [], unreadable: 0, closed: 0, newest: null };
}

if (process.argv[1] && /personal[/\\]alerts-copy\.ts$/.test(process.argv[1])) {
  process.umask(0o027);
  const [from, to, stop, ready] = process.argv.slice(2) as [string, string, string, string];
  let ending = false;
  for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => (ending = true));
  const stopped = () => stopSeen(stop);
  let said = '';
  // What an earlier one left may be half done, or never have reached the disk.
  withdraw(to);
  while (!ending) {
    const began = Date.now();
    const now = lookOnce(from, to, stopped);
    // It has looked. What it found is on record beside the copy, and stop does not hold up a start.
    writeFileSync(ready, '');
    if (now !== said) process.stdout.write(`${(said = now)}\n`);
    const held = now === HELD || stopped();
    const rest = Math.min(MOST_REST_MS, Math.max(REST_MS, 10 * (Date.now() - began)));
    const until = Date.now() + rest;
    // After resume at once.
    while (!ending && Date.now() < until && !(held && !stopped()))
      await new Promise((r) => setTimeout(r, 500));
  }
}
