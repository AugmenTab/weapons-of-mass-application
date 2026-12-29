import { lookup } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import { createDb, discovery, verification } from '@wma/db';
import {
  appConnection,
  inCompose,
  NOT_READY,
  personalPaths,
  schemaReady,
  stopFlagPresent,
} from '@wma/db/ops';
import { publicHttp, runDiscovery } from './discover';
import { onlyOutside } from './research/collect';
import { dueEmployers, foundEmployers, gatherEmployer } from './research/gather';
import { dueSlot, readSettings, SettingsError } from './settings';

export class DiscoverError extends Error {
  override name = 'DiscoverError';
}
const addresses = async (name: string) => (await lookup(name, { all: true })).map((a) => a.address);
const out = (s: string) => process.stdout.write(`${s}\n`);
const line = (s: { source: string; status: string; counts: discovery.Counts }) =>
  `  ${s.source}: ${s.status}${Object.entries(s.counts)
    .filter(([, n]) => n)
    .map(([k, n]) => `, ${n} ${k.replaceAll('_', ' ')}`)
    .join('')}`;

export async function main(argv: string[], stopped: boolean): Promise<number> {
  const [command] = argv;
  if (!['due', 'run', 'status', 'research'].includes(command ?? '')) {
    out('usage: docker compose run --rm discovery <run|status|research>');
    return 2;
  }
  const paths = personalPaths(process.env.WMA_HOME!);
  if (stopped && command !== 'status') {
    out('the stop flag is present; nothing was read');
    return 0;
  }
  const at = appConnection(paths);
  if (!at) throw new DiscoverError('there is no personal instance yet; run docker compose up -d');
  if (!schemaReady(paths)) throw new DiscoverError(NOT_READY);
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
  const db = createDb(at.url);
  try {
    const owner = await db.localOwner();
    if (!owner) throw new DiscoverError('no owner yet; run docker compose up -d');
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
    const stoppedNow = () =>
      stopFlagPresent() || existsSync(paths.maintenanceFile) || !schemaReady(paths);
    // What was found out about employers by itself stands beside those in the settings.
    const found = await foundEmployers(handle, owner.userId, settings.employers);
    const collect = async (most: number): Promise<number> => {
      const due = await dueEmployers(
        handle,
        owner.userId,
        [...settings.employers, ...found],
        new Date(),
      );
      if (!due.length && command === 'research')
        out('nothing to collect: no employer has pages set up that are due');
      let bad = false;
      for (const e of due.slice(0, most)) {
        const r = await gatherEmployer(handle, owner.userId, e, {
          fetch,
          lookup: addresses,
          now: () => new Date(),
          sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
          stopped: stoppedNow,
        }).catch((x: unknown) => {
          // One employer that cannot be kept does not hold up the others.
          if (x instanceof verification.DossierError) return x;
          throw x;
        });
        if (r instanceof Error) {
          bad = true;
          out(`${e.name}: nothing was kept, ${r.message}`);
          continue;
        }
        if (r.stopped) {
          out('stopped; nothing was kept for this employer');
          return 1;
        }
        const not = Object.entries(r.failed).map(([k, n]) => `, ${n} ${k.replaceAll('_', ' ')}`);
        out(`${e.name}: ${r.read} pages${not.join('')}`);
      }
      return bad ? 1 : 0;
    };
    if (command === 'research') return await collect(Infinity);
    const zone = settings.timezone ?? at.timezone;
    const r = await runDiscovery(
      {
        handle,
        userId: owner.userId,
        settings,
        found,
        http: publicHttp(),
        pages: onlyOutside(fetch, addresses),
        sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
        now: () => new Date(),
        copiedAlerts: inCompose(),
        // A backup that starts during a run stops it the same way. The slot stays due.
        stopped: stoppedNow,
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
    // The clock asks every quarter of an hour. That is enough for a few employers each time.
    if (command === 'due' && r.status !== 'running' && !stoppedNow()) await collect(4);
    return r.status === 'given_up' ? 1 : 0;
  } finally {
    await db.close();
  }
}
