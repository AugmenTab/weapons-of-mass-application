import { setStopProbe } from '@wma/shared';
import { decideWorkerStart } from './runtime/decide';
import { stopFlagPresent } from './runtime/stop';

// A personal mode never reads the repository .env (it may hold provider keys).
if (!['record', 'discover', 'apply'].includes(process.env.WMA_MODE ?? '')) {
  const { loadEnv } = await import('@wma/db');
  loadEnv();
}
setStopProbe(() => stopFlagPresent());
const decision = decideWorkerStart();
if (decision.start === 'none') {
  (decision.exitCode === 0 ? console.log : console.error)(decision.message);
  process.exit(decision.exitCode);
}
await import('./legacy-main');
