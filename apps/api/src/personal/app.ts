import { Hono } from 'hono';
import type { Db } from '@wma/db';
import { CapabilityDeniedError, type RuntimeConfig } from '@wma/shared';
import type { AppEnv } from '../middleware/session';
import { hostGuard, legacyDenial, maintenanceGuard, originGuard, securityHeaders } from './guards';
import { localAuthRoutes, requireOwnerSession } from './auth';
import { ledgerRoutes } from './ledger-routes';
import { leadRoutes } from './lead-routes';
import { ownerProfileRoutes } from './owner-profile-routes';
import { verificationRoutes } from './verification-routes';
import { applicationRoutes } from './application-routes';
import { workRoutes } from './work-routes';
import { discoveryRoutes } from './discovery-routes';
import { reportError, reportRoutes } from './report-routes';
import { localStatusRoutes, sessionRoutes, type Automation } from './session-routes';
import { staticSite } from './static';

export type PersonalEnv = {
  Variables: AppEnv['Variables'] & { runtime: RuntimeConfig };
};

export interface PersonalAppOptions {
  db: Db;
  runtime: RuntimeConfig;
  now?: () => Date;
  /** This instance's own origins, e.g. http://127.0.0.1:4317 and http://localhost:4317. */
  origins: string[];
  /** Present while a backup quiesces writes. */
  maintenanceFile?: string | null;
  /** Where the count of state-changing requests in progress is published for a backup. */
  inflightFile?: string | null;
  /** Built web app (apps/web/dist); null serves the API only. */
  webDist?: string | null;
  /** Evidence and report storage root, checked by the status endpoint. */
  filesDir?: string | null;
  /** What the other services of this instance may do now. Null where there are none. */
  automation?: (() => Automation) | null;
}

/**
 * The personal (Record mode) application: local routes only. Legacy route families are absent
 * and audited. The runtime must be Record; anything else is refused at construction.
 */
export function createPersonalApp(opts: PersonalAppOptions) {
  if (opts.runtime.mode !== 'record') {
    throw new Error('createPersonalApp requires the Record runtime');
  }
  const app = new Hono<PersonalEnv>();
  const now = opts.now ?? (() => new Date());
  const origins = new Set(opts.origins.map((o) => o.toLowerCase().replace(/\/+$/, '')));
  const hosts = new Set([...origins].map((o) => new URL(o).host));
  const site = opts.webDist ? staticSite(opts.webDist) : null;

  app.use('*', securityHeaders());
  app.use('*', hostGuard(hosts));
  app.use('*', async (c, next) => {
    c.set('db', opts.db);
    c.set('now', now);
    c.set('runtime', opts.runtime);
    await next();
  });
  app.use(
    '*',
    legacyDenial(() => opts.db),
  );
  app.use('*', originGuard(origins));
  app.use('*', maintenanceGuard(opts.maintenanceFile, opts.inflightFile ?? null));

  app.get('/health', (c) => c.json({ status: 'ok', mode: opts.runtime.mode }));

  app.route('/auth', localAuthRoutes());
  app.use('/api/*', requireOwnerSession());
  app.route('/api/session', sessionRoutes());
  app.route('/api/local-status', localStatusRoutes(opts.filesDir, opts.automation));
  mountPersonalRoutes(app, opts);

  app.notFound((c) => {
    const p = c.req.path;
    if (c.req.method === 'GET' && site && !p.startsWith('/api/') && !p.startsWith('/auth/')) {
      const file = site.serve(p);
      if (file) {
        c.header('Content-Type', file.type);
        c.header(
          'Cache-Control',
          file.immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        );
        return c.body(typeof file.body === 'string' ? file.body : new Uint8Array(file.body));
      }
    }
    return p.startsWith('/api/') || p.startsWith('/auth/')
      ? c.json({ code: 'not_found', message: 'Not found' }, 404)
      : c.text('Not found', 404);
  });
  app.onError((e, c) => {
    const mapped = reportError(e, c);
    if (mapped) return mapped;
    if (e instanceof CapabilityDeniedError) {
      void opts.db.recordDenial('api', e.capability).catch(() => undefined);
      return c.json(
        { code: 'capability_denied', category: e.capability, message: e.safeMessage },
        403,
      );
    }
    console.error('request failed:', e.name);
    return c.json({ code: 'internal', message: 'Something went wrong' }, 500);
  });
  return app;
}

export type PersonalApp = Hono<PersonalEnv>;

/** Record-mode feature routes (owner session already required for /api/*). */
function mountPersonalRoutes(app: PersonalApp, opts: PersonalAppOptions): void {
  app.route('/api/ledger', ledgerRoutes(opts.filesDir));
  app.route('/api/reports', reportRoutes(opts.filesDir));
  app.route('/api/owner-profile', ownerProfileRoutes());
  app.route('/api/leads', leadRoutes());
  app.route('/api/verification', verificationRoutes());
  app.route('/api/discovery', discoveryRoutes());
  app.route('/api/work', workRoutes(opts.automation));
  app.route('/api/sending', applicationRoutes(opts.filesDir));
}
