import { Hono } from 'hono';
import { discovery } from '@wma/db';
import type { PersonalEnv } from './app';

/**
 * /api/discovery: what earlier runs found, owner session required. A run is started from the
 * command line only, so this server never reads anything outside this machine.
 */
export function discoveryRoutes(): Hono<PersonalEnv> {
  const r = new Hono<PersonalEnv>();
  r.get('/', async (c) => {
    const { handle, userId } = c.get('session');
    return c.json({ runs: await discovery.latestRuns(handle, userId) });
  });
  return r;
}
