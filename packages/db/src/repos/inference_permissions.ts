import { and, asc, count, desc, eq, gte, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { tidyIssues, type InferenceReason, type ReplyIssue } from '@wma/shared';
import { SEMANTIC_READERS, type EvaluationResult, type Extraction } from '@wma/shared/evaluation';
import type { TenantHandle } from '../client';
import { LedgerConflictError, LedgerValidationError } from '../ledger/errors';
import {
  inferenceCalls as calls,
  inferenceConfirmations as confirmations,
  inferenceOperations as ops,
  inferencePermissions as perms,
  leadEvaluations,
  leadExtractions,
  leadObservations,
  leadSources,
} from '../schema';
import { withUserLock } from './locks';

/**
 * The owner's permission for live model calls, and a line for each one made. A permission is
 * bounded in calls, in calls per day and in time, and ends for good when it is revoked, when
 * credits are seen on the account, or when a backup is restored.
 */
export interface Permission {
  id: string;
  confirmed_at: Date;
  model: string;
  max_calls: number;
  max_per_day: number;
  expires_at: Date;
  used: number;
  used_today: number;
}
const DAY = 86_400_000;
/** Ordinary work is bounded by the plan itself. These only refuse a slip of the hand. */
export const MOST_CALLS = 1_000_000;
export const MOST_DAYS = 366;

const mine = (
  t: typeof calls | typeof perms | typeof ops | typeof confirmations,
  h: TenantHandle,
  userId: string,
) => and(eq(t.tenantId, h.tenantId), eq(t.userId, userId));

/** What the owner said about automatic reload holds for thirty days from when they said it. */
export const CONFIRMATION_DAYS = 30;
export interface Confirmation {
  id: string;
  said_at: Date;
  valid_until: Date;
}
/** The statement that holds now. Ending or replacing a permission does nothing to it. */
export async function currentConfirmation(
  h: TenantHandle,
  userId: string,
  now: Date,
): Promise<Confirmation | null> {
  const [c] = await h.run((tx) =>
    tx
      .select()
      .from(confirmations)
      .where(and(mine(confirmations, h, userId), isNull(confirmations.withdrawnAt))),
  );
  if (!c) return null;
  const until = new Date(c.saidAt.getTime() + CONFIRMATION_DAYS * DAY);
  return c.saidAt <= now && now < until
    ? { id: c.id, said_at: c.saidAt, valid_until: until }
    : null;
}
/** The owner says it, now. The only way that a date gets a newer one. */
export async function confirmAccount(h: TenantHandle, userId: string, now: Date): Promise<void> {
  await withUserLock(h, userId, async (lh) => {
    await withdrawConfirmation(lh, userId, 'said_again', now);
    await lh.run((tx) =>
      tx.insert(confirmations).values({ tenantId: h.tenantId, userId, saidAt: now }),
    );
  });
}
export async function withdrawConfirmation(
  h: TenantHandle,
  userId: string,
  because: 'said_again' | 'credits_seen' | 'other_account',
  now: Date,
): Promise<void> {
  await h.run((tx) =>
    tx
      .update(confirmations)
      .set({ withdrawnAt: now, withdrawnBecause: because })
      .where(and(mine(confirmations, h, userId), isNull(confirmations.withdrawnAt))),
  );
}
/**
 * Whether the statement was made about this account. The first account it is used with is kept, as
 * a digest. With another one the statement is void, and the permission ends with it.
 */
export async function sameAccount(
  h: TenantHandle,
  userId: string,
  digest: string,
  now: Date,
): Promise<boolean> {
  return withUserLock(h, userId, async (lh) => {
    const [c] = await lh.run((tx) =>
      tx
        .select()
        .from(confirmations)
        .where(and(mine(confirmations, h, userId), isNull(confirmations.withdrawnAt))),
    );
    if (!c) return false;
    if (c.account === digest) return true;
    if (c.account === null) {
      await lh.run((tx) =>
        tx.update(confirmations).set({ account: digest }).where(eq(confirmations.id, c.id)),
      );
      return true;
    }
    await withdrawConfirmation(lh, userId, 'other_account', now);
    await endPermission(lh, userId, 'other_account', now);
    return false;
  });
}

/** The permission that holds now, with what was used of it. */
export async function currentPermission(
  h: TenantHandle,
  userId: string,
  now: Date,
): Promise<Permission | null> {
  return h.run(async (tx) => {
    const [p] = await tx
      .select()
      .from(perms)
      .where(and(mine(perms, h, userId), isNull(perms.endedAt)));
    if (!p || p.expiresAt <= now) return null;
    const used = async (since?: Date) =>
      (
        await tx
          .select({ n: count() })
          .from(calls)
          .where(
            and(
              mine(calls, h, userId),
              // A day's limit holds across permissions, so a new one does not start it again.
              since ? gte(calls.startedAt, since) : eq(calls.permissionId, p.id),
            ),
          )
      )[0]!.n;
    return {
      id: p.id,
      confirmed_at: p.confirmedAt,
      model: p.model,
      max_calls: p.maxCalls,
      max_per_day: p.maxPerDay,
      expires_at: p.expiresAt,
      used: await used(),
      used_today: await used(new Date(now.getTime() - DAY)),
    };
  });
}

export async function givePermission(
  h: TenantHandle,
  userId: string,
  input: { model: string; max_calls: number; max_per_day: number; days: number },
  now: Date,
): Promise<string> {
  const whole = (n: number, most: number) => Number.isInteger(n) && n >= 1 && n <= most;
  const bad = [
    !whole(input.max_calls, MOST_CALLS) && 'max_calls',
    !whole(input.max_per_day, input.max_calls) && 'max_per_day',
    !whole(input.days, MOST_DAYS) && 'days',
    !/^[a-z0-9][a-z0-9.-]{0,60}$/.test(input.model) && 'model',
  ].filter((f): f is string => f !== false);
  if (bad.length)
    throw new LedgerValidationError(
      bad.map((field) => ({ field, code: 'out_of_range', message: `${field} is not allowed.` })),
    );
  return withUserLock(h, userId, async (lh) => {
    if (await currentPermission(lh, userId, now))
      throw new LedgerConflictError(
        'stale_revision',
        'There is a permission already. End it first.',
      );
    const said = await currentConfirmation(lh, userId, now);
    if (!said)
      throw new LedgerConflictError(
        'stale_revision',
        'There is no current word of the owner on their account. Confirm it first.',
      );
    await endPermission(lh, userId, 'expired', now);
    return lh.run(async (tx) => {
      const [row] = await tx
        .insert(perms)
        .values({
          tenantId: h.tenantId,
          userId,
          confirmedAt: said.said_at,
          model: input.model,
          maxCalls: input.max_calls,
          maxPerDay: input.max_per_day,
          expiresAt: new Date(now.getTime() + input.days * DAY),
        })
        .returning();
      return row!.id;
    });
  });
}

/** True when there was one to end. */
export async function endPermission(
  h: TenantHandle,
  userId: string,
  because: 'revoked' | 'expired' | 'credits_seen' | 'other_account',
  now: Date,
): Promise<boolean> {
  const rows = await h.run((tx) =>
    tx
      .update(perms)
      .set({ endedAt: now, endedBecause: because })
      .where(and(mine(perms, h, userId), isNull(perms.endedAt)))
      .returning({ id: perms.id }),
  );
  return rows.length > 0;
}

export type CallAbout = { observation_id: string } | { dossier_id: string } | { subject: string };
/** Counts one call, before it is made. A reason when the permission allows none. */
export async function takeCall(
  h: TenantHandle,
  userId: string,
  call: {
    key: string;
    prompt: string;
    /** What is read: the text of a posting, or the pages about an employer. */
    about: CallAbout;
    build: string;
    cli: string;
  },
  now: Date,
): Promise<{ id: string } | { reason: InferenceReason }> {
  return withUserLock(h, userId, async (lh) => {
    const p = await currentPermission(lh, userId, now);
    if (!p) return { reason: 'not_authorized' as const };
    if (p.used >= p.max_calls || p.used_today >= p.max_per_day)
      return { reason: 'limit_reached' as const };
    return lh.run(async (tx) => {
      const [row] = await tx
        .insert(calls)
        .values({
          tenantId: h.tenantId,
          userId,
          permissionId: p.id,
          key: call.key,
          prompt: call.prompt,
          observationId: 'observation_id' in call.about ? call.about.observation_id : null,
          dossierId: 'dossier_id' in call.about ? call.about.dossier_id : null,
          subject: 'subject' in call.about ? call.about.subject.slice(0, 200) : null,
          model: p.model,
          build: call.build,
          cli: call.cli,
          startedAt: now,
        })
        .returning();
      return { id: row!.id };
    });
  });
}
export async function settleCall(
  h: TenantHandle,
  userId: string,
  id: string,
  r: { outcome: InferenceReason | 'done'; elapsed_ms: number; issues?: readonly ReplyIssue[] },
): Promise<void> {
  // Checked once more here, so that nothing but codes can ever be kept.
  const issues = tidyIssues(r.issues ?? []);
  await h.run((tx) =>
    tx
      .update(calls)
      .set({
        outcome: r.outcome,
        elapsedMs: Math.round(r.elapsed_ms),
        issues: issues.length ? issues : null,
      })
      .where(and(mine(calls, h, userId), eq(calls.id, id))),
  );
}

/** What the operator is shown: counts and codes only. */
export async function inferenceStatus(h: TenantHandle, userId: string, now: Date) {
  const permission = await currentPermission(h, userId, now);
  const confirmation = await currentConfirmation(h, userId, now);
  return h.run(async (tx) => {
    const [last] = await tx
      .select()
      .from(perms)
      .where(mine(perms, h, userId))
      .orderBy(sql`coalesce(${perms.endedAt}, ${perms.expiresAt}) desc`)
      .limit(1);
    const byOutcome = await tx
      .select({ outcome: sql<string>`coalesce(${calls.outcome}, 'broke_off')`, n: count() })
      .from(calls)
      .where(mine(calls, h, userId))
      .groupBy(calls.outcome);
    const [done] = await tx
      .select({ at: calls.startedAt, model: calls.model })
      .from(calls)
      .where(and(mine(calls, h, userId), eq(calls.outcome, 'done')))
      .orderBy(desc(calls.startedAt))
      .limit(1);
    const paused = await tx
      .select({
        reason: sql<string>`${ops.reason}`,
        tried: sql<boolean>`${ops.attempts} > 0`,
        n: count(),
      })
      .from(ops)
      .where(and(mine(ops, h, userId), eq(ops.status, 'paused'), eq(ops.resumeRequested, false)))
      .groupBy(ops.reason, sql`${ops.attempts} > 0`);
    return {
      permission,
      confirmation,
      ended: permission ? null : last ? (last.endedBecause ?? 'expired') : null,
      calls: Object.fromEntries(byOutcome.map((r) => [r.outcome, r.n])),
      last_done: done ?? null,
      paused: paused.filter((p) => p.tried).map((p) => ({ reason: p.reason, count: p.n })),
    };
  });
}

/** The owner's word to try again everything that failed. Each gets one more attempt. */
export async function resumeAll(h: TenantHandle, userId: string): Promise<number> {
  const rows = await h.run((tx) =>
    tx
      .update(ops)
      .set({ resumeRequested: true, updatedAt: sql`now()` })
      .where(and(mine(ops, h, userId), eq(ops.status, 'paused'), sql`${ops.attempts} > 0`))
      .returning({ key: ops.key }),
  );
  return rows.length;
}

/** What failed for a reason that passes by itself. */
const PASSING: InferenceReason[] = ['timeout', 'execution_failed', 'interrupted', 'cancelled'];
/**
 * Lets the unattended work try again what failed: a few times and not at once, or, once the plan
 * has usage again, whatever stopped for want of it.
 */
export async function retryPassing(
  h: TenantHandle,
  userId: string,
  prompts: string[],
  now: Date,
): Promise<number> {
  const before = (minutes: number) => new Date(now.getTime() - minutes * 60_000);
  const rows = await h.run((tx) =>
    tx
      .update(ops)
      .set({ resumeRequested: true, updatedAt: now })
      .where(
        and(
          mine(ops, h, userId),
          eq(ops.status, 'paused'),
          eq(ops.resumeRequested, false),
          gte(ops.attempts, 1),
          or(
            and(eq(ops.reason, 'quota_exhausted'), lte(ops.updatedAt, before(30))),
            and(
              inArray(ops.prompt, prompts),
              or(
                and(inArray(ops.reason, PASSING), lt(ops.attempts, 5)),
                and(eq(ops.reason, 'invalid_result'), lt(ops.attempts, 3)),
              ),
              lte(ops.updatedAt, before(20)),
            ),
          ),
        ),
      )
      .returning({ key: ops.key }),
  );
  return rows.length;
}

/** One posting followed from its text to the decision, with nothing of the text itself. */
export interface LiveProof {
  lead_id: string;
  observation_id: string;
  text_sha256: string;
  calls: { prompt: string; at: Date; elapsed_ms: number | null }[];
  reading_id: string;
  facts: number;
  evaluation: number;
  before: string | null;
  after: string;
}

/**
 * The last posting whose decision rests on what a model read, through this build, this CLI and the
 * model that is permitted. Null after any of them changed: then it has to be shown again. Only a
 * finding that cites words of the model's own facts counts, not that a call was answered.
 */
export async function liveProof(
  h: TenantHandle,
  userId: string,
  now: { build: string; cli: string; model: string },
): Promise<LiveProof | null> {
  return h.run(async (tx) => {
    const done = await tx
      .select()
      .from(calls)
      .where(
        and(
          mine(calls, h, userId),
          eq(calls.build, now.build),
          eq(calls.cli, now.cli),
          eq(calls.model, now.model),
          eq(calls.outcome, 'done'),
        ),
      )
      .orderBy(desc(calls.startedAt));
    for (const observationId of new Set(done.flatMap((c) => c.observationId ?? []))) {
      const mineToo = done.filter((c) => c.observationId === observationId);
      const [x] = await tx
        .select()
        .from(leadExtractions)
        .where(
          and(
            eq(leadExtractions.tenantId, h.tenantId),
            eq(leadExtractions.userId, userId),
            eq(leadExtractions.observationId, observationId),
            // Kept after the calls, so a reading from before this build does not pass for its own.
            gte(leadExtractions.createdAt, mineToo.at(-1)!.startedAt),
            inArray(sql`${leadExtractions.body}->>'producer'`, [...SEMANTIC_READERS]),
          ),
        )
        .orderBy(desc(leadExtractions.revision))
        .limit(1);
      const facts = (x?.body as Extraction | undefined)?.annotations ?? [];
      if (!x || !facts.length) continue;
      const [at] = await tx
        .select({ lead: leadSources.leadId, sha256: leadObservations.sha256 })
        .from(leadObservations)
        .innerJoin(leadSources, eq(leadSources.id, leadObservations.sourceId))
        .where(
          and(eq(leadObservations.tenantId, h.tenantId), eq(leadObservations.id, observationId)),
        );
      const evals = await tx
        .select()
        .from(leadEvaluations)
        .where(
          and(
            eq(leadEvaluations.tenantId, h.tenantId),
            eq(leadEvaluations.userId, userId),
            eq(leadEvaluations.leadId, at!.lead),
          ),
        )
        .orderBy(asc(leadEvaluations.number));
      const i = evals.findIndex(
        (e) =>
          (e.input as { semantic?: Record<string, string> }).semantic?.[observationId] === x.id &&
          (e.result as EvaluationResult).sources.some((s) =>
            // The early screen rules a job out before the rest is looked at, and says so there.
            [...s.findings, ...(s.screening?.reasons ?? [])].some((f) =>
              f.evidence.some(
                (c) =>
                  'start' in c &&
                  c.snapshot_id === observationId &&
                  facts.some((a) => a.evidence.some((r) => r.start === c.start && r.end === c.end)),
              ),
            ),
          ),
      );
      if (i < 0) continue;
      const action = (e?: (typeof evals)[number]) =>
        e ? (e.result as EvaluationResult).action : null;
      return {
        lead_id: at!.lead,
        observation_id: observationId,
        text_sha256: at!.sha256!,
        calls: mineToo
          .map((c) => ({ prompt: c.prompt, at: c.startedAt, elapsed_ms: c.elapsedMs }))
          .reverse(),
        reading_id: x.id,
        facts: facts.length,
        evaluation: evals[i]!.number,
        before: action(evals[i - 1]),
        after: action(evals[i])!,
      };
    }
    return null;
  });
}
