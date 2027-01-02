import { existsSync } from 'node:fs';
import { personalPaths, scheduleTurn, SCHEDULE_NAMES, type ScheduleName } from './paths';

/** The stop file: WMA_STOP_FILE, else the one of the personal instance in WMA_HOME. */
export function stopFilePath(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.WMA_STOP_FILE) return env.WMA_STOP_FILE;
  return env.WMA_HOME ? personalPaths(env.WMA_HOME, env).stopFile : null;
}

/** Given by a schedule to what it starts, `<schedule>:<turn>`. A command of the owner has none. */
export const TURN_ENV = 'WMA_SCHEDULE_TURN';
function turnIsOver(env: NodeJS.ProcessEnv): boolean {
  const mine = env[TURN_ENV];
  if (mine === undefined) return false;
  const [, name, turn] = /^([a-z]+):(.+)$/.exec(mine) ?? [];
  if (!(SCHEDULE_NAMES as readonly (string | undefined)[]).includes(name) || !env.WMA_HOME)
    return true;
  return scheduleTurn(personalPaths(env.WMA_HOME, env), name as ScheduleName) !== turn;
}

/**
 * WMA_STOP=1, an existing stop file, or, for what a schedule started, that the owner turned that
 * schedule off since. Wins over any configured mode.
 */
export function stopFlagPresent(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.WMA_STOP === '1' || turnIsOver(env)) return true;
  const f = stopFilePath(env);
  return f !== null && existsSync(f);
}
