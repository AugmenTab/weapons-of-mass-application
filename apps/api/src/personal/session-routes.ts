import { constants } from 'node:fs';
import { access, mkdir } from 'node:fs/promises';
import { Hono } from 'hono';
import { getUserById } from '@wma/db';
import { capabilityView } from '@wma/shared';
import type { PersonalEnv } from './app';

/** The schedules of the Compose stack and its stop, as the owner set them. */
export interface Automation {
  stop: boolean;
  discovery: boolean;
  search: boolean;
  applications: boolean;
}

/** What the server of this app never does itself, whatever runs beside it (display only). */
export const INACTIVE_SERVICES = [
  'Reading job boards, or opening a form',
  'Sending an application',
  'Email (sending and mailbox polling)',
  'Calendar',
  'Model calls',
  'Client contact, proposals, contracts and payments',
];

/** Sanitized session and capability view: no email, ids beyond the session, paths or settings. */
export function sessionRoutes(): Hono<PersonalEnv> {
  const r = new Hono<PersonalEnv>();
  r.get('/', async (c) => {
    const { handle, userId } = c.get('session');
    const user = await getUserById(handle, userId);
    return c.json({
      user: { display_name: user.displayName ?? 'Owner' },
      mode: c.get('runtime').mode,
      timezone: user.timezone,
      capabilities: capabilityView(c.get('runtime')),
    });
  });
  return r;
}

export function localStatusRoutes(
  filesDir: string | null | undefined,
  automation: (() => Automation) | null | undefined,
): Hono<PersonalEnv> {
  const r = new Hono<PersonalEnv>();
  r.get('/', async (c) => {
    const db = c.get('db');
    let database: 'ok' | 'unavailable' = 'ok';
    try {
      await db.pool.query('select 1');
    } catch {
      database = 'unavailable';
    }
    let storage: 'ok' | 'unavailable' | 'not_configured' = 'not_configured';
    if (filesDir) {
      try {
        await mkdir(filesDir, { recursive: true, mode: 0o700 });
        await access(filesDir, constants.R_OK | constants.W_OK);
        storage = 'ok';
      } catch {
        storage = 'unavailable';
      }
    }
    const since = new Date(c.get('now')().getTime() - 24 * 60 * 60 * 1000);
    const denied = (await db.denialSummary(since)).reduce((n, x) => n + x.count, 0);
    return c.json({
      mode: c.get('runtime').mode,
      database,
      storage,
      inactive_services: INACTIVE_SERVICES,
      automation: automation?.() ?? null,
      denied_probes_24h: denied,
    });
  });
  return r;
}
