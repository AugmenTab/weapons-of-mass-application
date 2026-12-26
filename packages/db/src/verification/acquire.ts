/**
 * Reading a source through an injected reader. No reader that opens addresses exists in WoMA, and
 * no route or job calls this: tests pass a scripted one.
 */
import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { samePage } from '@wma/shared/verification';
import type { TenantHandle, Tx } from '../client';
import { LedgerConflictError, LedgerNotFoundError, LedgerValidationError } from '../ledger/errors';
import { insertObservation, type LeadDeps, type NewObservation } from '../leads';
import { withUserLock } from '../repos/locks';
import { leadAttempts, leadObservations, leadSources } from '../schema';

export type ReadResult =
  | { ok: true; text: string; /** Where it ended up. */ url: string; fetched_at: string }
  | {
      ok: false;
      /** Only `unavailable` is tried again. A refusal is never worked around. */
      outcome: 'not_found' | 'blocked' | 'empty' | 'unavailable';
      retry_after_ms?: number;
    };
export interface SourceReader {
  /**
   * `spend` has to be awaited before every request that leaves, redirects and the client's own
   * retries included. False means no more: stop and answer `unavailable`.
   */
  read(url: string, spend: () => Promise<boolean>): Promise<ReadResult>;
}
export interface AcquireDeps extends LeadDeps {
  reader: SourceReader;
  sleep: (ms: number) => Promise<void>;
}
export const MAX_TRIES = 3;
/** Requests one attempt may make in all, however many workers or restarts it takes. */
export const MAX_REQUESTS = 9;
/** Longer than any wait between two tries. After it, somebody else may take the attempt over. */
export const LEASE_MS = 180_000;
const MAX_WAIT = 60_000;

export interface Attempt {
  id: string;
  status: 'started' | 'succeeded' | 'failed';
  tries: number;
  outcome: string | null;
  observation_id: string | null;
}
const view = (a: typeof leadAttempts.$inferSelect): Attempt => ({
  id: a.id,
  status: a.status as Attempt['status'],
  tries: a.tries,
  outcome: a.outcome,
  observation_id: a.observationId,
});

/**
 * Reads one source once per request key. Each try is claimed on record before anything is read, and
 * no lock is held while reading. A second caller finds the claim and leaves with the attempt as it
 * is. After a crash the claim runs out, and the next caller has what is left of the tries. An
 * answer that comes back after its claim ran out is dropped.
 *
 * For reading only. Nothing that sends may be repeated this way.
 */
export async function acquire(
  h: TenantHandle,
  userId: string,
  sourceId: string,
  requestKey: string,
  deps: AcquireDeps,
): Promise<Attempt> {
  const own = (t: typeof leadAttempts | typeof leadSources | typeof leadObservations) =>
    and(eq(t.tenantId, h.tenantId), eq(t.userId, userId));
  const { source, attempt } = await withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const [s] = await tx
        .select()
        .from(leadSources)
        .where(and(own(leadSources), eq(leadSources.id, sourceId)));
      if (!s) throw new LedgerNotFoundError('source');
      if (s.locatorKind !== 'url') {
        throw new LedgerValidationError([
          { field: 'source', code: 'no_address', message: 'This source has no address.' },
        ]);
      }
      await tx
        .insert(leadAttempts)
        .values({ tenantId: h.tenantId, userId, sourceId, requestKey })
        .onConflictDoNothing();
      const [a] = await tx
        .select()
        .from(leadAttempts)
        .where(and(own(leadAttempts), eq(leadAttempts.requestKey, requestKey)));
      if (a!.sourceId !== sourceId) {
        throw new LedgerConflictError(
          'idempotency_mismatch',
          'This request key was used for another source.',
        );
      }
      return { source: s, attempt: a! };
    }),
  );
  const key = `attempt.${attempt.id}`;
  const token = randomUUID();
  const here = and(own(leadAttempts), eq(leadAttempts.id, attempt.id));
  const load = async (tx: Tx) => (await tx.select().from(leadAttempts).where(here))[0]!;
  const locked = <T>(fn: (tx: Tx) => Promise<T>) => withUserLock(h, userId, (lh) => lh.run(fn));
  const update = async (tx: Tx, values: Partial<typeof leadAttempts.$inferInsert>) =>
    (await tx.update(leadAttempts).set(values).where(here).returning())[0]!;
  const held = (a: typeof leadAttempts.$inferSelect) =>
    a.status === 'started' &&
    a.leaseToken === token &&
    a.leaseUntil !== null &&
    a.leaseUntil > deps.now();
  type End = {
    o: Pick<NewObservation, 'text' | 'outcome' | 'observed_at'> | null;
    outcome: string | null;
  };
  /** The text, or the failed look, and the end of the attempt are one transaction. */
  const end = async (tx: Tx, { o, outcome }: End) => {
    const row =
      o &&
      (await insertObservation(
        tx,
        h,
        userId,
        sourceId,
        { request_key: key, method: 'page', ...o },
        deps,
      ));
    return update(tx, {
      status: o?.text !== undefined ? 'succeeded' : 'failed',
      outcome,
      observationId: row?.id ?? null,
      finishedAt: deps.now(),
      leaseToken: null,
      leaseUntil: null,
    });
  };
  const finish = (e: End) =>
    locked(async (tx) => {
      const a = await load(tx);
      return view(held(a) ? await end(tx, e) : a);
    });
  /** Takes the next try, or says how the attempt stands when there is none to take. */
  const claim = () =>
    locked(async (tx) => {
      const a = await load(tx);
      const taken = a.leaseUntil !== null && a.leaseUntil > deps.now() && a.leaseToken !== token;
      if (a.status !== 'started' || taken) return { go: false as const, a };
      if (a.tries >= MAX_TRIES || a.requests >= MAX_REQUESTS) {
        const o = { outcome: 'error' as const };
        return { go: false as const, a: await end(tx, { o, outcome: 'unavailable' }) };
      }
      const next = await update(tx, {
        tries: a.tries + 1,
        leaseToken: token,
        leaseUntil: new Date(deps.now().getTime() + LEASE_MS),
      });
      return { go: true as const, a: next };
    });
  const spend = () =>
    locked(async (tx) => {
      const a = await load(tx);
      if (!held(a) || a.requests >= MAX_REQUESTS) return false;
      await update(tx, { requests: a.requests + 1 });
      return true;
    });

  for (;;) {
    const c = await claim();
    if (!c.go) return view(c.a);
    let r: ReadResult;
    try {
      r = await deps.reader.read(source.locator, spend);
    } catch {
      r = { ok: false, outcome: 'unavailable' };
    }
    if (r.ok) {
      // A redirect to somebody else's page, or to another posting, is not this source.
      if (!samePage(source.locator, r.url))
        return finish({ o: { outcome: 'error' }, outcome: 'address_mismatch' });
      if (!r.text.trim()) return finish({ o: { outcome: 'empty' }, outcome: 'empty' });
      try {
        return await finish({ o: { text: r.text, observed_at: r.fetched_at }, outcome: null });
      } catch (e) {
        // A cached copy older than what is already here is not news.
        if (e instanceof LedgerConflictError && e.code === 'stale_revision')
          return finish({ o: null, outcome: 'stale_response' });
        throw e;
      }
    }
    if (r.outcome !== 'unavailable')
      return finish({ o: { outcome: r.outcome }, outcome: r.outcome });
    if (c.a.tries < MAX_TRIES)
      await deps.sleep(Math.min(r.retry_after_ms ?? 1000 * 4 ** (c.a.tries - 1), MAX_WAIT));
  }
}
