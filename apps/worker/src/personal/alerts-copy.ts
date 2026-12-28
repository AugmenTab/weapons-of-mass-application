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
 * it was made and whether that went well, so that an old one is never taken for the mailbox.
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

function copyOne(from: string, to: string, go: () => void): void {
  go();
  // Read each time: neither its size nor its date says that it is still the same, or still open.
  const mail = read(from);
  if (mail === undefined) return rmSync(to, { force: true });
  const there = look(to);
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
 * is read and again before its copy appears.
 */
export function copyAlerts(from: string, to: string, go: () => void = () => undefined): number {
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
      rmSync(b, { recursive: true, force: true });
      continue;
    }
    mkdirSync(b, { recursive: true, mode: 0o750 });
    const wanted = new Set(names);
    for (const e of readdirSync(b, { withFileTypes: true }))
      if (!e.isDirectory() && !wanted.has(e.name) && e.name !== STATE)
        rmSync(join(b, e.name), { force: true });
    for (const n of names) copyOne(join(a, n), join(b, n), go);
  }
  return closed;
}

interface CopyState {
  at: number;
  ok: boolean;
  closed: number;
}
function writeState(to: string, s: CopyState): void {
  const part = join(to, `${STATE}-part`);
  writeFileSync(part, JSON.stringify(s), { mode: 0o640 });
  renameSync(part, join(to, STATE));
}
/** One look, put on record. Returns what to say about it. */
export function lookOnce(from: string, to: string, stopped: () => boolean): string {
  const at = Date.now();
  try {
    const closed = copyAlerts(from, to, () => {
      if (stopped()) throw new Held();
    });
    writeState(to, { at, ok: true, closed });
    return 'the folder with the job alerts is read';
  } catch (e) {
    if (e instanceof Held) return 'stop is on, so no mail is read';
    // What may not be read any more is not kept either.
    for (const n of readdirSync(to)) rmSync(join(to, n), { recursive: true, force: true });
    writeState(to, { at, ok: false, closed: 0 });
    // A code only: a message could carry a file name.
    return `the folder with the job alerts cannot be read (${codeOf(e) ?? 'failed'}). See operating.md`;
  }
}

type Copied = { ok: true; closed: number } | { ok: false; status: 'failed' | 'missing' };
function copied(folder: string): Copied {
  let s: CopyState;
  try {
    s = JSON.parse(readFileSync(join(folder, STATE), 'utf8')) as CopyState;
  } catch (e) {
    return { ok: false, status: codeOf(e) === 'ENOENT' ? 'missing' : 'failed' };
  }
  const age = Date.now() - s.at;
  if (s.ok !== true || !(age < FRESH_MS && age > -FRESH_MS)) return { ok: false, status: 'failed' };
  return { ok: true, closed: s.closed };
}
/**
 * The alerts as discovery sees them in the stack. Without a copy that is new and went well, the
 * source could not be read, whatever still lies there. Right after `admin resume` the copy is old
 * for a moment, so it gets `waitMs` to be made again.
 */
export async function readCopiedAlerts(
  folder: string,
  check: () => void,
  sleep: (ms: number) => Promise<void>,
  waitMs = 15_000,
): Promise<AlertFolder> {
  const none = (status: 'failed' | 'missing'): AlertFolder => ({
    status,
    messages: [],
    unreadable: 0,
    closed: 0,
    newest: null,
  });
  let before = copied(folder);
  for (let waited = 0; !before.ok && waited < waitMs; waited += 1_000) {
    check();
    await sleep(1_000);
    before = copied(folder);
  }
  if (!before.ok) return none(before.status);
  const inbox = await readAlertFolder(folder, check);
  // It may have gone wrong while it was read.
  const after = copied(folder);
  if (!after.ok) return none(after.status);
  const closed = inbox.closed + after.closed;
  return { ...inbox, closed, status: inbox.status === 'ok' && closed ? 'partial' : inbox.status };
}

if (process.argv[1] && /personal[/\\]alerts-copy\.ts$/.test(process.argv[1])) {
  process.umask(0o027);
  const [from, to, stop, ready] = process.argv.slice(2) as [string, string, string, string];
  let ending = false;
  for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => (ending = true));
  const stopped = () => stopSeen(stop);
  let said = '';
  while (!ending) {
    const began = Date.now();
    const now = lookOnce(from, to, stopped);
    // It has looked. What it found is on record beside the copy, and stop does not hold up a start.
    writeFileSync(ready, '');
    if (now !== said) process.stdout.write(`${(said = now)}\n`);
    const held = stopped();
    const rest = Math.min(MOST_REST_MS, Math.max(REST_MS, 10 * (Date.now() - began)));
    const until = Date.now() + rest;
    // After resume at once.
    while (!ending && Date.now() < until && !(held && !stopped()))
      await new Promise((r) => setTimeout(r, 500));
  }
}
