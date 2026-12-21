import type { MiddlewareHandler } from 'hono';
import type { Db } from '@wma/db';
import { WriteGate } from '@wma/db/ops';
import type { ExternalCapability } from '@wma/shared';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
export const isMutation = (method: string) => !SAFE_METHODS.has(method.toUpperCase());

/**
 * DNS-rebinding defense: only the configured loopback host names are served at all.
 */
export function hostGuard(allowedHosts: Set<string>): MiddlewareHandler {
  return async (c, next) => {
    const host = (c.req.header('host') ?? new URL(c.req.url).host).toLowerCase();
    if (!allowedHosts.has(host)) {
      return c.json({ code: 'host_not_allowed', message: 'Not found' }, 421);
    }
    await next();
  };
}

/**
 * Cross-site request defense for every state-changing request: the Origin must be one of this
 * instance's own origins. Without an Origin header the browser's Sec-Fetch-Site must say
 * same-origin; a request carrying neither is refused (no blind form posts or scripted clients).
 */
export function originGuard(allowedOrigins: Set<string>): MiddlewareHandler {
  return async (c, next) => {
    if (isMutation(c.req.method)) {
      const origin = c.req.header('origin');
      const site = c.req.header('sec-fetch-site');
      const ok = origin ? allowedOrigins.has(origin.toLowerCase()) : site === 'same-origin';
      if (!ok) {
        return c.json({ code: 'cross_origin', message: 'This request was refused.' }, 403);
      }
    }
    await next();
  };
}

/**
 * While a backup quiesces writes, state-changing requests wait for the user to retry. Requests
 * admitted are counted, and the count is published for the backup to wait on (see quiesce.ts).
 */
export function maintenanceGuard(
  file: string | null | undefined,
  inflightFile: string | null = null,
): MiddlewareHandler {
  const gate = file ? new WriteGate(file, inflightFile) : null;
  return async (c, next) => {
    if (!gate || !isMutation(c.req.method)) return next();
    if (!gate.enter()) {
      return c.json(
        { code: 'maintenance', message: 'A backup is in progress. Try again in a moment.' },
        503,
      );
    }
    try {
      await next();
    } finally {
      gate.leave();
    }
  };
}

export function securityHeaders(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    // A handler may set a stricter policy (file downloads use a sandbox); keep it.
    const own = c.res.headers.get('Content-Security-Policy');
    c.header(
      'Content-Security-Policy',
      own ??
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; " +
          "font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; " +
          "base-uri 'none'; form-action 'self'",
    );
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('X-Frame-Options', 'DENY');
    c.header('Cross-Origin-Opener-Policy', 'same-origin');
    c.header('Cross-Origin-Resource-Policy', 'same-origin');
    if (c.req.path.startsWith('/api/') || c.req.path.startsWith('/auth/')) {
      c.header('Cache-Control', c.res.headers.get('Cache-Control') ?? 'no-store');
    }
  };
}

/**
 * Legacy route families. In Record mode they are absent (404, indistinguishable from an unknown
 * path) and each probe is audited by category and time only.
 */
export const LEGACY_PREFIXES: Array<[string, ExternalCapability]> = [
  ['/auth/google', 'account_change'],
  ['/auth/demo', 'demo_entry'],
  ['/captcha', 'browser_action'],
  ['/confirm', 'calendar_write'],
  ['/api/runs', 'workflow_dispatch'],
  ['/api/search', 'external_read'],
  ['/api/admin', 'workflow_dispatch'],
  ['/api/sources', 'account_change'],
  ['/api/profile', 'model_call'],
  ['/api/survey', 'model_call'],
  ['/api/companies', 'external_read'],
  ['/api/applications', 'job_board_write'],
  ['/api/board', 'job_board_write'],
  ['/api/interviews', 'calendar_write'],
  ['/api/settings', 'scheduler_dispatch'],
  ['/api/usage', 'model_call'],
  ['/api/me', 'account_change'],
];

export function legacyCategory(path: string): ExternalCapability | null {
  for (const [prefix, cat] of LEGACY_PREFIXES) {
    if (path === prefix || path.startsWith(prefix + '/')) return cat;
  }
  return null;
}

export function legacyDenial(getDb: () => Db): MiddlewareHandler {
  return async (c, next) => {
    const cat = legacyCategory(c.req.path);
    if (!cat) return next();
    try {
      await getDb().recordDenial('api', cat);
    } catch {
      // The audit is best effort; the route stays absent either way.
    }
    return c.json({ code: 'not_found', message: 'Not found' }, 404);
  };
}
