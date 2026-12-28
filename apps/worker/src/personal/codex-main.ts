import { spawn } from 'node:child_process';
import { stopFlagPresent } from '@wma/db/ops';
import { codexGate, codexService } from '@wma/llm';
import { resolveRuntime, RuntimeConfigError, setStopProbe } from '@wma/shared';

/**
 * What stands around the Codex CLI:
 *
 *   gate      the only way out: two names, see `GATE_NAMES`
 *   serve     answers the evaluation, and runs the CLI for it
 *   login     docker compose run --rm codex login      sign in with your ChatGPT plan
 *   logout    docker compose run --rm codex logout     forget the sign-in
 *
 * It has no database and no private file. The sign-in stays in a volume of its own.
 */
process.umask(0o077);
const also = { CODEX_HOME: '/codex', HTTPS_PROXY: 'http://codex-gate:3128' };
const [command] = process.argv.slice(2);
const stopped = () => stopFlagPresent();
setStopProbe(stopped);
const listen = (s: ReturnType<typeof codexGate>, port: number) => {
  s.listen(port, '0.0.0.0');
  for (const sig of ['SIGTERM', 'SIGINT'] as const)
    process.on(sig, () => {
      s.closeAllConnections();
      s.close(() => process.exit(0));
      setTimeout(() => process.exit(0), 1_000).unref();
    });
};
try {
  if (command === 'gate') listen(codexGate(), 3128);
  else {
    const rt = resolveRuntime(process.env, { stopFlagPresent: stopped() });
    if (rt.mode !== 'read') throw new RuntimeConfigError('this needs WMA_MODE=read');
    if (command === 'serve') listen(codexService({ also }), 4400);
    else if (command === 'login' || command === 'logout') {
      if (command === 'login' && rt.stopped) throw new RuntimeConfigError('STOP is set');
      const args = command === 'login' ? ['login', '--device-auth'] : ['logout'];
      const env = { PATH: process.env.PATH!, HOME: '/tmp', ...also };
      const child = spawn('codex', args, { stdio: 'inherit', env });
      process.exitCode = await new Promise<number>((r) => child.on('close', (c) => r(c ?? 1)));
    } else throw new RuntimeConfigError('use login or logout');
  }
} catch (e) {
  console.error(`codex: ${e instanceof RuntimeConfigError ? e.message : (e as Error)?.name}`);
  process.exitCode = 1;
}
