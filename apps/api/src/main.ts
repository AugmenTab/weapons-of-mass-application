import { RuntimeConfigError, resolveRuntime, setStopProbe } from '@wma/shared';
import { stopFlagPresent } from '@wma/db/ops';

/**
 * API entry. The mode is resolved first. Record mode loads only the personal app (local routes,
 * loopback bind, no provider configuration); legacy is an explicit opt-in. A missing or unknown
 * mode exits non-zero before anything is constructed.
 */
// A personal mode never reads the repository .env (it may hold provider keys).
if (!['record', 'discover', 'apply'].includes(process.env.WMA_MODE ?? '')) {
  const { loadEnv } = await import('@wma/db');
  loadEnv();
}
setStopProbe(() => stopFlagPresent());
let runtime;
try {
  runtime = resolveRuntime(process.env, { stopFlagPresent: stopFlagPresent() });
} catch (e) {
  if (e instanceof RuntimeConfigError) {
    console.error(`api: ${e.message}`);
    process.exit(1);
  }
  throw e;
}
if (runtime.mode === 'record') {
  const { startPersonal } = await import('./personal/main');
  await startPersonal(runtime);
} else if (runtime.mode === 'legacy') {
  await import('./legacy-main');
} else {
  console.error('api: only Record mode has a personal server');
  process.exit(1);
}
