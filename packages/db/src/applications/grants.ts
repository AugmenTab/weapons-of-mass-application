/**
 * The owner's standing permission: what may be applied for and disclosed without asking each time.
 * There is none until the owner gives it, it ends by itself, and it covers only what it names. The
 * profile, the resume and the rules it was given under are part of it: when one changes, it covers
 * nothing until the owner gives it again.
 */
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import { parseAtsJobUrl } from '@wma/shared';
import { GrantInput, PACKET_RULES, type GrantItem } from '@wma/shared/application';
import { EVALUATION_RULESET } from '@wma/shared/evaluation';
import { DECISION_RULESET } from '@wma/shared/verification';
import type { TenantHandle, Tx } from '../client';
import type { LedgerDeps } from '../ledger';
import { canonicalJson, sha256Hex } from '../ledger/util';
import { freezeManifest, loadManifest } from '../owner-profile';
import { withUserLock } from '../repos/locks';
import { applicationGrants, ledgerBlobs, ledgerEvidence } from '../schema';
import type { PacketBody } from './index';

const RULES = { packet: PACKET_RULES, evaluation: EVALUATION_RULESET, decision: DECISION_RULESET };
/** Kinds of forms this was tried with. */
const ROUTES = ['lever'];

/** `/1` named items without their section, so it cannot say which one was meant. It covers nothing. */
const GRANT_SCHEMA = 'woma.grant/2';
export interface GrantBody {
  schema: typeof GRANT_SCHEMA;
  rules: typeof RULES;
  routes: string[];
  employers: 'verified' | string[];
  items: GrantItem[];
  resume: ResumeFile;
  /** Approved versions of every section of the profile, the criteria among them. */
  revisions: Record<string, string | null>;
}
interface ResumeFile {
  evidence_id: string;
  sha256: string;
  /** The employer sees it, so the same file under another name is another one. */
  display_name: string;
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
  constructor(readonly code: 'no_resume' | 'unknown_item' | 'options_changed') {
    super(`grant refused: ${code}`);
    this.name = 'GrantError';
  }
}

const mine = (h: TenantHandle, userId: string) =>
  and(eq(applicationGrants.tenantId, h.tenantId), eq(applicationGrants.userId, userId));
export const grantBody = (g: GrantRow) => g.body as GrantBody;

/** What a grant rests on beside the job: the profile and the resume as they are now. */
export interface Basis {
  revisions: Record<string, string | null>;
  resume: ResumeFile | null;
}
export async function basis(h: TenantHandle, userId: string, deps: LedgerDeps): Promise<Basis> {
  const { revisions } = await freezeManifest(h, userId, day(deps.now()));
  return { revisions, resume: await h.run((tx) => newestResume(tx, h, userId)) };
}
const same = (a: unknown, b: unknown) => canonicalJson(a) === canonicalJson(b);
/** Why the grant covers nothing at all any more. The page, the pass and every send ask this. */
export function lapsed(g: GrantBody, now: Basis): Misfit | null {
  if (g.schema !== GRANT_SCHEMA || !same(g.rules, RULES)) return 'rules_changed';
  if (!same(g.revisions, now.revisions)) return 'profile_changed';
  return now.resume && same(g.resume, now.resume) ? null : 'resume_changed';
}
const SECTION = { fact: 'facts', answer: 'answers' } as const;
/** The questions whose answers the owner did not allow to be given away. */
export function uncovered(g: GrantBody, b: Pick<PacketBody, 'entries'>): string[] {
  return b.entries.flatMap(({ authority: a, question }) =>
    'item_id' in a && !g.items.some((i) => i.section === SECTION[a.by] && i.id === a.item_id)
      ? [question]
      : [],
  );
}
/** What keeps the grant from covering this packet now. Null when it does. */
export function misfit(
  g: GrantBody,
  b: PacketBody,
  now: Basis & { domain: string | null },
): Misfit | null {
  const over = lapsed(g, now);
  if (over) return over;
  if (!same(g.resume, b.resume)) return 'resume_changed';
  if (!g.routes.includes(parseAtsJobUrl(b.destination)?.ats ?? '')) return 'route_not_covered';
  if (g.employers !== 'verified' && !(now.domain && g.employers.includes(now.domain)))
    return 'employer_not_covered';
  return uncovered(g, b).length ? 'item_not_covered' : null;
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
async function newestResume(tx: Tx, h: TenantHandle, userId: string): Promise<ResumeFile | null> {
  const [f] = await tx
    .select({
      evidence_id: ledgerEvidence.id,
      sha256: ledgerBlobs.sha256,
      display_name: ledgerEvidence.displayName,
      state: ledgerBlobs.state,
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
  // A newer one that is damaged does not bring the one before back.
  if (f?.state !== 'available') return null;
  return { evidence_id: f.evidence_id, sha256: f.sha256, display_name: f.display_name };
}
/** The newest PDF the owner filed as a resume. Null when there is none that can be read. */
export const latestResume = (h: TenantHandle, userId: string): Promise<string | null> =>
  h.run(async (tx) => (await newestResume(tx, h, userId))?.evidence_id ?? null);

/** Everything a grant could name, for the owner to pick from, and the version of all of it. */
export async function grantOptions(h: TenantHandle, userId: string, deps: LedgerDeps) {
  const m = await freezeManifest(h, userId, day(deps.now()));
  const { items } = await loadManifest(h, userId, m.id);
  const now: Basis = {
    revisions: m.revisions,
    resume: await h.run((tx) => newestResume(tx, h, userId)),
  };
  return {
    version: sha256Hex(canonicalJson({ ...now, rules: RULES })),
    ...now,
    items: [
      ...items.facts.flatMap((f) =>
        f.kind === 'identity' && f.state === 'stated'
          ? [{ section: 'facts' as const, id: f.id, asks: f.field as string, value: f.value }]
          : [],
      ),
      ...items.answers.flatMap((a) =>
        a.state === 'stated' && a.question && a.answer !== null
          ? [{ section: 'answers' as const, id: a.id, asks: a.question, value: a.answer }]
          : [],
      ),
    ],
  };
}

/**
 * Gives the permission, for exactly the choices the owner looked at. It replaces the one before.
 * When it is refused, that one stays as it is.
 */
export async function grant(h: TenantHandle, userId: string, raw: unknown, deps: LedgerDeps) {
  const input = GrantInput.parse(raw);
  return withUserLock(h, userId, async (lh) => {
    const can = await grantOptions(lh, userId, deps);
    if (can.version !== input.version) throw new GrantError('options_changed');
    if (!can.resume) throw new GrantError('no_resume');
    if (!input.items.every((i) => can.items.some((x) => x.section === i.section && x.id === i.id)))
      throw new GrantError('unknown_item');
    const now = deps.now();
    const body: GrantBody = {
      schema: GRANT_SCHEMA,
      rules: RULES,
      routes: ROUTES,
      employers: input.employers,
      items: input.items,
      resume: can.resume,
      revisions: can.revisions,
    };
    return lh.run(async (tx) => {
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
    });
  });
}
const endGrants = (tx: Tx, h: TenantHandle, userId: string, now: Date) =>
  tx
    .update(applicationGrants)
    .set({ revokedAt: now })
    .where(and(mine(h, userId), isNull(applicationGrants.revokedAt)));
/** Ends it at once, also for an application that is filled in but has not left. */
export async function revokeGrant(h: TenantHandle, userId: string, deps: LedgerDeps) {
  await withUserLock(h, userId, (lh) => lh.run((tx) => endGrants(tx, h, userId, deps.now())));
}
const grantView = (g: GrantRow) => ({
  id: g.id,
  per_day: g.perDay,
  created_at: g.createdAt.toISOString(),
  expires_at: g.expiresAt.toISOString(),
  // One of an earlier version has no such items.
  body: { ...grantBody(g), items: grantBody(g).items ?? [] },
});
/** The grant that holds now, and whether what it was given for is still so. */
export async function currentGrant(h: TenantHandle, userId: string, deps: LedgerDeps) {
  const g = await h.run((tx) => liveGrant(tx, h, userId, deps));
  if (!g) return null;
  return { ...grantView(g), covers: !lapsed(grantBody(g), await basis(h, userId, deps)) };
}
