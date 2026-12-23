import { and, eq, gt, isNull, or, sql } from 'drizzle-orm';
import type { InferenceReason, LlmTokenUsage } from '@wma/shared';
import type { TenantHandle } from '../client';
import { inferenceOperations as ops } from '../schema';

interface OperationState {
  status: 'running' | 'paused' | 'done';
  reason: InferenceReason | null;
  attempts: number;
  elapsed_ms: number;
  retry_at: Date | null;
  resume_requested: boolean;
  output: unknown;
  usage: LlmTokenUsage | null;
}

/**
 * Durable state for the inference gate (the `OperationStore` port of @wma/llm). The slot is one
 * advisory lock for the whole database, whoever the owner is: at most one model call is in flight
 * across every worker. It is released when its connection ends, so a killed worker cannot keep it.
 */
export function operationStore(handle: TenantHandle, userId: string) {
  const mine = and(eq(ops.tenantId, handle.tenantId), eq(ops.userId, userId));
  return {
    withSlot: <T>(fn: () => Promise<T>): Promise<T> =>
      handle.run(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('woma:inference', 0))`);
        // State is written in its own transactions, so it is kept even if this one is lost.
        return fn();
      }),
    async read(key: string): Promise<OperationState | null> {
      const [r] = await handle.run((tx) =>
        tx
          .select()
          .from(ops)
          .where(and(mine, eq(ops.key, key))),
      );
      if (!r) return null;
      return {
        status: r.status as OperationState['status'],
        reason: r.reason as InferenceReason | null,
        attempts: r.attempts,
        elapsed_ms: r.elapsedMs,
        retry_at: r.retryAt,
        resume_requested: r.resumeRequested,
        output: r.output,
        usage: r.usage as LlmTokenUsage | null,
      };
    },
    async write(key: string, prompt: string, s: OperationState): Promise<void> {
      const state = {
        status: s.status,
        reason: s.reason,
        attempts: s.attempts,
        elapsedMs: s.elapsed_ms,
        retryAt: s.retry_at,
        resumeRequested: s.resume_requested,
        output: s.output,
        usage: s.usage,
        updatedAt: sql`now()`,
      };
      await handle.run((tx) =>
        tx
          .insert(ops)
          .values({ tenantId: handle.tenantId, userId, key, prompt, ...state })
          .onConflictDoUpdate({ target: [ops.tenantId, ops.userId, ops.key], set: state }),
      );
    },
    async quotaPause(now: Date): Promise<{ retry_at: Date | null } | null> {
      const [r] = await handle.run((tx) =>
        tx
          .select({ retry_at: ops.retryAt })
          .from(ops)
          .where(
            and(
              mine,
              eq(ops.status, 'paused'),
              eq(ops.reason, 'quota_exhausted'),
              gt(ops.attempts, 0),
              eq(ops.resumeRequested, false),
              or(isNull(ops.retryAt), gt(ops.retryAt, now)),
            ),
          )
          .limit(1),
      );
      return r ?? null;
    },
  };
}

/**
 * The owner's explicit retry: one more attempt for a paused operation, with every check repeated.
 * False when there is nothing paused under this key. Asking twice still allows one attempt.
 */
export async function resumeOperation(
  handle: TenantHandle,
  userId: string,
  key: string,
): Promise<boolean> {
  const rows = await handle.run((tx) =>
    tx
      .update(ops)
      .set({ resumeRequested: true, updatedAt: sql`now()` })
      .where(
        and(
          eq(ops.tenantId, handle.tenantId),
          eq(ops.userId, userId),
          eq(ops.key, key),
          eq(ops.status, 'paused'),
        ),
      )
      .returning({ key: ops.key }),
  );
  return rows.length > 0;
}
