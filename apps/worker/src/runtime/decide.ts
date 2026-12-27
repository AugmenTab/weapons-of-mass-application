import { RuntimeConfigError, resolveRuntime } from '@wma/shared';
import { stopFlagPresent } from './stop';

export type WorkerDecision =
  { start: 'legacy' } | { start: 'none'; exitCode: 0 | 1; message: string };

/**
 * Decides, before anything is imported or constructed, whether the legacy worker body may start.
 * Record mode, the stop flag, and a missing or unknown mode never reach it (pg-boss, model
 * client, job registration, schedules, the pending-job dispatcher, demo forms).
 */
export function decideWorkerStart(env: NodeJS.ProcessEnv = process.env): WorkerDecision {
  let rt;
  try {
    rt = resolveRuntime(env, { stopFlagPresent: stopFlagPresent(env) });
  } catch (e) {
    if (e instanceof RuntimeConfigError) {
      return { start: 'none', exitCode: 1, message: `worker: ${e.message}` };
    }
    throw e;
  }
  if (rt.stopped) {
    return { start: 'none', exitCode: 0, message: 'worker: stop flag present; nothing started' };
  }
  if (rt.mode === 'record') {
    return {
      start: 'none',
      exitCode: 0,
      message: 'worker: Record mode has no background work; nothing started',
    };
  }
  if (rt.mode !== 'legacy') {
    return {
      start: 'none',
      exitCode: 1,
      message: 'worker: discovery runs through pnpm personal:discover; nothing started',
    };
  }
  return { start: 'legacy' };
}
