import { defaultPersonalHome, stopFlagPresent } from '@wma/db/ops';
import { stopWhenAsked } from './signals';
import { resolveRuntime, RuntimeConfigError, setStopProbe } from '@wma/shared';

/**
 * docker compose run --rm applications <command>
 *
 *   prepare <lead>    open the form of a verified lead, and put together what would be sent
 *   send              send what you approved in the app, each once
 *   auto              after a discovery run, send what your standing permission covers
 *   status            every attempt and what became of it
 *
 * Its own entrypoint with its own mode. It never loads the old worker, a mail or model client, or
 * the repository .env.
 */
process.umask(0o077);
process.env.WMA_HOME ??= defaultPersonalHome();
setStopProbe(() => stopFlagPresent());
stopWhenAsked();
try {
  const rt = resolveRuntime(process.env, { stopFlagPresent: stopFlagPresent() });
  if (rt.mode !== 'apply') throw new RuntimeConfigError('this needs WMA_MODE=apply');
  const { main } = await import('./apply-cli');
  process.exitCode = await main(
    process.argv.slice(2).filter((a) => a !== '--'),
    rt.stopped,
  );
} catch (e) {
  // Names only: a message could carry an address or a value.
  const known = e instanceof RuntimeConfigError || (e as Error)?.name === 'ApplyError';
  console.error(`apply: ${known ? (e as Error).message : `failed (${(e as Error)?.name})`}`);
  process.exitCode = 1;
}
