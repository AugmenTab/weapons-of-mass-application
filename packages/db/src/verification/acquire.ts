/**
 * Reading a source through an injected reader. No reader that opens addresses exists in WoMA, and
 * no route or job calls this: tests pass a scripted one.
 */
import { and, eq } from 'drizzle-orm';
import { tenantOf } from '@wma/shared/verification';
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
  read(url: string): Promise<ReadResult>;
}
export interface AcquireDeps extends LeadDeps {
  reader: SourceReader;
  sleep: (ms: number) => Promise<void>;
}
export const MAX_TRIES = 3;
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
 * Reads one source once per request key. The attempt is on record before anything is read. Run
 * again after a crash, it finishes from what was saved, or uses what is left of its tries.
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
  if (attempt.status !== 'started') return view(attempt);
  const key = `attempt.${attempt.id}`;
  const set = (tx: Tx, values: Partial<typeof leadAttempts.$inferInsert>) =>
    tx
      .update(leadAttempts)
      .set(values)
      .where(and(own(leadAttempts), eq(leadAttempts.id, attempt.id)))
      .returning();
  /** The text, or the failed look, and the end of the attempt are one transaction. */
  const finish = (
    o: Pick<NewObservation, 'text' | 'outcome' | 'observed_at'> | null,
    outcome: string | null,
  ) =>
    withUserLock(h, userId, (lh) =>
      lh.run(async (tx) => {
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
        const [a] = await set(tx, {
          status: o?.text !== undefined ? 'succeeded' : 'failed',
          outcome,
          observationId: row?.id ?? null,
          finishedAt: deps.now(),
        });
        return view(a!);
      }),
    );

  let tries = attempt.tries;
  let last: Extract<ReadResult, { ok: false }>['outcome'] = 'unavailable';
  while (tries < MAX_TRIES) {
    tries += 1;
    await h.run((tx) => set(tx, { tries }));
    let r: ReadResult;
    try {
      r = await deps.reader.read(source.locator);
    } catch {
      r = { ok: false, outcome: 'unavailable' };
    }
    if (r.ok) {
      // A redirect to somebody else's page is not this source.
      if (tenantOf(r.url) !== tenantOf(source.locator))
        return finish({ outcome: 'error' }, 'address_mismatch');
      if (!r.text.trim()) return finish({ outcome: 'empty' }, 'empty');
      try {
        return await finish({ text: r.text, observed_at: r.fetched_at }, null);
      } catch (e) {
        // A cached copy older than what is already here is not news.
        if (e instanceof LedgerConflictError && e.code === 'stale_revision')
          return finish(null, 'stale_response');
        throw e;
      }
    }
    last = r.outcome;
    if (last !== 'unavailable') return finish({ outcome: last }, last);
    if (tries < MAX_TRIES)
      await deps.sleep(Math.min(r.retry_after_ms ?? 1000 * 4 ** (tries - 1), MAX_WAIT));
  }
  return finish({ outcome: 'error' }, last);
}
