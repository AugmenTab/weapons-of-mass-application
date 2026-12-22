import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';

/**
 * One personal instance keeps everything it is authorized to hold under one storage root
 * (WMA_HOME, default $XDG_DATA_HOME/woma or ~/.local/share/woma), outside the checkout. The
 * database lives in a Docker volume named after the instance's compose project; both are covered
 * by one backup.
 */
export interface PersonalPaths {
  home: string;
  configDir: string;
  /** Generated settings (ports, project name, database credentials). Owner-only. */
  configFile: string;
  /** Owner sign-in secret. Owner-only; never printed. */
  ownerSecretFile: string;
  /** Evidence and report files. */
  filesDir: string;
  runDir: string;
  apiPidFile: string;
  apiLogFile: string;
  /** Present while a backup quiesces writes; holds the owning run's token. */
  maintenanceFile: string;
  /** The API's count of state-changing requests in progress (see quiesce.ts). */
  inflightFile: string;
  /**
   * One record per backup run (`<token>.json`): its exact staging folder and the identity of its
   * output folder, kept until that folder's cleanup is verified (see backup.ts).
   */
  backupRunsDir: string;
  /** Kill switch: present means no dispatch or external action, whatever the configuration. */
  stopFile: string;
  backupsDir: string;
}

export function defaultPersonalHome(env: NodeJS.ProcessEnv = process.env): string {
  if (env.WMA_HOME) return resolveAbsolute(env.WMA_HOME);
  const xdg = env.XDG_DATA_HOME && isAbsolute(env.XDG_DATA_HOME) ? env.XDG_DATA_HOME : null;
  return resolve(xdg ?? join(homedir(), '.local', 'share'), 'woma');
}

export function resolveAbsolute(p: string): string {
  const expanded = p === '~' ? homedir() : p.startsWith('~/') ? join(homedir(), p.slice(2)) : p;
  return resolve(expanded);
}

export function personalPaths(home: string): PersonalPaths {
  const h = resolveAbsolute(home);
  const configDir = join(h, 'config');
  const runDir = join(h, 'run');
  return {
    home: h,
    configDir,
    configFile: join(configDir, 'personal.env'),
    ownerSecretFile: join(configDir, 'owner-secret'),
    filesDir: join(h, 'files'),
    runDir,
    apiPidFile: join(runDir, 'api.pid'),
    apiLogFile: join(runDir, 'api.log'),
    maintenanceFile: join(runDir, 'maintenance'),
    inflightFile: join(runDir, 'inflight'),
    backupRunsDir: join(runDir, 'backup-runs'),
    stopFile: join(h, 'STOP'),
    backupsDir: join(h, 'backups'),
  };
}

/** `~/…` for paths under the user's home, for messages that must not reveal machine layout. */
export function displayPath(abs: string, home: string = homedir()): string {
  if (abs === home) return '~';
  return abs.startsWith(home + sep) ? `~/${abs.slice(home.length + 1)}` : abs;
}

export interface PersonalConfig {
  WMA_CONFIG_VERSION: string;
  WMA_COMPOSE_PROJECT: string;
  WMA_PG_PORT: string;
  WMA_PG_USER: string;
  WMA_PG_PASSWORD: string;
  WMA_PG_DB: string;
  WMA_APP_DB_PASSWORD: string;
  WMA_API_PORT: string;
  WMA_TIMEZONE: string;
}

export const CONFIG_KEYS: Array<keyof PersonalConfig> = [
  'WMA_CONFIG_VERSION',
  'WMA_COMPOSE_PROJECT',
  'WMA_PG_PORT',
  'WMA_PG_USER',
  'WMA_PG_PASSWORD',
  'WMA_PG_DB',
  'WMA_APP_DB_PASSWORD',
  'WMA_API_PORT',
  'WMA_TIMEZONE',
];

export function parseEnvFile(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}

export function serializeConfig(cfg: PersonalConfig): string {
  return (
    '# Generated once by personal:up. Owner-only. Do not commit or share.\n' +
    CONFIG_KEYS.map((k) => `${k}=${cfg[k]}`).join('\n') +
    '\n'
  );
}

export function readPersonalConfig(paths: PersonalPaths): PersonalConfig | null {
  if (!existsSync(paths.configFile)) return null;
  const raw = parseEnvFile(readFileSync(paths.configFile, 'utf8'));
  for (const k of CONFIG_KEYS) if (!raw[k]) throw new Error(`personal config is missing ${k}`);
  return raw as unknown as PersonalConfig;
}

export const ownerUrl = (cfg: PersonalConfig): string =>
  `postgres://${encodeURIComponent(cfg.WMA_PG_USER)}:${encodeURIComponent(cfg.WMA_PG_PASSWORD)}@127.0.0.1:${cfg.WMA_PG_PORT}/${cfg.WMA_PG_DB}`;

export const appUrl = (cfg: PersonalConfig): string =>
  `postgres://wma_app:${encodeURIComponent(cfg.WMA_APP_DB_PASSWORD)}@127.0.0.1:${cfg.WMA_PG_PORT}/${cfg.WMA_PG_DB}`;
