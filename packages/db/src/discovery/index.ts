/**
 * Discovery runs and what they leave behind. Everything found goes through the ordinary lead
 * functions, so it is redacted, dated and judged like a lead added by hand. Nothing here reads the
 * network, decides on a job or writes the ledger.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNotNull, max, min } from 'drizzle-orm';
import { dedupeKey, type AtsId, type BoardRegion } from '@wma/shared';
import type { LeadContext } from '@wma/shared/evaluation';
import type { SourceRole } from '@wma/shared/screening';
import { redact } from '@wma/shared/verification';
import type { TenantHandle, Tx } from '../client';
import { createLead, insertObservation, type LeadDeps } from '../leads';
import { sha256Hex } from '../ledger/util';
import { newestText, type Basis } from '../verification/by-rule';
import { withUserLock } from '../repos/locks';
import {
  discoveryAliases,
  discoveryOutcomes,
  discoveryReceipts,
  discoveryRuns,
  leadObservations,
  leads,
  leadSources,
} from '../schema';

/** Renewed with every source that is saved. After it, another run may take over. */
export const RUN_LEASE_MS = 15 * 60_000;
/** Tries at one slot, so a run that keeps crashing does not start forever. */
export const MAX_SLOT_TRIES = 3;

const mine = (
  t:
    | typeof discoveryRuns
    | typeof discoveryOutcomes
    | typeof discoveryAliases
    | typeof discoveryReceipts
    | typeof leadSources
    | typeof leads,
  h: TenantHandle,
  userId: string,
) => and(eq(t.tenantId, h.tenantId), eq(t.userId, userId));

export interface BoardId {
  ats: AtsId;
  slug: string;
  region: BoardRegion;
}
export const boardKey = (b: BoardId) =>
  `${b.ats}${b.region ? `-${b.region}` : ''}:${b.slug.toLowerCase()}`;
export function readBoardKey(key: string): BoardId | null {
  const m = /^(ashby|greenhouse|lever)(?:-(eu))?:(.+)$/.exec(key);
  return m && { ats: m[1] as AtsId, region: (m[2] ?? '') as BoardRegion, slug: m[3]! };
}

export interface Run {
  id: string;
  token: string;
}
export type Claim =
  { run: Run; recovered: boolean } | { run: null; because: 'running' | 'done' | 'given_up' };

/** One run at a time, and one finished run per slot, however many triggers fire at once. */
export async function claimRun(
  h: TenantHandle,
  userId: string,
  slot: string | null,
  deps: LeadDeps,
): Promise<Claim> {
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx): Promise<Claim> => {
      const now = deps.now();
      const [busy] = await tx
        .select()
        .from(discoveryRuns)
        .where(and(mine(discoveryRuns, h, userId), eq(discoveryRuns.status, 'running')));
      if (busy && busy.leaseUntil > now) return { run: null, because: 'running' };
      if (busy) {
        await tx
          .update(discoveryRuns)
          .set({ status: 'abandoned', finishedAt: now })
          .where(and(mine(discoveryRuns, h, userId), eq(discoveryRuns.id, busy.id)));
      }
      if (slot !== null) {
        const before = await tx
          .select()
          .from(discoveryRuns)
          .where(and(mine(discoveryRuns, h, userId), eq(discoveryRuns.slot, slot)));
        if (before.some((r) => r.status === 'finished' || r.status === 'partial'))
          return { run: null, because: 'done' };
        if (before.filter((r) => r.status !== 'stopped').length >= MAX_SLOT_TRIES)
          return { run: null, because: 'given_up' };
      }
      const token = randomUUID();
      const [row] = await tx
        .insert(discoveryRuns)
        .values({
          tenantId: h.tenantId,
          userId,
          slot,
          leaseToken: token,
          leaseUntil: new Date(now.getTime() + RUN_LEASE_MS),
          startedAt: now,
        })
        .returning();
      return { run: { id: row!.id, token }, recovered: !!busy };
    }),
  );
}

export class RunLostError extends Error {
  constructor() {
    super('another run took over');
    this.name = 'RunLostError';
  }
}

/** Everything a run writes happens while it still holds its claim. */
async function held(tx: Tx, h: TenantHandle, userId: string, run: Run, now: Date) {
  const here = and(mine(discoveryRuns, h, userId), eq(discoveryRuns.id, run.id));
  const [r] = await tx.select().from(discoveryRuns).where(here);
  if (!r || r.status !== 'running' || r.leaseToken !== run.token || r.leaseUntil <= now)
    throw new RunLostError();
  await tx
    .update(discoveryRuns)
    .set({ leaseUntil: new Date(now.getTime() + RUN_LEASE_MS) })
    .where(here);
}

/** Says a run is still at work between two sources. Fails once another took over. */
export async function keepRun(h: TenantHandle, userId: string, run: Run, deps: LeadDeps) {
  await withUserLock(h, userId, (lh) => lh.run((tx) => held(tx, h, userId, run, deps.now())));
}

export async function finishRun(
  h: TenantHandle,
  userId: string,
  run: Run,
  status: 'finished' | 'partial' | 'stopped' | 'failed',
  deps: LeadDeps,
): Promise<void> {
  await withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const now = deps.now();
      await held(tx, h, userId, run, now);
      await tx
        .update(discoveryRuns)
        .set({ status, finishedAt: now })
        .where(and(mine(discoveryRuns, h, userId), eq(discoveryRuns.id, run.id)));
    }),
  );
}

/** One posting as a source gave it. */
export interface Sighting {
  /** `dedupeKey` of its address, which leads and the application history use as well. */
  key: string;
  board: string | null;
  url: string;
  label: string;
  role: SourceRole;
  channel: LeadContext['channel'];
  method: 'api' | 'email' | 'search';
  /** Null for a mere reference: somebody named the posting, and its text is not known. */
  text: string | null;
  /** Why the text of a reference is not known. */
  gap?: 'not_found' | 'error';
  /** The board lists it, but without its text. */
  incomplete?: boolean;
}
export type Change = 'new' | 'changed' | 'missing' | 'unresolved';
/** What judging came to, for the leads worth naming. */
export type Verdict = 'verified' | 'yours';
export interface Item {
  lead_id: string;
  what: Change | Verdict;
}
export interface SourceReport {
  source: string;
  status: 'ok' | 'partial' | 'failed' | 'stale' | 'missing';
  detail: string | null;
  sightings: Sighting[];
  /**
   * Every posting of this board, when the whole of it was read. Known ones that are not here are
   * missing. Null when that cannot be said: a failed or partial look proves nothing.
   */
  listed?: { board: string; keys: string[] } | null;
  /** Seen but not worth a lead, for the count only. */
  passed_over?: number;
  receipts?: string[];
  extra?: Record<string, number>;
  /** Leads named by a step that finds nothing new itself. */
  items?: Item[];
}
export type Counts = Record<string, number>;

const MISSING_IS_NO_PROOF = 'not_found' as const;

/**
 * Saves what one source answered, in one transaction: leads, texts, aliases and the outcome. The
 * same text again adds nothing. A changed or missing one is a new look at its source, so every
 * decision that rested on the old text has to be made again. What was read only in part replaces no
 * text that is already here: it is counted as `held` until the source can be read in full. `current`
 * names the postings whose text the source gave just now, each with the saved text that is the same.
 * Null where another one is the newest: the owner's, which stays, and is not what the source says.
 */
export async function saveReport(
  h: TenantHandle,
  userId: string,
  run: Run,
  report: SourceReport,
  deps: LeadDeps,
): Promise<{ counts: Counts; items: Item[]; current: Map<string, Basis | null> }> {
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const now = deps.now();
      await held(tx, h, userId, run, now);
      const counts: Counts = {
        new: 0,
        unchanged: 0,
        changed: 0,
        missing: 0,
        unresolved: 0,
        held: 0,
        passed_over: report.passed_over ?? 0,
        ...report.extra,
      };
      const items: Item[] = [...(report.items ?? [])];
      const current = new Map<string, Basis | null>();
      const compare = async (key: string, sourceId: string, sha: string) => {
        const o = await newestText(tx, h, userId, sourceId);
        const same = o?.sha256 === sha;
        current.set(key, same ? { source_id: sourceId, observation_id: o.id, sha256: sha } : null);
      };
      const aliases = new Map(
        (
          await tx
            .select({ a: discoveryAliases, leadId: leadSources.leadId })
            .from(discoveryAliases)
            .innerJoin(
              leadSources,
              and(
                eq(leadSources.tenantId, discoveryAliases.tenantId),
                eq(leadSources.id, discoveryAliases.sourceId),
              ),
            )
            .where(mine(discoveryAliases, h, userId))
        ).map((r) => [r.a.key, r]),
      );
      const count = (what: Change, lead_id: string) => {
        counts[what]! += 1;
        items.push({ lead_id, what });
      };
      const look = (
        sourceId: string,
        key: string,
        o: { text: string } | { outcome: 'not_found' | 'error' },
        method: Sighting['method'],
      ) =>
        insertObservation(
          tx,
          h,
          userId,
          sourceId,
          { request_key: `found.${run.id}.${sha256Hex(key).slice(0, 24)}`, method, ...o },
          deps,
        );
      const hasText = async (sourceId: string) =>
        (
          await tx
            .select({ id: leadObservations.id })
            .from(leadObservations)
            .where(
              and(
                eq(leadObservations.tenantId, h.tenantId),
                eq(leadObservations.sourceId, sourceId),
                eq(leadObservations.kind, 'capture'),
              ),
            )
            .limit(1)
        ).length > 0;
      const whole = report.status === 'ok';
      const known = report.sightings.some((s) => !aliases.has(s.key))
        ? await byHand(tx, h, userId)
        : new Map<string, { sourceId: string; leadId: string }>();

      for (const s of new Map(report.sightings.map((x) => [x.key, x])).values()) {
        const sha = s.text === null ? null : sha256Hex(redact(s.text).text);
        const alias = aliases.get(s.key);
        if (alias) {
          const { a, leadId } = alias;
          const update = { lastSeenAt: now } as Partial<typeof discoveryAliases.$inferInsert>;
          // Without a text from here to compare with, one that is there is the owner's.
          const theirs = a.contentSha256 === null && (await hasText(a.sourceId));
          const text = theirs || a.contentSha256 !== null;
          // Being on the board is one thing, having read its text in full another.
          if (a.state === 'unresolved' && (s.text !== null || s.incomplete)) {
            Object.assign(update, { state: 'listed', board: s.board });
          }
          const fresh = s.text !== null && (a.state !== 'listed' || a.contentSha256 !== sha);
          const behind = text && (s.incomplete || (fresh && !whole));
          if (behind) counts.held! += 1;
          else if (fresh) {
            // The owner's text stays until the board says something else than it does now.
            if (theirs && a.state !== 'missing') counts.unchanged! += 1;
            else {
              await look(a.sourceId, s.key, { text: s.text! }, s.method);
              count('changed', leadId);
            }
            Object.assign(update, { state: 'listed', contentSha256: sha, board: s.board });
          } else if (!text) count('unresolved', leadId);
          else counts.unchanged! += 1;
          await tx
            .update(discoveryAliases)
            .set(update)
            .where(and(mine(discoveryAliases, h, userId), eq(discoveryAliases.id, a.id)));
          if (sha !== null && !behind) await compare(s.key, a.sourceId, sha);
          continue;
        }
        const own = known.get(s.key);
        const at = own ?? (await addFound(lh, tx, userId, s, deps));
        // A lead the owner added keeps the text they chose until the board says something else.
        const text = own ? await hasText(own.sourceId) : false;
        if (!text && s.text !== null) {
          await look(at.sourceId, s.key, { text: s.text }, s.method);
        } else if (s.gap && (!text || s.gap === 'not_found')) {
          // A whole board without it says something about the owner's lead too.
          await look(at.sourceId, s.key, { outcome: s.gap }, s.method);
        }
        // What the owner's text is compared with later has to come from a full read.
        const base = s.text !== null && (!text || whole);
        if (base) await compare(s.key, at.sourceId, sha!);
        await tx.insert(discoveryAliases).values({
          tenantId: h.tenantId,
          userId,
          key: s.key,
          board: s.board,
          sourceId: at.sourceId,
          state:
            s.text !== null || s.incomplete
              ? 'listed'
              : s.gap === 'not_found'
                ? 'missing'
                : 'unresolved',
          contentSha256: base ? sha : null,
          firstSeenAt: now,
          lastSeenAt: now,
        });
        if (text && s.gap === 'not_found') count('missing', at.leadId);
        else if (text) counts.unchanged! += 1;
        else count(s.text === null ? 'unresolved' : own ? 'changed' : 'new', at.leadId);
      }

      if (report.listed) {
        const here = new Set(report.listed.keys);
        for (const { a, leadId } of aliases.values()) {
          if (a.board !== report.listed.board || a.state === 'missing' || here.has(a.key)) continue;
          await look(a.sourceId, a.key, { outcome: MISSING_IS_NO_PROOF }, 'api');
          await tx
            .update(discoveryAliases)
            .set({ state: 'missing' })
            .where(and(mine(discoveryAliases, h, userId), eq(discoveryAliases.id, a.id)));
          count('missing', leadId);
        }
      }
      for (const digest of new Set(report.receipts)) {
        await tx
          .insert(discoveryReceipts)
          .values({ tenantId: h.tenantId, userId, digest, runId: run.id })
          .onConflictDoNothing();
      }
      await tx.insert(discoveryOutcomes).values({
        tenantId: h.tenantId,
        userId,
        runId: run.id,
        source: report.source,
        status: report.status,
        detail: report.detail,
        counts,
        items,
      });
      return { counts, items, current };
    }),
  );
}

/** Postings on leads that are already here, by the same name discovery gives them. */
async function byHand(tx: Tx, h: TenantHandle, userId: string) {
  const rows = await tx
    .select()
    .from(leadSources)
    .where(
      and(
        mine(leadSources, h, userId),
        eq(leadSources.purpose, 'listing'),
        eq(leadSources.locatorKind, 'url'),
      ),
    )
    .orderBy(desc(leadSources.createdAt), desc(leadSources.id));
  return new Map(
    rows.map((s) => [dedupeKey({ url: s.locator }), { sourceId: s.id, leadId: s.leadId }] as const),
  );
}

async function addFound(lh: TenantHandle, tx: Tx, userId: string, s: Sighting, deps: LeadDeps) {
  const { id } = await createLead(
    lh,
    userId,
    {
      request_key: `found.${sha256Hex(s.key).slice(0, 40)}`,
      label: s.label.slice(0, 200),
      context: {
        type: 'employment',
        variant: 'primary',
        engagement: 'employee',
        channel: s.channel,
      },
      source: { role: s.role, url: s.url },
    },
    deps,
  );
  const [source] = await tx
    .select()
    .from(leadSources)
    .where(and(mine(leadSources, lh, userId), eq(leadSources.leadId, id)))
    .orderBy(asc(leadSources.createdAt), asc(leadSources.id))
    .limit(1);
  return { sourceId: source!.id, leadId: id };
}

/** Postings being followed on a board, so they are read again whatever their title says now. */
export async function followed(h: TenantHandle, userId: string) {
  const rows = await h.run((tx) =>
    tx
      .select({ key: discoveryAliases.key, board: discoveryAliases.board })
      .from(discoveryAliases)
      .where(and(mine(discoveryAliases, h, userId), isNotNull(discoveryAliases.board))),
  );
  return rows as { key: string; board: string }[];
}

/**
 * Since when each board has been waiting: its last look, or the run that first named it. The longest
 * wait is served first, so with more boards than one run reads, every one still gets its turn.
 */
export async function boardsWaiting(h: TenantHandle, userId: string): Promise<Map<string, number>> {
  return h.run(async (tx) => {
    const runs = (
      await tx
        .select({ at: discoveryRuns.startedAt })
        .from(discoveryRuns)
        .where(mine(discoveryRuns, h, userId))
        .orderBy(desc(discoveryRuns.startedAt))
    ).map((r) => r.at.getTime());
    const named = await tx
      .select({ board: discoveryAliases.board, at: min(discoveryAliases.firstSeenAt) })
      .from(discoveryAliases)
      .where(and(mine(discoveryAliases, h, userId), isNotNull(discoveryAliases.board)))
      .groupBy(discoveryAliases.board);
    const looked = await tx
      .select({ board: discoveryOutcomes.source, at: max(discoveryRuns.startedAt) })
      .from(discoveryOutcomes)
      .innerJoin(
        discoveryRuns,
        and(
          eq(discoveryRuns.tenantId, discoveryOutcomes.tenantId),
          eq(discoveryRuns.id, discoveryOutcomes.runId),
        ),
      )
      .where(mine(discoveryOutcomes, h, userId))
      .groupBy(discoveryOutcomes.source);
    // Named in a run and not read in it comes before those the same run did read.
    const first = named.map(({ board, at }) => {
      const t = at!.getTime();
      return [board!, (runs.find((x) => x <= t) ?? t) - 0.5] as const;
    });
    return new Map([...first, ...looked.map((l) => [l.board, l.at!.getTime()] as const)]);
  });
}

/** Postings that were there when their board was last read, with the lead each belongs to. */
export async function listed(h: TenantHandle, userId: string) {
  return h.run((tx) =>
    tx
      .select({
        key: discoveryAliases.key,
        board: discoveryAliases.board,
        seen: discoveryAliases.lastSeenAt,
        source_id: leadSources.id,
        lead_id: leadSources.leadId,
      })
      .from(discoveryAliases)
      .innerJoin(
        leadSources,
        and(
          eq(leadSources.tenantId, discoveryAliases.tenantId),
          eq(leadSources.id, discoveryAliases.sourceId),
        ),
      )
      .where(and(mine(discoveryAliases, h, userId), eq(discoveryAliases.state, 'listed')))
      .orderBy(asc(discoveryAliases.firstSeenAt), asc(discoveryAliases.key)),
  );
}

/** Which of these messages were read before. */
export async function readBefore(h: TenantHandle, userId: string, digests: string[]) {
  if (!digests.length) return new Set<string>();
  const rows = await h.run((tx) =>
    tx
      .select({ digest: discoveryReceipts.digest })
      .from(discoveryReceipts)
      .where(and(mine(discoveryReceipts, h, userId), inArray(discoveryReceipts.digest, digests))),
  );
  return new Set(rows.map((r) => r.digest));
}

export interface RunView {
  id: string;
  slot: string | null;
  status: string;
  started_at: string;
  finished_at: string | null;
  sources: {
    source: string;
    status: SourceReport['status'];
    detail: string | null;
    counts: Counts;
    items: (Item & { label: string })[];
  }[];
}

/** The latest runs with what each source answered, newest first. */
export async function latestRuns(h: TenantHandle, userId: string, n = 5): Promise<RunView[]> {
  return h.run(async (tx) => {
    const runs = await tx
      .select()
      .from(discoveryRuns)
      .where(mine(discoveryRuns, h, userId))
      .orderBy(desc(discoveryRuns.startedAt), desc(discoveryRuns.id))
      .limit(n);
    if (!runs.length) return [];
    const outcomes = await tx
      .select()
      .from(discoveryOutcomes)
      .where(
        and(
          mine(discoveryOutcomes, h, userId),
          inArray(
            discoveryOutcomes.runId,
            runs.map((r) => r.id),
          ),
        ),
      )
      .orderBy(asc(discoveryOutcomes.source));
    const ids = [...new Set(outcomes.flatMap((o) => (o.items as Item[]).map((i) => i.lead_id)))];
    const labels = new Map(
      ids.length
        ? (
            await tx
              .select({ id: leads.id, label: leads.label })
              .from(leads)
              .where(and(mine(leads, h, userId), inArray(leads.id, ids)))
          ).map((l) => [l.id, l.label])
        : [],
    );
    return runs.map((r) => ({
      id: r.id,
      slot: r.slot,
      status: r.status,
      started_at: r.startedAt.toISOString(),
      finished_at: r.finishedAt?.toISOString() ?? null,
      sources: outcomes
        .filter((o) => o.runId === r.id)
        .map((o) => ({
          source: o.source,
          status: o.status as SourceReport['status'],
          detail: o.detail,
          counts: o.counts as Counts,
          items: (o.items as Item[]).map((i) => ({ ...i, label: labels.get(i.lead_id) ?? '' })),
        })),
    }));
  });
}
