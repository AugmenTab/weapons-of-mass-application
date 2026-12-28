import { defaultPersonalHome, stopFlagPresent } from '@wma/db/ops';
import { stopWhenAsked } from './signals';
import { resolveRuntime, RuntimeConfigError, setStopProbe } from '@wma/shared';

/**
 * docker compose run --rm evaluation <command>
 *
 *   status            whether Codex may read, what it read, and what waits
 *   proof             the last decision that rests on what Codex read, with this very image
 *   allow             permit a bounded number of calls, after you checked your account
 *   run               have Codex read the open postings, and evaluate them again
 *   resume            try once more what failed
 *   disable           end the permission
 *
 * Its own entrypoint with its own mode. It has no way out of the stack: only the `codex` service
 * has one.
 */
process.umask(0o077);
process.env.WMA_HOME ??= defaultPersonalHome();
setStopProbe(() => stopFlagPresent());
stopWhenAsked();
try {
  const rt = resolveRuntime(process.env, { stopFlagPresent: stopFlagPresent() });
  if (rt.mode !== 'read') throw new RuntimeConfigError('this needs WMA_MODE=read');
  const { main } = await import('./evaluation-cli');
  process.exitCode = await main(
    process.argv.slice(2).filter((a) => a !== '--'),
    rt.stopped,
  );
} catch (e) {
  // Names only: a message could carry a posting or a path.
  const known = e instanceof RuntimeConfigError || (e as Error)?.name === 'EvaluationError';
  console.error(`evaluation: ${known ? (e as Error).message : `failed (${(e as Error)?.name})`}`);
  process.exitCode = 1;
}
