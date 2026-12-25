/**
 * Verification: who is behind a lead, whether the opening is still there, and where an application
 * could go. Built only from evidence in the lead store. Records are added and never rewritten, and
 * nothing here writes to the ledger, opens an address or contacts anyone.
 */
import { and, asc, desc, eq, inArray, or } from 'drizzle-orm';
import type { EvaluationResult, Extraction } from '@wma/shared/evaluation';
import {
  AnswerInput,
  Check,
  OpeningInput,
  OrganizationInput,
  RelationInput,
  standing,
  suggestMatches,
  type Decision,
  type Listing,
  type Match,
} from '@wma/shared/verification';
import { verifyLead, type RecordedCheck, type VerifyInput } from '@wma/shared/verification/engine';
import type { TenantHandle, Tx } from '../client';
import { LedgerConflictError, LedgerNotFoundError, LedgerValidationError } from '../ledger/errors';
import { canonicalJson, sha256Hex } from '../ledger/util';
import { cleanAddress, evaluate, findDuplicate, type LeadDeps } from '../leads';
import { loadManifest } from '../owner-profile';
import { withUserLock } from '../repos/locks';
import {
  leadAttempts,
  leadExtractions,
  leadObservations,
  leads,
  leadSources,
  openingLinks,
  openings,
  organizationRelations,
  organizations,
  verificationAnswers,
  verificationChecks,
  verificationDecisions,
} from '../schema';

export * from './acquire';

type Table =
  | typeof leads
  | typeof leadSources
  | typeof leadObservations
  | typeof leadExtractions
  | typeof leadAttempts
  | typeof organizations
  | typeof organizationRelations
  | typeof openings
  | typeof openingLinks
  | typeof verificationChecks
  | typeof verificationAnswers
  | typeof verificationDecisions;
const mine = (t: Table, h: TenantHandle, userId: string) =>
  and(eq(t.tenantId, h.tenantId), eq(t.userId, userId));
const invalid = (field: string, code: string, message: string) =>
  new LedgerValidationError([{ field, code, message }]);
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

async function mustOwn(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  t: Table,
  id: string,
): Promise<void> {
  const table = t as typeof organizations;
  const [row] = await tx
    .select({ id: table.id })
    .from(table)
    .where(and(mine(t, h, userId), eq(table.id, id)));
  if (!row) throw new LedgerNotFoundError('record');
}

// ---------------------------------------------------------------------------------------------
// Organizations and openings
// ---------------------------------------------------------------------------------------------

export async function createOrganization(h: TenantHandle, userId: string, input: unknown) {
  const o = OrganizationInput.parse(input);
  return h.run(async (tx) => {
    const [row] = await tx
      .insert(organizations)
      .values({ tenantId: h.tenantId, userId, ...o })
      .returning();
    return { id: row!.id };
  });
}

/** Corrects a name or domain. Decisions already made keep what they used. */
export async function updateOrganization(
  h: TenantHandle,
  userId: string,
  id: string,
  input: { expected_version: number; organization: unknown },
) {
  const o = OrganizationInput.parse(input.organization);
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const [row] = await tx
        .select()
        .from(organizations)
        .where(and(mine(organizations, h, userId), eq(organizations.id, id)));
      if (!row) throw new LedgerNotFoundError('organization');
      if (row.version !== input.expected_version) {
        throw new LedgerConflictError(
          'stale_revision',
          'This organization was changed somewhere else.',
          {
            current_version: row.version,
          },
        );
      }
      await tx
        .update(organizations)
        .set({ ...o, version: row.version + 1 })
        .where(and(mine(organizations, h, userId), eq(organizations.id, id)));
      return { version: row.version + 1 };
    }),
  );
}

export async function addRelation(h: TenantHandle, userId: string, input: unknown) {
  const { from_id, to_id, ...body } = RelationInput.parse(input);
  if (from_id === to_id) throw invalid('to_id', 'same_organization', 'Choose two organizations.');
  return h.run(async (tx) => {
    await mustOwn(tx, h, userId, organizations, from_id);
    await mustOwn(tx, h, userId, organizations, to_id);
    await checkQuotes(tx, h, userId, body.evidence);
    const [row] = await tx
      .insert(organizationRelations)
      .values({ tenantId: h.tenantId, userId, fromId: from_id, toId: to_id, body })
      .returning();
    return { id: row!.id };
  });
}

export async function createOpening(h: TenantHandle, userId: string, input: unknown) {
  const o = OpeningInput.parse(input);
  return h.run(async (tx) => {
    await mustOwn(tx, h, userId, organizations, o.organization_id);
    const [row] = await tx
      .insert(openings)
      .values({
        tenantId: h.tenantId,
        userId,
        organizationId: o.organization_id,
        title: o.title,
        requisition: o.requisition,
        division: o.division,
      })
      .onConflictDoNothing()
      .returning();
    if (row) return { id: row.id };
    throw new LedgerConflictError(
      'already_recorded',
      'That requisition is already recorded for this organization.',
    );
  });
}

const newestLink = (tx: Tx, h: TenantHandle, userId: string, sourceIds: string[]) =>
  sourceIds.length
    ? tx
        .selectDistinctOn([openingLinks.sourceId])
        .from(openingLinks)
        .where(and(mine(openingLinks, h, userId), inArray(openingLinks.sourceId, sourceIds)))
        .orderBy(openingLinks.sourceId, desc(openingLinks.sequence))
    : Promise.resolve([]);

/** Says which opening a listing is about, or takes that back. Always the owner's own act. */
export async function linkSource(
  h: TenantHandle,
  userId: string,
  sourceId: string,
  input: { opening_id: string | null; expected_opening_id: string | null; reason: string },
): Promise<void> {
  await withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const [source] = await tx
        .select()
        .from(leadSources)
        .where(and(mine(leadSources, h, userId), eq(leadSources.id, sourceId)));
      if (!source) throw new LedgerNotFoundError('source');
      if (source.purpose !== 'listing')
        throw invalid('source', 'not_a_listing', 'Only a listing can be linked.');
      if (input.opening_id) await mustOwn(tx, h, userId, openings, input.opening_id);
      const [last] = await newestLink(tx, h, userId, [sourceId]);
      const current = last?.openingId ?? null;
      if (current !== input.expected_opening_id) {
        throw new LedgerConflictError('stale_revision', 'This link was changed somewhere else.');
      }
      if (current === input.opening_id) return;
      await tx.insert(openingLinks).values({
        tenantId: h.tenantId,
        userId,
        sourceId,
        sequence: (last?.sequence ?? 0) + 1,
        openingId: input.opening_id,
        reason: input.reason,
      });
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Checks and answers
// ---------------------------------------------------------------------------------------------

async function checkQuotes(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  evidence: { observation_id: string; quote: string }[],
): Promise<void> {
  const rows = await tx
    .select({ id: leadObservations.id, body: leadObservations.body })
    .from(leadObservations)
    .where(
      and(
        mine(leadObservations, h, userId),
        inArray(
          leadObservations.id,
          evidence.map((e) => e.observation_id),
        ),
      ),
    );
  for (const [i, e] of evidence.entries()) {
    const body = rows.find((r) => r.id === e.observation_id)?.body;
    if (typeof body !== 'string')
      throw invalid(`evidence.${i}`, 'no_text', 'There is no saved text to quote.');
    const at = body.indexOf(e.quote);
    if (at < 0)
      throw invalid(
        `evidence.${i}.quote`,
        'quote_not_found',
        'Those exact words are not in the text.',
      );
    if (body.indexOf(e.quote, at + 1) >= 0) {
      throw invalid(
        `evidence.${i}.quote`,
        'quote_not_unique',
        'Those words appear more than once. Quote more of them.',
      );
    }
  }
}

export async function recordCheck(h: TenantHandle, userId: string, input: unknown) {
  let check = Check.parse(input);
  if (check.topic === 'route') check = { ...check, url: cleanAddress(check.url) };
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const scope = {
        organizationId: 'organization_id' in check ? check.organization_id : null,
        openingId: 'opening_id' in check ? check.opening_id : null,
        sourceId: 'source_id' in check ? check.source_id : null,
      };
      if (scope.organizationId) await mustOwn(tx, h, userId, organizations, scope.organizationId);
      if (scope.openingId) await mustOwn(tx, h, userId, openings, scope.openingId);
      if (scope.sourceId) await mustOwn(tx, h, userId, leadSources, scope.sourceId);
      await checkQuotes(tx, h, userId, check.evidence);
      const [row] = await tx
        .insert(verificationChecks)
        .values({ tenantId: h.tenantId, userId, topic: check.topic, ...scope, body: check })
        .returning();
      return { id: row!.id };
    }),
  );
}

export async function answerQuestion(
  h: TenantHandle,
  userId: string,
  input: unknown,
  deps: LeadDeps,
) {
  const { question_key, ...body } = AnswerInput.parse(input);
  const today = dayOf(deps.now());
  if (body.expires_on && body.expires_on <= today) {
    throw invalid('expires_on', 'already_expired', 'Choose a later day.');
  }
  await withUserLock(h, userId, (lh) =>
    lh.run((tx) =>
      tx.insert(verificationAnswers).values({
        tenantId: h.tenantId,
        userId,
        questionKey: question_key,
        body,
        decidedOn: today,
      }),
    ),
  );
}

// ---------------------------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------------------------

type EvaluationView = Awaited<ReturnType<typeof evaluate>>;

async function gather(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  e: EvaluationView,
  principles: VerifyInput['principles'],
): Promise<VerifyInput> {
  const sources = await tx
    .select()
    .from(leadSources)
    .where(
      and(
        mine(leadSources, h, userId),
        eq(leadSources.leadId, e.lead_id),
        eq(leadSources.purpose, 'listing'),
      ),
    )
    .orderBy(asc(leadSources.createdAt), asc(leadSources.id));
  const sourceIds = sources.map((s) => s.id);
  const links = await newestLink(tx, h, userId, sourceIds);
  const looks = await tx
    .selectDistinctOn([leadObservations.sourceId], {
      sourceId: leadObservations.sourceId,
      outcome: leadObservations.outcome,
    })
    .from(leadObservations)
    .where(and(mine(leadObservations, h, userId), inArray(leadObservations.sourceId, sourceIds)))
    .orderBy(leadObservations.sourceId, desc(leadObservations.sequence));
  const openingIds = [...new Set(links.flatMap((l) => (l.openingId ? [l.openingId] : [])))];
  const opened = openingIds.length
    ? await tx
        .select()
        .from(openings)
        .where(and(mine(openings, h, userId), inArray(openings.id, openingIds)))
        .orderBy(asc(openings.id))
    : [];
  const direct = [...new Set(opened.map((o) => o.organizationId))];
  const relations = direct.length
    ? await tx
        .selectDistinctOn([organizationRelations.fromId, organizationRelations.toId])
        .from(organizationRelations)
        .where(
          and(
            mine(organizationRelations, h, userId),
            or(
              inArray(organizationRelations.fromId, direct),
              inArray(organizationRelations.toId, direct),
            ),
          ),
        )
        .orderBy(
          organizationRelations.fromId,
          organizationRelations.toId,
          desc(organizationRelations.createdAt),
        )
    : [];
  const orgIds = [...new Set([...direct, ...relations.flatMap((r) => [r.fromId, r.toId])])];
  const orgs = orgIds.length
    ? await tx
        .select()
        .from(organizations)
        .where(and(mine(organizations, h, userId), inArray(organizations.id, orgIds)))
        .orderBy(asc(organizations.id))
    : [];
  const about = [
    inArray(verificationChecks.sourceId, sourceIds),
    ...(orgIds.length ? [inArray(verificationChecks.organizationId, orgIds)] : []),
    ...(openingIds.length ? [inArray(verificationChecks.openingId, openingIds)] : []),
  ];
  const checks = (
    await tx
      .select()
      .from(verificationChecks)
      .where(and(mine(verificationChecks, h, userId), or(...about)))
      .orderBy(asc(verificationChecks.createdAt), asc(verificationChecks.id))
  ).map((c): RecordedCheck => ({
    id: c.id,
    recorded_at: c.createdAt.toISOString(),
    check: c.body as Check,
  }));
  const quoted = [...new Set(checks.flatMap((c) => c.check.evidence.map((q) => q.observation_id)))];
  const docs = quoted.length
    ? await tx
        .select({ o: leadObservations, s: leadSources })
        .from(leadObservations)
        .innerJoin(
          leadSources,
          and(
            eq(leadSources.tenantId, leadObservations.tenantId),
            eq(leadSources.id, leadObservations.sourceId),
          ),
        )
        .where(and(mine(leadObservations, h, userId), inArray(leadObservations.id, quoted)))
        .orderBy(asc(leadObservations.id))
    : [];
  const answers = await tx
    .select()
    .from(verificationAnswers)
    .where(mine(verificationAnswers, h, userId))
    .orderBy(asc(verificationAnswers.createdAt), asc(verificationAnswers.id));
  return {
    as_of: e.as_of,
    evaluation: {
      source_id: e.result.source_id,
      strategy: e.result.strategy,
      duplicate: e.result.duplicate,
      sources: e.result.sources.map((s) =>
        // The owner's own decisions count for the source they were made on.
        s.source_id === e.result.source_id
          ? { source_id: s.source_id, action: e.effective.action, review: e.effective.review }
          : { source_id: s.source_id, action: s.action, review: s.review },
      ),
    },
    sources: sources.map((s) => ({
      source_id: s.id,
      role: s.role as VerifyInput['sources'][number]['role'],
      url: s.locatorKind === 'url' ? s.locator : null,
      opening_id: links.find((l) => l.sourceId === s.id)?.openingId ?? null,
      failed: looks.find((l) => l.sourceId === s.id)?.outcome ?? null,
    })),
    openings: opened.map((o) => ({
      id: o.id,
      organization_id: o.organizationId,
      division: o.division,
    })),
    organizations: orgs.map((o) => ({ id: o.id, domain: o.domain })),
    relations: relations.map((r) => {
      const b = r.body as Omit<RelationInput, 'from_id' | 'to_id'>;
      return { from_id: r.fromId, to_id: r.toId, kind: b.kind, starts: b.starts, ends: b.ends };
    }),
    checks,
    evidence: docs.map(({ o, s }) => ({
      observation_id: o.id,
      source_id: s.id,
      url: s.locatorKind === 'url' ? s.locator : null,
      observed_at: o.observedAt.toISOString(),
      sha256: o.sha256!,
    })),
    principles,
    answers: answers.map((a) => ({
      question_key: a.questionKey,
      decided_on: a.decidedOn,
      ...(a.body as Pick<AnswerInput, 'answer' | 'expires_on'>),
    })),
  };
}

export interface DecisionView {
  id: string;
  lead_id: string;
  evaluation_id: string;
  number: number;
  result: Decision;
  result_sha256: string;
  /** What it is worth today. */
  standing: ReturnType<typeof standing>;
}
const decisionView = (
  d: typeof verificationDecisions.$inferSelect,
  today: string,
): DecisionView => ({
  id: d.id,
  lead_id: d.leadId,
  evaluation_id: d.evaluationId,
  number: d.number,
  result: d.result as Decision,
  result_sha256: d.resultSha256,
  standing: standing(d.result as Decision, today),
});

/** Other listings of the same opening, in any lead, count when looking for a repeat. */
async function openingDuplicate(
  h: TenantHandle,
  userId: string,
  leadId: string,
  openingIds: string[],
): Promise<EvaluationResult['duplicate']> {
  if (!openingIds.length) return null;
  const others = await h.run(async (tx) => {
    const ids = (
      await tx
        .selectDistinct({ id: openingLinks.sourceId })
        .from(openingLinks)
        .where(and(mine(openingLinks, h, userId), inArray(openingLinks.openingId, openingIds)))
    ).map((r) => r.id);
    const live = (await newestLink(tx, h, userId, ids)).filter(
      (l) => l.openingId && openingIds.includes(l.openingId),
    );
    return live.length
      ? tx
          .select()
          .from(leadSources)
          .where(
            and(
              mine(leadSources, h, userId),
              inArray(
                leadSources.id,
                live.map((l) => l.sourceId),
              ),
            ),
          )
          .orderBy(asc(leadSources.createdAt), asc(leadSources.id))
      : [];
  });
  const urls = others.filter((s) => s.locatorKind === 'url').map((s) => s.locator);
  const submitted = await findDuplicate(h, userId, leadId, urls);
  if (submitted?.kind === 'submitted') return submitted;
  const other = others.find((s) => s.leadId !== leadId);
  return other ? { kind: 'other_lead', reference: other.leadId } : null;
}

/**
 * Judges the lead again from its newest text, then verifies it. Frozen with its whole input, so an
 * old decision can always be computed again.
 */
export async function verify(
  h: TenantHandle,
  userId: string,
  leadId: string,
  deps: LeadDeps,
): Promise<DecisionView> {
  const today = dayOf(deps.now());
  const e = await evaluate(h, userId, leadId, today, deps);
  const { items, revisions } = await loadManifest(h, userId, e.manifest_id);
  const principles = revisions.principles ? items.principles : null;
  return withUserLock(h, userId, async (lh) => {
    const input = await lh.run((tx) => gather(tx, h, userId, e, principles));
    if (input.evaluation.duplicate?.kind !== 'submitted') {
      const more = await openingDuplicate(
        lh,
        userId,
        leadId,
        input.openings.map((o) => o.id),
      );
      input.evaluation.duplicate = more ?? input.evaluation.duplicate;
    }
    const result = verifyLead(input);
    const inputSha256 = sha256Hex(
      canonicalJson({ ruleset: result.ruleset, evaluation: e.id, input }),
    );
    return lh.run(async (tx) => {
      const [last] = await tx
        .select()
        .from(verificationDecisions)
        .where(
          and(mine(verificationDecisions, h, userId), eq(verificationDecisions.leadId, leadId)),
        )
        .orderBy(desc(verificationDecisions.number))
        .limit(1);
      if (last?.inputSha256 === inputSha256) return decisionView(last, today);
      const [row] = await tx
        .insert(verificationDecisions)
        .values({
          tenantId: h.tenantId,
          userId,
          leadId,
          evaluationId: e.id,
          number: (last?.number ?? 0) + 1,
          input,
          inputSha256,
          result,
          resultSha256: sha256Hex(canonicalJson(result)),
        })
        .returning();
      return decisionView(row!, today);
    });
  });
}

export async function reproduceDecision(h: TenantHandle, userId: string, id: string) {
  const [row] = await h.run((tx) =>
    tx
      .select()
      .from(verificationDecisions)
      .where(and(mine(verificationDecisions, h, userId), eq(verificationDecisions.id, id))),
  );
  if (!row) throw new LedgerNotFoundError('decision');
  const result = verifyLead(row.input as VerifyInput);
  return { matches: sha256Hex(canonicalJson(result)) === row.resultSha256 };
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

const REQUISITION =
  /\b(?:req(?:uisition)?|job)\s*(?:id|no\.?|number|#)\s*[:#]?\s*([A-Za-z0-9][\w-]{1,30})/i;

/** Listings that may show the same opening as one of this lead's. Suggestions only. */
async function suggestions(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  leadId: string,
): Promise<(Match & { other_lead_id: string })[]> {
  const rows = await tx
    .selectDistinctOn([leadExtractions.observationId], {
      x: leadExtractions,
      o: leadObservations,
      s: leadSources,
    })
    .from(leadExtractions)
    .innerJoin(
      leadObservations,
      and(
        eq(leadObservations.tenantId, leadExtractions.tenantId),
        eq(leadObservations.id, leadExtractions.observationId),
      ),
    )
    .innerJoin(
      leadSources,
      and(
        eq(leadSources.tenantId, leadObservations.tenantId),
        eq(leadSources.id, leadObservations.sourceId),
      ),
    )
    .where(and(mine(leadExtractions, h, userId), eq(leadSources.purpose, 'listing')))
    .orderBy(leadExtractions.observationId, desc(leadExtractions.revision));
  const newest = new Map<string, (typeof rows)[number]>();
  for (const r of rows) {
    if ((newest.get(r.s.id)?.o.sequence ?? 0) < r.o.sequence) newest.set(r.s.id, r);
  }
  const links = await newestLink(tx, h, userId, [...newest.keys()]);
  const linked = (id: string) => links.find((l) => l.sourceId === id)?.openingId ?? null;
  const listings = [...newest.values()].map(({ x, o, s }): Listing => {
    const list = (x.body as Extraction).annotations;
    const words = (a?: (typeof list)[number]) =>
      a?.evidence[0] ? o.body!.slice(a.evidence[0].start, a.evidence[0].end) : null;
    const party = (role: string) =>
      list.flatMap((a) => (a.kind === 'party' && a.role === role ? [a.name] : []))[0];
    return {
      source_id: s.id,
      url: s.locatorKind === 'url' ? s.locator : null,
      organization: party('end_client') ?? party('employer') ?? null,
      title: words(list.find((a) => a.kind === 'title')),
      requisition: REQUISITION.exec(o.body!)?.[1] ?? null,
    };
  });
  const leadOf = (id: string) => newest.get(id)!.s.leadId;
  return suggestMatches(listings).flatMap((m) => {
    const [here, there] =
      leadOf(m.source_id) === leadId ? [m.source_id, m.other_id] : [m.other_id, m.source_id];
    if (leadOf(here) !== leadId) return [];
    if (linked(here) !== null && linked(here) === linked(there)) return [];
    return [{ ...m, source_id: here, other_id: there, other_lead_id: leadOf(there) }];
  });
}

/** Everything the verification panel shows for one lead. */
export async function leadVerification(
  h: TenantHandle,
  userId: string,
  leadId: string,
  deps: LeadDeps,
) {
  return h.run(async (tx) => {
    await mustOwn(tx, h, userId, leads, leadId);
    const sources = await tx
      .select()
      .from(leadSources)
      .where(and(mine(leadSources, h, userId), eq(leadSources.leadId, leadId)));
    const ids = sources.map((s) => s.id);
    const audit = await tx
      .select()
      .from(openingLinks)
      .where(and(mine(openingLinks, h, userId), inArray(openingLinks.sourceId, ids)))
      .orderBy(asc(openingLinks.sourceId), asc(openingLinks.sequence));
    const orgs = await tx
      .select()
      .from(organizations)
      .where(mine(organizations, h, userId))
      .orderBy(asc(organizations.name), asc(organizations.id));
    const opened = await tx
      .select()
      .from(openings)
      .where(mine(openings, h, userId))
      .orderBy(asc(openings.title), asc(openings.id));
    const relations = await tx
      .select()
      .from(organizationRelations)
      .where(mine(organizationRelations, h, userId))
      .orderBy(asc(organizationRelations.createdAt));
    const checks = await tx
      .select()
      .from(verificationChecks)
      .where(mine(verificationChecks, h, userId))
      .orderBy(asc(verificationChecks.createdAt), asc(verificationChecks.id));
    const decisions = await tx
      .select()
      .from(verificationDecisions)
      .where(and(mine(verificationDecisions, h, userId), eq(verificationDecisions.leadId, leadId)))
      .orderBy(desc(verificationDecisions.number));
    const obs = await tx
      .select()
      .from(leadObservations)
      .where(and(mine(leadObservations, h, userId), inArray(leadObservations.sourceId, ids)));
    const attempts = await tx
      .select()
      .from(leadAttempts)
      .where(and(mine(leadAttempts, h, userId), inArray(leadAttempts.sourceId, ids)));
    const current = new Map(audit.map((l) => [l.sourceId, l.openingId]));
    const here = new Set([...current.values()].filter((x) => x !== null));
    const theirs = new Set(opened.filter((o) => here.has(o.id)).map((o) => o.organizationId));
    for (const r of relations) {
      if (theirs.has(r.fromId) || theirs.has(r.toId)) theirs.add(r.fromId).add(r.toId);
    }
    const today = dayOf(deps.now());
    return {
      organizations: orgs.map((o) => ({
        id: o.id,
        name: o.name,
        domain: o.domain,
        version: o.version,
      })),
      openings: opened.map((o) => ({
        id: o.id,
        organization_id: o.organizationId,
        title: o.title,
        requisition: o.requisition,
        division: o.division,
      })),
      relations: relations.map((r) => ({
        id: r.id,
        from_id: r.fromId,
        to_id: r.toId,
        ...(r.body as Omit<RelationInput, 'from_id' | 'to_id'>),
      })),
      links: audit.map((l) => ({
        source_id: l.sourceId,
        opening_id: l.openingId,
        reason: l.reason,
        at: l.createdAt.toISOString(),
      })),
      suggestions: await suggestions(tx, h, userId, leadId),
      checks: checks
        .filter(
          (c) =>
            (c.sourceId && ids.includes(c.sourceId)) ||
            (c.openingId && here.has(c.openingId)) ||
            (c.organizationId && theirs.has(c.organizationId)),
        )
        .map((c) => ({ id: c.id, recorded_at: c.createdAt.toISOString(), check: c.body as Check })),
      decisions: decisions.map((d) => decisionView(d, today)),
      /** Nothing is ever deleted; what is missing or damaged is said. */
      evidence: {
        kept: obs.filter((o) => o.body !== null).length,
        failed_looks: obs.filter((o) => o.body === null).length,
        damaged: obs
          .filter((o) => o.body !== null && sha256Hex(o.body) !== o.sha256)
          .map((o) => o.id),
        unfinished_reads: attempts.filter((a) => a.status === 'started').length,
      },
    };
  });
}
