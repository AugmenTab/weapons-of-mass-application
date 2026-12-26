import { createDb } from '@wma/db';
import { appUrl, personalPaths, readPersonalConfig } from '@wma/db/ops';
import { publicHttp, runDiscovery } from '../../src/personal/discover';
import { DAYS, deliver, settings, SLOTS, summary, world } from './world';

/**
 * One cycle over the made-up sources, against a throwaway instance:
 * WMA_MODE=discover WMA_HOME=<instance> tsx test/personal/cycle.ts <folder> <1|2> [now]
 */
const [folder, n, extra] = process.argv.slice(2);
const day = (Number(n) - 1) as 0 | 1;
const cfg = readPersonalConfig(personalPaths(process.env.WMA_HOME!))!;
if (!/^woma-(pt|demo)-/.test(cfg.WMA_COMPOSE_PROJECT)) throw new Error('not a throwaway instance');
deliver(folder!, day);
const db = createDb(appUrl(cfg));
const o = (await db.localOwner())!;
const r = await runDiscovery(
  {
    handle: db.forTenant(o.tenantId),
    userId: o.userId,
    http: publicHttp({ fetch: world(day).fetch, sleep: async () => {} }),
    settings: settings(folder!),
    now: () => new Date(DAYS[day]),
    stopped: () => false,
  },
  extra === 'now' ? null : SLOTS[day]!,
);
await db.close();
process.stdout.write(JSON.stringify({ status: r.status, sources: summary(r) }));
