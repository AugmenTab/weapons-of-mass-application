import { defaultPersonalHome, stopFlagPresent } from '@wma/db/ops';
import { stopWhenAsked } from './signals';
import { resolveRuntime, RuntimeConfigError, setStopProbe } from '@wma/shared';

/**
 * docker compose run --rm discovery <command>
 *
 *   due               run if the daily run is due (what the schedule calls)
 *   run               run now
 *   status            the last runs and what each source answered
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
  if (rt.mode !== 'discover') throw new RuntimeConfigError('this needs WMA_MODE=discover');
  const { main } = await import('./cli');
  process.exitCode = await main(
    process.argv.slice(2).filter((a) => a !== '--'),
    rt.stopped,
  );
} catch (e) {
  // Names only: a message could carry an address or a path.
  const known = e instanceof RuntimeConfigError || (e as Error)?.name === 'DiscoverError';
  console.error(`discover: ${known ? (e as Error).message : `failed (${(e as Error)?.name})`}`);
  process.exitCode = 1;
}
