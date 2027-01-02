import { Hono } from 'hono';
import { z } from 'zod';
import { applications, discovery, verification, work } from '@wma/db';
import type { PersonalEnv } from './app';
import { jsonBody } from './ledger-routes';
import type { Automation } from './session-routes';

const UNTIL = { search: 10, applications: 5 } as const;
/** When the clock of a schedule asks next: at the next full step of the hour. */
const nextTick = (now: Date, minutes: number) => {
  const step = minutes * 60_000;
  return new Date(now.getTime() + step - (now.getTime() % step)).toISOString();
};

/** /api/work: what the unattended search found and what became of it. The owner can turn an opening down. */
export function workRoutes(automation: (() => Automation) | null | undefined): Hono<PersonalEnv> {
  const r = new Hono<PersonalEnv>();
  r.get('/', async (c) => {
    const { handle: h, userId } = c.get('session');
    const now = c.get('now')();
    const [openings, passes, sites, employers, runs, tried, research] = await Promise.all([
      work.openings(h, userId),
      work.latestPasses(h, userId, 12),
      work.webCounts(h, userId),
      work.employers(h, userId),
      discovery.latestRuns(h, userId, 12),
      applications.listAttempts(h, userId),
      verification.researchStatus(h, userId),
    ]);
    const on = automation?.() ?? null;
    const live = (x: boolean | undefined) => !!x && !on?.stop;
    const attempts: Record<string, number> = {};
    for (const a of tried) attempts[a.state] = (attempts[a.state] ?? 0) + 1;
    return c.json({
      openings,
      passes,
      sites,
      runs: runs.map(({ sources, ...x }) => ({
        ...x,
        sources: sources.map(({ items: _, ...s }) => s),
      })),
      employers: employers.map((e) => ({
        name: e.name,
        domain: e.domain,
        state: e.state,
        pages: research.employers.find((x) => x.domain === e.domain)?.sources ?? 0,
        statements: research.employers.find((x) => x.domain === e.domain)?.statements ?? 0,
      })),
      researched: research.employers.length,
      attempts,
      next: {
        search: live(on?.search) ? nextTick(now, UNTIL.search) : null,
        applications: live(on?.applications) ? nextTick(now, UNTIL.applications) : null,
        discovery: live(on?.discovery) ? (runs.find((x) => x.slot)?.slot ?? 'the next one') : null,
      },
    });
  });
  r.put('/openings/:id/rejection', async (c) => {
    const { handle, userId } = c.get('session');
    const { reason } = z
      .strictObject({ reason: z.string().trim().min(1).max(2000).nullable() })
      .parse(await jsonBody(c));
    const id = z.uuid().parse(c.req.param('id'));
    await work.rejectOpening(handle, userId, id, reason, c.get('now')());
    return c.json({ reason });
  });
  return r;
}
