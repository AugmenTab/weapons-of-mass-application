import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  ActivityFacts,
  type ActivityKind,
  checkContext,
  checkKind,
  checkParent,
  checkTerms,
  CorrectActivityInput,
  type CorrectActivityRequest,
  dedupeKey,
  domainOf,
  KIND_SUBJECT,
  kindDomain,
  type LedgerIssue,
  LedgerTimeError,
  type Occurred,
  type OccurredInput,
  type OpportunityType,
  type OpportunityVariant,
  RecordActivityInput,
  type RecordActivityRequest,
  type RecordResult,
  resolveOccurred,
  sameJobKey,
  type SubjectKind,
  VoidActivityInput,
} from '@wma/shared';
import type { TenantHandle, Tx } from '../client';
import {
  applicationAttempts,
  applicationPackets,
  ledgerActivities,
  ledgerEvents,
  ledgerOpportunities,
  ledgerOrganizations,
  ledgerRequests,
  ledgerSubjects,
} from '../schema';
import { employmentPostings } from './identity';
import { LedgerConflictError, LedgerNotFoundError, LedgerValidationError } from './errors';
import { canonicalJson, lockLedger, normalizeName, sha256Hex } from './util';

export interface LedgerDeps {
  /** Injected clock for recorded-at times (tests freeze it). */
  now: () => Date;
}
export const defaultLedgerDeps: LedgerDeps = { now: () => new Date() };

type Facts = ActivityFacts;
type ActivityRow = typeof ledgerActivities.$inferSelect;
type EventRow = typeof ledgerEvents.$inferSelect;
type Domain = 'employment' | 'commercial' | 'unclassified';

const CANDIDACY_KINDS = new Set<ActivityKind>([
  'application',
  'attempt',
  'confirmation',
  'interview_invitation',
  'interview',
  'outcome',
]);

// ---------------------------------------------------------------------------------------------
// Facts <-> event columns
// ---------------------------------------------------------------------------------------------

export function resolveFactsTime(occurred: OccurredInput, issues: LedgerIssue[]): Occurred | null {
  try {
    return resolveOccurred(occurred);
  } catch (e) {
    if (e instanceof LedgerTimeError) {
      issues.push({
        field: 'occurred',
        code: e.code,
        message: e.options.length ? `${e.message} (${e.options.join(' or ')})` : e.message,
      });
      return null;
    }
    issues.push({
      field: 'occurred',
      code: 'invalid_time',
      message: 'The activity time is not valid.',
    });
    return null;
  }
}

/** The contract checks for one state of an activity. */
export function checkFacts(
  type: OpportunityType | null,
  kind: ActivityKind,
  status: 'draft' | 'recorded',
  facts: Facts,
): { issues: LedgerIssue[]; warnings: LedgerIssue[]; occurred: Occurred | null } {
  const issues: LedgerIssue[] = [];
  const warnings: LedgerIssue[] = [];
  const occurred = resolveFactsTime(facts.occurred, issues);
  if (type) {
    const kindIssues = checkKind(type, kind, facts.result);
    // A draft may leave the result open; a recorded activity states what happened.
    issues.push(
      ...kindIssues.filter(
        (i) => !(status === 'draft' && i.code === 'invalid_result' && facts.result === null),
      ),
    );
  }
  issues.push(...checkTerms(kind, facts.terms));
  if (kindDomain(kind) === 'commercial' && facts.posting_url) {
    issues.push({
      field: 'posting_url',
      code: 'not_applicable',
      message: 'A posting URL belongs to employment activity.',
    });
  }
  if (facts.acceptance_description && kindDomain(kind) === 'employment') {
    issues.push({
      field: 'acceptance_description',
      code: 'not_applicable',
      message: 'Acceptance terms belong to commercial activity.',
    });
  }
  if (occurred?.precision === 'unknown') {
    warnings.push({
      field: 'occurred',
      code: 'unknown_date',
      message: 'The date is unknown, so this stays out of dated totals until you add it.',
    });
  }
  if (facts.mode === 'assisted' && !facts.authorization_ref) {
    warnings.push({
      field: 'authorization_ref',
      code: 'incomplete_provenance',
      message: 'Assisted activity has no authorization reference.',
    });
  }
  return { issues, warnings, occurred };
}

function eventColumns(facts: Facts, occurred: Occurred) {
  return {
    timePrecision: occurred.precision,
    occurredAt: occurred.instant ? new Date(occurred.instant) : null,
    localDate: occurred.localDate,
    zone: occurred.zone,
    occurredRaw: canonicalJson(facts.occurred),
    result: facts.result,
    mode: facts.mode,
    method: facts.method,
    authorizationRef: facts.authorization_ref,
    evidenceClaim: facts.evidence_claim,
    roleTitle: facts.role_title,
    postingUrl: facts.posting_url,
    contact: facts.contact,
    description: facts.description,
    amount: facts.terms?.amount ?? null,
    currency: facts.terms?.currency ?? null,
    basis: facts.terms?.basis ?? null,
    volume: facts.terms?.volume ?? null,
    unit: facts.terms?.unit ?? null,
    acceptanceDescription: facts.acceptance_description,
    privateNote: facts.private_note,
  };
}

/** The facts a stored event states (the inverse of eventColumns). */
export function factsFromEvent(e: EventRow): Facts {
  return ActivityFacts.parse({
    occurred: e.occurredRaw ? JSON.parse(e.occurredRaw) : { precision: 'unknown', zone: e.zone },
    result: e.result,
    mode: e.mode,
    method: e.method,
    authorization_ref: e.authorizationRef,
    evidence_claim: e.evidenceClaim,
    role_title: e.roleTitle,
    posting_url: e.postingUrl,
    contact: e.contact,
    description: e.description,
    terms:
      e.amount !== null
        ? { amount: e.amount, currency: e.currency, basis: e.basis, volume: e.volume, unit: e.unit }
        : null,
    acceptance_description: e.acceptanceDescription,
    private_note: e.privateNote,
  });
}

// ---------------------------------------------------------------------------------------------
// Idempotency
// ---------------------------------------------------------------------------------------------

async function replay<T>(
  tx: Tx,
  tenantId: string,
  userId: string,
  key: string,
  hash: string,
): Promise<T | null> {
  const [row] = await tx
    .select()
    .from(ledgerRequests)
    .where(
      and(
        eq(ledgerRequests.tenantId, tenantId),
        eq(ledgerRequests.userId, userId),
        eq(ledgerRequests.key, key),
      ),
    );
  if (!row) return null;
  if (row.requestHash !== hash) {
    throw new LedgerConflictError(
      'idempotency_mismatch',
      'This request key was already used for a different change.',
    );
  }
  return { ...(row.response as T), replayed: true };
}

async function remember(
  tx: Tx,
  tenantId: string,
  userId: string,
  key: string,
  hash: string,
  response: unknown,
) {
  await tx.insert(ledgerRequests).values({ tenantId, userId, key, requestHash: hash, response });
}

const nextSeq = async (tx: Tx): Promise<bigint> => {
  const r = await tx.execute<{ n: string }>(sql`select nextval('ledger_seq')::text as n`);
  return BigInt(r.rows[0]!.n);
};

// ---------------------------------------------------------------------------------------------
// Record
// ---------------------------------------------------------------------------------------------

interface ResolvedPlace {
  organizationId: string | null;
  opportunityId: string | null;
  subjectId: string | null;
}

async function loadOwned<T extends { userId: string }>(
  rows: Promise<T[]>,
  userId: string,
  what: string,
): Promise<T> {
  const [row] = await rows;
  if (!row || row.userId !== userId) throw new LedgerNotFoundError(what);
  return row;
}

/**
 * Appends a new activity with its first event. Derives nothing from the client beyond what it
 * states: tenant and user come from the handle and session, the recorded time from the clock.
 */
export async function recordActivity(
  handle: TenantHandle,
  userId: string,
  request: RecordActivityRequest,
  deps: LedgerDeps = defaultLedgerDeps,
  extra: {
    actor?: 'user' | 'import' | 'agent';
    sourceNamespace?: string;
    sourceKey?: string | null;
    sourceHash?: string | null;
    importBatchId?: string | null;
  } = {},
): Promise<RecordResult> {
  const input = RecordActivityInput.parse(request);
  const { idempotency_key: key, ...rest } = input;
  const hash = sha256Hex(canonicalJson({ op: 'record', ...rest, extra }));
  return handle.run(async (tx) => {
    await lockLedger(tx, handle.tenantId);
    const prior = await replay<RecordResult>(tx, handle.tenantId, userId, key, hash);
    if (prior) return prior;
    const result = await recordInTx(tx, handle.tenantId, userId, input, deps, extra);
    await remember(tx, handle.tenantId, userId, key, hash, result);
    return result;
  });
}

export async function recordInTx(
  tx: Tx,
  tenantId: string,
  userId: string,
  input: RecordActivityInput,
  deps: LedgerDeps,
  extra: {
    actor?: 'user' | 'import' | 'agent';
    sourceNamespace?: string;
    sourceKey?: string | null;
    sourceHash?: string | null;
    importBatchId?: string | null;
  } = {},
): Promise<RecordResult> {
  const issues: LedgerIssue[] = [];
  const cls = input.classification;
  let type: OpportunityType | null = null;
  let variant: OpportunityVariant | null = null;
  let domain: Domain = 'unclassified';
  if (cls === 'unclassified') {
    if (
      input.opportunity_id ||
      input.new_opportunity ||
      input.subject_id ||
      input.parent_subject_id
    ) {
      issues.push({
        field: 'classification',
        code: 'classification_required',
        message: 'Choose what this was for before linking it to an opportunity.',
      });
    }
  } else {
    const ctx = checkContext(cls.type, cls.variant);
    issues.push(...ctx);
    if (ctx.length === 0) {
      type = cls.type;
      variant = cls.variant;
      domain = domainOf(cls.type);
    }
  }
  const facts = input.facts;
  const checked = checkFacts(type, input.kind, input.status, facts);
  issues.push(...checked.issues);
  if (issues.length) throw new LedgerValidationError(issues);

  const place = await resolvePlace(tx, tenantId, userId, input, type, variant, issues);
  if (issues.length) throw new LedgerValidationError(issues);

  const warnings = [...checked.warnings];
  if (input.kind === 'application' && input.status === 'recorded') {
    warnings.push({
      field: 'evidence',
      code: 'no_receipt',
      message: 'No receipt is attached yet; the application still counts as self-recorded.',
    });
  }
  const seq = await nextSeq(tx);
  const activityId = randomUUID();
  const eventId = randomUUID();
  const occurred = checked.occurred!;
  await tx.insert(ledgerActivities).values({
    id: activityId,
    tenantId,
    userId,
    domain,
    opportunityType: type,
    opportunityVariant: variant,
    opportunityId: place.opportunityId,
    subjectId: place.subjectId,
    organizationId: place.organizationId,
    kind: input.kind,
    sourceNamespace: extra.sourceNamespace ?? 'manual',
    sourceKey: extra.sourceKey ?? null,
    sourceHash: extra.sourceHash ?? null,
    currentRevision: 1,
    currentEventId: eventId,
    status: input.status,
    voided: false,
    timePrecision: occurred.precision,
    localDate: occurred.localDate,
    result: facts.result,
    updatedSeq: seq,
  });
  await tx.insert(ledgerEvents).values({
    id: eventId,
    tenantId,
    userId,
    activityId,
    revision: 1,
    seq,
    op: 'record',
    status: input.status,
    recordedAt: deps.now(),
    actor: extra.actor ?? 'user',
    importBatchId: extra.importBatchId ?? null,
    ...eventColumns(facts, occurred),
  });
  if (extra.actor !== 'agent')
    await refuseOpenAttempt(tx, tenantId, userId, activityId, input.kind, true);
  return {
    activity_id: activityId,
    event_id: eventId,
    revision: 1,
    opportunity_id: place.opportunityId,
    subject_id: place.subjectId,
    organization_id: place.organizationId,
    warnings,
    replayed: false,
  };
}

/**
 * An application this machine is sending, or may have sent, is not entered a second time by hand.
 * Asked after the change, in its transaction, so it goes by the posting the entry has now, whether
 * the entry names it or inherits it from its opening. A refusal undoes the change. Both sides take
 * the ledger lock, so whichever comes second sees the other. `tried`: a try that failed counts too.
 */
async function refuseOpenAttempt(
  tx: Tx,
  tenantId: string,
  userId: string,
  activityId: string,
  kind: ActivityKind,
  tried: boolean,
): Promise<void> {
  if (kind !== 'application' && kind !== 'attempt') return;
  const attempts = await tx
    .select({
      id: applicationAttempts.id,
      state: applicationAttempts.state,
      key: applicationAttempts.postingKey,
      about: applicationPackets.body,
    })
    .from(applicationAttempts)
    .innerJoin(
      applicationPackets,
      and(
        eq(applicationPackets.tenantId, applicationAttempts.tenantId),
        eq(applicationPackets.id, applicationAttempts.packetId),
      ),
    )
    .where(
      and(
        eq(applicationAttempts.tenantId, tenantId),
        eq(applicationAttempts.userId, userId),
        inArray(applicationAttempts.state, ['reserved', 'sending', 'unknown']),
      ),
    );
  if (!attempts.length) return;
  const [entry] = await employmentPostings(tx, tenantId, userId, activityId);
  if (!entry || entry.voided || (!tried && entry.result === 'failed')) return;
  const [role] = await tx
    .select({
      title: ledgerOpportunities.roleTitle,
      label: ledgerOpportunities.label,
      matchKey: ledgerOpportunities.matchKey,
      employer: ledgerOrganizations.normalizedName,
    })
    .from(ledgerOpportunities)
    .leftJoin(
      ledgerOrganizations,
      and(
        eq(ledgerOrganizations.tenantId, ledgerOpportunities.tenantId),
        eq(ledgerOrganizations.id, ledgerOpportunities.organizationId),
      ),
    )
    .where(
      and(
        eq(ledgerOpportunities.tenantId, tenantId),
        eq(ledgerOpportunities.id, entry.opportunity_id),
      ),
    );
  const open = attempts.find((a) => {
    // An entry may know the number of a posting and not its board.
    if (entry.key) return sameJobKey(a.key, entry.key);
    // One without any posting is told apart by its role, as it is before sending.
    const b = a.about as { employer: string; title: string };
    return (
      role!.matchKey === null &&
      role!.employer === normalizeName(b.employer) &&
      normalizeName(role!.title ?? role!.label) === normalizeName(b.title)
    );
  });
  if (!open) return;
  throw new LedgerConflictError(
    'attempt_open',
    open.state === 'unknown'
      ? 'WoMA may already have sent this application. Settle that attempt instead of adding another.'
      : 'WoMA is sending this application right now.',
    { attempt_id: open.id },
  );
}

async function resolvePlace(
  tx: Tx,
  tenantId: string,
  userId: string,
  input: RecordActivityInput,
  type: OpportunityType | null,
  variant: OpportunityVariant | null,
  issues: LedgerIssue[],
): Promise<ResolvedPlace> {
  let organizationId: string | null = null;
  if (input.organization_id) {
    const org = await loadOwned(
      tx
        .select()
        .from(ledgerOrganizations)
        .where(
          and(
            eq(ledgerOrganizations.tenantId, tenantId),
            eq(ledgerOrganizations.id, input.organization_id),
          ),
        ),
      userId,
      'organization',
    );
    organizationId = org.id;
  } else if (input.new_organization) {
    const o = input.new_organization;
    const [org] = await tx
      .insert(ledgerOrganizations)
      .values({
        tenantId,
        userId,
        displayName: o.display_name,
        normalizedName: normalizeName(o.display_name),
        canonicalDomain: o.canonical_domain,
        street: o.street,
        city: o.city,
        state: o.state,
        postalCode: o.postal_code,
        phone: o.phone,
        webAddress: o.web_address,
      })
      .returning({ id: ledgerOrganizations.id });
    organizationId = org!.id;
  }
  if (!type) return { organizationId, opportunityId: null, subjectId: null };

  const wantSubject: SubjectKind | null = KIND_SUBJECT[input.kind];
  let opportunityId: string | null = null;
  let subjectId: string | null = null;

  // An explicit answer to a duplicate warning links to that candidacy.
  const linkTo =
    input.duplicate_decision && 'link_to_subject_id' in input.duplicate_decision
      ? input.duplicate_decision.link_to_subject_id
      : null;
  const subjectRef = input.subject_id ?? linkTo;
  if (subjectRef) {
    const subj = await loadOwned(
      tx
        .select()
        .from(ledgerSubjects)
        .where(and(eq(ledgerSubjects.tenantId, tenantId), eq(ledgerSubjects.id, subjectRef))),
      userId,
      'subject',
    );
    if (input.opportunity_id && input.opportunity_id !== subj.opportunityId) {
      issues.push({
        field: 'subject_id',
        code: 'subject_other_opportunity',
        message: 'That item belongs to a different opportunity.',
      });
    }
    if (subj.kind !== wantSubject) {
      issues.push({
        field: 'subject_id',
        code: 'subject_kind',
        message: `A ${input.kind.replace('_', ' ')} cannot be recorded against a ${subj.kind}.`,
      });
    }
    opportunityId = subj.opportunityId;
    subjectId = subj.id;
  } else if (input.opportunity_id) {
    opportunityId = input.opportunity_id;
  }

  if (opportunityId) {
    const opp = await loadOwned(
      tx
        .select()
        .from(ledgerOpportunities)
        .where(
          and(
            eq(ledgerOpportunities.tenantId, tenantId),
            eq(ledgerOpportunities.id, opportunityId),
          ),
        ),
      userId,
      'opportunity',
    );
    if (opp.type !== type || opp.variant !== variant) {
      issues.push({
        field: 'classification',
        code: 'opportunity_type_mismatch',
        message: `That opportunity is ${opp.type}${opp.variant ? ` (${opp.variant})` : ''}; reclassifying needs a void and a new record.`,
      });
    }
    if (organizationId === null) organizationId = opp.organizationId;
  } else if (wantSubject || input.new_opportunity) {
    const n = input.new_opportunity;
    const isEmployment = type === 'employment';
    const label = n?.label ?? n?.role_title ?? input.facts.role_title ?? null;
    if (!isEmployment && !label) {
      issues.push({
        field: 'label',
        code: 'label_required',
        message: 'Give the opportunity a label.',
      });
      return { organizationId, opportunityId: null, subjectId: null };
    }
    const url = n?.url ?? input.facts.posting_url ?? null;
    const matchKey =
      isEmployment && (url || (n?.ats && n?.ats_job_id))
        ? dedupeKey({ ats: n?.ats ?? null, atsJobId: n?.ats_job_id ?? null, url: url ?? '' })
        : null;
    if (isEmployment && CANDIDACY_KINDS.has(input.kind) && !input.duplicate_decision) {
      const candidates = await findPossibleDuplicates(
        tx,
        tenantId,
        userId,
        matchKey,
        organizationId,
        n?.role_title ?? input.facts.role_title,
      );
      if (candidates.length) {
        throw new LedgerConflictError(
          'possible_duplicate',
          'This looks like an application you already recorded. Link it, or confirm it is a different role.',
          {
            candidates,
          },
        );
      }
    }
    const [opp] = await tx
      .insert(ledgerOpportunities)
      .values({
        tenantId,
        userId,
        type,
        variant,
        domain: domainOf(type),
        organizationId,
        label: label ?? 'Untitled role',
        roleTitle: n?.role_title ?? input.facts.role_title ?? null,
        sourceUrl: url,
        matchKey,
        ats: n?.ats ?? null,
        atsJobId: n?.ats_job_id ?? null,
        location: n?.location ?? null,
        description: n?.description ?? null,
      })
      .returning({ id: ledgerOpportunities.id });
    opportunityId = opp!.id;
  } else if (type === 'employment') {
    // Job fair, employer contact or other action with no opening: employment context, no opportunity.
    return { organizationId, opportunityId: null, subjectId: null };
  }

  if (!subjectId && wantSubject && opportunityId) {
    let parentKind: SubjectKind | null = null;
    if (input.parent_subject_id) {
      const parent = await loadOwned(
        tx
          .select()
          .from(ledgerSubjects)
          .where(
            and(
              eq(ledgerSubjects.tenantId, tenantId),
              eq(ledgerSubjects.id, input.parent_subject_id),
            ),
          ),
        userId,
        'parent',
      );
      if (parent.opportunityId !== opportunityId) {
        issues.push({
          field: 'parent_subject_id',
          code: 'parent_other_opportunity',
          message: 'The linked item belongs to a different opportunity.',
        });
      }
      parentKind = parent.kind;
    }
    issues.push(...checkParent(wantSubject, parentKind));
    if (issues.length) return { organizationId, opportunityId, subjectId: null };
    const [subj] = await tx
      .insert(ledgerSubjects)
      .values({
        tenantId,
        userId,
        opportunityId,
        kind: wantSubject,
        parentId: input.parent_subject_id,
        label: input.subject_label,
      })
      .returning({ id: ledgerSubjects.id });
    subjectId = subj!.id;
  } else if (input.parent_subject_id && subjectId) {
    issues.push({
      field: 'parent_subject_id',
      code: 'parent_fixed',
      message: 'An existing item keeps its original link.',
    });
  }
  return { organizationId, opportunityId, subjectId };
}

export interface DuplicateCandidate {
  subject_id: string;
  opportunity_id: string;
  label: string;
  organization: string | null;
  reason: 'same_posting' | 'same_employer_and_title';
}

async function findPossibleDuplicates(
  tx: Tx,
  tenantId: string,
  userId: string,
  matchKey: string | null,
  organizationId: string | null,
  roleTitle: string | null | undefined,
): Promise<DuplicateCandidate[]> {
  const conds = [];
  // The same posting by its effective identity now, not the address an opening was created with.
  const samePosting = matchKey
    ? [
        ...new Set(
          (await employmentPostings(tx, tenantId, userId))
            .filter((r) => r.key && sameJobKey(r.key, matchKey) && !r.voided)
            .map((r) => r.opportunity_id),
        ),
      ]
    : [];
  const posting = samePosting.length
    ? sql`o.id in (${sql.join(
        samePosting.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`
    : null;
  if (posting) conds.push(posting);
  if (organizationId && roleTitle) {
    conds.push(
      sql`(o.organization_id = ${organizationId} and lower(btrim(coalesce(o.role_title, o.label))) = ${roleTitle.trim().toLowerCase()})`,
    );
  }
  if (!conds.length) return [];
  const r = await tx.execute<{
    subject_id: string;
    opportunity_id: string;
    label: string;
    organization: string | null;
    same_posting: boolean;
  }>(sql`
    select s.id as subject_id, o.id as opportunity_id, o.label, org.display_name as organization,
           (${posting ?? sql`false`}) as same_posting
      from ledger_opportunities o
      join ledger_subjects s on s.tenant_id = o.tenant_id and s.opportunity_id = o.id and s.kind = 'candidacy'
      left join ledger_organizations org on org.tenant_id = o.tenant_id and org.id = o.organization_id
     where o.tenant_id = ${tenantId} and o.user_id = ${userId} and o.type = 'employment'
       and (${sql.join(conds, sql` or `)})
     order by o.created_at, s.created_at
     limit 10`);
  return r.rows.map((x) => ({
    subject_id: x.subject_id,
    opportunity_id: x.opportunity_id,
    label: x.label,
    organization: x.organization,
    reason: x.same_posting ? 'same_posting' : 'same_employer_and_title',
  }));
}

// ---------------------------------------------------------------------------------------------
// Correct, void, restore
// ---------------------------------------------------------------------------------------------

export interface RevisionResult {
  activity_id: string;
  event_id: string;
  revision: number;
  voided: boolean;
  warnings: LedgerIssue[];
  replayed: boolean;
}

async function loadForChange(
  tx: Tx,
  tenantId: string,
  userId: string,
  activityId: string,
  expected: number,
): Promise<{ activity: ActivityRow; event: EventRow }> {
  const activity = await loadOwned(
    tx
      .select()
      .from(ledgerActivities)
      .where(and(eq(ledgerActivities.tenantId, tenantId), eq(ledgerActivities.id, activityId))),
    userId,
    'activity',
  );
  const [event] = await tx
    .select()
    .from(ledgerEvents)
    .where(and(eq(ledgerEvents.tenantId, tenantId), eq(ledgerEvents.id, activity.currentEventId)));
  if (activity.currentRevision !== expected) {
    throw new LedgerConflictError(
      'stale_revision',
      'Someone changed this activity since you opened it. Review the current version; your edits are kept.',
      {
        current_revision: activity.currentRevision,
        voided: activity.voided,
        current: factsFromEvent(event!),
      },
    );
  }
  return { activity, event: event! };
}

async function appendRevision(
  tx: Tx,
  activity: ActivityRow,
  prev: EventRow,
  op: 'correct' | 'void' | 'restore',
  status: 'draft' | 'recorded',
  facts: Facts,
  occurred: Occurred,
  reason: string,
  deps: LedgerDeps,
  actor: 'user' | 'import' | 'agent' = 'user',
): Promise<{ eventId: string; revision: number }> {
  const seq = await nextSeq(tx);
  const eventId = randomUUID();
  const revision = activity.currentRevision + 1;
  await tx.insert(ledgerEvents).values({
    id: eventId,
    tenantId: activity.tenantId,
    userId: activity.userId,
    activityId: activity.id,
    revision,
    seq,
    op,
    status,
    supersedesEventId: prev.id,
    reason,
    recordedAt: deps.now(),
    actor,
    ...eventColumns(facts, occurred),
  });
  const updated = await tx
    .update(ledgerActivities)
    .set({
      currentRevision: revision,
      currentEventId: eventId,
      status,
      voided: op === 'void',
      timePrecision: occurred.precision,
      localDate: occurred.localDate,
      result: facts.result,
      updatedSeq: seq,
    })
    .where(
      and(
        eq(ledgerActivities.tenantId, activity.tenantId),
        eq(ledgerActivities.id, activity.id),
        eq(ledgerActivities.currentRevision, activity.currentRevision),
      ),
    )
    .returning({ id: ledgerActivities.id });
  if (updated.length !== 1)
    throw new LedgerConflictError('stale_revision', 'The activity changed during this save.');
  return { eventId, revision };
}

/** Appends a corrected revision (old and new values stay in the history; a reason is required). */
export async function correctActivity(
  handle: TenantHandle,
  userId: string,
  activityId: string,
  request: CorrectActivityRequest,
  deps: LedgerDeps = defaultLedgerDeps,
  /** `agent`: WoMA added something by itself, and the owner did not write it. */
  actor: 'user' | 'agent' = 'user',
): Promise<RevisionResult> {
  const input = CorrectActivityInput.parse(request);
  const { idempotency_key: key, ...rest } = input;
  const hash = sha256Hex(
    canonicalJson({
      op: 'correct',
      activityId,
      ...rest,
      named: Object.keys(request.changes ?? {}).sort(),
    }),
  );
  return handle.run(async (tx) => {
    await lockLedger(tx, handle.tenantId);
    const prior = await replay<RevisionResult>(tx, handle.tenantId, userId, key, hash);
    if (prior) return prior;
    const { activity, event } = await loadForChange(
      tx,
      handle.tenantId,
      userId,
      activityId,
      input.expected_revision,
    );
    const base = factsFromEvent(event);
    // Only the fields the request names change (parsing fills defaults for the rest).
    const named = new Set(Object.keys((request as { changes?: object }).changes ?? {}));
    const changes = Object.fromEntries(Object.entries(input.changes).filter(([f]) => named.has(f)));
    const merged = ActivityFacts.parse({ ...base, ...changes });
    if (input.finalize && activity.status === 'recorded') {
      throw new LedgerConflictError('already_recorded', 'This activity is already recorded.');
    }
    const status = input.finalize ? 'recorded' : activity.status;
    const unchanged =
      canonicalJson(merged) === canonicalJson(base) &&
      status === activity.status &&
      !activity.voided;
    if (unchanged) {
      throw new LedgerValidationError([
        { field: 'changes', code: 'no_change', message: 'Nothing would change.' },
      ]);
    }
    const checked = checkFacts(activity.opportunityType, activity.kind, status, merged);
    if (checked.issues.length) throw new LedgerValidationError(checked.issues);
    const { eventId, revision } = await appendRevision(
      tx,
      activity,
      event,
      'correct',
      status,
      merged,
      checked.occurred!,
      input.reason,
      deps,
      actor,
    );
    await refuseOpenAttempt(tx, handle.tenantId, userId, activity.id, activity.kind, false);
    const result: RevisionResult = {
      activity_id: activity.id,
      event_id: eventId,
      revision,
      voided: false,
      warnings: checked.warnings,
      replayed: false,
    };
    await remember(tx, handle.tenantId, userId, key, hash, result);
    return result;
  });
}

function voidOrRestore(op: 'void' | 'restore') {
  return async (
    handle: TenantHandle,
    userId: string,
    activityId: string,
    request: { idempotency_key: string; expected_revision: number; reason: string },
    deps: LedgerDeps = defaultLedgerDeps,
  ): Promise<RevisionResult> => {
    const input = VoidActivityInput.parse(request);
    const { idempotency_key: key, ...rest } = input;
    const hash = sha256Hex(canonicalJson({ op, activityId, ...rest }));
    return handle.run(async (tx) => {
      await lockLedger(tx, handle.tenantId);
      const prior = await replay<RevisionResult>(tx, handle.tenantId, userId, key, hash);
      if (prior) return prior;
      const { activity, event } = await loadForChange(
        tx,
        handle.tenantId,
        userId,
        activityId,
        input.expected_revision,
      );
      if (op === 'void' && activity.voided)
        throw new LedgerConflictError('already_voided', 'This activity is already void.');
      if (op === 'restore' && !activity.voided)
        throw new LedgerConflictError('not_voided', 'This activity is not void.');
      const facts = factsFromEvent(event);
      const occurred = resolveOccurred(facts.occurred);
      const { eventId, revision } = await appendRevision(
        tx,
        activity,
        event,
        op,
        activity.status,
        facts,
        occurred,
        input.reason,
        deps,
      );
      if (op === 'restore')
        await refuseOpenAttempt(tx, handle.tenantId, userId, activity.id, activity.kind, false);
      const result: RevisionResult = {
        activity_id: activity.id,
        event_id: eventId,
        revision,
        voided: op === 'void',
        warnings: [],
        replayed: false,
      };
      await remember(tx, handle.tenantId, userId, key, hash, result);
      return result;
    });
  };
}

/** Voids an activity with a reason; its history stays and a later restore or correction recovers it. */
export const voidActivity = voidOrRestore('void');
/** Recovers an erroneously voided activity (a new revision; the void stays in the history). */
export const restoreActivity = voidOrRestore('restore');

/** Activities by id for this owner (used to validate client-supplied ids in bulk). */
export async function ownedActivityIds(
  tx: Tx,
  tenantId: string,
  userId: string,
  ids: string[],
): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = await tx
    .select({ id: ledgerActivities.id })
    .from(ledgerActivities)
    .where(
      and(
        eq(ledgerActivities.tenantId, tenantId),
        eq(ledgerActivities.userId, userId),
        inArray(ledgerActivities.id, ids),
      ),
    );
  return new Set(rows.map((r) => r.id));
}
