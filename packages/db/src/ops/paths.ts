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
  /** Compose only: how many migrations the database has, written once they all went through. */
  schemaFile: string;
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

/** Set by deploy/personal/compose.yaml in every container of the stack. */
export const inCompose = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env.WMA_DEPLOYMENT === 'compose';
/** The only database host there is inside the stack. */
export const COMPOSE_DB_HOST = 'postgres';
/** Mounted into the services that connect with that role, and into no other. */
export const DB_OWNER_SECRET = '/secrets/db-owner/password';
export const DB_APP_SECRET = '/secrets/db-app/password';

/**
 * Inside Compose every folder is a volume of its own, so that a service can be given one without
 * the others: the owner secret is not beside the settings, and STOP lies where every service looks.
 */
export function personalPaths(home: string, env: NodeJS.ProcessEnv = process.env): PersonalPaths {
  const h = resolveAbsolute(home);
  const configDir = join(h, 'config');
  const runDir = join(h, 'run');
  return {
    home: h,
    configDir,
    configFile: join(configDir, 'personal.env'),
    ownerSecretFile: inCompose(env)
      ? join(h, 'access', 'owner-secret')
      : join(configDir, 'owner-secret'),
    filesDir: join(h, 'files'),
    runDir,
    apiPidFile: join(runDir, 'api.pid'),
    apiLogFile: join(runDir, 'api.log'),
    maintenanceFile: join(runDir, 'maintenance'),
    inflightFile: join(runDir, 'inflight'),
    backupRunsDir: join(runDir, 'backup-runs'),
    stopFile: inCompose(env) ? join(runDir, 'STOP') : join(h, 'STOP'),
    schemaFile: join(runDir, 'schema'),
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
    '# Generated once. Owner-only. Do not commit or share.\n' +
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

export interface AppConnection {
  /** Connects as the application role. */
  url: string;
  timezone: string;
}
/** How a normal service reaches the database, never as its owner. Null before the first start. */
export function appConnection(
  paths: PersonalPaths,
  env: NodeJS.ProcessEnv = process.env,
): AppConnection | null {
  if (!inCompose(env)) {
    const cfg = readPersonalConfig(paths);
    return cfg && { url: appUrl(cfg), timezone: cfg.WMA_TIMEZONE };
  }
  if (!existsSync(DB_APP_SECRET)) return null;
  const password = readFileSync(DB_APP_SECRET, 'utf8').trim();
  return {
    url: `postgres://wma_app:${encodeURIComponent(password)}@${COMPOSE_DB_HOST}:5432/woma`,
    timezone: env.WMA_TIMEZONE || 'America/Chicago',
  };
}

/** `discovery` reads boards, `search` has Codex search and assess, `applications` sends. */
export const SCHEDULE_NAMES = ['discovery', 'search', 'applications'] as const;
export type ScheduleName = (typeof SCHEDULE_NAMES)[number];
/** There while the owner has that schedule on. Not in a backup, so a restored copy has both off. */
export const scheduleFile = (paths: PersonalPaths, name: ScheduleName) =>
  join(paths.runDir, `schedule-${name}`);
/**
 * What tells this time of being on from every other one, or null while it is off. Turning it off and
 * on again gives another, so what the earlier one started cannot take the new one for its own.
 */
export function scheduleTurn(paths: PersonalPaths, name: ScheduleName): string | null {
  try {
    return readFileSync(scheduleFile(paths, name), 'utf8').trim() || 'on';
  } catch {
    return null;
  }
}
