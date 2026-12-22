import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createBackup, loadKey, openArchive, type SnapshotDatabase } from '../src/ops/backup';
import { ensureWritableDir, writePrivateFile } from '../src/ops/instance';
import { personalPaths, type PersonalConfig } from '../src/ops/paths';
import {
  acquireBackupLock,
  BACKUP_LOCK_KEY,
  lowerMaintenance,
  publishExclusive,
  raiseMaintenance,
  WriteGate,
} from '../src/ops/quiesce';

// Backup coordination without the instance's containers: the database part of the snapshot is a
// stand-in that writes a synthetic dump; everything else (lock, flag, drain, staging, publish) is
// the real path.

const root = mkdtempSync(join(tmpdir(), 'woma-ops-backup-'));
afterAll(() => {
  chmodSync(root, 0o700);
  for (const d of readdirSync(root)) chmodSync(join(root, d), 0o700);
  rmSync(root, { recursive: true, force: true });
});
let n = 0;
const fresh = (name: string) => join(root, `${name}-${++n}`);
const mode = (p: string) => statSync(p).mode & 0o777;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cfg = {} as PersonalConfig; // only pg_dump and the default lock URL read it; both replaced
// The backup lock is a session lock in a database: the test database stands in for the instance's.
const DB = process.env.TEST_DATABASE_URL ?? 'postgres://wma:wma@localhost:5432/wma_test';

function instance() {
  const paths = personalPaths(fresh('home'));
  mkdirSync(paths.runDir, { recursive: true, mode: 0o700 });
  mkdirSync(paths.filesDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(paths.filesDir, 'evidence.txt'), 'Synthetic evidence.\n');
  return paths;
}

/** A shared folder as another user would set it up: group-readable, not ours to tighten. */
function sharedDir(name: string): string {
  const d = fresh(name);
  mkdirSync(d);
  chmodSync(d, 0o750);
  return d;
}

const fakeDump =
  (during?: (dir: string) => Promise<void> | void): SnapshotDatabase =>
  async (dir) => {
    await during?.(dir);
    writeFileSync(join(dir, 'db.dump'), 'synthetic dump\n');
    return { migrations: 1 };
  };

const leftovers = (dir: string) => readdirSync(dir).filter((e) => !e.endsWith('.wbk'));

describe('backup destinations keep their own permissions (review P1-1)', () => {
  it('success: an existing 0750 output folder and key folder stay 0750; files are 0600', async () => {
    const paths = instance();
    const out = sharedDir('out');
    const keyDir = sharedDir('keys');
    const keyFile = join(keyDir, 'backup.key');
    const b = await createBackup(paths, cfg, {
      lockDatabaseUrl: DB,
      keyFile,
      outDir: out,
      snapshotDatabase: fakeDump(),
    });
    expect(mode(out)).toBe(0o750);
    expect(mode(keyDir)).toBe(0o750);
    expect(mode(b.archive)).toBe(0o600);
    expect(mode(keyFile)).toBe(0o600);
    expect(b.keyCreated).toBe(true);
    // Nothing in plain text was ever left in the shared folder.
    expect(leftovers(out)).toEqual([]);
    const opened = await openArchive(b.archive, keyFile);
    expect(opened.manifest.components.map((c) => c.path).sort()).toEqual([
      'db.dump',
      'files/evidence.txt',
    ]);
    opened.cleanup();
  });

  it('failure: a snapshot that fails changes neither folder and leaves nothing behind', async () => {
    const paths = instance();
    const out = sharedDir('out');
    const keyDir = sharedDir('keys');
    const keyFile = join(keyDir, 'backup.key');
    await expect(
      createBackup(paths, cfg, {
        lockDatabaseUrl: DB,
        keyFile,
        outDir: out,
        snapshotDatabase: async () => {
          throw new Error('synthetic dump failure');
        },
      }),
    ).rejects.toThrow('synthetic dump failure');
    expect(mode(out)).toBe(0o750);
    expect(mode(keyDir)).toBe(0o750);
    expect(readdirSync(out)).toEqual([]);
    expect(existsSync(paths.maintenanceFile)).toBe(false);
  });

  it('a missing destination is created owner-only; an unusable one is refused unchanged', async () => {
    const created = join(fresh('new'), 'nested');
    ensureWritableDir(created);
    expect(mode(created)).toBe(0o700);

    const notDir = fresh('file');
    writeFileSync(notDir, 'x');
    expect(() => ensureWritableDir(notDir)).toThrow(/not a directory; nothing was changed/);

    const readOnly = fresh('ro');
    mkdirSync(readOnly);
    chmodSync(readOnly, 0o555);
    const paths = instance();
    await expect(
      createBackup(paths, cfg, {
        lockDatabaseUrl: DB,
        keyFile: join(sharedDir('keys'), 'backup.key'),
        outDir: readOnly,
        snapshotDatabase: fakeDump(),
      }),
    ).rejects.toThrow(/not writable by you; nothing was changed/);
    expect(mode(readOnly)).toBe(0o555);
    expect(readdirSync(readOnly)).toEqual([]);
  });

  it('writePrivateFile never changes the mode of an existing parent folder', () => {
    const d = sharedDir('cfg');
    writePrivateFile(join(d, 'secret'), 'synthetic\n');
    expect(mode(d)).toBe(0o750);
    expect(mode(join(d, 'secret'))).toBe(0o600);
  });
});

describe('overlapping backups (review P1-2)', () => {
  it('two at once, same clock, no key yet: one at a time, one key, two archives that verify', async () => {
    const paths = instance();
    const out = fresh('out');
    const keyFile = join(fresh('keys'), 'backup.key');
    const now = new Date('2026-12-21T12:00:00.000Z');
    const spans: Array<[number, number]> = [];
    const flagHeld: boolean[] = [];
    const snapshot = fakeDump(async () => {
      const start = Date.now();
      flagHeld.push(existsSync(paths.maintenanceFile));
      await sleep(150);
      flagHeld.push(existsSync(paths.maintenanceFile));
      spans.push([start, Date.now()]);
    });
    const [a, b] = await Promise.all([
      createBackup(paths, cfg, {
        lockDatabaseUrl: DB,
        keyFile,
        outDir: out,
        now,
        snapshotDatabase: snapshot,
      }),
      createBackup(paths, cfg, {
        lockDatabaseUrl: DB,
        keyFile,
        outDir: out,
        now,
        snapshotDatabase: snapshot,
      }),
    ]);
    // Serialized: the second snapshot starts after the first ended, and the flag was up
    // throughout both (the first run to finish did not lower it under the other).
    spans.sort((x, y) => x[0] - y[0]);
    expect(spans[1]![0]).toBeGreaterThanOrEqual(spans[0]![1]);
    expect(flagHeld).toEqual([true, true, true, true]);
    expect([a.keyCreated, b.keyCreated].sort()).toEqual([false, true]);
    expect([a.archive, b.archive].map((p) => p.slice(out.length + 1)).sort()).toEqual([
      'woma-backup-20261221T120000Z-2.wbk',
      'woma-backup-20261221T120000Z.wbk',
    ]);
    for (const archive of [a.archive, b.archive]) {
      const opened = await openArchive(archive, keyFile); // the persisted key
      opened.cleanup();
    }
    expect(existsSync(paths.maintenanceFile)).toBe(false);
    expect(leftovers(out)).toEqual([]);
  });

  it('a later run with the same clock never overwrites an existing archive', async () => {
    const paths = instance();
    const out = fresh('out');
    const keyFile = join(fresh('keys'), 'backup.key');
    const now = new Date('2026-12-21T12:00:00.000Z');
    const first = await createBackup(paths, cfg, {
      lockDatabaseUrl: DB,
      keyFile,
      outDir: out,
      now,
      snapshotDatabase: fakeDump(),
    });
    const before = readFileSync(first.archive);
    const second = await createBackup(paths, cfg, {
      lockDatabaseUrl: DB,
      keyFile,
      outDir: out,
      now,
      snapshotDatabase: fakeDump(),
    });
    expect(second.archive).not.toBe(first.archive);
    expect(readFileSync(first.archive).equals(before)).toBe(true);
  });

  it('waits for changes in progress before the snapshot, and gives up cleanly if they never end', async () => {
    const paths = instance();
    const out = fresh('out');
    const keyFile = join(fresh('keys'), 'backup.key');
    const busy = (inflight: number) =>
      writeFileSync(paths.inflightFile, JSON.stringify({ pid: process.pid, inflight }));
    busy(1);
    let started = false;
    const run = createBackup(paths, cfg, {
      lockDatabaseUrl: DB,
      keyFile,
      outDir: out,
      snapshotDatabase: fakeDump(() => {
        started = true;
      }),
    });
    await sleep(250);
    expect(started).toBe(false);
    expect(existsSync(paths.maintenanceFile)).toBe(true);
    busy(0);
    await run;
    expect(started).toBe(true);

    busy(2);
    await expect(
      createBackup(paths, cfg, {
        lockDatabaseUrl: DB,
        keyFile,
        outDir: out,
        drainTimeoutMs: 200,
        snapshotDatabase: fakeDump(),
      }),
    ).rejects.toThrow(/2 changes are still being saved .* nothing was written/);
    expect(existsSync(paths.maintenanceFile)).toBe(false);
    expect(readdirSync(out).filter((e) => e.startsWith('.'))).toEqual([]);
  });

  it('a count left by a process that is gone does not block a backup', async () => {
    const paths = instance();
    const gone = spawnSync(process.execPath, [
      '-e',
      'process.stdout.write(String(process.pid))',
    ]).stdout.toString();
    writeFileSync(paths.inflightFile, JSON.stringify({ pid: Number(gone), inflight: 3 }));
    const b = await createBackup(paths, cfg, {
      lockDatabaseUrl: DB,
      keyFile: join(fresh('keys'), 'backup.key'),
      outDir: fresh('out'),
      snapshotDatabase: fakeDump(),
    });
    expect(existsSync(b.archive)).toBe(true);
  });

  it('two contenders: the second gets the lock only after the first releases it', async () => {
    const a = await acquireBackupLock(DB);
    let bHeld = false;
    const b = acquireBackupLock(DB, { pollMs: 20 }).then((l) => ((bHeld = true), l));
    await sleep(300);
    expect(bHeld).toBe(false);
    await expect(acquireBackupLock(DB, { waitMs: 100 })).rejects.toThrow(
      /another backup of this instance is running/,
    );
    await a.release();
    const lockB = await b;
    expect(bHeld).toBe(true);
    await lockB.release();
  });

  it('an abandoned lock (its process killed) is released by the database; contenders still queue', async () => {
    // A holder that dies without releasing: the reviewer's abandoned-lock case.
    const holder = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import pg from 'pg';
         const c = new pg.Client({ connectionString: process.env.DB });
         await c.connect();
         await c.query('select pg_advisory_lock($1::bigint)', [process.env.KEY]);
         process.stdout.write('locked');
         setInterval(() => {}, 1000);`,
      ],
      { cwd: join(import.meta.dirname, '..'), env: { ...process.env, DB, KEY: BACKUP_LOCK_KEY } },
    );
    await new Promise<void>((res, rej) => {
      holder.stdout.on('data', (d: Buffer) => d.toString().includes('locked') && res());
      let err = '';
      holder.stderr.on('data', (d: Buffer) => (err += d.toString()));
      holder.on('exit', (code) => rej(new Error(`holder exited early (${code}): ${err}`)));
    });
    await expect(acquireBackupLock(DB, { waitMs: 200 })).rejects.toThrow(/another backup/);
    holder.kill('SIGKILL');

    // Two backups race for the freed lock: at most one is ever between lock and release, and
    // the snapshot of one never overlaps the other's.
    const paths = instance();
    const out = fresh('out');
    const keyFile = join(fresh('keys'), 'backup.key');
    let inside = 0;
    let most = 0;
    const spans: Array<[number, number]> = [];
    const snapshot = fakeDump(async () => {
      inside++;
      most = Math.max(most, inside);
      const start = Date.now();
      await sleep(150);
      spans.push([start, Date.now()]);
      inside--;
    });
    const run = () =>
      createBackup(paths, cfg, {
        lockDatabaseUrl: DB,
        keyFile,
        outDir: out,
        lockWaitMs: 10_000,
        snapshotDatabase: snapshot,
      });
    const [x, y] = await Promise.all([run(), run()]);
    expect(most).toBe(1);
    spans.sort((p, q) => p[0] - q[0]);
    expect(spans[1]![0]).toBeGreaterThanOrEqual(spans[0]![1]);
    for (const archive of [x.archive, y.archive]) (await openArchive(archive, keyFile)).cleanup();
    expect(existsSync(paths.maintenanceFile)).toBe(false);
  });

  it('a run lowers only its own flag', () => {
    const flag = join(fresh('run'), 'maintenance');
    mkdirSync(join(flag, '..'), { recursive: true });
    raiseMaintenance(flag, 'mine');
    lowerMaintenance(flag, 'theirs');
    expect(existsSync(flag)).toBe(true);
    lowerMaintenance(flag, 'mine');
    expect(existsSync(flag)).toBe(false);
  });

  it('the write gate refuses while the flag is up and publishes its count', () => {
    const dir = fresh('run');
    mkdirSync(dir);
    const flag = join(dir, 'maintenance');
    const count = join(dir, 'inflight');
    const gate = new WriteGate(flag, count);
    const read = () => JSON.parse(readFileSync(count, 'utf8')).inflight as number;
    expect(gate.enter()).toBe(true);
    expect(read()).toBe(1);
    writeFileSync(flag, '');
    expect(gate.enter()).toBe(false);
    expect(read()).toBe(1);
    gate.leave();
    expect(read()).toBe(0);
  });

  it('a key is created once: a second creator gets the existing key, never a new one', () => {
    const keyFile = join(fresh('keys'), 'backup.key');
    const first = loadKey(keyFile, { create: true });
    const second = loadKey(keyFile, { create: true });
    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(second.key.equals(first.key)).toBe(true);
    expect(readdirSync(join(keyFile, '..'))).toEqual(['backup.key']);
    const other = join(fresh('pub'), 'x');
    mkdirSync(join(other, '..'));
    writeFileSync(other, 'existing');
    expect(publishExclusive(keyFile, other)).toBe(false);
    expect(readFileSync(other, 'utf8')).toBe('existing');
  });
});
