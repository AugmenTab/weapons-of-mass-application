import { createDb } from '@wma/db';
import { appUrl, personalPaths, readPersonalConfig } from '@wma/db/ops';
import { Settings } from '../../src/personal/settings';
import { publicHttp, runDiscovery } from '../../src/personal/discover';
import {
  BOARD,
  FORM,
  form,
  GOOD,
  inOffice,
  JOB_WORLD,
  jobSettings,
  post,
  settingsFor,
  WORLD,
} from './opening';
import { DAYS, deliver, IN_PART, settings, SLOTS, summary, world } from './world';

/**
 * One cycle over the made-up sources, against a throwaway instance:
 * WMA_MODE=discover WMA_HOME=<instance> tsx test/personal/cycle.ts <folder> <1|2|3> [now]
 * With `opening <category>` instead of a day: one opening that rules can verify, today. With
 * `updated` after it, the board gives that opening with one more line, and a second one. With
 * `fields`, it also has two whose office stands only in the fields of the board.
 * `job-link`, an employer whose site links to one posting and not to its board.
 */
const [folder, n, extra, variant] = process.argv.slice(2);
const alone = n === 'opening';
const day = n === '1' ? 0 : 1;
// The third look is half an hour after the second, and one asked for with `now` after both.
const at = Date.parse(DAYS[day]) + (extra === 'now' ? 60 : n === '3' ? 30 : 0) * 60_000;
const cfg = readPersonalConfig(personalPaths(process.env.WMA_HOME!))!;
if (!/^woma-(pt|demo)-/.test(cfg.WMA_COMPOSE_PROJECT)) throw new Error('not a throwaway instance');
if (!alone) deliver(folder!, day);
const newer = {
  [BOARD]: [
    post(1, 'Tools Engineer', GOOD, ['No on-call', 'No overtime']),
    post(2, 'Platform Engineer', GOOD),
  ],
  [FORM.replace('1/apply', '2/apply')]: form(),
};
const near = inOffice(5, 'Backend Engineer', 'hybrid', 'Boise, ID');
const offices = {
  [BOARD]: [
    post(1, 'Tools Engineer', GOOD),
    { ...near, lists: [] },
    inOffice(6, 'Platform Engineer', 'onsite', 'Fargo, ND'),
  ],
};
const VARIANTS: Record<string, object> = { updated: newer, fields: offices };
const single = variant === 'job-link';
const opening = single ? JOB_WORLD : { ...WORLD, ...(variant ? VARIANTS[variant] : {}) };
const { fetch } = world(day, alone ? opening : n === '3' ? IN_PART : {});
const db = createDb(appUrl(cfg));
const o = (await db.localOwner())!;
const r = await runDiscovery(
  {
    handle: db.forTenant(o.tenantId),
    userId: o.userId,
    http: publicHttp({ fetch, sleep: async () => {} }),
    pages: fetch,
    sleep: async () => {},
    settings: alone
      ? Settings.parse((single ? jobSettings : settingsFor)(extra!))
      : settings(folder!),
    // The app asks whether a decision still holds today, so the opening is judged today.
    now: () => (alone ? new Date() : new Date(at)),
    stopped: () => false,
  },
  alone || extra === 'now' || n === '3' ? null : SLOTS[day]!,
);
await db.close();
process.stdout.write(JSON.stringify({ status: r.status, sources: summary(r) }));
