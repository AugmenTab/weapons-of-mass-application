/**
 * Passes without the owner: one after each discovery run, by one worker at a time. What became of
 * every opening is kept, so that the owner can find each one, and so that openings that wait for
 * something do not take the turn of the others.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gt, inArray, isNull, ne, notInArray, or } from 'drizzle-orm';
import type { TenantHandle, Tx } from '../client';
import type { LedgerDeps } from '../ledger';
import { withUserLock } from '../repos/locks';
import {
  applicationAttempts,
  applicationRuns,
  applicationVisits,
  discoveryRuns,
  leads,
  openings,
  organizations,
} from '../schema';

/** A pass that was not heard of for this long is taken over. */
const LEASE_MS = 15 * 60_000;
/** One not visited again for this long is not verified any more, or gone. */
const WAITING_MS = 14 * 24 * 3600_000;
/** These ended a visit before it was the turn of the opening. */
const NO_TURN = ['daily limit', 'stopped'];

/** The token says whose turn it is. After a takeover the earlier one opens nothing any more. */
export interface PassHold {
  id: string;
  token: string;
}
export interface Visit {
  lead_id: string;
  opening_id: string | null;
  packet_id: string | null;
  /** The state of the attempt, or why there was none. */
  result: string;
  why: string | null;
  /** The questions it is about. Never what would be answered. */
  asks: string[];
}

const own = (h: TenantHandle, userId: string) =>
  and(eq(applicationRuns.tenantId, h.tenantId), eq(applicationRuns.userId, userId));
const visitsOf = (h: TenantHandle, userId: string) =>
  and(eq(applicationVisits.tenantId, h.tenantId), eq(applicationVisits.userId, userId));

/**
 * The pass after the newest finished discovery run, for one worker. Null when it was made, another
 * worker is at one, or nothing was read yet.
 */
export async function claimPass(
  h: TenantHandle,
  userId: string,
  deps: LedgerDeps,
): Promise<PassHold | null> {
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const [run] = await tx
        .select({ id: discoveryRuns.id })
        .from(discoveryRuns)
        .where(
          and(
            eq(discoveryRuns.tenantId, h.tenantId),
            eq(discoveryRuns.userId, userId),
            inArray(discoveryRuns.status, ['finished', 'partial']),
          ),
        )
        .orderBy(desc(discoveryRuns.startedAt), desc(discoveryRuns.id))
        .limit(1);
      if (!run) return null;
      const now = deps.now();
      const open = await tx
        .select()
        .from(applicationRuns)
        .where(and(own(h, userId), isNull(applicationRuns.finishedAt)));
      const until = (r: (typeof open)[number]) =>
        r.leaseUntil?.getTime() ?? r.startedAt.getTime() + LEASE_MS;
      if (open.some((r) => until(r) > now.getTime())) return null;
      // Whoever had one of these and wakes up finds it taken, also when the pass is another one.
      await tx
        .update(applicationRuns)
        .set({ leaseToken: null })
        .where(and(own(h, userId), isNull(applicationRuns.finishedAt)));
      const lease = { leaseToken: randomUUID(), leaseUntil: new Date(now.getTime() + LEASE_MS) };
      const [row] = await tx
        .insert(applicationRuns)
        .values({
          tenantId: h.tenantId,
          userId,
          discoveryRunId: run.id,
          startedAt: now,
          ...lease,
        })
        .onConflictDoUpdate({
          target: [
            applicationRuns.tenantId,
            applicationRuns.userId,
            applicationRuns.discoveryRunId,
          ],
          set: lease,
          setWhere: isNull(applicationRuns.finishedAt),
        })
        .returning({ id: applicationRuns.id });
      return row ? { id: row.id, token: lease.leaseToken } : null;
    }),
  );
}
async function hold(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  pass: PassHold,
  set: Partial<typeof applicationRuns.$inferInsert>,
): Promise<boolean> {
  const rows = await tx
    .update(applicationRuns)
    .set(set)
    .where(
      and(
        own(h, userId),
        eq(applicationRuns.id, pass.id),
        eq(applicationRuns.leaseToken, pass.token),
        isNull(applicationRuns.finishedAt),
      ),
    )
    .returning({ id: applicationRuns.id });
  return rows.length === 1;
}
const longer = (deps: LedgerDeps) => ({ leaseUntil: new Date(deps.now().getTime() + LEASE_MS) });
/** Asks whether the pass is still this worker's, and keeps it for longer. False: stop at once. */
export const keepPass = (h: TenantHandle, userId: string, pass: PassHold, deps: LedgerDeps) =>
  h.run((tx) => hold(tx, h, userId, pass, longer(deps)));
/** Writes down what became of one opening. False when the pass is not this worker's any more. */
export const noteVisit = (
  h: TenantHandle,
  userId: string,
  pass: PassHold,
  v: Visit,
  deps: LedgerDeps,
): Promise<boolean> =>
  h.run(async (tx) => {
    if (!(await hold(tx, h, userId, pass, longer(deps)))) return false;
    await tx.insert(applicationVisits).values({
      tenantId: h.tenantId,
      userId,
      runId: pass.id,
      leadId: v.lead_id,
      openingId: v.opening_id,
      packetId: v.packet_id,
      result: v.result,
      why: v.why,
      asks: v.asks.map((a) => a.slice(0, 300)),
      at: deps.now(),
    });
    return true;
  });
/** `counts` is what no single opening shows, such as how many were verified. */
export const finishPass = (
  h: TenantHandle,
  userId: string,
  pass: PassHold,
  counts: Record<string, number>,
  deps: LedgerDeps,
): Promise<boolean> =>
  h.run((tx) => hold(tx, h, userId, pass, { finishedAt: deps.now(), counts, leaseToken: null }));

/** When each opening had its last turn, by opening, or by lead when its opening was not known. */
export async function lastTurns(h: TenantHandle, userId: string) {
  const rows = await h.run((tx) =>
    tx
      .select()
      .from(applicationVisits)
      .where(
        and(
          visitsOf(h, userId),
          or(isNull(applicationVisits.why), notInArray(applicationVisits.why, NO_TURN)),
        ),
      )
      .orderBy(asc(applicationVisits.at), asc(applicationVisits.id)),
  );
  return new Map(
    rows.map((v) => [v.openingId ?? v.leadId, { at: v.at.getTime(), pass: v.runId }] as const),
  );
}

/** The last visit of each opening, newest first. */
const newestOf = <T extends { openingId: string | null; leadId: string }>(rows: T[]): T[] => {
  const seen = new Set<string>();
  return rows.filter((v) => {
    const key = v.openingId ?? v.leadId;
    return !seen.has(key) && seen.add(key);
  });
};
export async function latestPass(h: TenantHandle, userId: string) {
  return h.run(async (tx) => {
    const [r] = await tx
      .select()
      .from(applicationRuns)
      .where(own(h, userId))
      .orderBy(desc(applicationRuns.startedAt))
      .limit(1);
    if (!r) return null;
    const visits = await tx
      .select()
      .from(applicationVisits)
      .where(and(visitsOf(h, userId), eq(applicationVisits.runId, r.id)))
      .orderBy(desc(applicationVisits.at), desc(applicationVisits.id));
    const counts = { ...(r.counts as Record<string, number>) };
    for (const v of newestOf(visits)) counts[v.result] = (counts[v.result] ?? 0) + 1;
    return {
      started_at: r.startedAt.toISOString(),
      finished_at: r.finishedAt?.toISOString() ?? null,
      counts,
    };
  });
}

/** Every opening that a pass could not send, with the reason, until it is sent some way. */
export async function waitingOpenings(h: TenantHandle, userId: string, deps: LedgerDeps) {
  return h.run(async (tx) => {
    const rows = await tx
      .select({
        openingId: applicationVisits.openingId,
        leadId: applicationVisits.leadId,
        packetId: applicationVisits.packetId,
        result: applicationVisits.result,
        why: applicationVisits.why,
        asks: applicationVisits.asks,
        at: applicationVisits.at,
        label: leads.label,
        title: openings.title,
        employer: organizations.name,
      })
      .from(applicationVisits)
      .innerJoin(
        leads,
        and(eq(leads.tenantId, applicationVisits.tenantId), eq(leads.id, applicationVisits.leadId)),
      )
      .leftJoin(
        openings,
        and(
          eq(openings.tenantId, applicationVisits.tenantId),
          eq(openings.id, applicationVisits.openingId),
        ),
      )
      .leftJoin(
        organizations,
        and(
          eq(organizations.tenantId, openings.tenantId),
          eq(organizations.id, openings.organizationId),
        ),
      )
      .where(
        and(
          visitsOf(h, userId),
          gt(applicationVisits.at, new Date(deps.now().getTime() - WAITING_MS)),
        ),
      )
      .orderBy(desc(applicationVisits.at), desc(applicationVisits.id));
    const tried = await tx
      .select({ id: applicationAttempts.openingId })
      .from(applicationAttempts)
      .where(
        and(
          eq(applicationAttempts.tenantId, h.tenantId),
          eq(applicationAttempts.userId, userId),
          ne(applicationAttempts.state, 'not_sent'),
        ),
      );
    const done = new Set(tried.map((t) => t.id));
    return newestOf(rows)
      .filter((v) => !(v.openingId && done.has(v.openingId)))
      .map((v) => ({
        lead_id: v.leadId,
        packet_id: v.packetId,
        title: v.title ?? v.label,
        employer: v.employer,
        result: v.result,
        why: v.why,
        asks: v.asks as string[],
        at: v.at.toISOString(),
      }));
  });
}
