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
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { MAX_MESSAGE_BYTES } from '../discovery/alerts';

/**
 * Mail is stored so that only its owner can read it, and discovery runs as somebody else. This runs
 * as the owner of the mail, without a network, and keeps a copy that the group of discovery can read
 * and nobody else. The mail folder is only read. See deploy/personal/compose.alerts.yaml.
 */
const PLACES = ['', 'new', 'cur'];
const same = (a: { size: number; mtimeMs: number }, b: { size: number; mtimeMs: number }) =>
  a.size === b.size && Math.abs(a.mtimeMs - b.mtimeMs) < 2;
const look = (p: string) => {
  try {
    return lstatSync(p);
  } catch {
    return null;
  }
};

function copyOne(from: string, to: string): void {
  const there = look(to);
  let bytes: Buffer = Buffer.alloc(0);
  let time = new Date(0);
  let mode = 0o000;
  try {
    const before = lstatSync(from);
    if (!before.isFile()) throw new Error('refused');
    if (there && there.mode & 0o040 && same(before, there)) return;
    const fd = openSync(from, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const info = fstatSync(fd);
      if (!info.isFile() || info.size > MAX_MESSAGE_BYTES) throw new Error('refused');
      bytes = readFileSync(fd);
      time = info.mtime;
      mode = 0o640;
    } finally {
      closeSync(fd);
    }
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return; // moved on since
    // One that cannot be read stays one that cannot be read, so that discovery counts it.
    if (there && !(there.mode & 0o040)) return;
  }
  const part = join(to, '..', `.part-${process.pid}`);
  rmSync(part, { force: true });
  writeFileSync(part, bytes, { mode: 0o600, flag: 'wx' });
  utimesSync(part, time, time);
  chmodSync(part, mode);
  renameSync(part, to);
}

/** Makes `to` hold what `from` holds. Throws when the folder itself cannot be read. */
export function copyAlerts(from: string, to: string): void {
  for (const place of PLACES) {
    const [a, b] = [join(from, place), join(to, place)];
    if (place && !look(a)?.isDirectory()) {
      rmSync(b, { recursive: true, force: true });
      continue;
    }
    const names = readdirSync(a, { withFileTypes: true })
      .filter((e) => !e.name.startsWith('.') && !e.isDirectory())
      .map((e) => e.name);
    mkdirSync(b, { recursive: true, mode: 0o750 });
    for (const n of names) copyOne(join(a, n), join(b, n));
    const wanted = new Set(names);
    for (const e of readdirSync(b, { withFileTypes: true }))
      if (!e.isDirectory() && !wanted.has(e.name)) rmSync(join(b, e.name), { force: true });
  }
}

if (process.argv[1] && /personal[/\\]alerts-copy\.ts$/.test(process.argv[1])) {
  process.umask(0o027);
  const [from, to, ready] = process.argv.slice(2) as [string, string, string];
  let ending = false;
  let wake = () => {};
  for (const s of ['SIGTERM', 'SIGINT'] as const)
    process.on(s, () => {
      ending = true;
      wake();
    });
  let said = '';
  while (!ending) {
    let now = 'the folder with the job alerts is read';
    try {
      copyAlerts(from, to);
      writeFileSync(ready, '');
    } catch (e) {
      // A code only: a message could carry a file name.
      now = `the folder with the job alerts cannot be read (${(e as NodeJS.ErrnoException).code ?? 'failed'}). See operating.md`;
      rmSync(ready, { force: true });
    }
    if (now !== said) process.stdout.write(`${(said = now)}\n`);
    await new Promise<void>((r) => {
      const t = setTimeout(r, 10_000);
      wake = () => (clearTimeout(t), r());
    });
  }
}
