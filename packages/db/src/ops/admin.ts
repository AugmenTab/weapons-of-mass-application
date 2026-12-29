/**
 * Everything the owner does to an instance that runs with deploy/personal/compose.yaml:
 *
 *   docker compose run --rm admin <command>
 *
 * It runs inside the stack, next to the database, and starts no other container, not even the
 * database: `stop` has to work, and to change nothing else, when that is down. `setup` and `init`
 * are what `docker compose up` runs before anything else. A secret or an archive is only ever
 * written to a pipe or a terminal that asked for it, and this service keeps no log.
 */
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdtempSync, readdirSync } from 'node:fs';
import { chmodSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { get } from 'node:http';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { text } from 'node:stream/consumers';
import pg from 'pg';
import { createDb } from '../client';
import { reconcileEvidence } from '../ledger/evidence';
import { runMigrations } from '../migrate';
import {
  BackupError,
  backupRunRecords,
  createBackup,
  defaultKeyFile,
  directPgTools,
  loadKey,
  openArchive,
  recoverBackup,
  restoreInto,
  snapshotWith,
  type RecoveryResult,
} from './backup';
import { ensurePrivateDir, ensureStackRunDir, OpsError, writePrivateFile } from './instance';
import { ensureOwner, replaceOwnerSecret } from './owner';
import {
  appConnection,
  COMPOSE_DB_HOST,
  DB_APP_SECRET,
  DB_OWNER_SECRET,
  inCompose,
  ownerUrl,
  personalPaths,
  readPersonalConfig,
  SCHEDULE_NAMES,
  scheduleFile,
  type ScheduleName,
  scheduleTurn,
  type PersonalPaths,
} from './paths';
import { acquireBackupLock, publishExclusive, QuiesceError, removeQuietly } from './quiesce';
import { journalTags, NOT_READY, schemaReady } from './schema-state';

const out = (s: string) => process.stdout.write(`${s}\n`);
const databaseUrl = (): string => {
  if (!existsSync(DB_OWNER_SECRET))
    throw new OpsError('there is no instance yet: docker compose up -d');
  const password = readFileSync(DB_OWNER_SECRET, 'utf8').trim();
  return `postgres://woma_owner:${encodeURIComponent(password)}@${COMPOSE_DB_HOST}:5432/woma`;
};
async function query<T extends pg.QueryResultRow>(url: string, sql: string): Promise<T[]> {
  const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await c.connect();
  try {
    return (await c.query<T>(sql)).rows;
  } finally {
    await c.end();
  }
}
/** The database, once it answers. It may still be starting. */
async function runningDatabase(): Promise<string> {
  const url = databaseUrl();
  for (let i = 1; ; i++) {
    try {
      await query(url, 'select 1');
      return url;
    } catch {
      if (i === 10)
        throw new OpsError(
          'the database is not running. Start it with: docker compose up -d --wait postgres',
        );
      await new Promise((r) => setTimeout(r, 1_000));
    }
  }
}
/** While it is there, the copy is half restored and nothing may start on it. */
const restoringFile = (p: PersonalPaths) => join(p.runDir, 'restoring');

/** Creates `file` once, also when two starts race. */
function once(file: string, content: string, mode: number): void {
  if (existsSync(file)) return;
  const tmp = `${file}.${randomBytes(6).toString('hex')}`;
  writeFileSync(tmp, content, { mode, flag: 'wx' });
  chmodSync(tmp, mode);
  publishExclusive(tmp, file);
  removeQuietly(tmp);
}
/** Before the database starts: its two passwords, and folders only the owner can open. */
function setup(paths: PersonalPaths): void {
  const { filesDir, runDir, configDir, backupsDir } = paths;
  ensureStackRunDir(runDir);
  for (const d of [filesDir, configDir, backupsDir, resolve(paths.ownerSecretFile, '..')])
    ensurePrivateDir(d);
  ensurePrivateDir(resolve(defaultKeyFile(), '..'));
  // The folder belongs to the group that the database server runs as, and so does this file.
  once(DB_OWNER_SECRET, randomBytes(24).toString('hex'), 0o640);
  once(DB_APP_SECRET, randomBytes(24).toString('hex'), 0o600);
}

/**
 * Setting a project up and filling it from a backup, one at a time, each to its end. The database
 * gives the lock back when this process ends, however it ends. With `wait` false it does not queue.
 */
async function projectLock(url: string, wait = true) {
  const lock = new pg.Client({ connectionString: url });
  let lost = false;
  for (const e of ['error', 'end'] as const) lock.on(e, () => (lost = true));
  await lock.connect();
  const key = "hashtextextended('woma_init', 0)";
  if (wait) await lock.query(`select pg_advisory_lock(${key})`);
  else if (!(await lock.query(`select pg_try_advisory_lock(${key}) ok`)).rows[0].ok) {
    await lock.end();
    throw new OpsError('this project is being started or restored; try again when that is done');
  }
  return Object.assign(lock, { held: () => !lost });
}
/** After the database is up and before anything that uses it. Safe to repeat, and it often is. */
async function init(paths: PersonalPaths, url: string): Promise<void> {
  const lock = await projectLock(url);
  try {
    // Only now: before the lock it could be a restore that is still going on.
    if (existsSync(restoringFile(paths)))
      throw new OpsError(
        'a restore into this project broke off. Nothing was started. Remove this copy and restore again, see operating.md',
      );
    const there = await lock.query("select to_regclass('drizzle.__drizzle_migrations') t");
    const applied = there.rows[0].t
      ? (await lock.query('select count(*)::int n from drizzle.__drizzle_migrations')).rows[0].n
      : 0;
    const known = journalTags().length;
    if (applied > known)
      throw new OpsError(
        `the database is newer than this version (${applied} migrations, ${known} known). Nothing was changed. Go back to the newer version`,
      );
    if (applied < known) {
      rmSync(paths.schemaFile, { force: true });
      const backup = await acquireBackupLock(url);
      try {
        const appPassword = readFileSync(DB_APP_SECRET, 'utf8').trim();
        await runMigrations({ url, appPassword });
      } finally {
        await backup.release();
      }
      out(`migrations applied: ${known - applied}, now ${known}`);
    }
    if (!schemaReady(paths)) writePrivateFile(paths.schemaFile, `${known}\n`);
    await recoverBackup(paths, url).then(sayRecovered, (e: unknown) => {
      if (!(e instanceof QuiesceError)) throw e;
    });
    const owner = await ensureOwner(paths, url, process.env.WMA_TIMEZONE || 'America/Chicago');
    out(owner.created ? 'owner created' : 'ready');
  } finally {
    await lock.end();
  }
}
function sayRecovered(r: RecoveryResult): void {
  if (r.flagLowered) out('an interrupted backup was undone: saving works again');
  if (r.stagingRemoved.length) out('its unencrypted working copy was removed');
  for (const p of r.pending) out(`NOT YET REMOVED: unencrypted working copy: ${p.reason}`);
}

function health(port: string): Promise<{ mode?: string } | null> {
  return new Promise((res) => {
    const headers = { host: `127.0.0.1:${port}` };
    const r = get({ host: 'app', port, path: '/health', headers, timeout: 2_000 }, (m) => {
      text(m).then(
        (t) => res(m.statusCode === 200 ? (JSON.parse(t) as { mode?: string }) : null),
        () => res(null),
      );
    });
    r.on('timeout', () => r.destroy());
    r.on('error', () => res(null));
  });
}
const archives = (p: PersonalPaths) =>
  readdirSync(p.backupsDir)
    .filter((f) => /^woma-backup-[\w-]+\.wbk$/.test(f))
    .sort(
      (a, b) => statSync(join(p.backupsDir, a)).mtimeMs - statSync(join(p.backupsDir, b)).mtimeMs,
    );
/** One archive by its name. Without a name, the newest. */
function archiveOf(p: PersonalPaths, name = 'latest'): string {
  const all = archives(p);
  const found = name === 'latest' ? all.at(-1) : all.find((f) => f === name);
  if (!found)
    throw new OpsError(all.length ? `there is no backup ${name}` : 'there is no backup yet');
  return join(p.backupsDir, found);
}

async function status(paths: PersonalPaths, url: string): Promise<number> {
  const port = process.env.WMA_API_PORT!;
  const h = await health(port);
  const db = await query(url, 'select 1').then(
    () => true,
    () => false,
  );
  const ready = schemaReady(paths);
  const stop = existsSync(paths.stopFile);
  out(
    `app             ${h?.mode === 'record' ? `ready at http://127.0.0.1:${port}` : 'not running'}`,
  );
  out(`database        ${db ? 'ready' : 'not reachable'}`);
  out(
    `version         ${ready ? `${journalTags().at(-1)}` : 'not ready: see docker compose logs init'}`,
  );
  out(`stop            ${stop ? 'ON: nothing is read or sent' : 'off'}`);
  out(`saving          ${existsSync(paths.maintenanceFile) ? 'paused by a backup' : 'on'}`);
  const runs = backupRunRecords(paths);
  if (runs) out(`backup runs     ${runs} running or to be cleaned up: admin recover`);
  if (db && ready) {
    const [g] = await query<{ grants: number; words: number; open: number }>(
      url,
      `select (select count(*)::int from application_grants where revoked_at is null and expires_at > now()) grants,
              (select count(*)::int from application_authorizations w where revoked_at is null and expires_at > now()
                 and not exists (select 1 from application_attempts a where a.authorization_id = w.id)) words,
              (select count(*)::int from application_attempts where state = 'unknown') open`,
    );
    out(`may be sent     ${g!.grants} standing permission, ${g!.words} unused single approvals`);
    out(`unclear         ${g!.open} attempts`);
  }
  const all = archives(paths);
  out(`backups         ${all.length}${all.length ? `, newest ${all.at(-1)}` : ''}`);
  for (const s of SCHEDULE_NAMES)
    out(`${`schedule`.padEnd(16)}${s} ${existsSync(scheduleFile(paths, s)) ? 'ON' : 'off'}`);
  return h && db && ready ? 0 : 1;
}

async function mustBeEmpty(paths: PersonalPaths, url: string): Promise<void> {
  if (existsSync(restoringFile(paths)))
    throw new BackupError(
      'refused',
      'a restore into this project is going on or broke off. If it broke off, remove this copy, see operating.md',
    );
  const tables = await query<{ n: number }>(
    url,
    "select count(*)::int n from pg_tables where schemaname not in ('pg_catalog', 'information_schema')",
  );
  const used =
    tables[0]!.n > 0 || readdirSync(paths.filesDir).length > 0 || existsSync(paths.ownerSecretFile);
  if (used)
    throw new BackupError(
      'refused',
      'this project already holds an instance. Restore into a new project: docker compose -p <new name> …',
    );
}
/** Fills a project that holds nothing yet. Checked again, with the lock, before the first change. */
async function restore(paths: PersonalPaths, url: string): Promise<void> {
  await mustBeEmpty(paths, url);
  const dir = mkdtempSync(join(tmpdir(), 'woma-in-'));
  try {
    const file = join(dir, 'archive.wbk');
    await pipeline(process.stdin, createWriteStream(file, { mode: 0o600 }));
    const opened = await openArchive(file, defaultKeyFile());
    let lock: Awaited<ReturnType<typeof projectLock>> | null = null;
    try {
      // The archive can take as long as it likes to arrive. Until here nothing was changed.
      lock = await projectLock(url);
      await mustBeEmpty(paths, url);
      writePrivateFile(restoringFile(paths), '');
      // Nobody knows yet what was sent after the backup, and nothing starts by itself.
      const hold = () => {
        writePrivateFile(paths.stopFile, 'restored from a backup\n');
        for (const s of SCHEDULE_NAMES) rmSync(scheduleFile(paths, s), { force: true });
      };
      hold();
      const appPassword = readFileSync(DB_APP_SECRET, 'utf8').trim();
      const counts = await restoreInto(opened, paths, {
        url,
        appPassword,
        tools: directPgTools(url),
      });
      if (!lock.held()) throw new OpsError('the connection to the database was lost');
      // Again, for a `resume` that began before the restore did.
      hold();
      rmSync(restoringFile(paths));
      out(`restored ${opened.manifest.components.length} parts, all as they were`);
      out(`  the backup is from ${opened.manifest.created_at}`);
      out(`  owners ${counts.local_installation}, sessions ${counts.sessions}, new owner secret`);
      out('Stop is ON, and every approval and permission was withdrawn. Before `admin resume`,');
      out('record here whatever was sent after that time. Otherwise it could be sent twice.');
    } finally {
      opened.cleanup();
      await lock?.end().catch(() => undefined);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
/**
 * A wrong key can be put right as long as nothing here was locked with it. A backup reads the key at
 * its start and shows its archive at its end, so both are looked at with the lock of the backups.
 */
async function importKey(paths: PersonalPaths, url: string, file: string): Promise<void> {
  const key = Buffer.from((await text(process.stdin)).trim(), 'base64');
  if (key.length !== 32) throw new OpsError('that is not a backup key');
  const lock = await acquireBackupLock(url, { waitMs: 0 });
  try {
    if (
      archives(paths).length > 0 &&
      existsSync(file) &&
      !loadKey(file, { create: false }).key.equals(key)
    )
      throw new OpsError('this project has another key already, and its backups need it');
    if (!lock.held()) throw new OpsError('the connection to the database was lost');
    writePrivateFile(file, `${key.toString('base64')}\n`);
  } finally {
    await lock.release();
  }
}
/**
 * Only in a project that is set up, and never while it is being set up or restored: a restore turns
 * all off, and a schedule turned on beside it would outlive that. Turning off needs nothing.
 */
async function scheduleOn(paths: PersonalPaths, name: ScheduleName) {
  const lock = await projectLock(await runningDatabase(), false);
  try {
    if (existsSync(restoringFile(paths))) throw new OpsError('this copy is only half restored');
    if (!schemaReady(paths)) throw new OpsError(NOT_READY);
    if (!lock.held()) throw new OpsError('the connection to the database was lost');
    // A new name each time, see scheduleTurn. One that is on already keeps what it is doing.
    if (!scheduleTurn(paths, name))
      writePrivateFile(scheduleFile(paths, name), `${randomBytes(16).toString('hex')}\n`);
  } finally {
    await lock.end().catch(() => undefined);
  }
}
/** A secret goes to who asked, never into a file or a log by itself. */
const notOnScreen = () => {
  if (process.stdout.isTTY)
    throw new OpsError(
      'this is not text for a screen. Use `run --rm -T` and send it to a file with >',
    );
};
async function backup(paths: PersonalPaths, url: string, keyFile: string): Promise<void> {
  const r = await createBackup(paths, null, {
    keyFile,
    lockDatabaseUrl: url,
    snapshotDatabase: snapshotWith(url, directPgTools(url)),
  });
  if (r.recovered) sayRecovered(r.recovered);
  out(`backup ${r.archive.split('/').pop()}`);
  out(`  ${r.bytes} bytes, ${r.manifest.components.length} parts, sha256 ${r.sha256}`);
  if (r.keyCreated)
    out('A key was made for it. Keep a copy of both outside this machine, apart from each other.');
  for (const p of r.pendingCleanup) out(`NOT YET REMOVED: unencrypted working copy: ${p.reason}`);
}

const USAGE = `usage: docker compose run --rm admin <command>
Without the database, too: status, stop, resume, schedule NAME off, secret, backups, verify, export, key,
settings, set-settings, work-settings, set-work-settings.
  status                 what runs, what is stopped, what may be sent
  secret                 show the owner secret for signing in
  new-secret             replace it and end every session
  stop | resume          nothing is read or sent until resume
  schedule NAME on|off   NAME is discovery (reads boards), search (has Codex search LinkedIn and
                         Indeed, and assess) or applications (sends what you permitted)
  backup                 make an encrypted backup
  backups                list them
  verify [NAME]          decrypt and check one, the newest without a name
  recover                undo what an interrupted backup left
  check-files            compare stored files with their recorded hashes
Into a private file, with ./save.sh FILE COMMAND:
  export [NAME]          copy a backup out
  key                    copy the backup key out
  settings               copy the discovery settings out, {} for the defaults
With run --rm -T, and <:
  import-key < FILE      use that key, in a new project
  restore < FILE         fill a new project from a backup
  set-settings < FILE    check and replace them
  work-settings          copy out what the search and the assessment go by
  set-work-settings < FILE  check and replace it`;

export async function main(argv: string[]): Promise<number> {
  const [cmd, name] = argv;
  if (cmd === 'from-host') return fromHost();
  if (!inCompose())
    throw new OpsError('this runs in deploy/personal: docker compose run --rm admin');
  const paths = personalPaths(process.env.WMA_HOME!);
  const keyFile = defaultKeyFile();
  const settings = join(paths.configDir, 'discovery.json');
  const workSettings = join(paths.configDir, 'work.json');
  switch (cmd) {
    case 'setup':
      setup(paths);
      return 0;
    case 'init':
      await init(paths, await runningDatabase());
      return 0;
    case 'status':
      return status(paths, databaseUrl());
    case 'secret':
      if (!existsSync(paths.ownerSecretFile)) throw new OpsError('there is none: admin new-secret');
      process.stdout.write(readFileSync(paths.ownerSecretFile));
      return 0;
    case 'new-secret':
      await replaceOwnerSecret(paths, await runningDatabase());
      out('new owner secret made, every session ended. Show it with: admin secret');
      return 0;
    case 'stop':
      writePrivateFile(paths.stopFile, 'stopped by the owner\n');
      out('stop is ON: nothing is read or sent. A request that already left cannot be called back');
      return 0;
    case 'resume':
      if (existsSync(restoringFile(paths))) throw new OpsError('this copy is only half restored');
      rmSync(paths.stopFile, { force: true });
      out('stop is off. Schedules that are running go on');
      return 0;
    case 'schedule': {
      const to = argv[2];
      const which = SCHEDULE_NAMES.find((s) => s === name);
      if (!which || (to !== 'on' && to !== 'off'))
        throw new OpsError(`schedule ${SCHEDULE_NAMES.join('|')} on|off`);
      if (to === 'on') await scheduleOn(paths, which);
      else rmSync(scheduleFile(paths, which), { force: true });
      out(`the schedule for ${name} is ${to}`);
      if (to === 'on' && existsSync(paths.stopFile)) out('stop is ON, so it does nothing yet');
      return 0;
    }
    case 'backup':
      await backup(paths, await runningDatabase(), keyFile);
      return 0;
    case 'backups':
      archives(paths).forEach((f) =>
        out(`${f}  ${statSync(join(paths.backupsDir, f)).size} bytes`),
      );
      return 0;
    case 'verify': {
      const o = await openArchive(archiveOf(paths, name), keyFile);
      o.cleanup();
      out(
        `archive verified: ${o.manifest.components.length} parts, ${o.manifest.schema.latest_tag}`,
      );
      return 0;
    }
    case 'recover': {
      const r = await recoverBackup(paths, await runningDatabase());
      sayRecovered(r);
      if (!r.recovered) out('no interrupted backup found');
      return r.pending.length ? 1 : 0;
    }
    case 'check-files': {
      await runningDatabase();
      const db = createDb(appConnection(paths)!.url);
      try {
        const owner = await db.localOwner();
        if (!owner) throw new OpsError('there is no owner yet');
        const now = () => new Date();
        const at = db.forTenant(owner.tenantId);
        const r = await reconcileEvidence(at, owner.userId, paths.filesDir, { now });
        out(`checked ${r.checked} stored files: ${r.available} available`);
        out(`  missing ${r.missing.length}, damaged ${r.damaged.length}`);
        out(`  files nothing refers to ${r.unreferenced_files.length}. Nothing was deleted`);
        return r.missing.length || r.damaged.length ? 1 : 0;
      } finally {
        await db.close();
      }
    }
    case 'export':
      notOnScreen();
      await pipeline(createReadStream(archiveOf(paths, name)), process.stdout);
      return 0;
    case 'key':
      notOnScreen();
      process.stdout.write(`${loadKey(keyFile, { create: false }).key.toString('base64')}\n`);
      return 0;
    case 'import-key':
      await importKey(paths, await runningDatabase(), keyFile);
      out('key stored');
      return 0;
    case 'restore':
      await restore(paths, await runningDatabase());
      return 0;
    case 'settings':
      if (existsSync(settings)) process.stdout.write(readFileSync(settings));
      else {
        out('{}');
        process.stderr.write('there are none, so the defaults apply. See discovery.md\n');
      }
      return 0;
    case 'work-settings':
      if (!existsSync(workSettings)) throw new OpsError('there are none yet: set-work-settings');
      process.stdout.write(readFileSync(workSettings));
      return 0;
    case 'set-work-settings':
    case 'set-settings': {
      const target = cmd === 'set-settings' ? settings : workSettings;
      const wanted = await text(process.stdin);
      // The reader is the judge: the same check that a run makes.
      const dir = mkdtempSync(join(tmpdir(), 'woma-settings-'));
      writeFileSync(join(dir, basename(target)), wanted, { mode: 0o600 });
      const check = resolve(
        import.meta.dirname,
        '../../../../apps/worker/src/personal/check-settings.ts',
      );
      const r = spawnSync(process.execPath, ['--import', 'tsx', check, dir], {
        encoding: 'utf8',
        cwd: resolve(import.meta.dirname, '../..'),
      });
      rmSync(dir, { recursive: true, force: true });
      if (r.status !== 0) throw new OpsError(`${r.stderr.trim()}. Nothing was changed`);
      writePrivateFile(target, wanted);
      out('settings stored. The next run uses them');
      return 0;
    }
    default:
      out(USAGE);
      return 2;
  }
}

/**
 * One backup of an instance that was started on the host by an earlier version, so that it can be
 * restored into a new project (compose.from-host.yaml). It changes nothing else there.
 */
async function fromHost(): Promise<number> {
  const paths = personalPaths('/old', {});
  const cfg = readPersonalConfig(paths);
  if (!cfg) throw new OpsError('no earlier instance was found in that folder');
  // Over the network of that project, where its database has the same name as it has here.
  const url = new URL(ownerUrl(cfg));
  url.host = `${COMPOSE_DB_HOST}:5432`;
  await backup(paths, url.href, '/old-key/backup.key');
  return 0;
}

if (process.argv[1] && /ops[/\\]admin\.ts$/.test(process.argv[1])) {
  process.umask(0o077);
  try {
    process.exitCode = await main(process.argv.slice(2));
  } catch (e) {
    const known = [OpsError, BackupError, QuiesceError].some((k) => e instanceof k);
    // Otherwise a name and a code only: a message could carry a password or a value.
    const { name: n, code } = e as Error & { code?: string };
    process.stderr.write(
      `${known ? (e as Error).message : `failed (${n}${code ? ` ${code}` : ''})`}\n`,
    );
    process.exitCode = 1;
  }
}
