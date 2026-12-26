/**
 * The owner's standing permission: what may be applied for and disclosed without asking each time.
 * There is none until the owner gives it, it ends by itself, and it covers only what it names. The
 * profile, the resume and the rules it was given under are part of it: when one changes, it covers
 * nothing until the owner gives it again.
 */
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { parseAtsJobUrl } from '@wma/shared';
import { GrantInput, PACKET_RULES } from '@wma/shared/application';
import { EVALUATION_RULESET } from '@wma/shared/evaluation';
import { DECISION_RULESET } from '@wma/shared/verification';
import type { TenantHandle, Tx } from '../client';
import type { LedgerDeps } from '../ledger';
import { canonicalJson } from '../ledger/util';
import { freezeManifest, loadManifest } from '../owner-profile';
import { withUserLock } from '../repos/locks';
import { applicationGrants, ledgerBlobs, ledgerEvidence } from '../schema';
import type { PacketBody } from './index';

const RULES = { packet: PACKET_RULES, evaluation: EVALUATION_RULESET, decision: DECISION_RULESET };
/** Kinds of forms this was tried with. */
const ROUTES = ['lever'];

export interface GrantBody {
  schema: 'woma.grant/1';
  rules: typeof RULES;
  routes: string[];
  employers: 'verified' | string[];
  item_ids: string[];
  resume: { evidence_id: string; sha256: string; display_name: string };
  /** Approved versions of every section of the profile, the criteria among them. */
  revisions: Record<string, string | null>;
}
type GrantRow = typeof applicationGrants.$inferSelect;
export type Misfit =
  | 'rules_changed'
  | 'profile_changed'
  | 'resume_changed'
  | 'route_not_covered'
  | 'employer_not_covered'
  | 'item_not_covered';

export class GrantError extends Error {
  constructor(readonly code: 'no_resume' | 'unknown_item') {
    super(`grant refused: ${code}`);
    this.name = 'GrantError';
  }
}

const mine = (h: TenantHandle, userId: string) =>
  and(eq(applicationGrants.tenantId, h.tenantId), eq(applicationGrants.userId, userId));
export const grantBody = (g: GrantRow) => g.body as GrantBody;

/** What keeps the grant from covering this packet today. Null when it does. */
export function misfit(
  g: GrantBody,
  b: PacketBody,
  now: { domain: string | null; revisions: Record<string, string | null> },
): Misfit | null {
  if (canonicalJson(g.rules) !== canonicalJson(RULES)) return 'rules_changed';
  if (canonicalJson(g.revisions) !== canonicalJson(now.revisions)) return 'profile_changed';
  if (g.resume.sha256 !== b.resume.sha256) return 'resume_changed';
  if (!g.routes.includes(parseAtsJobUrl(b.destination)?.ats ?? '')) return 'route_not_covered';
  if (g.employers !== 'verified' && !(now.domain && g.employers.includes(now.domain)))
    return 'employer_not_covered';
  const covered = new Set(g.item_ids);
  const given = b.entries.flatMap((e) => ('item_id' in e.authority ? [e.authority.item_id] : []));
  return given.every((i) => covered.has(i)) ? null : 'item_not_covered';
}

/** The grant that holds now, if any. */
export async function liveGrant(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  deps: LedgerDeps,
  id?: string,
): Promise<GrantRow | null> {
  const [g] = await tx
    .select()
    .from(applicationGrants)
    .where(
      and(
        mine(h, userId),
        isNull(applicationGrants.revokedAt),
        gt(applicationGrants.expiresAt, deps.now()),
        ...(id ? [eq(applicationGrants.id, id)] : []),
      ),
    )
    .orderBy(desc(applicationGrants.createdAt))
    .limit(1);
  return g ?? null;
}

const day = (d: Date) => d.toISOString().slice(0, 10);
async function newestResume(tx: Tx, h: TenantHandle, userId: string) {
  const [f] = await tx
    .select({
      evidence_id: ledgerEvidence.id,
      sha256: ledgerBlobs.sha256,
      display_name: ledgerEvidence.displayName,
    })
    .from(ledgerEvidence)
    .innerJoin(
      ledgerBlobs,
      and(
        eq(ledgerBlobs.tenantId, ledgerEvidence.tenantId),
        eq(ledgerBlobs.id, ledgerEvidence.blobId),
      ),
    )
    .where(
      and(
        eq(ledgerEvidence.tenantId, h.tenantId),
        eq(ledgerEvidence.userId, userId),
        eq(ledgerEvidence.label, 'resume'),
        eq(ledgerEvidence.mediaType, 'application/pdf'),
      ),
    )
    .orderBy(desc(ledgerEvidence.createdAt), desc(ledgerEvidence.id))
    .limit(1);
  return f ?? null;
}
/** The newest PDF the owner filed as a resume. Null when there is none. */
export const latestResume = (h: TenantHandle, userId: string): Promise<string | null> =>
  h.run(async (tx) => (await newestResume(tx, h, userId))?.evidence_id ?? null);

/** Everything a grant could name, for the owner to pick from. */
export async function grantOptions(h: TenantHandle, userId: string, deps: LedgerDeps) {
  const m = await freezeManifest(h, userId, day(deps.now()));
  const { items } = await loadManifest(h, userId, m.id);
  return {
    revisions: m.revisions as Record<string, string | null>,
    resume: await h.run((tx) => newestResume(tx, h, userId)),
    items: [
      ...items.facts.flatMap((f) =>
        f.kind === 'identity' && f.state === 'stated'
          ? [{ id: f.id, asks: f.field as string, value: f.value }]
          : [],
      ),
      ...items.answers.flatMap((a) =>
        a.state === 'stated' && a.question && a.answer !== null
          ? [{ id: a.id, asks: a.question, value: a.answer }]
          : [],
      ),
    ],
  };
}

/** Gives the permission. It replaces the one before. */
export async function grant(h: TenantHandle, userId: string, raw: unknown, deps: LedgerDeps) {
  const input = GrantInput.parse(raw);
  const can = await grantOptions(h, userId, deps);
  if (!can.resume) throw new GrantError('no_resume');
  if (!input.item_ids.every((i) => can.items.some((x) => x.id === i)))
    throw new GrantError('unknown_item');
  const now = deps.now();
  const body: GrantBody = {
    schema: 'woma.grant/1',
    rules: RULES,
    routes: ROUTES,
    employers: input.employers,
    item_ids: input.item_ids,
    resume: can.resume,
    revisions: can.revisions,
  };
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      await endGrants(tx, h, userId, now);
      const [g] = await tx
        .insert(applicationGrants)
        .values({
          tenantId: h.tenantId,
          userId,
          body,
          perDay: input.per_day,
          expiresAt: new Date(now.getTime() + input.days * 24 * 3600_000),
        })
        .returning();
      return grantView(g!);
    }),
  );
}
const endGrants = (tx: Tx, h: TenantHandle, userId: string, now: Date) =>
  tx
    .update(applicationGrants)
    .set({ revokedAt: now })
    .where(and(mine(h, userId), isNull(applicationGrants.revokedAt)));
/** Ends it at once, also for an application that is being filled in. */
export async function revokeGrant(h: TenantHandle, userId: string, deps: LedgerDeps) {
  await withUserLock(h, userId, (lh) => lh.run((tx) => endGrants(tx, h, userId, deps.now())));
}
const grantView = (g: GrantRow) => ({
  id: g.id,
  per_day: g.perDay,
  created_at: g.createdAt.toISOString(),
  expires_at: g.expiresAt.toISOString(),
  body: grantBody(g),
});
/** The grant that holds now, and whether the profile and rules are still those it was given under. */
export async function currentGrant(h: TenantHandle, userId: string, deps: LedgerDeps) {
  const g = await h.run((tx) => liveGrant(tx, h, userId, deps));
  if (!g) return null;
  const m = await freezeManifest(h, userId, day(deps.now()));
  const b = grantBody(g);
  const covers =
    canonicalJson(b.revisions) === canonicalJson(m.revisions) &&
    canonicalJson(b.rules) === canonicalJson(RULES);
  return { ...grantView(g), covers };
}
