import { RuntimeConfigError, resolveRuntime, setStopProbe } from '@wma/shared';
import { stopFlagPresent } from '@wma/db/ops';

/**
 * API entry. The mode is resolved first. Record mode loads only the personal app (local routes,
 * loopback bind, no provider configuration); legacy is an explicit opt-in. A missing or unknown
 * mode exits non-zero before anything is constructed.
 */
// Record mode never reads the repository .env (it may hold provider keys).
if (process.env.WMA_MODE !== 'record') {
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
} else {
  await import('./legacy-main');
}
