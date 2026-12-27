import { existsSync } from 'node:fs';
import { personalPaths } from './paths';

/** The stop file: WMA_STOP_FILE, else the one of the personal instance in WMA_HOME. */
export function stopFilePath(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.WMA_STOP_FILE) return env.WMA_STOP_FILE;
  return env.WMA_HOME ? personalPaths(env.WMA_HOME, env).stopFile : null;
}

/** WMA_STOP=1 or an existing stop file. Wins over any configured mode. */
export function stopFlagPresent(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.WMA_STOP === '1') return true;
  const f = stopFilePath(env);
  return f !== null && existsSync(f);
}
