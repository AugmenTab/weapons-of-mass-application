/**
 * Applications this machine sends for the owner: the exact packet, the owner's word for it, and one
 * attempt that is on record before anything about the owner leaves. No transaction here is open
 * while a page is read or sent. Whatever may have been sent is never tried again.
 */
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { dedupeKey, hasJobKey } from '@wma/shared';
import type { LeadContext } from '@wma/shared/evaluation';
import { planPacket, type FormField, type PacketPlan } from '@wma/shared/application';
import type { TenantHandle, Tx } from '../client';
import {
  createEvidence,
  linkEvidence,
  recordInTx,
  stageEvidence,
  type LedgerDeps,
} from '../ledger';
import { LedgerNotFoundError } from '../ledger/errors';
import { employmentPostings } from '../ledger/identity';
import { canonicalJson, lockLedger, normalizeName, sha256Hex } from '../ledger/util';
import { freezeManifest, loadManifest } from '../owner-profile';
import { withUserLock } from '../repos/locks';
import {
  applicationAttempts,
  applicationAuthorizations,
  applicationEvents,
  applicationPackets,
  applicationRuns,
  applications,
  discoveryRuns,
  jobs,
  ledgerBlobs,
  ledgerEvidence,
  ledgerOpportunities,
  ledgerOrganizations,
  ledgerRequests,
  leads,
  leadSources,
  openingLinks,
  openings,
  organizations,
  users,
} from '../schema';
import { currentDecision } from '../verification';
import { grantBody, liveGrant, misfit } from './grants';

export * from './grants';

/** `/1` had neither the hidden values nor what each control sends, so it is not sent any more. */
export const PACKET_SCHEMA = 'woma.packet/2';
/** Longer than one form takes. After it, what the attempt left behind is settled by `recover`. */
export const ATTEMPT_LEASE_MS = 10 * 60_000;

export interface ReadForm {
  /** The page the form is on. */
  url: string;
  /** Where the form says it sends to. */
  action: string;
  fields: FormField[];
  /** What the page sends besides its questions, with the value it has. The owner sees it. */
  hidden: { name: string; value: string | null }[];
  /** What each control behind the questions puts into the request, in the order of the form. */
  wire: WireControl[];
}
export interface WireControl {
  field_id: string;
  name: string;
  type: string;
  /** Not switched off. */
  on: boolean;
  /** Of one box or one of several buttons: the words beside it, and what it sends when set. */
  label: string | null;
  value: string | null;
  options: { label: string; value: string; on: boolean }[] | null;
  /** What it sends when nobody touches it. */
  blank: string[];
}
export interface ApprovedResume {
  /** The stored file. The owner sees which one before approving the packet. */
  evidence_id: string;
  sha256: string;
  display_name: string;
}
export interface PacketBody extends PacketPlan {
  schema: typeof PACKET_SCHEMA;
  employer: string;
  title: string;
  variant: 'primary' | 'supplemental';
  /** The address the verified decision gives. */
  destination: string;
  posting_key: string;
  form: ReadForm & { sha256: string };
  resume: ApprovedResume;
  /** Approved versions the values come from. */
  profile: { facts: string | null; answers: string | null };
}
export type AttemptState =
  'reserved' | 'sending' | 'acknowledged' | 'refused' | 'unknown' | 'not_sent';
/** What the receiving side said, tied to the attempt it is about. */
export interface Receipt {
  attempt_id: string;
  posting_key: string;
  destination: string;
  via: 'response' | 'message';
  /** The number the receiver gave, when it gave one. */
  receipt_id: string | null;
  at: string;
  /** What it said, in its own words and in full around the confirmation. */
  text: string;
}
export type RefusalCode =
  | 'not_authorized'
  | 'no_resume'
  | 'packet_blocked'
  | 'packet_replaced'
  | 'packet_outdated'
  | 'not_verified'
  | 'decision_changed'
  | 'other_form'
  | 'not_employment'
  | 'destination_changed'
  | 'profile_changed'
  | 'already_applied'
  | 'already_tried'
  | 'daily_limit'
  | 'outside_grant'
  | 'attempt_lost'
  | 'wrong_state'
  | 'receipt_mismatch';
/** Nothing was sent and nothing may be, for this reason. */
export class ApplicationRefusedError extends Error {
  constructor(
    readonly code: RefusalCode,
    /** For `outside_grant`: what is not covered. */
    readonly detail: string | null = null,
  ) {
    super(`application refused: ${code}`);
    this.name = 'ApplicationRefusedError';
  }
}

type Owned =
  | typeof applicationPackets
  | typeof applicationAuthorizations
  | typeof applicationAttempts
  | typeof applicationEvents;
const mine = (t: Owned, h: TenantHandle, userId: string) =>
  and(eq(t.tenantId, h.tenantId), eq(t.userId, userId));
type AttemptRow = typeof applicationAttempts.$inferSelect;
type PacketRow = typeof applicationPackets.$inferSelect;
const bodyOf = (p: PacketRow) => p.body as PacketBody;
const isOld = (p: PacketRow) => bodyOf(p).schema !== PACKET_SCHEMA;
const day = (d: Date) => d.toISOString().slice(0, 10);

export const formSha256 = (f: ReadForm): string =>
  sha256Hex(
    canonicalJson({
      url: f.url,
      action: f.action,
      fields: f.fields,
      hidden: f.hidden,
      wire: f.wire,
    }),
  );

/** Both locks, always in this order: the owner's, then the ledger's. */
const locked = <T>(h: TenantHandle, userId: string, fn: (tx: Tx, lh: TenantHandle) => Promise<T>) =>
  withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      await lockLedger(tx, h.tenantId);
      return fn(tx, lh);
    }),
  );

/**
 * Works out what would be sent. It sends nothing, and a packet with blocks can never be sent.
 * `decision_id` is the decision whose destination was opened to read the form. When another one
 * stands by now, the form may belong to another opening, so it has to be read again.
 */
export async function prepare(
  h: TenantHandle,
  userId: string,
  input: { lead_id: string; decision_id: string; form: ReadForm; resume_evidence_id: string },
  deps: LedgerDeps,
) {
  return withUserLock(h, userId, async (lh) => {
    const decision = await currentDecision(lh, userId, input.lead_id, deps);
    const d = decision?.result;
    if (decision?.standing !== 'verified' || !d?.destination || !d.opening_id)
      throw new ApplicationRefusedError('not_verified');
    if (decision.id !== input.decision_id) throw new ApplicationRefusedError('decision_changed');
    const key = dedupeKey({ url: d.destination });
    // A form that is supported sends to its own address. Any other one may be another posting.
    if (dedupeKey({ url: input.form.url }) !== key || input.form.action !== input.form.url)
      throw new ApplicationRefusedError('other_form');
    const manifest = await freezeManifest(lh, userId, day(deps.now()));
    const { items } = await loadManifest(lh, userId, manifest.id);
    const plan = planPacket(input.form.fields, items);
    return lh.run(async (tx) => {
      const [about] = await tx
        .select({ title: openings.title, employer: organizations.name })
        .from(openings)
        .innerJoin(
          organizations,
          and(
            eq(organizations.tenantId, openings.tenantId),
            eq(organizations.id, openings.organizationId),
          ),
        )
        .where(and(eq(openings.tenantId, h.tenantId), eq(openings.id, d.opening_id!)));
      const resume = await resumeFile(tx, h, userId, input.resume_evidence_id);
      const [lead] = await tx
        .select({ context: leads.context })
        .from(leads)
        .where(and(eq(leads.tenantId, h.tenantId), eq(leads.id, input.lead_id)));
      const context = lead!.context as LeadContext;
      // Only employment is applied for. A proposal is another act, with other rules.
      if (context.type !== 'employment') throw new ApplicationRefusedError('not_employment');
      const body: PacketBody = {
        schema: PACKET_SCHEMA,
        ...about!,
        variant: context.variant as PacketBody['variant'],
        destination: d.destination!,
        posting_key: key,
        form: { ...input.form, sha256: formSha256(input.form) },
        resume,
        profile: { facts: manifest.revisions.facts, answers: manifest.revisions.answers },
        ...plan,
      };
      const sha256 = sha256Hex(canonicalJson(body));
      const last = await newestPacket(tx, h, userId, d.opening_id!);
      // The same content rests on the same approval, whichever day's decision it was made under.
      if (last?.sha256 === sha256) return packetView(last);
      const [row] = await tx
        .insert(applicationPackets)
        .values({
          tenantId: h.tenantId,
          userId,
          leadId: input.lead_id,
          openingId: d.opening_id!,
          decisionId: decision.id,
          manifestId: manifest.id,
          revision: (last?.revision ?? 0) + 1,
          body,
          sha256,
        })
        .returning();
      return packetView(row!);
    });
  });
}
/** A PDF the owner filed as a resume. No other file is ever attached. */
async function resumeFile(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  id: string,
): Promise<ApprovedResume> {
  const [f] = await tx
    .select({ name: ledgerEvidence.displayName, sha256: ledgerBlobs.sha256 })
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
        eq(ledgerEvidence.id, id),
        eq(ledgerEvidence.label, 'resume'),
        eq(ledgerEvidence.mediaType, 'application/pdf'),
        eq(ledgerBlobs.state, 'available'),
      ),
    );
  if (!f) throw new ApplicationRefusedError('no_resume');
  return { evidence_id: id, sha256: f.sha256, display_name: f.name };
}
async function newestPacket(tx: Tx, h: TenantHandle, userId: string, openingId: string) {
  const [p] = await tx
    .select()
    .from(applicationPackets)
    .where(and(mine(applicationPackets, h, userId), eq(applicationPackets.openingId, openingId)))
    .orderBy(desc(applicationPackets.revision))
    .limit(1);
  return p;
}
const packetView = (p: PacketRow) => ({
  id: p.id,
  lead_id: p.leadId,
  opening_id: p.openingId,
  revision: p.revision,
  sha256: p.sha256,
  body: bodyOf(p),
  /** Prepared by an earlier version, so its body may lack parts. It has to be prepared again. */
  outdated: isOld(p),
});
export type PacketView = ReturnType<typeof packetView>;

/**
 * The owner's own words that may still be used: not taken back, not over, and never used for an
 * attempt. What a standing permission gave is not among them: it belongs to the pass that asked.
 */
async function liveWords(tx: Tx, h: TenantHandle, userId: string, now: Date) {
  const words = await tx
    .select()
    .from(applicationAuthorizations)
    .where(
      and(
        mine(applicationAuthorizations, h, userId),
        isNull(applicationAuthorizations.revokedAt),
        isNull(applicationAuthorizations.grantId),
        gt(applicationAuthorizations.expiresAt, now),
      ),
    )
    .orderBy(desc(applicationAuthorizations.expiresAt), asc(applicationAuthorizations.id));
  const used = await tx
    .select({ id: applicationAttempts.authorizationId })
    .from(applicationAttempts)
    .where(mine(applicationAttempts, h, userId));
  const gone = new Set(used.map((u) => u.id));
  return words.filter((w) => !gone.has(w.id));
}

/**
 * The owner's word for exactly this packet, once. `sha256` shows it is the one they looked at.
 * Saying it again while it holds is the same word, not a second one.
 */
export async function authorize(
  h: TenantHandle,
  userId: string,
  packetId: string,
  input: { sha256: string; expires_at: string },
  deps: LedgerDeps,
): Promise<{ id: string }> {
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const p = await packet(tx, h, userId, packetId);
      if (
        p.sha256 !== input.sha256 ||
        (await newestPacket(tx, h, userId, p.openingId))?.id !== p.id
      )
        throw new ApplicationRefusedError('packet_replaced');
      if (isOld(p)) throw new ApplicationRefusedError('packet_outdated');
      if (bodyOf(p).blocks.length) throw new ApplicationRefusedError('packet_blocked');
      const expiresAt = new Date(input.expires_at);
      if (!(expiresAt > deps.now())) throw new ApplicationRefusedError('not_authorized');
      const live = (await liveWords(tx, h, userId, deps.now())).find((w) => w.packetId === p.id);
      if (live) return { id: live.id };
      const [row] = await tx
        .insert(applicationAuthorizations)
        .values({ tenantId: h.tenantId, userId, packetId, expiresAt })
        .returning();
      return { id: row!.id };
    }),
  );
}
/** How long a word given under a grant holds: long enough for the pass that asked. */
const GRANTED_MS = 3600_000;
/**
 * Asks the standing permission for this packet. The answer is again a word for one packet, once.
 * Nothing else turns a decision about a lead into one to send.
 */
export async function authorizeByGrant(
  h: TenantHandle,
  userId: string,
  packetId: string,
  deps: LedgerDeps,
): Promise<{ id: string }> {
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const g = await liveGrant(tx, h, userId, deps);
      if (!g) throw new ApplicationRefusedError('not_authorized');
      const p = await packet(tx, h, userId, packetId);
      if ((await newestPacket(tx, h, userId, p.openingId))?.id !== p.id)
        throw new ApplicationRefusedError('packet_replaced');
      if (isOld(p)) throw new ApplicationRefusedError('packet_outdated');
      if (bodyOf(p).blocks.length) throw new ApplicationRefusedError('packet_blocked');
      await covered(tx, lh, userId, g, p, deps);
      const end = Math.min(g.expiresAt.getTime(), deps.now().getTime() + GRANTED_MS);
      const [row] = await tx
        .insert(applicationAuthorizations)
        .values({
          tenantId: h.tenantId,
          userId,
          packetId,
          grantId: g.id,
          expiresAt: new Date(end),
        })
        .returning();
      return { id: row!.id };
    }),
  );
}
async function covered(
  tx: Tx,
  lh: TenantHandle,
  userId: string,
  g: NonNullable<Awaited<ReturnType<typeof liveGrant>>>,
  p: PacketRow,
  deps: LedgerDeps,
) {
  const [org] = await tx
    .select({ domain: organizations.domain })
    .from(openings)
    .innerJoin(
      organizations,
      and(
        eq(organizations.tenantId, openings.tenantId),
        eq(organizations.id, openings.organizationId),
      ),
    )
    .where(and(eq(openings.tenantId, lh.tenantId), eq(openings.id, p.openingId)));
  const { revisions } = await freezeManifest(lh, userId, day(deps.now()));
  const why = misfit(grantBody(g), bodyOf(p), { domain: org?.domain ?? null, revisions });
  if (why) throw new ApplicationRefusedError('outside_grant', why);
}

/** Takes the word for a packet back, whichever one was named: none for that packet is left. */
export async function revoke(h: TenantHandle, userId: string, id: string, deps: LedgerDeps) {
  await withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const [named] = await tx
        .select({ packetId: applicationAuthorizations.packetId })
        .from(applicationAuthorizations)
        .where(
          and(mine(applicationAuthorizations, h, userId), eq(applicationAuthorizations.id, id)),
        );
      if (!named) return;
      await tx
        .update(applicationAuthorizations)
        .set({ revokedAt: deps.now() })
        .where(
          and(
            mine(applicationAuthorizations, h, userId),
            eq(applicationAuthorizations.packetId, named.packetId),
            isNull(applicationAuthorizations.revokedAt),
          ),
        );
    }),
  );
}
async function packet(tx: Tx, h: TenantHandle, userId: string, id: string): Promise<PacketRow> {
  const [p] = await tx
    .select()
    .from(applicationPackets)
    .where(and(mine(applicationPackets, h, userId), eq(applicationPackets.id, id)));
  if (!p) throw new LedgerNotFoundError('packet');
  return p;
}
async function attempt(tx: Tx, h: TenantHandle, userId: string, id: string): Promise<AttemptRow> {
  const [a] = await tx
    .select()
    .from(applicationAttempts)
    .where(and(mine(applicationAttempts, h, userId), eq(applicationAttempts.id, id)));
  if (!a) throw new LedgerNotFoundError('attempt');
  return a;
}

/**
 * Everything that has to hold for sending, read again from what is stored now. Asked when the
 * attempt is reserved and once more right before the first character is typed.
 */
async function maySend(
  tx: Tx,
  lh: TenantHandle,
  userId: string,
  authorizationId: string,
  own: string | null,
  deps: LedgerDeps,
): Promise<{ p: PacketRow; per_day: number }> {
  const refuse = (code: RefusalCode): never => {
    throw new ApplicationRefusedError(code);
  };
  const [auth] = await tx
    .select()
    .from(applicationAuthorizations)
    .where(
      and(
        mine(applicationAuthorizations, lh, userId),
        eq(applicationAuthorizations.id, authorizationId),
      ),
    );
  if (!auth || auth.revokedAt || auth.expiresAt <= deps.now()) return refuse('not_authorized');
  // Read again, not trusted from when the word was given.
  const g = auth.grantId ? await liveGrant(tx, lh, userId, deps, auth.grantId) : null;
  if (auth.grantId && !g) return refuse('not_authorized');
  const p = await packet(tx, lh, userId, auth.packetId);
  const b = bodyOf(p);
  if (sha256Hex(canonicalJson(b)) !== p.sha256) return refuse('packet_replaced');
  if ((await newestPacket(tx, lh, userId, p.openingId))?.id !== p.id) refuse('packet_replaced');
  if (isOld(p)) refuse('packet_outdated');
  if (b.blocks.length) refuse('packet_blocked');

  // Repeats first: they say more than that the decision no longer stands because of them.
  const [taken] = await tx
    .select({ id: applicationAttempts.id })
    .from(applicationAttempts)
    .where(
      and(
        mine(applicationAttempts, lh, userId),
        ne(applicationAttempts.state, 'not_sent'),
        or(
          eq(applicationAttempts.postingKey, b.posting_key),
          eq(applicationAttempts.openingId, p.openingId),
        ),
        ...(own ? [ne(applicationAttempts.id, own)] : []),
      ),
    )
    .limit(1);
  if (taken) refuse('already_tried');
  // One word is for one attempt, also when that one sent nothing.
  const [used] = await tx
    .select({ id: applicationAttempts.id })
    .from(applicationAttempts)
    .where(
      and(
        mine(applicationAttempts, lh, userId),
        eq(applicationAttempts.authorizationId, authorizationId),
        ...(own ? [ne(applicationAttempts.id, own)] : []),
      ),
    )
    .limit(1);
  if (used) refuse('not_authorized');
  if (await appliedBefore(tx, lh, userId, p)) refuse('already_applied');

  // Before the decision, which a changed profile puts out of date as well: this says why.
  const now = await freezeManifest(lh, userId, day(deps.now()));
  if (now.revisions.facts !== b.profile.facts || now.revisions.answers !== b.profile.answers)
    refuse('profile_changed');
  const decision = await currentDecision(lh, userId, p.leadId, deps);
  if (decision?.standing !== 'verified' || decision.result.opening_id !== p.openingId)
    refuse('not_verified');
  if (decision!.result.destination !== b.destination) refuse('destination_changed');
  if (g) await covered(tx, lh, userId, g, p, deps);
  return { p, per_day: g?.perDay ?? Infinity };
}

/** Whether any history, by hand or by the earlier app, already has this posting or this role. */
async function appliedBefore(tx: Tx, h: TenantHandle, userId: string, p: PacketRow) {
  const b = bodyOf(p);
  const listings = await tx
    .select({ url: leadSources.locator })
    .from(openingLinks)
    .innerJoin(
      leadSources,
      and(
        eq(leadSources.tenantId, openingLinks.tenantId),
        eq(leadSources.id, openingLinks.sourceId),
      ),
    )
    .where(
      and(
        eq(openingLinks.tenantId, h.tenantId),
        eq(openingLinks.userId, userId),
        eq(openingLinks.openingId, p.openingId),
        eq(leadSources.locatorKind, 'url'),
      ),
    );
  const keys = new Set([b.posting_key, ...listings.map((l) => dedupeKey({ url: l.url }))]);
  for (const r of await employmentPostings(tx, h.tenantId, userId))
    // A draft or an unconfirmed try counts too: it may have arrived.
    if (r.activity_id && !r.voided && r.result !== 'failed' && r.key && hasJobKey(keys, r.key))
      return true;
  const roles = await tx
    .select({ role: ledgerOpportunities.roleTitle, label: ledgerOpportunities.label })
    .from(ledgerOpportunities)
    .innerJoin(
      ledgerOrganizations,
      and(
        eq(ledgerOrganizations.tenantId, ledgerOpportunities.tenantId),
        eq(ledgerOrganizations.id, ledgerOpportunities.organizationId),
      ),
    )
    .where(
      and(
        eq(ledgerOpportunities.tenantId, h.tenantId),
        eq(ledgerOpportunities.userId, userId),
        eq(ledgerOpportunities.type, 'employment'),
        eq(ledgerOrganizations.normalizedName, normalizeName(b.employer)),
        // Another numbered posting is another job. Only an entry without an address may be this one.
        isNull(ledgerOpportunities.matchKey),
      ),
    );
  const title = normalizeName(b.title);
  if (roles.some((r) => normalizeName(r.role ?? r.label) === title)) return true;
  const old = await tx
    .select({ ats: jobs.ats, atsJobId: jobs.atsJobId, url: jobs.url })
    .from(applications)
    .innerJoin(jobs, and(eq(jobs.tenantId, applications.tenantId), eq(jobs.id, applications.jobId)))
    .where(and(eq(applications.tenantId, h.tenantId), eq(applications.userId, userId)));
  return old.some((j) => hasJobKey(keys, dedupeKey(j)));
}

/**
 * Takes the posting for one attempt. The reservation is committed before this returns, so a second
 * worker, another alias, a repeated message or an entry by hand finds it.
 */
export async function reserve(
  h: TenantHandle,
  userId: string,
  input: { authorization_id: string; per_day: number },
  deps: LedgerDeps,
): Promise<{ id: string; token: string; packet: PacketView }> {
  return locked(h, userId, async (tx, lh) => {
    const { p, per_day } = await maySend(tx, lh, userId, input.authorization_id, null, deps);
    const now = deps.now();
    const [today] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(applicationAttempts)
      .where(
        and(
          mine(applicationAttempts, h, userId),
          ne(applicationAttempts.state, 'not_sent'),
          gte(applicationAttempts.reservedAt, new Date(now.getTime() - 24 * 3600_000)),
        ),
      );
    if (today!.n >= Math.min(input.per_day, per_day))
      throw new ApplicationRefusedError('daily_limit');
    const token = randomUUID();
    const [a] = await tx
      .insert(applicationAttempts)
      .values({
        tenantId: h.tenantId,
        userId,
        packetId: p.id,
        authorizationId: input.authorization_id,
        openingId: p.openingId,
        postingKey: bodyOf(p).posting_key,
        state: 'reserved',
        leaseToken: token,
        leaseUntil: new Date(now.getTime() + ATTEMPT_LEASE_MS),
        reservedAt: now,
      })
      .returning();
    await note(tx, h, userId, a!.id, 'reserved', null, now);
    return { id: a!.id, token, packet: packetView(p) };
  });
}

async function note(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  attemptId: string,
  state: AttemptState,
  detail: string | null,
  at: Date,
) {
  const [last] = await tx
    .select({ n: applicationEvents.sequence })
    .from(applicationEvents)
    .where(and(mine(applicationEvents, h, userId), eq(applicationEvents.attemptId, attemptId)))
    .orderBy(desc(applicationEvents.sequence))
    .limit(1);
  await tx.insert(applicationEvents).values({
    tenantId: h.tenantId,
    userId,
    attemptId,
    sequence: (last?.n ?? 0) + 1,
    state,
    detail,
    at,
  });
}
async function move(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  id: string,
  state: AttemptState,
  detail: string | null,
  at: Date,
  more: Partial<typeof applicationAttempts.$inferInsert> = {},
) {
  await tx
    .update(applicationAttempts)
    .set({ state, ...more })
    .where(and(mine(applicationAttempts, h, userId), eq(applicationAttempts.id, id)));
  await note(tx, h, userId, id, state, detail, at);
}

/**
 * Says that from now on something may leave. Has to be committed before anything about the owner is
 * typed, since a page can send while it is filled in.
 */
export async function begin(
  h: TenantHandle,
  userId: string,
  id: string,
  token: string,
  deps: LedgerDeps,
): Promise<void> {
  await locked(h, userId, async (tx, lh) => {
    const a = await attempt(tx, h, userId, id);
    const now = deps.now();
    if (a.leaseToken !== token || !a.leaseUntil || a.leaseUntil <= now)
      throw new ApplicationRefusedError('attempt_lost');
    if (a.state !== 'reserved') throw new ApplicationRefusedError('wrong_state');
    await maySend(tx, lh, userId, a.authorizationId, a.id, deps);
    await move(tx, h, userId, id, 'sending', null, now, {
      sendingAt: now,
      leaseUntil: new Date(now.getTime() + ATTEMPT_LEASE_MS),
    });
  });
}

export type Settlement =
  /** `no_request_left`: the network layer saw every request, and none carried anything. */
  | { state: 'not_sent'; because: string; no_request_left?: true }
  | { state: 'refused'; because: string }
  | { state: 'unknown'; because: string }
  | { state: 'acknowledged'; receipt: Receipt };

const NEXT: Record<AttemptState, readonly AttemptState[]> = {
  reserved: ['not_sent'],
  sending: ['acknowledged', 'refused', 'unknown', 'not_sent'],
  // Only evidence about this very attempt settles it. It is never tried again.
  unknown: ['acknowledged', 'refused'],
  acknowledged: [],
  refused: [],
  not_sent: [],
};

/**
 * Ends an attempt, or settles one that was left open. An acknowledged one enters the history in the
 * same transaction, dated when it was sent and marked as sent by this machine. Saying the same thing
 * twice changes nothing.
 */
export async function settle(
  h: TenantHandle,
  userId: string,
  id: string,
  s: Settlement,
  deps: LedgerDeps,
): Promise<AttemptState> {
  return locked(h, userId, async (tx) => {
    const a = await attempt(tx, h, userId, id);
    const state = a.state as AttemptState;
    const now = deps.now();
    if (s.state === state) return state;
    if (!NEXT[state].includes(s.state)) throw new ApplicationRefusedError('wrong_state');
    if (state === 'sending' && s.state === 'not_sent' && !s.no_request_left)
      throw new ApplicationRefusedError('wrong_state');
    const done = { settledAt: now, leaseToken: null, leaseUntil: null };
    if (s.state !== 'acknowledged') {
      await move(tx, h, userId, id, s.state, s.because, now, done);
      return s.state;
    }
    const p = await packet(tx, h, userId, a.packetId);
    const b = bodyOf(p);
    const r = s.receipt;
    if (
      r.attempt_id !== a.id ||
      r.posting_key !== a.postingKey ||
      r.destination !== b.destination ||
      !(new Date(r.at) >= a.sendingAt!)
    )
      throw new ApplicationRefusedError('receipt_mismatch');
    const [org] = await tx
      .select({ id: ledgerOrganizations.id })
      .from(ledgerOrganizations)
      .where(
        and(
          eq(ledgerOrganizations.tenantId, h.tenantId),
          eq(ledgerOrganizations.userId, userId),
          eq(ledgerOrganizations.normalizedName, normalizeName(b.employer)),
        ),
      )
      .orderBy(asc(ledgerOrganizations.createdAt), asc(ledgerOrganizations.id))
      .limit(1);
    const [who] = await tx
      .select({ zone: users.timezone })
      .from(users)
      .where(and(eq(users.tenantId, h.tenantId), eq(users.id, userId)));
    const made = await recordInTx(
      tx,
      h.tenantId,
      userId,
      {
        idempotency_key: `application.${a.id}`,
        status: 'recorded',
        classification: { type: 'employment', variant: b.variant },
        kind: 'application',
        opportunity_id: null,
        new_opportunity: null,
        subject_id: null,
        subject_label: null,
        parent_subject_id: null,
        organization_id: org?.id ?? null,
        new_organization: org
          ? null
          : {
              display_name: b.employer,
              canonical_domain: null,
              street: null,
              city: null,
              state: null,
              postal_code: null,
              phone: null,
              web_address: null,
            },
        // Repeats were ruled out when it was reserved, under the same lock an entry by hand takes.
        duplicate_decision: { confirm_new: true },
        facts: {
          occurred: { precision: 'instant', instant: a.sendingAt!.toISOString(), zone: who!.zone },
          result: 'submitted',
          mode: 'autonomous',
          method: 'online',
          authorization_ref: a.authorizationId,
          evidence_claim: 'page',
          role_title: b.title,
          posting_url: b.destination,
          contact: {
            organization_name: b.employer,
            intermediary: null,
            street: null,
            city: null,
            state: null,
            postal_code: null,
            phone: null,
            fax: null,
            email: null,
            web_address: null,
            person: null,
          },
          description: `Sent by WoMA. Attempt ${a.id}, packet ${p.revision}${r.receipt_id ? `, receipt ${r.receipt_id}` : ''}.`,
          terms: null,
          acceptance_description: null,
          private_note: null,
        },
      },
      deps,
      { actor: 'agent', sourceNamespace: 'application', sourceKey: a.id },
    );
    await move(tx, h, userId, id, 'acknowledged', null, now, {
      ...done,
      receipt: r,
      activityId: made.activity_id,
    });
    return 'acknowledged';
  });
}

/**
 * Settles what a crash left behind. Before `begin` nothing had left, so the posting is free again.
 * After it nobody can know, so it stays taken until evidence about it arrives.
 */
export async function recover(h: TenantHandle, userId: string, deps: LedgerDeps) {
  const left = await h.run((tx) =>
    tx
      .select()
      .from(applicationAttempts)
      .where(
        and(
          mine(applicationAttempts, h, userId),
          inArray(applicationAttempts.state, ['reserved', 'sending']),
          lt(applicationAttempts.leaseUntil, deps.now()),
        ),
      ),
  );
  const out: { id: string; state: AttemptState }[] = [];
  for (const a of left) {
    const s: Settlement =
      a.state === 'reserved'
        ? { state: 'not_sent', because: 'broke off before anything was entered' }
        : { state: 'unknown', because: 'broke off while it may have been sent' };
    out.push({ id: a.id, state: await settle(h, userId, a.id, s, deps) });
  }
  return out;
}

const receiptKey = (id: string) => `application.${id}.receipt`;
const linkKey = (id: string) => `application.${id}.link`;
/** What an earlier request under these keys stored, by key. */
async function answered(tx: Tx, h: TenantHandle, userId: string, keys: string[]) {
  if (!keys.length) return new Map<string, unknown>();
  const rows = await tx
    .select({ key: ledgerRequests.key, response: ledgerRequests.response })
    .from(ledgerRequests)
    .where(
      and(
        eq(ledgerRequests.tenantId, h.tenantId),
        eq(ledgerRequests.userId, userId),
        inArray(ledgerRequests.key, keys),
      ),
    );
  return new Map(rows.map((r) => [r.key, r.response]));
}

/**
 * Files what an interruption between the confirmation and its file left out. A receipt the owner
 * removed later was filed, so it does not come back. Sends nothing.
 */
export async function fileMissingReceipts(
  h: TenantHandle,
  userId: string,
  root: string,
  deps: LedgerDeps,
): Promise<{ id: string; filed: boolean }[]> {
  const out: { id: string; filed: boolean }[] = [];
  for (const a of await listAttempts(h, userId)) {
    if (!a.receipt_missing) continue;
    const filed = await fileReceipt(h, userId, root, a.id, deps).then(
      () => true,
      () => false,
    );
    out.push({ id: a.id, filed });
  }
  return out;
}

/** Files the receipt of an acknowledged attempt beside its history entry, once. */
export async function fileReceipt(
  h: TenantHandle,
  userId: string,
  root: string,
  id: string,
  deps: LedgerDeps,
): Promise<string> {
  const { a, p, before } = await h.run(async (tx) => {
    const a = await attempt(tx, h, userId, id);
    return {
      a,
      p: await packet(tx, h, userId, a.packetId),
      before: await answered(tx, h, userId, [receiptKey(id), linkKey(id)]),
    };
  });
  if (a.state !== 'acknowledged' || !a.activityId) throw new ApplicationRefusedError('wrong_state');
  // The file may be there from before an interruption, perhaps worded by an earlier version.
  const stored = before.get(receiptKey(id)) as { evidence_id: string } | undefined;
  if (stored && before.has(linkKey(id))) return stored.evidence_id;
  const r = a.receipt as Receipt;
  const evidence_id = stored?.evidence_id ?? (await storeReceipt(h, userId, root, a, p, deps));
  await linkEvidence(
    h,
    userId,
    a.activityId,
    {
      idempotency_key: linkKey(id),
      evidence_id,
      purpose: 'confirmation',
      attestation:
        r.via === 'response'
          ? 'WoMA wrote down what the receiving site answered to this attempt.'
          : 'You entered this message about the attempt. WoMA did not receive it itself.',
    },
    deps,
  );
  return evidence_id;
}
async function storeReceipt(
  h: TenantHandle,
  userId: string,
  root: string,
  a: AttemptRow,
  p: PacketRow,
  deps: LedgerDeps,
): Promise<string> {
  const r = a.receipt as Receipt;
  const b = bodyOf(p);
  const text = [
    `Application to ${b.employer}: ${b.title}`,
    `Posting: ${r.destination}`,
    `Attempt: ${a.id}`,
    `Authorization: ${a.authorizationId}`,
    `Packet: revision ${p.revision}, SHA-256 ${p.sha256}`,
    `Resume: SHA-256 ${b.resume.sha256}`,
    `Sent: ${a.sendingAt!.toISOString()}`,
    `Confirmed: ${r.at}, by ${r.via === 'response' ? 'the answer of the form' : 'a message the owner entered'}`,
    `Receipt number: ${r.receipt_id ?? 'none given'}`,
    '',
    r.text,
    '',
  ].join('\n');
  const staged = await stageEvidence(root, Readable.from([Buffer.from(text)]), 'text/plain');
  const { evidence_id } = await createEvidence(
    h,
    userId,
    root,
    staged,
    {
      idempotency_key: receiptKey(a.id),
      domain: 'employment',
      label: 'receipt',
      display_name: 'application-receipt.txt',
      acquired_at: r.at,
      source_ref: `attempt ${a.id}`,
    },
    deps,
  );
  return evidence_id;
}

/** Every attempt with the states it went through, newest first. */
export async function listAttempts(h: TenantHandle, userId: string) {
  return h.run(async (tx) => {
    const rows = await tx
      .select({ a: applicationAttempts, p: applicationPackets })
      .from(applicationAttempts)
      .innerJoin(
        applicationPackets,
        and(
          eq(applicationPackets.tenantId, applicationAttempts.tenantId),
          eq(applicationPackets.id, applicationAttempts.packetId),
        ),
      )
      .where(mine(applicationAttempts, h, userId))
      .orderBy(desc(applicationAttempts.reservedAt), desc(applicationAttempts.id));
    const events = await tx
      .select()
      .from(applicationEvents)
      .where(mine(applicationEvents, h, userId))
      .orderBy(asc(applicationEvents.sequence));
    const acknowledged = rows.filter(({ a }) => a.state === 'acknowledged');
    const linked = await answered(
      tx,
      h,
      userId,
      acknowledged.map(({ a }) => linkKey(a.id)),
    );
    const granted = new Set(
      (
        await tx
          .select({ id: applicationAuthorizations.id })
          .from(applicationAuthorizations)
          .where(
            and(
              mine(applicationAuthorizations, h, userId),
              isNotNull(applicationAuthorizations.grantId),
            ),
          )
      ).map((x) => x.id),
    );
    return rows.map(({ a, p }) => ({
      id: a.id,
      lead_id: p.leadId,
      opening_id: p.openingId,
      employer: bodyOf(p).employer,
      title: bodyOf(p).title,
      destination: bodyOf(p).destination,
      state: a.state as AttemptState,
      packet: { revision: p.revision, sha256: p.sha256 },
      authorization_id: a.authorizationId,
      by_grant: granted.has(a.authorizationId),
      sending_at: a.sendingAt?.toISOString() ?? null,
      receipt: a.receipt as Receipt | null,
      activity_id: a.activityId,
      receipt_missing: a.state === 'acknowledged' && !linked.has(linkKey(a.id)),
      events: events
        .filter((e) => e.attemptId === a.id)
        .map((e) => ({ state: e.state as AttemptState, detail: e.detail, at: e.at.toISOString() })),
    }));
  });
}

/** The newest packet of every opening that was not tried yet, and the owner's word for it. */
export async function listPackets(h: TenantHandle, userId: string, deps: LedgerDeps) {
  return h.run(async (tx) => {
    const packets = await tx
      .selectDistinctOn([applicationPackets.openingId])
      .from(applicationPackets)
      .where(mine(applicationPackets, h, userId))
      .orderBy(applicationPackets.openingId, desc(applicationPackets.revision));
    const taken = await tx
      .select({ id: applicationAttempts.openingId })
      .from(applicationAttempts)
      .where(and(mine(applicationAttempts, h, userId), ne(applicationAttempts.state, 'not_sent')));
    const words = await liveWords(tx, h, userId, deps.now());
    const gone = new Set(taken.map((t) => t.id));
    return packets
      .filter((p) => !gone.has(p.openingId))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((p) => {
        const w = isOld(p) ? undefined : words.find((x) => x.packetId === p.id);
        return {
          ...packetView(p),
          authorization: w ? { id: w.id, expires_at: w.expiresAt.toISOString() } : null,
        };
      });
  });
}

/**
 * What the owner learned about an attempt that was left open, such as a confirmation by mail. It is
 * tied to that attempt here, so it cannot settle another one.
 */
export async function settleByOwner(
  h: TenantHandle,
  userId: string,
  id: string,
  said:
    | { outcome: 'received'; at: string; receipt_id: string | null; text: string }
    | { outcome: 'refused'; text: string },
  deps: LedgerDeps,
): Promise<AttemptState> {
  const { a, p } = await h.run(async (tx) => {
    const a = await attempt(tx, h, userId, id);
    return { a, p: await packet(tx, h, userId, a.packetId) };
  });
  if (a.state !== 'unknown') throw new ApplicationRefusedError('wrong_state');
  if (said.outcome === 'refused')
    return settle(h, userId, id, { state: 'refused', because: said.text }, deps);
  if (new Date(said.at) > deps.now()) throw new ApplicationRefusedError('receipt_mismatch');
  const receipt: Receipt = {
    attempt_id: a.id,
    posting_key: a.postingKey,
    destination: bodyOf(p).destination,
    via: 'message',
    receipt_id: said.receipt_id,
    at: said.at,
    text: said.text,
  };
  return settle(h, userId, id, { state: 'acknowledged', receipt }, deps);
}

/** A pass that broke off is taken over after this long. */
const RUN_LEASE_MS = 15 * 60_000;
const ownRun = (h: TenantHandle, userId: string) =>
  and(eq(applicationRuns.tenantId, h.tenantId), eq(applicationRuns.userId, userId));
/**
 * The pass after the newest finished discovery run, for one worker. Null when it was made, another
 * worker is at it, or nothing was read yet.
 */
export async function claimPass(
  h: TenantHandle,
  userId: string,
  deps: LedgerDeps,
): Promise<string | null> {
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
      const [mineNow] = await tx
        .insert(applicationRuns)
        .values({ tenantId: h.tenantId, userId, discoveryRunId: run.id, startedAt: now })
        .onConflictDoUpdate({
          target: [
            applicationRuns.tenantId,
            applicationRuns.userId,
            applicationRuns.discoveryRunId,
          ],
          set: { startedAt: now },
          setWhere: and(
            isNull(applicationRuns.finishedAt),
            lt(applicationRuns.startedAt, new Date(now.getTime() - RUN_LEASE_MS)),
          ),
        })
        .returning({ id: applicationRuns.id });
      return mineNow?.id ?? null;
    }),
  );
}
export async function finishPass(
  h: TenantHandle,
  userId: string,
  id: string,
  counts: Record<string, number>,
  deps: LedgerDeps,
) {
  await h.run((tx) =>
    tx
      .update(applicationRuns)
      .set({ finishedAt: deps.now(), counts })
      .where(and(ownRun(h, userId), eq(applicationRuns.id, id))),
  );
}
export async function latestPass(h: TenantHandle, userId: string) {
  const [r] = await h.run((tx) =>
    tx
      .select()
      .from(applicationRuns)
      .where(ownRun(h, userId))
      .orderBy(desc(applicationRuns.startedAt))
      .limit(1),
  );
  return r
    ? {
        started_at: r.startedAt.toISOString(),
        finished_at: r.finishedAt?.toISOString() ?? null,
        counts: r.counts as Record<string, number>,
      }
    : null;
}
