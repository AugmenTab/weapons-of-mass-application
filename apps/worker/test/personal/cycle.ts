import { createDb } from '@wma/db';
import { appUrl, personalPaths, readPersonalConfig } from '@wma/db/ops';
import { publicHttp, runDiscovery } from '../../src/personal/discover';
import { DAYS, deliver, IN_PART, settings, SLOTS, summary, world } from './world';

/**
 * One cycle over the made-up sources, against a throwaway instance:
 * WMA_MODE=discover WMA_HOME=<instance> tsx test/personal/cycle.ts <folder> <1|2|3> [now]
 */
const [folder, n, extra] = process.argv.slice(2);
const day = n === '1' ? 0 : 1;
// The third look is half an hour after the second, and one asked for with `now` after both.
const at = Date.parse(DAYS[day]) + (extra === 'now' ? 60 : n === '3' ? 30 : 0) * 60_000;
const cfg = readPersonalConfig(personalPaths(process.env.WMA_HOME!))!;
if (!/^woma-(pt|demo)-/.test(cfg.WMA_COMPOSE_PROJECT)) throw new Error('not a throwaway instance');
deliver(folder!, day);
const db = createDb(appUrl(cfg));
const o = (await db.localOwner())!;
const r = await runDiscovery(
  {
    handle: db.forTenant(o.tenantId),
    userId: o.userId,
    http: publicHttp({ fetch: world(day, n === '3' ? IN_PART : {}).fetch, sleep: async () => {} }),
    settings: settings(folder!),
    now: () => new Date(at),
    stopped: () => false,
  },
  extra === 'now' || n === '3' ? null : SLOTS[day]!,
);
await db.close();
process.stdout.write(JSON.stringify({ status: r.status, sources: summary(r) }));
