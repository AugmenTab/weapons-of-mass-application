import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createDb, discovery } from '@wma/db';
import { appUrl, personalPaths, readPersonalConfig, stopFlagPresent } from '@wma/db/ops';
import { publicHttp, runDiscovery } from './discover';
import { dueSlot, readSettings, SettingsError } from './settings';
import { removeUnits, units, writeUnits } from './timer';

export class DiscoverError extends Error {
  override name = 'DiscoverError';
}
const out = (s: string) => process.stdout.write(`${s}\n`);
const line = (s: { source: string; status: string; counts: discovery.Counts }) =>
  `  ${s.source}: ${s.status}${Object.entries(s.counts)
    .filter(([, n]) => n)
    .map(([k, n]) => `, ${n} ${k.replaceAll('_', ' ')}`)
    .join('')}`;

function timer(flag: string | undefined, home: string): number {
  const dir = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'systemd', 'user');
  const ctl = (...args: string[]) => {
    const r = spawnSync('systemctl', ['--user', ...args], { stdio: 'ignore' });
    if (r.status !== 0) throw new DiscoverError(`systemctl --user ${args.join(' ')} failed`);
  };
  if (flag === '--remove') {
    if (existsSync(join(dir, 'woma-discover.timer')))
      ctl('disable', '--now', 'woma-discover.timer');
    removeUnits(dir);
    ctl('daemon-reload');
    out('timer removed');
    return 0;
  }
  const worker = resolve(import.meta.dirname, '../..');
  const files = units({ worker, node: process.execPath, home });
  if (flag !== '--install') {
    for (const [name, text] of Object.entries(files)) out(`# ${name}\n${text}`);
    out('Nothing was installed. Add --install to do that.');
    return 0;
  }
  try {
    writeUnits(dir, files);
  } catch (e) {
    throw new DiscoverError((e as Error).message);
  }
  ctl('daemon-reload');
  ctl('enable', '--now', 'woma-discover.timer');
  out('timer installed for this user');
  return 0;
}

export async function main(argv: string[], stopped: boolean): Promise<number> {
  const [command, flag] = argv;
  if (!['due', 'run', 'status', 'timer'].includes(command ?? '')) {
    out('usage: pnpm personal:discover <due|run|status|timer>');
    return 2;
  }
  const paths = personalPaths(process.env.WMA_HOME!);
  if (command === 'timer') return timer(flag, paths.home);
  if (stopped && command !== 'status') {
    out('the stop flag is present; nothing was read');
    return 0;
  }
  const cfg = readPersonalConfig(paths);
  if (!cfg) throw new DiscoverError('there is no personal instance yet; run pnpm personal:up');
  if (existsSync(paths.maintenanceFile) && command !== 'status') {
    out('a backup is running; the next try is later');
    return 0;
  }
  let settings;
  try {
    settings = readSettings(paths.configDir);
  } catch (e) {
    if (e instanceof SettingsError) throw new DiscoverError(e.message);
    throw e;
  }
  const db = createDb(appUrl(cfg));
  try {
    const owner = await db.localOwner();
    if (!owner) throw new DiscoverError('no owner yet; run pnpm personal:up');
    const handle = db.forTenant(owner.tenantId);
    if (command === 'status') {
      const runs = await discovery.latestRuns(handle, owner.userId);
      if (!runs.length) out('no run yet');
      for (const r of runs) {
        out(`${r.started_at} ${r.status}${r.slot ? ` (due ${r.slot})` : ''} run ${r.id}`);
        r.sources.forEach((s) => out(line(s) + (s.detail ? ` (${s.detail})` : '')));
      }
      return 0;
    }
    const zone = settings.timezone ?? cfg.WMA_TIMEZONE;
    const r = await runDiscovery(
      {
        handle,
        userId: owner.userId,
        settings,
        http: publicHttp(),
        pages: fetch,
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        now: () => new Date(),
        // A backup that starts during a run stops it the same way. The slot stays due.
        stopped: () => stopFlagPresent() || existsSync(paths.maintenanceFile),
      },
      command === 'due' ? dueSlot(new Date(), settings.at, zone) : null,
    );
    const said = {
      done: 'nothing is due',
      running: 'another run is still going',
      given_up: 'this run failed too often; the next one is tomorrow',
    } as Record<string, string>;
    out(r.run ? `run ${r.run}: ${r.status}` : (said[r.status] ?? r.status));
    r.sources.forEach((s) => out(line(s)));
    return r.status === 'given_up' ? 1 : 0;
  } finally {
    await db.close();
  }
}
