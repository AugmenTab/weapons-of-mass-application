import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import {
  createBackup,
  loadKey,
  openArchive,
  recoverBackup,
  recoverInterruptedBackups,
  type SnapshotDatabase,
} from '../src/ops/backup';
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

describe('the folders of the instance itself keep their permissions', () => {
  afterEach(() => vi.unstubAllEnvs());
  // `from-host` runs in the stack and backs up an installation that is not part of it.
  describe.each(['', 'compose'])('with WMA_DEPLOYMENT=%s', (deployment) => {
    it.each([0o700, 0o710, 0o750])('%o, when it works and when it fails', async (m) => {
      vi.stubEnv('WMA_DEPLOYMENT', deployment);
      const paths = instance();
      const all = [paths.home, paths.runDir, paths.backupRunsDir, paths.backupsDir, paths.filesDir];
      for (const d of all) {
        mkdirSync(d, { recursive: true });
        chmodSync(d, m);
      }
      const backup = (snapshotDatabase: SnapshotDatabase) =>
        createBackup(paths, cfg, {
          lockDatabaseUrl: DB,
          keyFile: join(fresh('key'), 'backup.key'),
          snapshotDatabase,
        });
      await expect(backup(() => Promise.reject(new Error('no database')))).rejects.toThrow();
      expect(all.map(mode)).toEqual(all.map(() => m));
      expect(mode((await backup(fakeDump())).archive)).toBe(0o600);
      expect(all.map(mode)).toEqual(all.map(() => m));
    });
  });
  it('and one that is not there yet is made for the owner only', async () => {
    vi.stubEnv('WMA_DEPLOYMENT', 'compose');
    const paths = instance();
    rmSync(paths.runDir, { recursive: true });
    await createBackup(paths, cfg, {
      lockDatabaseUrl: DB,
      keyFile: join(fresh('key'), 'backup.key'),
      snapshotDatabase: fakeDump(),
    });
    expect([paths.runDir, paths.backupRunsDir, paths.backupsDir].map(mode)).toEqual([
      0o700, 0o700, 0o700,
    ]);
  });
});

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

describe('an interrupted backup (review P2)', () => {
  const PKG = join(import.meta.dirname, '..');

  /** Runs a real backup in another process and kills it once the plain-text dump is written. */
  async function killedMidSnapshot(home: string, out: string, keyFile: string): Promise<void> {
    const script = join(fresh('child'), 'run.mts');
    mkdirSync(join(script, '..'));
    writeFileSync(
      script,
      `import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createBackup } from ${JSON.stringify(join(PKG, 'src/ops/backup.ts'))};
import { personalPaths } from ${JSON.stringify(join(PKG, 'src/ops/paths.ts'))};
await createBackup(personalPaths(process.env.W_HOME!), {} as never, {
  lockDatabaseUrl: process.env.W_DB,
  keyFile: process.env.W_KEY!,
  outDir: process.env.W_OUT,
  snapshotDatabase: async (dir) => {
    writeFileSync(join(dir, 'db.dump'), 'SYNTHETIC PLAINTEXT DUMP');
    process.stdout.write('dumped');
    await new Promise(() => {});
    return { migrations: 1 };
  },
});
`,
    );
    // One process (no tsx launcher in between), so the kill really ends the backup.
    const child = spawn(process.execPath, ['--import', 'tsx', script], {
      cwd: PKG,
      env: { ...process.env, W_HOME: home, W_DB: DB, W_KEY: keyFile, W_OUT: out },
    });
    await new Promise<void>((res, rej) => {
      let err = '';
      child.stdout.on('data', (d: Buffer) => d.toString().includes('dumped') && res());
      child.stderr.on('data', (d: Buffer) => (err += d.toString()));
      child.on('exit', (code) => rej(new Error(`backup process exited early (${code}): ${err}`)));
    });
    child.kill('SIGKILL');
    await new Promise((r) => child.once('exit', r));
  }

  function setting() {
    const paths = instance();
    const out = sharedDir('out'); // a custom destination shared with another instance
    const keyFile = join(fresh('keys'), 'backup.key');
    // Another instance's backup in progress in the same folder, and its paused writes.
    const other = instance();
    const otherStaging = join(out, `.staging-${'b'.repeat(32)}`);
    mkdirSync(join(otherStaging, 'content'), { recursive: true });
    writeFileSync(join(otherStaging, 'content', 'db.dump'), 'OTHER INSTANCE DUMP');
    raiseMaintenance(other.maintenanceFile, 'c'.repeat(32));
    // Something unrelated that merely looks similar.
    mkdirSync(join(out, '.staging-notes'));
    return { paths, out, keyFile, other, otherStaging };
  }

  const ownStaging = (out: string) =>
    readdirSync(out).filter(
      (e) => /^\.staging-[0-9a-f]{32}$/.test(e) && e !== `.staging-${'b'.repeat(32)}`,
    );

  function expectOthersIntact(s: ReturnType<typeof setting>) {
    expect(readFileSync(join(s.otherStaging, 'content', 'db.dump'), 'utf8')).toBe(
      'OTHER INSTANCE DUMP',
    );
    expect(existsSync(s.other.maintenanceFile)).toBe(true);
    expect(existsSync(join(s.out, '.staging-notes'))).toBe(true);
    expect(mode(s.out)).toBe(0o750);
  }

  const records = (paths: ReturnType<typeof instance>) =>
    existsSync(paths.backupRunsDir) ? readdirSync(paths.backupRunsDir) : [];
  const writesAdmitted = (paths: ReturnType<typeof instance>) => {
    const gate = new WriteGate(paths.maintenanceFile, null);
    const ok = gate.enter();
    if (ok) gate.leave();
    return ok;
  };

  it('leaves writes paused and plain text behind; recovery undoes exactly that run', async () => {
    const s = setting();
    await killedMidSnapshot(s.paths.home, s.out, s.keyFile);
    // What the reviewer found: the lock is free, but writes stay paused and the dump remains.
    expect(writesAdmitted(s.paths)).toBe(false);
    const [abandoned] = ownStaging(s.out);
    expect(readFileSync(join(s.out, abandoned!, 'content', 'db.dump'), 'utf8')).toBe(
      'SYNTHETIC PLAINTEXT DUMP',
    );
    expect(records(s.paths)).toHaveLength(1);

    const r = await recoverBackup(s.paths, DB);
    expect(r).toEqual({
      recovered: true,
      stagingRemoved: [join(s.out, abandoned!)],
      flagLowered: true,
      pending: [],
    });
    expect(writesAdmitted(s.paths)).toBe(true);
    expect(ownStaging(s.out)).toEqual([]);
    expect(records(s.paths)).toEqual([]);
    expectOthersIntact(s);
    // Nothing left to recover the second time.
    expect((await recoverBackup(s.paths, DB)).recovered).toBe(false);
  });

  it('the next backup recovers first on its own, then succeeds', async () => {
    const s = setting();
    await killedMidSnapshot(s.paths.home, s.out, s.keyFile);
    expect(ownStaging(s.out)).toHaveLength(1);
    const b = await createBackup(s.paths, cfg, {
      lockDatabaseUrl: DB,
      keyFile: s.keyFile,
      outDir: s.out,
      snapshotDatabase: fakeDump(),
    });
    expect(b.pendingCleanup).toEqual([]);
    expect(b.recovered?.stagingRemoved).toHaveLength(1);
    expect(ownStaging(s.out)).toEqual([]);
    expect(existsSync(s.paths.maintenanceFile)).toBe(false);
    expect(records(s.paths)).toEqual([]);
    (await openArchive(b.archive, s.keyFile)).cleanup();
    expectOthersIntact(s);
  });

  it('an offline destination: writes resume, the cleanup stays pending, and finishes when it returns', async () => {
    const s = setting();
    await killedMidSnapshot(s.paths.home, s.out, s.keyFile);
    const [abandoned] = ownStaging(s.out);
    const away = `${s.out}.disconnected`;

    // The drive is gone: nothing at the path.
    renameSync(s.out, away);
    const gone = await recoverBackup(s.paths, DB);
    expect(gone.flagLowered).toBe(true);
    expect(gone.stagingRemoved).toEqual([]);
    expect(gone.pending).toEqual([
      {
        staging: join(s.out, abandoned!),
        reason: expect.stringMatching(/not available \(ENOENT\)/),
      },
    ]);
    expect(writesAdmitted(s.paths)).toBe(true);
    expect(records(s.paths)).toHaveLength(1); // kept for the retry

    // An empty mount point where the drive used to be is not the same folder either.
    mkdirSync(s.out);
    const mountPoint = await recoverBackup(s.paths, DB);
    expect(mountPoint.pending[0]?.reason).toMatch(/is not the folder the backup wrote to/);
    expect(records(s.paths)).toHaveLength(1);
    rmSync(s.out, { recursive: true });

    // The drive returns: the original staging folder is removed, and only that.
    renameSync(away, s.out);
    expect(ownStaging(s.out)).toEqual([abandoned]);
    const back = await recoverBackup(s.paths, DB);
    expect(back).toEqual({
      recovered: true,
      stagingRemoved: [join(s.out, abandoned!)],
      flagLowered: false,
      pending: [],
    });
    expect(ownStaging(s.out)).toEqual([]);
    expect(records(s.paths)).toEqual([]);
    expect(writesAdmitted(s.paths)).toBe(true);
    expectOthersIntact(s);
  });

  it('a read-only old destination: a new backup elsewhere succeeds, keeps the old cleanup pending', async () => {
    const s = setting();
    await killedMidSnapshot(s.paths.home, s.out, s.keyFile);
    const [abandoned] = ownStaging(s.out);
    chmodSync(s.out, 0o550);
    try {
      // A new backup to the instance's own folder.
      const b = await createBackup(s.paths, cfg, {
        lockDatabaseUrl: DB,
        keyFile: s.keyFile,
        snapshotDatabase: fakeDump(),
      });
      (await openArchive(b.archive, s.keyFile)).cleanup();
      expect(b.pendingCleanup).toEqual([
        {
          staging: join(s.out, abandoned!),
          reason: expect.stringMatching(/could not be removed \(EACCES\)/),
        },
      ]);
      expect(writesAdmitted(s.paths)).toBe(true);
      // The old run's record is kept; the new run removed only its own.
      expect(records(s.paths)).toEqual([`${abandoned!.slice('.staging-'.length)}.json`]);
    } finally {
      chmodSync(s.out, 0o750);
    }
    const r = await recoverBackup(s.paths, DB);
    expect(r.stagingRemoved).toEqual([join(s.out, abandoned!)]);
    expect(r.pending).toEqual([]);
    expect(ownStaging(s.out)).toEqual([]);
    expect(records(s.paths)).toEqual([]);
    expectOthersIntact(s);
  });

  it('a run whose own cleanup fails still releases the lock and resumes writes, and keeps its record', async () => {
    const s = setting();
    const run = createBackup(s.paths, cfg, {
      lockDatabaseUrl: DB,
      keyFile: s.keyFile,
      outDir: s.out,
      // The destination turns read-only during the snapshot: publishing and cleanup both fail.
      snapshotDatabase: fakeDump(() => chmodSync(s.out, 0o550)),
    });
    try {
      await expect(run).rejects.toThrow(/EACCES/);
      const lock = await acquireBackupLock(DB, { waitMs: 0 }); // released, not leaked
      await lock.release();
      expect(writesAdmitted(s.paths)).toBe(true);
      expect(ownStaging(s.out)).toHaveLength(1);
      expect(records(s.paths)).toHaveLength(1);
    } finally {
      chmodSync(s.out, 0o750);
    }
    const r = await recoverBackup(s.paths, DB);
    expect(r.stagingRemoved).toHaveLength(1);
    expect(ownStaging(s.out)).toEqual([]);
    expect(records(s.paths)).toEqual([]);
    expectOthersIntact(s);
  });

  it('a run record that names anything but its own staging folder removes nothing', () => {
    const paths = instance();
    const victim = fresh('victim');
    mkdirSync(victim);
    writeFileSync(join(victim, 'keep.txt'), 'keep');
    mkdirSync(paths.backupRunsDir);
    writeFileSync(
      join(paths.backupRunsDir, `${'d'.repeat(32)}.json`),
      JSON.stringify({
        token: 'd'.repeat(32),
        staging: victim,
        parent: { dev: '0', ino: '0' },
        started_at: '',
        pid: 1,
      }),
    );
    raiseMaintenance(paths.maintenanceFile, 'e'.repeat(32)); // not this run's flag
    expect(recoverInterruptedBackups(paths)).toEqual({
      recovered: true,
      stagingRemoved: [],
      flagLowered: false,
      pending: [],
    });
    expect(readFileSync(join(victim, 'keep.txt'), 'utf8')).toBe('keep');
    expect(existsSync(paths.maintenanceFile)).toBe(true);
  });
});
