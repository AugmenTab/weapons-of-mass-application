import { createHash } from 'node:crypto';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { activity, touchSession } from '@wma/db';
import { SESSION_COOKIE, SESSION_TTL_MS, TOUCH_INTERVAL_MS } from '../middleware/session';
import { endSession, startSession } from '../auth/sessions';
import type { PersonalEnv } from './app';

/** Failed sign-ins tolerated per window before the endpoint answers 429. */
export const SIGNIN_MAX_FAILURES = 5;
export const SIGNIN_WINDOW_MS = 10 * 60 * 1000;

function setPersonalSessionCookie(c: Context, id: string): void {
  // Loopback HTTP: Secure would drop the cookie; Strict keeps it off every cross-site request.
  setCookie(c, SESSION_COOKIE, id, {
    httpOnly: true,
    sameSite: 'Strict',
    secure: false,
    path: '/',
    maxAge: SESSION_TTL_MS / 1000,
  });
}

function clearPersonalSessionCookie(c: Context): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/' });
}

/**
 * Local sign-in for the one owner: POST with the secret from the owner-only file. No signup, no
 * query-string secret, no first-visitor takeover (the owner exists before the server starts).
 */
export function localAuthRoutes(): Hono<PersonalEnv> {
  const routes = new Hono<PersonalEnv>();
  let failures: number[] = [];

  routes.post('/local/signin', async (c) => {
    const now = c.get('now')().getTime();
    failures = failures.filter((t) => now - t < SIGNIN_WINDOW_MS);
    if (failures.length >= SIGNIN_MAX_FAILURES) {
      return c.json(
        { code: 'rate_limited', message: 'Too many attempts. Wait a few minutes and try again.' },
        429,
      );
    }
    let secret: unknown;
    try {
      secret = ((await c.req.json()) as { secret?: unknown }).secret;
    } catch {
      secret = undefined;
    }
    if (typeof secret !== 'string' || secret.length === 0 || secret.length > 512) {
      return c.json({ code: 'invalid_request', message: 'Enter the owner secret.' }, 400);
    }
    const db = c.get('db');
    const hash = createHash('sha256').update(secret.trim(), 'utf8').digest('hex');
    const owner = await db.verifyLocalOwner(hash);
    if (!owner) {
      failures.push(now);
      return c.json(
        { code: 'invalid_credentials', message: 'That secret did not match this instance.' },
        401,
      );
    }
    failures = [];
    const handle = db.forTenant(owner.tenantId);
    await activity.logActivity(handle, {
      userId: owner.userId,
      actor: 'user',
      action: 'signed_in',
      detail: { method: 'local' },
    });
    const id = await startSession(handle, owner.userId, c.get('now')());
    setPersonalSessionCookie(c, id);
    return c.json({ ok: true });
  });

  routes.post('/signout', async (c) => {
    const id = getCookie(c, SESSION_COOKIE);
    if (id) {
      const db = c.get('db');
      const found = await db.resolveSession(id);
      if (found) await endSession(db.forTenant(found.tenantId), id);
    }
    clearPersonalSessionCookie(c);
    return c.body(null, 204);
  });

  return routes;
}

/**
 * Session check for the personal app: the legacy rules (unknown, signed-out and expired sessions
 * are 401; expiry slides, written at most hourly) plus admission of the installation owner only.
 * A session of any other tenant or user, which only a direct database write could create, is
 * refused.
 */
export function requireOwnerSession(): MiddlewareHandler<PersonalEnv> {
  let ownerCache: { tenantId: string; userId: string } | null = null;
  const deny = (c: Context) => {
    clearPersonalSessionCookie(c);
    return c.json({ code: 'unauthenticated', message: 'Sign in required' }, 401);
  };
  return async (c, next) => {
    const id = getCookie(c, SESSION_COOKIE);
    if (!id) return c.json({ code: 'unauthenticated', message: 'Sign in required' }, 401);
    const db = c.get('db');
    const now = c.get('now')();
    const found = await db.resolveSession(id);
    if (!found || found.expiresAt.getTime() <= now.getTime()) return deny(c);
    ownerCache ??= await db.localOwner();
    if (
      !ownerCache ||
      found.tenantId !== ownerCache.tenantId ||
      found.userId !== ownerCache.userId
    ) {
      return deny(c);
    }
    const handle = db.forTenant(found.tenantId);
    const idleMs = SESSION_TTL_MS - (found.expiresAt.getTime() - now.getTime());
    if (idleMs >= TOUCH_INTERVAL_MS) {
      await touchSession(handle, id, new Date(now.getTime() + SESSION_TTL_MS));
      setPersonalSessionCookie(c, id);
    }
    c.set('session', { sessionId: id, handle, userId: found.userId, tenantId: found.tenantId });
    await next();
  };
}
