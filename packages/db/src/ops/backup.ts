import { createHash, randomBytes } from 'node:crypto';
import {
  closeSync,
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
  cpSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import pg from 'pg';
import { runMigrations } from '../migrate';
import { ArchiveCipherError, decryptArchive, encryptArchive } from '../vault/archive';
import { execSync } from './exec';
import {
  COMPOSE_FILE,
  ensureLayout,
  ensureWritableDir,
  initConfig,
  OpsError,
  startPostgres,
  stopPostgres,
  writePrivateFile,
} from './instance';
import {
  displayPath,
  ownerUrl,
  personalPaths,
  resolveAbsolute,
  type PersonalConfig,
  type PersonalPaths,
} from './paths';
import {
  acquireBackupLock,
  drainWriters,
  lowerMaintenance,
  publishExclusive,
  raiseMaintenance,
  removeQuietly,
} from './quiesce';
import { journalTags } from './schema-state';
import { endAllSessions, hashOwnerSecret, newOwnerSecret, rotateOwnerSecret } from './provision';

export const BACKUP_FORMAT = 'woma-backup';
export const BACKUP_VERSION = 1;

export class BackupError extends Error {
  constructor(
    readonly kind: 'wrong_key' | 'damaged' | 'format' | 'integrity' | 'refused',
    message: string,
  ) {
    super(message);
    this.name = 'BackupError';
  }
}

/** Default key location: outside the data directory, so data and key are not in one place. */
export function defaultKeyFile(env: NodeJS.ProcessEnv = process.env): string {
  if (env.WMA_BACKUP_KEY_FILE) return resolveAbsolute(env.WMA_BACKUP_KEY_FILE);
  const base = env.XDG_CONFIG_HOME ? resolve(env.XDG_CONFIG_HOME) : join(homedir(), '.config');
  return join(base, 'woma', 'backup.key');
}

export function loadKey(
  file: string,
  opts: { create: boolean },
): { key: Buffer; created: boolean } {
  if (existsSync(file)) {
    const key = Buffer.from(readFileSync(file, 'utf8').trim(), 'base64');
    if (key.length !== 32)
      throw new BackupError('wrong_key', 'the backup key file is not a 32-byte key');
    return { key, created: false };
  }
  if (!opts.create) throw new BackupError('wrong_key', 'the backup key file does not exist');
  // Created exclusively: when two first runs race (even of different instances sharing the key
  // file), one key is published and both use it. An existing key is never replaced.
  ensureWritableDir(dirname(file));
  const key = randomBytes(32);
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, key.toString('base64') + '\n', { mode: 0o600, flag: 'wx' });
  try {
    if (publishExclusive(tmp, file)) return { key, created: true };
  } finally {
    removeQuietly(tmp);
  }
  return loadKey(file, { create: false });
}

export const sha256File = async (file: string): Promise<string> => {
  const h = createHash('sha256');
  await pipeline(createReadStream(file), h);
  return h.digest('hex');
};

export interface ManifestEntry {
  path: string;
  sha256: string;
  bytes: number;
}

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  version: number;
  created_at: string;
  schema: { migrations: number; latest_tag: string | null };
  components: ManifestEntry[];
}

function walkFiles(root: string): string[] {
  const out: string[] = [];
  if (!existsSync(root)) return out;
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, e.name);
      if (e.isSymbolicLink()) continue; // never follow links out of the store
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(p);
    }
  };
  walk(root);
  return out.sort();
}

function runToFile(
  cmd: string,
  args: string[],
  file: string,
  opts: { input?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ code: number; stderr: string }> {
  return new Promise((res, rej) => {
    const fd = openSync(file, 'w', 0o600);
    const inFd = opts.input ? openSync(opts.input, 'r') : 'ignore';
    const child = spawn(cmd, args, { stdio: [inFd, fd, 'pipe'], env: opts.env ?? process.env });
    let stderr = '';
    child.stderr!.on('data', (d) => (stderr += d));
    child.on('error', rej);
    child.on('close', (code) => {
      closeSync(fd);
      if (typeof inFd === 'number') closeSync(inFd);
      res({ code: code ?? 1, stderr });
    });
  });
}

function composeArgs(paths: PersonalPaths, cfg: PersonalConfig, rest: string[]): string[] {
  return [
    'compose',
    '-f',
    COMPOSE_FILE,
    '-p',
    cfg.WMA_COMPOSE_PROJECT,
    '--env-file',
    paths.configFile,
    ...rest,
  ];
}

/** The database part of a snapshot, written into `dir`; returns the applied migrations. */
export type SnapshotDatabase = (dir: string) => Promise<{ migrations: number }>;

/** `pg_dump` and `pg_restore`, wherever they are: beside this process, or in a container. */
export interface PgTools {
  dump(toFile: string): Promise<void>;
  restore(fromFile: string, log: string): Promise<void>;
}
const lastLines = (t: string) => t.trim().split('\n').slice(-3).join(' ');
/** `prefix` is what comes before the tool, `connect` how it finds the database. */
function pgTools(
  prefix: string[],
  connect: string[],
  user: string,
  env?: NodeJS.ProcessEnv,
): PgTools {
  const run = (args: string[], file: string, input?: string) => {
    const [cmd, ...rest] = [...prefix, ...args];
    return runToFile(cmd!, rest, file, { input, env });
  };
  return {
    async dump(file) {
      const r = await run(['pg_dump', ...connect, '-Fc'], file);
      if (r.code !== 0 || statSync(file).size === 0)
        throw new OpsError(`pg_dump failed: ${r.stderr.trim()}`);
    },
    async restore(file, log) {
      const how = ['--exit-on-error', '--no-owner', '--role', user];
      const r = await run(['pg_restore', ...connect, ...how], log, file);
      if (r.code !== 0) throw new OpsError(`pg_restore failed: ${lastLines(r.stderr)}`);
    },
  };
}
/** The tools of this container, over the network. The password is not on the command line. */
export function directPgTools(url: string): PgTools {
  const u = new URL(url);
  const user = decodeURIComponent(u.username);
  const at = ['-h', u.hostname, '-p', u.port || '5432', '-U', user, '-d', u.pathname.slice(1)];
  return pgTools([], at, user, {
    PATH: process.env.PATH,
    PGPASSWORD: decodeURIComponent(u.password),
  });
}
const dockerPgTools = (paths: PersonalPaths, cfg: PersonalConfig): PgTools =>
  pgTools(
    ['docker', ...composeArgs(paths, cfg, ['exec', '-T', 'postgres'])],
    ['-U', cfg.WMA_PG_USER, '-d', cfg.WMA_PG_DB],
    cfg.WMA_PG_USER,
  );

async function ownerSql(url: string, sql: string): Promise<Record<string, unknown>[]> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query<Record<string, unknown>>(sql)).rows;
  } finally {
    await c.end();
  }
}
export const snapshotWith =
  (url: string, tools: PgTools): SnapshotDatabase =>
  async (dir) => {
    await tools.dump(join(dir, 'db.dump'));
    const [r] = await ownerSql(url, 'select count(*)::int n from drizzle.__drizzle_migrations');
    return { migrations: r!.n as number };
  };

interface BackupCore {
  archive: string;
  sha256: string;
  bytes: number;
  manifest: BackupManifest;
  keyCreated: boolean;
}

export interface BackupResult extends BackupCore {
  /** What was undone of earlier interrupted runs before this one started. */
  recovered: RecoveryResult | null;
  /** Unencrypted staging folders not yet removed (this run's or earlier ones'), with why. */
  pendingCleanup: PendingCleanup[];
}

export interface BackupOptions {
  keyFile: string;
  /** Destination folder. An existing one keeps its own mode; a missing one is created 0700. */
  outDir?: string;
  now?: Date;
  /** How long to wait for another backup of the same instance (default 30 min). */
  lockWaitMs?: number;
  /** How long to wait for changes in progress to be saved (default 60 s). */
  drainTimeoutMs?: number;
  /** Where the backup lock is held (default: the instance's database, as its owner). */
  lockDatabaseUrl?: string;
  /** Replaces pg_dump (tests). */
  snapshotDatabase?: SnapshotDatabase;
}

interface BackupRunRecord {
  token: string;
  /** Exactly `<output folder>/.staging-<token>`; nothing else is ever removed by recovery. */
  staging: string;
  /** The output folder's identity when the run started, to recognise it again. */
  parent: { dev: string; ino: string };
  started_at: string;
  pid: number;
}

/** Cleanup that could not be completed; its run record is kept so a later recovery retries. */
export interface PendingCleanup {
  staging: string;
  reason: string;
}

export interface RecoveryResult {
  /** At least one interrupted run was found. */
  recovered: boolean;
  /** Staging folders (plain-text dump and file copy) verifiably removed. */
  stagingRemoved: string[];
  /** An interrupted run's maintenance flag was lowered: writes resume. */
  flagLowered: boolean;
  /** Staging folders that could not be verified or removed yet; retried by the next recovery. */
  pending: PendingCleanup[];
}

const TOKEN = /^[0-9a-f]{32}$/;
const stagingFor = (outDir: string, token: string) => join(outDir, `.staging-${token}`);
const runRecordFile = (paths: PersonalPaths, token: string) =>
  join(paths.backupRunsDir, `${token}.json`);
const errCode = (e: unknown) => (e as NodeJS.ErrnoException).code ?? String(e);

function folderId(dir: string): { dev: string; ino: string } {
  const st = statSync(dir, { bigint: true });
  return { dev: String(st.dev), ino: String(st.ino) };
}

/**
 * Removes one run's staging folder, but only once its output folder is verifiably the one the
 * run wrote to: present, and the same folder (not an empty mount point where a drive used to be).
 * `valid: false` means the record names no folder this run could have made: nothing is removed.
 */
function cleanStaging(rec: BackupRunRecord): {
  valid: boolean;
  removed: boolean;
  pending: PendingCleanup | null;
} {
  const staging = resolve(rec.staging);
  if (staging !== rec.staging || !staging.endsWith(`${sep}.staging-${rec.token}`)) {
    return { valid: false, removed: false, pending: null };
  }
  const parent = dirname(staging);
  const pending = (reason: string) => ({
    valid: true,
    removed: false,
    pending: { staging, reason },
  });
  let id: { dev: string; ino: string };
  try {
    id = folderId(parent);
  } catch (e) {
    return pending(`its output folder ${displayPath(parent)} is not available (${errCode(e)})`);
  }
  if (id.dev !== rec.parent?.dev || id.ino !== rec.parent?.ino) {
    return pending(
      `${displayPath(parent)} is not the folder the backup wrote to (another drive or folder is there now)`,
    );
  }
  const existed = existsSync(staging);
  try {
    rmSync(staging, { recursive: true, force: true });
  } catch (e) {
    return pending(`it could not be removed (${errCode(e)})`);
  }
  if (existsSync(staging)) return pending('it could not be removed');
  return { valid: true, removed: existed, pending: null };
}

function readRecords(paths: PersonalPaths): Array<{ file: string; rec: BackupRunRecord | null }> {
  let names: string[] = [];
  try {
    names = readdirSync(paths.backupRunsDir).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  return names.sort().map((n) => {
    const file = join(paths.backupRunsDir, n);
    try {
      return { file, rec: JSON.parse(readFileSync(file, 'utf8')) as BackupRunRecord };
    } catch {
      return { file, rec: null };
    }
  });
}

/** Run records still on disk: a backup in progress, or interrupted ones awaiting cleanup. */
export function backupRunRecords(paths: PersonalPaths): number {
  return readRecords(paths).length;
}

/**
 * Undoes what interrupted backups of this instance left, run by run, each identified by its own
 * record. Call only while holding the backup lock: no backup of the instance is then running, so
 * every record is abandoned.
 *
 * Writes come first: a run's maintenance flag is lowered whatever happens to its files, so an
 * unavailable destination never keeps writes paused. Its record is removed only once its staging
 * folder is verifiably gone; otherwise the cleanup is reported as pending and retried next time.
 * Staging folders of other runs or instances, even in the same output folder, are never touched.
 */
export function recoverInterruptedBackups(paths: PersonalPaths): RecoveryResult {
  const result: RecoveryResult = {
    recovered: false,
    stagingRemoved: [],
    flagLowered: false,
    pending: [],
  };
  for (const { file, rec } of readRecords(paths)) {
    if (!rec || !TOKEN.test(rec.token)) {
      rmSync(file, { force: true }); // unreadable: names nothing that could be removed
      continue;
    }
    result.recovered = true;
    if (existsSync(paths.maintenanceFile)) {
      lowerMaintenance(paths.maintenanceFile, rec.token);
      if (!existsSync(paths.maintenanceFile)) result.flagLowered = true;
    }
    const c = cleanStaging(rec);
    if (c.removed) result.stagingRemoved.push(rec.staging);
    if (c.pending) {
      result.pending.push(c.pending);
      continue; // keep the record: the cleanup is retried by the next recovery
    }
    rmSync(file, { force: true });
  }
  return result;
}

/** Takes the backup lock and recovers interrupted backups; `admin recover`. */
export async function recoverBackup(
  paths: PersonalPaths,
  databaseUrl: string,
  opts: { lockWaitMs?: number } = {},
): Promise<RecoveryResult> {
  const lock = await acquireBackupLock(databaseUrl, { waitMs: opts.lockWaitMs ?? 0 });
  try {
    return recoverInterruptedBackups(paths);
  } finally {
    await lock.release();
  }
}

/**
 * One consistent, encrypted snapshot of everything the instance holds: the database (pg_dump,
 * custom format) and the file store, with per-component checksums and the schema revision.
 *
 * One backup of an instance runs at a time (a database session lock, taken before the key is
 * read or created and released by the database if this process dies). Holding it, the run raises the maintenance flag, waits for the API's changes in
 * progress to finish, takes the snapshot, and lowers only its own flag. Everything in plain text
 * stays in a private staging folder; the archive is published under a name no other file has.
 */
export async function createBackup(
  paths: PersonalPaths,
  cfg: PersonalConfig | null,
  opts: BackupOptions,
): Promise<BackupResult> {
  const url = opts.lockDatabaseUrl ?? (cfg && ownerUrl(cfg));
  const takeSnapshot =
    opts.snapshotDatabase ?? (cfg && snapshotWith(ownerUrl(cfg), dockerPgTools(paths, cfg)));
  if (!url || !takeSnapshot) throw new OpsError('no database was named to back up');
  const snapshot: SnapshotDatabase = takeSnapshot;
  const outDir = opts.outDir ? resolveAbsolute(opts.outDir) : paths.backupsDir;
  // As they are, also the instance's own: it may be an installation that is only being moved.
  ensureWritableDir(outDir);
  ensureWritableDir(paths.runDir);
  const lock = await acquireBackupLock(url, { waitMs: opts.lockWaitMs });
  let earlier: RecoveryResult | null = null;
  let record: BackupRunRecord | null = null;
  let outcome: { ok: true; value: BackupCore } | { ok: false; error: unknown };
  try {
    // Holding the lock, first undo whatever interrupted runs left (writes paused, plain text).
    earlier = recoverInterruptedBackups(paths);
    // Record exactly what this run will create before creating it, so recovery can find it.
    const staging = stagingFor(outDir, lock.token);
    record = {
      token: lock.token,
      staging,
      parent: folderId(outDir),
      started_at: new Date().toISOString(),
      pid: process.pid,
    };
    ensureWritableDir(paths.backupRunsDir);
    writePrivateFile(runRecordFile(paths, lock.token), JSON.stringify(record));
    outcome = { ok: true, value: await snapshotAndSeal(staging) };
  } catch (e) {
    outcome = { ok: false, error: e };
  }
  // This run's own cleanup. It never throws, and the lock is released whatever happens.
  let own: PendingCleanup | null = null;
  try {
    try {
      lowerMaintenance(paths.maintenanceFile, lock.token);
    } catch {
      /* a recovery lowers it later: the record below is kept only for the staging folder */
    }
    if (record) {
      const c = cleanStaging(record);
      if (c.pending) own = c.pending;
      else rmSync(runRecordFile(paths, record.token), { force: true });
    }
  } catch (e) {
    own = { staging: record?.staging ?? outDir, reason: `cleanup failed (${errCode(e)})` };
  } finally {
    await lock.release();
  }
  if (!outcome.ok) throw outcome.error;
  return {
    ...outcome.value,
    recovered: earlier,
    pendingCleanup: [...(earlier?.pending ?? []), ...(own ? [own] : [])],
  };

  async function snapshotAndSeal(staging: string): Promise<BackupCore> {
    const { key, created } = loadKey(opts.keyFile, { create: true });
    mkdirSync(staging, { mode: 0o700 }); // 0700, whatever the folder's mode; never pre-existing
    const content = join(staging, 'content');
    mkdirSync(content, { mode: 0o700 });
    const now = opts.now ?? new Date();
    raiseMaintenance(paths.maintenanceFile, lock.token);
    let manifest: BackupManifest;
    try {
      await drainWriters(paths.inflightFile, { timeoutMs: opts.drainTimeoutMs });
      const { migrations } = await snapshot(content);
      if (existsSync(paths.filesDir))
        cpSync(paths.filesDir, join(content, 'files'), { recursive: true, verbatimSymlinks: true });
      const tags = journalTags();
      const components: ManifestEntry[] = [];
      for (const f of walkFiles(content)) {
        components.push({
          path: relative(content, f).split(sep).join('/'),
          sha256: await sha256File(f),
          bytes: statSync(f).size,
        });
      }
      manifest = {
        format: BACKUP_FORMAT,
        version: BACKUP_VERSION,
        created_at: now.toISOString(),
        schema: { migrations, latest_tag: tags[migrations - 1] ?? null },
        components,
      };
    } finally {
      // The snapshot is complete (or abandoned): writes may resume while it is packed.
      lowerMaintenance(paths.maintenanceFile, lock.token);
    }
    writeFileSync(join(content, 'manifest.json'), JSON.stringify(manifest, null, 2), {
      mode: 0o600,
    });
    // The plain-text tar and the archive are made inside the private staging folder.
    const tar = join(staging, 'archive.tar');
    const t = execSync('tar', ['-C', content, '-cf', tar, '.']);
    if (t.code !== 0) throw new OpsError(`tar failed: ${t.stderr.trim()}`);
    if (!lock.held()) {
      throw new OpsError(
        'the connection holding the backup lock was lost; the backup was abandoned',
      );
    }
    const sealed = join(staging, 'archive.wbk');
    await encryptArchive(tar, sealed, key);
    rmSync(tar, { force: true });
    const stamp = now
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d+Z$/, 'Z');
    let archive: string | null = null;
    for (let n = 1; n <= 1000 && !archive; n++) {
      const name = join(outDir, `woma-backup-${stamp}${n === 1 ? '' : `-${n}`}.wbk`);
      if (publishExclusive(sealed, name)) archive = name;
    }
    if (!archive) throw new OpsError('could not find an unused archive name');
    return {
      archive,
      sha256: await sha256File(archive),
      bytes: statSync(archive).size,
      manifest,
      keyCreated: created,
    };
  }
}

/** Decrypts and verifies an archive into a fresh private directory; returns it and the manifest. */
export async function openArchive(
  archive: string,
  keyFile: string,
): Promise<{ dir: string; manifest: BackupManifest; cleanup(): void }> {
  if (!existsSync(archive)) throw new BackupError('format', 'the archive does not exist');
  const { key } = loadKey(keyFile, { create: false });
  const dir = mkdtempSync(join(tmpdir(), 'woma-restore-'));
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  try {
    const tar = join(dir, 'archive.tar');
    try {
      await decryptArchive(archive, tar, key);
    } catch (e) {
      if (e instanceof ArchiveCipherError) throw new BackupError(e.kind, e.message);
      throw e;
    }
    const content = join(dir, 'content');
    mkdirSync(content, { mode: 0o700 });
    const x = execSync('tar', [
      '-C',
      content,
      '--no-same-owner',
      '--no-same-permissions',
      '-xf',
      tar,
    ]);
    rmSync(tar, { force: true });
    if (x.code !== 0) throw new BackupError('damaged', 'the archive content could not be unpacked');
    const manifestFile = join(content, 'manifest.json');
    if (!existsSync(manifestFile)) throw new BackupError('format', 'the archive has no manifest');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as BackupManifest;
    if (manifest.format !== BACKUP_FORMAT || manifest.version !== BACKUP_VERSION) {
      throw new BackupError('format', 'unsupported backup format');
    }
    const listed = new Set(manifest.components.map((c) => c.path));
    for (const c of manifest.components) {
      if (c.path.includes('..') || c.path.startsWith('/'))
        throw new BackupError('integrity', 'unsafe path in manifest');
      const f = join(content, c.path);
      if (!existsSync(f) || statSync(f).size !== c.bytes || (await sha256File(f)) !== c.sha256) {
        throw new BackupError('integrity', `checksum mismatch for ${c.path}`);
      }
    }
    for (const f of walkFiles(content)) {
      const rel = relative(content, f).split(sep).join('/');
      if (rel !== 'manifest.json' && !listed.has(rel))
        throw new BackupError('integrity', `unlisted file ${rel}`);
    }
    if (manifest.schema.migrations > journalTags().length) {
      throw new BackupError('refused', 'the archive comes from a newer schema than this checkout');
    }
    return { dir: content, manifest, cleanup };
  } catch (e) {
    cleanup();
    throw e;
  }
}

export interface RestoreResult {
  home: string;
  manifest: BackupManifest;
  counts: Record<string, number>;
}

/**
 * Restores into a new, isolated target: a new storage root, compose project, volume, ports and
 * credentials. Never in place. The archive is decrypted and verified before anything is created;
 * live sessions are not carried over and the restored owner gets a new secret.
 */
export async function restoreBackup(
  archive: string,
  target: string,
  opts: { keyFile: string; currentHome: string; env?: NodeJS.ProcessEnv },
): Promise<RestoreResult> {
  const home = resolveAbsolute(target);
  if (home === resolveAbsolute(opts.currentHome)) {
    throw new BackupError(
      'refused',
      'refusing to restore over the current instance; choose a new target',
    );
  }
  if (existsSync(home) && readdirSync(home).length > 0) {
    throw new BackupError('refused', 'the restore target exists and is not empty');
  }
  const opened = await openArchive(archive, opts.keyFile);
  try {
    const paths = personalPaths(home);
    const { cfg } = await initConfig(paths, opts.env ?? process.env);
    ensureLayout(paths);
    await startPostgres(paths, cfg);
    const counts = await restoreInto(opened, paths, {
      url: ownerUrl(cfg),
      appPassword: cfg.WMA_APP_DB_PASSWORD,
      tools: dockerPgTools(paths, cfg),
    });
    stopPostgres(paths, cfg);
    return { home, manifest: opened.manifest, counts };
  } finally {
    opened.cleanup();
  }
}

/** Fills an empty database and an empty file store from an archive that was opened and verified. */
export async function restoreInto(
  opened: { dir: string; manifest: BackupManifest },
  paths: PersonalPaths,
  to: { url: string; appPassword: string; tools: PgTools },
): Promise<Record<string, number>> {
  const sql = (q: string) => ownerSql(to.url, q);
  await sql(
    `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wma_app') THEN EXECUTE format('CREATE ROLE wma_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD %L', '${to.appPassword}'); END IF; END $$`,
  );
  await to.tools.restore(join(opened.dir, 'db.dump'), join(opened.dir, 'restore.log'));
  await sql(`GRANT CONNECT ON DATABASE "${new URL(to.url).pathname.slice(1)}" TO wma_app`);
  await runMigrations({ url: to.url, appPassword: to.appPassword });
  const files = join(opened.dir, 'files');
  if (existsSync(files)) cpSync(files, paths.filesDir, { recursive: true });
  for (const c of opened.manifest.components.filter((x) => x.path.startsWith('files/'))) {
    const f = join(paths.filesDir, c.path.slice('files/'.length));
    if (!existsSync(f) || (await sha256File(f)) !== c.sha256) {
      throw new BackupError('integrity', `restored file differs: ${c.path}`);
    }
  }
  // What was approved before the backup may have been sent since, and this copy cannot know.
  for (const t of ['application_authorizations', 'application_grants'])
    await sql(`update ${t} set revoked_at = now() where revoked_at is null`);
  // A copy may hold leads whose texts were sent since, and counts its calls from an earlier day.
  if ((await sql(`select to_regclass('inference_permissions') is not null there`))[0]!.there)
    await sql(
      `update inference_permissions set ended_at = now(), ended_because = 'restored' where ended_at is null`,
    );
  await endAllSessions(to.url);
  const secret = newOwnerSecret();
  writePrivateFile(paths.ownerSecretFile, secret + '\n');
  await rotateOwnerSecret(to.url, hashOwnerSecret(secret));
  const counts: Record<string, number> = {};
  for (const t of ['users', 'local_installation', 'sessions'])
    counts[t] = (await sql(`select count(*)::int n from ${t}`))[0]!.n as number;
  return counts;
}
