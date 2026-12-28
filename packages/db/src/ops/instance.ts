import { createHash, randomBytes } from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { execSync } from './exec';
import {
  appUrl,
  displayPath,
  personalPaths,
  readPersonalConfig,
  serializeConfig,
  type PersonalConfig,
  type PersonalPaths,
} from './paths';

export const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
export const COMPOSE_FILE = resolve(REPO_ROOT, 'deploy/test/personal-postgres.yaml');
export const API_DIR = resolve(REPO_ROOT, 'apps/api');
export const WEB_DIR = resolve(REPO_ROOT, 'apps/web');

export class OpsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'OpsError';
  }
}

/**
 * The run folder of the Compose stack, and of nothing else. Its group may look up a name in it, and
 * list or read nothing: whoever copies the job alerts runs as somebody else and has to see STOP.
 */
export function ensureStackRunDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o710);
}
/**
 * Owner-only directory (0700), created if missing; an existing one is tightened. Only for the
 * instance's own directories, never for a directory the user names (see ensureWritableDir).
 */
export function ensurePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

/**
 * A directory the user names (a backup destination, the key file's folder): created owner-only
 * if missing; an existing one is used as it is and never has its mode changed. One that is not a
 * writable directory is refused, with nothing changed. What is written inside is owner-only.
 */
export function ensureWritableDir(dir: string): void {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    return;
  }
  if (!statSync(dir).isDirectory()) {
    throw new OpsError(`${displayPath(dir)} is not a directory; nothing was changed`);
  }
  try {
    accessSync(dir, constants.W_OK | constants.X_OK);
  } catch {
    throw new OpsError(`${displayPath(dir)} is not writable by you; nothing was changed`);
  }
}

/** Atomic owner-only (0600) write. The folder's own mode is left as it is. */
export function writePrivateFile(file: string, content: string | Buffer): void {
  ensureWritableDir(dirname(file));
  const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp, content, { mode: 0o600, flag: 'wx' });
  renameSync(tmp, file);
  chmodSync(file, 0o600);
}

export function portFree(port: number, host = '127.0.0.1'): Promise<boolean> {
  return new Promise((res) => {
    const s = createServer();
    s.once('error', () => res(false));
    s.listen(port, host, () => s.close(() => res(true)));
  });
}

async function firstFreePort(start: number, avoid: number[] = []): Promise<number> {
  for (let p = start; p < start + 200; p++) {
    if (!avoid.includes(p) && (await portFree(p))) return p;
  }
  throw new OpsError(`no free loopback port found near ${start}`);
}

const hex = (n: number) => randomBytes(n).toString('hex');

/**
 * Generates the instance settings once. Never regenerates: repeated starts reuse the file, so
 * data and secrets survive. The compose project name is derived from the storage root, so two
 * homes on one machine never share a volume.
 */
export async function initConfig(
  paths: PersonalPaths,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ cfg: PersonalConfig; created: boolean }> {
  const existing = readPersonalConfig(paths);
  if (existing) return { cfg: existing, created: false };
  const prefix = env.WMA_PROJECT_PREFIX ?? 'woma-personal-';
  if (!/^[a-z][a-z0-9-]{0,30}$/.test(prefix)) throw new OpsError('bad WMA_PROJECT_PREFIX');
  const project = `${prefix}${createHash('sha256').update(paths.home).digest('hex').slice(0, 10)}`;
  const pgPort = await firstFreePort(Number(env.WMA_PG_PORT_START ?? 54330));
  const apiPort = await firstFreePort(Number(env.WMA_API_PORT_START ?? 4317), [pgPort]);
  const cfg: PersonalConfig = {
    WMA_CONFIG_VERSION: '1',
    WMA_COMPOSE_PROJECT: project,
    WMA_PG_PORT: String(pgPort),
    WMA_PG_USER: 'woma_owner',
    WMA_PG_PASSWORD: hex(24),
    WMA_PG_DB: 'woma',
    WMA_APP_DB_PASSWORD: hex(24),
    WMA_API_PORT: String(apiPort),
    WMA_TIMEZONE: 'America/Chicago',
  };
  ensurePrivateDir(paths.home);
  ensurePrivateDir(paths.configDir);
  writePrivateFile(paths.configFile, serializeConfig(cfg));
  return { cfg, created: true };
}

export function ensureLayout(paths: PersonalPaths): void {
  for (const d of [paths.home, paths.configDir, paths.filesDir, paths.runDir, paths.backupsDir]) {
    ensurePrivateDir(d);
  }
}

export function compose(paths: PersonalPaths, cfg: PersonalConfig, args: string[]) {
  return execSync('docker', [
    'compose',
    '-f',
    COMPOSE_FILE,
    '-p',
    cfg.WMA_COMPOSE_PROJECT,
    '--env-file',
    paths.configFile,
    ...args,
  ]);
}

export function preflight(): void {
  const node = Number(process.versions.node.split('.')[0]);
  if (node < 22)
    throw new OpsError(`Node 22 or newer is required (found ${process.versions.node})`);
  const docker = execSync('docker', ['info', '--format', '{{.ServerVersion}}']);
  if (docker.code !== 0) {
    throw new OpsError('Docker is not available. Install Docker and make sure the daemon runs.');
  }
  const c = execSync('docker', ['compose', 'version', '--short']);
  if (c.code !== 0) throw new OpsError('The Docker Compose plugin is not available.');
}

export function postgresContainer(paths: PersonalPaths, cfg: PersonalConfig): string | null {
  const r = compose(paths, cfg, ['ps', '-q', 'postgres']);
  return r.code === 0 ? r.stdout.trim().split('\n')[0] || null : null;
}

export interface Binding {
  hostIp: string;
  hostPort: string;
}

export function postgresBindings(container: string): Binding[] {
  const r = execSync('docker', ['inspect', container]);
  if (r.code !== 0) return [];
  const info = JSON.parse(r.stdout)[0] as {
    NetworkSettings?: {
      Ports?: Record<string, Array<{ HostIp: string; HostPort: string }> | null>;
    };
  };
  return (info.NetworkSettings?.Ports?.['5432/tcp'] ?? []).map((b) => ({
    hostIp: b.HostIp || '0.0.0.0',
    hostPort: b.HostPort,
  }));
}

export async function startPostgres(paths: PersonalPaths, cfg: PersonalConfig): Promise<void> {
  if (!postgresContainer(paths, cfg) && !(await portFree(Number(cfg.WMA_PG_PORT)))) {
    throw new OpsError(
      `port 127.0.0.1:${cfg.WMA_PG_PORT} is taken by another program. Stop it, or edit WMA_PG_PORT in ${displayPath(paths.configFile)}.`,
    );
  }
  const r = compose(paths, cfg, ['up', '-d', '--wait', 'postgres']);
  if (r.code !== 0) {
    throw new OpsError(
      `Postgres did not start: ${r.stderr.trim().split('\n').slice(-3).join(' ')}`,
    );
  }
  const c = postgresContainer(paths, cfg);
  const bindings = c ? postgresBindings(c) : [];
  if (bindings.length === 0 || bindings.some((b) => b.hostIp !== '127.0.0.1')) {
    compose(paths, cfg, ['stop']);
    throw new OpsError('Postgres was not bound to loopback only; stopped it.');
  }
}

export function stopPostgres(paths: PersonalPaths, cfg: PersonalConfig): void {
  // stop, never down -v: the volume holds the data.
  compose(paths, cfg, ['stop']);
}

/** The pid of this instance's API, when the pid file names a live API process. */
export function runningApiPid(paths: PersonalPaths): number | null {
  if (!existsSync(paths.apiPidFile)) return null;
  const pid = Number(readFileSync(paths.apiPidFile, 'utf8').trim());
  if (!Number.isInteger(pid) || pid <= 1) return null;
  try {
    const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
    const cwd = readlinkSync(`/proc/${pid}/cwd`);
    const env = readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0');
    if (!cmd.includes('src/main.ts') || cwd !== API_DIR) return null;
    if (!env.includes(`WMA_HOME=${paths.home}`)) return null;
    return pid;
  } catch {
    return null;
  }
}

export async function health(
  port: string | number,
): Promise<{ status: string; mode: string } | null> {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
    return r.ok ? ((await r.json()) as { status: string; mode: string }) : null;
  } catch {
    return null;
  }
}

/** Builds the web shell when it is missing or older than its sources. */
export function ensureWebBuild(): void {
  const index = join(WEB_DIR, 'dist', 'index.html');
  const built = existsSync(index) ? statSync(index).mtimeMs : 0;
  const newest = newestMtime(join(WEB_DIR, 'src'), join(WEB_DIR, 'index.html'));
  if (built >= newest) return;
  const vite = join(WEB_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  const r = execSync(process.execPath, [vite, 'build', '--logLevel', 'error'], { cwd: WEB_DIR });
  if (r.code !== 0) throw new OpsError(`building the web app failed: ${r.stderr.trim()}`);
}

function newestMtime(...roots: string[]): number {
  let newest = 0;
  const walk = (p: string) => {
    const s = statSync(p);
    if (s.isDirectory()) {
      for (const e of readdirNames(p)) walk(join(p, e));
    } else newest = Math.max(newest, s.mtimeMs);
  };
  for (const r of roots) if (existsSync(r)) walk(r);
  return newest;
}

function readdirNames(p: string): string[] {
  return readdirSync(p);
}

/**
 * Starts the API detached with a minimal environment: Record mode, the storage root, the
 * application-role URL and the port. No provider variables from the calling shell are passed on.
 */
export async function startApi(paths: PersonalPaths, cfg: PersonalConfig): Promise<number> {
  const running = runningApiPid(paths);
  if (running && (await health(cfg.WMA_API_PORT))) return running;
  if (!(await portFree(Number(cfg.WMA_API_PORT)))) {
    throw new OpsError(
      `port 127.0.0.1:${cfg.WMA_API_PORT} is taken by another program. Stop it, or edit WMA_API_PORT in ${displayPath(paths.configFile)}.`,
    );
  }
  ensurePrivateDir(paths.runDir);
  const log = openSync(paths.apiLogFile, 'a', 0o600);
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: API_DIR,
    detached: true,
    stdio: ['ignore', log, log],
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: process.env.HOME ?? '',
      NODE_ENV: 'production',
      WMA_MODE: 'record',
      WMA_HOME: paths.home,
      WMA_APP_DATABASE_URL: appUrl(cfg),
      WMA_API_PORT: cfg.WMA_API_PORT,
    },
  });
  closeSync(log);
  child.unref();
  writePrivateFile(paths.apiPidFile, String(child.pid));
  for (let i = 0; i < 150; i++) {
    if ((await health(cfg.WMA_API_PORT))?.mode === 'record') return child.pid!;
    if (child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  const tail = existsSync(paths.apiLogFile)
    ? readFileSync(paths.apiLogFile, 'utf8').trim().split('\n').slice(-5).join('\n')
    : '';
  throw new OpsError(`the API did not become ready. Last log lines:\n${tail}`);
}

export async function stopApi(paths: PersonalPaths): Promise<boolean> {
  const pid = runningApiPid(paths);
  if (!pid) {
    rmSync(paths.apiPidFile, { force: true });
    return false;
  }
  process.kill(pid, 'SIGTERM');
  for (let i = 0; i < 50; i++) {
    if (!existsSync(`/proc/${pid}`)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  if (existsSync(`/proc/${pid}`)) process.kill(pid, 'SIGKILL');
  rmSync(paths.apiPidFile, { force: true });
  return true;
}

export function loadInstance(home: string): { paths: PersonalPaths; cfg: PersonalConfig } {
  const paths = personalPaths(home);
  const cfg = readPersonalConfig(paths);
  if (!cfg) {
    throw new OpsError(
      `no personal instance at ${displayPath(paths.home)}. Run pnpm -F @wma/db personal up first.`,
    );
  }
  return { paths, cfg };
}

/** Runs SQL as the owner inside the instance's container; returns trimmed stdout rows. */
export function psqlOwner(paths: PersonalPaths, cfg: PersonalConfig, sql: string): string[] {
  const r = compose(paths, cfg, [
    'exec',
    '-T',
    'postgres',
    'psql',
    '-v',
    'ON_ERROR_STOP=1',
    '-U',
    cfg.WMA_PG_USER,
    '-d',
    cfg.WMA_PG_DB,
    '-tA',
    '-c',
    sql,
  ]);
  if (r.code !== 0) throw new OpsError(`database command failed: ${r.stderr.trim()}`);
  return r.stdout.split('\n').filter((l) => l.length > 0);
}
