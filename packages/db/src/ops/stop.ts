import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** The stop file: WMA_STOP_FILE, else <WMA_HOME>/STOP for a personal instance. */
export function stopFilePath(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.WMA_STOP_FILE) return env.WMA_STOP_FILE;
  return env.WMA_HOME ? join(env.WMA_HOME, 'STOP') : null;
}

/** WMA_STOP=1 or an existing stop file. Wins over any configured mode. */
export function stopFlagPresent(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.WMA_STOP === '1') return true;
  const f = stopFilePath(env);
  return f !== null && existsSync(f);
}
