import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import { dedupeKey, type DedupeInput } from '@wma/shared';
import type { LedgerListQuery } from '@wma/shared';
import type { TenantHandle, Tx } from '../client';
import { ledgerActivities, ledgerEvents } from '../schema';
import { factsFromEvent } from './commands';
import { LedgerNotFoundError } from './errors';
import { lockLedger } from './util';

type Domain = 'employment' | 'commercial' | 'unclassified';

export interface LedgerEvidenceRef {
  link_id: string;
  evidence_id: string;
  label: string;
  purpose: 'confirmation' | 'supporting';
  attestation: string | null;
  linked_at: string;
  added_seq: string;
  removed_at: string | null;
  removed_reason: string | null;
  media_type: string;
  display_name: string;
  byte_count: number;
  sha256: string;
  /** available, missing or damaged, as last checked (no blob read here). */
  blob_state: string;
  redaction_of: string | null;
  acquired_at: string | null;
}

export interface LedgerTerms {
  amount: string;
  currency: string;
  basis: string;
  volume: string | null;
  unit: string | null;
}

/** One effective activity as of a cursor: the phase 02 report input. */
export interface LedgerReadRow {
  activity_id: string;
  kind: string;
  domain: Domain;
  opportunity_type: string | null;
  opportunity_variant: string | null;
  opportunity_id: string | null;
  opportunity_label: string | null;
  subject_id: string | null;
  subject_kind: string | null;
  subject_label: string | null;
  parent_subject_id: string | null;
  organization_id: string | null;
  organization_name: string | null;
  source_namespace: string;
  source_key: string | null;
  /** Immutable ordering key: the record cursor of the activity's first event. */
  first_seq: string;
  event_id: string;
  revision: number;
  op: 'record' | 'correct' | 'void' | 'restore';
  status: 'draft' | 'recorded';
  voided: boolean;
  /** Whether any revision up to the cursor corrected or voided the original. */
  corrected: boolean;
  time_precision: 'instant' | 'date' | 'unknown';
  occurred_at: string | null;
  local_date: string | null;
  zone: string;
  recorded_at: string;
  first_recorded_at: string;
  seq: string;
  result: string | null;
  mode: string;
  method: string;
  authorization_ref: string | null;
  evidence_claim: string | null;
  role_title: string | null;
  posting_url: string | null;
  contact: Record<string, string | null>;
  description: string | null;
  terms: LedgerTerms | null;
  acceptance_description: string | null;
  private_note: string | null;
  evidence: LedgerEvidenceRef[];
}

export interface LedgerReadOptions {
  /** Record cursor: only events and evidence associations at or below it. Default: now. */
  cursor?: bigint;
  domains?: Domain[];
  /** Include activities whose effective revision is a void (default false). */
  includeVoided?: boolean;
  /** Include drafts (default false). */
  includeDrafts?: boolean;
}

/** The newest record cursor this owner can see. */
export async function currentLedgerCursor(
  tx: Tx,
  tenantId: string,
  userId: string,
): Promise<bigint> {
  const r = await tx.execute<{ n: string }>(sql`
    select greatest(
      (select coalesce(max(seq), 0) from ledger_events where tenant_id = ${tenantId} and user_id = ${userId}),
      (select coalesce(max(seq), 0) from ledger_evidence where tenant_id = ${tenantId} and user_id = ${userId}),
      (select coalesce(max(greatest(added_seq, coalesce(removed_seq, 0))), 0) from ledger_evidence_links where tenant_id = ${tenantId} and user_id = ${userId})
    )::text as n`);
  return BigInt(r.rows[0]!.n);
}

const iso = (d: Date | string | null): string | null =>
  d === null ? null : new Date(d).toISOString();

/**
 * Effective activities as of a record cursor, with frozen contact facts, evidence associations
 * valid at that cursor and correction state. Two queries; no blob reads.
 */
export async function readLedgerInTx(
  tx: Tx,
  tenantId: string,
  userId: string,
  opts: LedgerReadOptions = {},
): Promise<{ cursor: bigint; rows: LedgerReadRow[] }> {
  const cursor = opts.cursor ?? (await currentLedgerCursor(tx, tenantId, userId));
  const domains = opts.domains ?? ['employment', 'commercial', 'unclassified'];
  const r = await tx.execute<Record<string, unknown>>(sql`
    with eff as (
      select distinct on (e.activity_id) e.*
        from ledger_events e
       where e.tenant_id = ${tenantId} and e.user_id = ${userId} and e.seq <= ${cursor.toString()}::bigint
       order by e.activity_id, e.revision desc
    )
    select a.id as activity_id, a.kind, a.domain, a.opportunity_type, a.opportunity_variant, a.opportunity_id,
           o.label as opportunity_label, a.subject_id, s.kind as subject_kind, s.label as subject_label,
           s.parent_id as parent_subject_id, a.organization_id, org.display_name as organization_name,
           a.source_namespace, a.source_key, first.seq::text as first_seq, first.recorded_at as first_recorded_at,
           eff.id as event_id, eff.revision, eff.op, eff.status, eff.time_precision, eff.occurred_at,
           eff.local_date::text as local_date, eff.zone, eff.recorded_at, eff.seq::text as seq, eff.result, eff.mode,
           eff.method, eff.authorization_ref, eff.evidence_claim, eff.role_title, eff.posting_url, eff.contact,
           eff.description, eff.amount::text as amount, eff.currency, eff.basis, eff.volume::text as volume, eff.unit,
           eff.acceptance_description, eff.private_note, eff.occurred_raw
      from eff
      join ledger_activities a on a.tenant_id = eff.tenant_id and a.id = eff.activity_id
      join ledger_events first on first.tenant_id = a.tenant_id and first.activity_id = a.id and first.revision = 1
      left join ledger_opportunities o on o.tenant_id = a.tenant_id and o.id = a.opportunity_id
      left join ledger_subjects s on s.tenant_id = a.tenant_id and s.id = a.subject_id
      left join ledger_organizations org on org.tenant_id = a.tenant_id and org.id = a.organization_id
     where a.domain = any(${sql.raw(`array[${domains.map((d) => `'${d}'`).join(',')}]::ledger_domain[]`)})
       ${opts.includeVoided ? sql`` : sql`and eff.op <> 'void'`}
       ${opts.includeDrafts ? sql`` : sql`and eff.status = 'recorded'`}
     order by eff.local_date nulls last, eff.occurred_at nulls first, first.seq`);
  const ids = r.rows.map((x) => x.activity_id as string);
  const evidence = await evidenceAsOf(tx, tenantId, userId, ids, cursor);
  const rows = r.rows.map((x): LedgerReadRow => ({
    activity_id: x.activity_id as string,
    kind: x.kind as string,
    domain: x.domain as Domain,
    opportunity_type: (x.opportunity_type as string) ?? null,
    opportunity_variant: (x.opportunity_variant as string) ?? null,
    opportunity_id: (x.opportunity_id as string) ?? null,
    opportunity_label: (x.opportunity_label as string) ?? null,
    subject_id: (x.subject_id as string) ?? null,
    subject_kind: (x.subject_kind as string) ?? null,
    subject_label: (x.subject_label as string) ?? null,
    parent_subject_id: (x.parent_subject_id as string) ?? null,
    organization_id: (x.organization_id as string) ?? null,
    organization_name: (x.organization_name as string) ?? null,
    source_namespace: x.source_namespace as string,
    source_key: (x.source_key as string) ?? null,
    first_seq: x.first_seq as string,
    event_id: x.event_id as string,
    revision: Number(x.revision),
    op: x.op as LedgerReadRow['op'],
    status: x.status as LedgerReadRow['status'],
    voided: x.op === 'void',
    corrected: Number(x.revision) > 1,
    time_precision: x.time_precision as LedgerReadRow['time_precision'],
    occurred_at: iso(x.occurred_at as string | null),
    local_date: (x.local_date as string) ?? null,
    zone: x.zone as string,
    recorded_at: iso(x.recorded_at as string)!,
    first_recorded_at: iso(x.first_recorded_at as string)!,
    seq: x.seq as string,
    result: (x.result as string) ?? null,
    mode: x.mode as string,
    method: x.method as string,
    authorization_ref: (x.authorization_ref as string) ?? null,
    evidence_claim: (x.evidence_claim as string) ?? null,
    role_title: (x.role_title as string) ?? null,
    posting_url: (x.posting_url as string) ?? null,
    contact: (x.contact as Record<string, string | null>) ?? {},
    description: (x.description as string) ?? null,
    terms:
      x.amount !== null
        ? {
            amount: x.amount as string,
            currency: x.currency as string,
            basis: x.basis as string,
            volume: (x.volume as string) ?? null,
            unit: (x.unit as string) ?? null,
          }
        : null,
    acceptance_description: (x.acceptance_description as string) ?? null,
    private_note: (x.private_note as string) ?? null,
    evidence: evidence.get(x.activity_id as string) ?? [],
  }));
  return { cursor, rows };
}

async function evidenceAsOf(
  tx: Tx,
  tenantId: string,
  userId: string,
  activityIds: string[],
  cursor: bigint | null,
  includeRemoved = false,
): Promise<Map<string, LedgerEvidenceRef[]>> {
  const out = new Map<string, LedgerEvidenceRef[]>();
  if (!activityIds.length) return out;
  const c = cursor?.toString() ?? null;
  const r = await tx.execute<Record<string, unknown>>(sql`
    select l.id as link_id, l.activity_id, l.evidence_id, ev.label, l.purpose, l.attestation, l.linked_at,
           l.added_seq::text as added_seq, l.removed_at, l.removed_reason, ev.media_type, ev.display_name,
           b.byte_count, b.sha256, b.state as blob_state, ev.redaction_of, ev.acquired_at
      from ledger_evidence_links l
      join ledger_evidence ev on ev.tenant_id = l.tenant_id and ev.id = l.evidence_id
      join ledger_blobs b on b.tenant_id = ev.tenant_id and b.id = ev.blob_id
     where l.tenant_id = ${tenantId} and l.user_id = ${userId}
       and l.activity_id = any(${sql.raw(`array[${activityIds.map((i) => `'${i.replace(/[^0-9a-f-]/gi, '')}'`).join(',')}]::uuid[]`)})
       ${c === null ? sql`` : sql`and l.added_seq <= ${c}::bigint and ev.seq <= ${c}::bigint`}
       ${includeRemoved ? sql`` : c === null ? sql`and l.removed_seq is null` : sql`and (l.removed_seq is null or l.removed_seq > ${c}::bigint)`}
     order by l.added_seq`);
  for (const x of r.rows) {
    const list = out.get(x.activity_id as string) ?? [];
    list.push({
      link_id: x.link_id as string,
      evidence_id: x.evidence_id as string,
      label: x.label as string,
      purpose: x.purpose as LedgerEvidenceRef['purpose'],
      attestation: (x.attestation as string) ?? null,
      linked_at: iso(x.linked_at as string)!,
      added_seq: x.added_seq as string,
      removed_at: iso(x.removed_at as string | null),
      removed_reason: (x.removed_reason as string) ?? null,
      media_type: x.media_type as string,
      display_name: x.display_name as string,
      byte_count: Number(x.byte_count),
      sha256: x.sha256 as string,
      blob_state: x.blob_state as string,
      redaction_of: (x.redaction_of as string) ?? null,
      acquired_at: iso(x.acquired_at as string | null),
    });
    out.set(x.activity_id as string, list);
  }
  return out;
}

/** The read model under the shared ledger lock (a consistent cursor for reports). */
export function readLedger(
  handle: TenantHandle,
  userId: string,
  opts: LedgerReadOptions = {},
): Promise<{ cursor: bigint; rows: LedgerReadRow[] }> {
  return handle.run(async (tx) => {
    await lockLedger(tx, handle.tenantId, true);
    return readLedgerInTx(tx, handle.tenantId, userId, opts);
  });
}

// ---------------------------------------------------------------------------------------------
// Browse (current state), detail, organizations
// ---------------------------------------------------------------------------------------------

export interface LedgerListItem {
  activity_id: string;
  kind: string;
  domain: Domain;
  opportunity_type: string | null;
  opportunity_variant: string | null;
  organization_name: string | null;
  title: string | null;
  local_date: string | null;
  time_precision: string;
  occurred_at: string | null;
  zone: string;
  result: string | null;
  mode: string;
  status: 'draft' | 'recorded';
  voided: boolean;
  revision: number;
  evidence_count: number;
  confirmation_count: number;
  subject_id: string | null;
  /** What is missing, as plain codes (never inferred). */
  missing: string[];
}

function encodeCursor(k: string, seq: string): string {
  return Buffer.from(JSON.stringify([k, seq])).toString('base64url');
}
function decodeCursor(c: string): [string, string] | null {
  try {
    const v = JSON.parse(Buffer.from(c, 'base64url').toString('utf8'));
    if (Array.isArray(v) && typeof v[0] === 'string' && /^\d+$/.test(v[1])) return [v[0], v[1]];
  } catch {
    /* invalid */
  }
  return null;
}

async function selectListItems(
  tx: Tx,
  tenantId: string,
  userId: string,
  extra: SQL[],
  limit: number,
  after: [string, string] | null = null,
): Promise<{ items: LedgerListItem[]; more: boolean; last: { k: string; seq: string } | null }> {
  const conds: SQL[] = [sql`a.tenant_id = ${tenantId}`, sql`a.user_id = ${userId}`, ...extra];
  const sortKey = sql`coalesce(a.local_date::text, '0000-00-00')`;
  if (after) conds.push(sql`(${sortKey}, first.seq) < (${after[0]}, ${after[1]}::bigint)`);
  const r = await tx.execute<Record<string, unknown>>(sql`
    select a.id, a.kind, a.domain, a.opportunity_type, a.opportunity_variant, a.local_date::text as local_date,
           a.time_precision, a.result, a.status, a.voided, a.current_revision, a.subject_id,
           e.occurred_at, e.zone, e.mode, e.authorization_ref,
           coalesce(org.display_name, e.contact->>'organization_name') as organization_name,
           coalesce(e.role_title, o.role_title, o.label) as title,
           coalesce(ev.n, 0) as evidence_count, coalesce(ev.c, 0) as confirmation_count,
           ${sortKey} as sort_key, first.seq::text as first_seq
      from ledger_activities a
      join ledger_events e on e.tenant_id = a.tenant_id and e.id = a.current_event_id
      join ledger_events first on first.tenant_id = a.tenant_id and first.activity_id = a.id and first.revision = 1
      left join ledger_opportunities o on o.tenant_id = a.tenant_id and o.id = a.opportunity_id
      left join ledger_organizations org on org.tenant_id = a.tenant_id and org.id = a.organization_id
      left join lateral (
        select count(*)::int as n, count(*) filter (where l.purpose = 'confirmation')::int as c
          from ledger_evidence_links l
         where l.tenant_id = a.tenant_id and l.activity_id = a.id and l.removed_seq is null
      ) ev on true
     where ${sql.join(conds, sql` and `)}
     order by ${sortKey} desc, first.seq desc
     limit ${limit + 1}`);
  const rows = r.rows.slice(0, limit);
  const items = rows.map((x): LedgerListItem => {
    const missing: string[] = [];
    if (x.time_precision === 'unknown') missing.push('date');
    if (x.domain === 'unclassified') missing.push('classification');
    if (x.kind === 'application' && Number(x.confirmation_count) === 0) missing.push('receipt');
    if (x.mode === 'assisted' && !x.authorization_ref) missing.push('authorization');
    if (!x.organization_name && x.domain !== 'commercial') missing.push('employer');
    if (x.status === 'draft' && !x.result) missing.push('result');
    return {
      activity_id: x.id as string,
      kind: x.kind as string,
      domain: x.domain as Domain,
      opportunity_type: (x.opportunity_type as string) ?? null,
      opportunity_variant: (x.opportunity_variant as string) ?? null,
      organization_name: (x.organization_name as string) ?? null,
      title: (x.title as string) ?? null,
      local_date: (x.local_date as string) ?? null,
      time_precision: x.time_precision as string,
      occurred_at: iso(x.occurred_at as string | null),
      zone: x.zone as string,
      result: (x.result as string) ?? null,
      mode: x.mode as string,
      status: x.status as LedgerListItem['status'],
      voided: x.voided as boolean,
      revision: Number(x.current_revision),
      evidence_count: Number(x.evidence_count),
      confirmation_count: Number(x.confirmation_count),
      subject_id: (x.subject_id as string) ?? null,
      missing,
    };
  });
  const lastRow = rows[rows.length - 1];
  return {
    items,
    more: r.rows.length > limit,
    last: lastRow ? { k: lastRow.sort_key as string, seq: lastRow.first_seq as string } : null,
  };
}

/** Current state, newest activity date first, with stable keyset pagination. */
export function listLedgerActivities(
  handle: TenantHandle,
  userId: string,
  q: LedgerListQuery,
): Promise<{ items: LedgerListItem[]; next_cursor: string | null }> {
  return handle.run(async (tx) => {
    const conds: SQL[] = [];
    if (q.domain) conds.push(sql`a.domain = ${q.domain}::ledger_domain`);
    if (q.kind) conds.push(sql`a.kind = ${q.kind}::ledger_kind`);
    if (q.type) conds.push(sql`a.opportunity_type = ${q.type}::ledger_opportunity_type`);
    if (q.variant)
      conds.push(sql`a.opportunity_variant = ${q.variant}::ledger_opportunity_variant`);
    if (q.status === 'voided') conds.push(sql`a.voided`);
    else if (q.status)
      conds.push(sql`a.status = ${q.status}::ledger_event_status and not a.voided`);
    if (q.from) conds.push(sql`a.local_date >= ${q.from}::date`);
    if (q.to) conds.push(sql`a.local_date <= ${q.to}::date`);
    if (q.undated === '1') conds.push(sql`a.time_precision = 'unknown'`);
    if (q.undated === '0') conds.push(sql`a.time_precision <> 'unknown'`);
    if (q.q) {
      const like = `%${q.q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
      conds.push(
        sql`(org.display_name ilike ${like} or o.label ilike ${like} or e.role_title ilike ${like} or (e.contact->>'organization_name') ilike ${like})`,
      );
    }
    if (q.evidence === 'with') conds.push(sql`coalesce(ev.n, 0) > 0`);
    if (q.evidence === 'without') conds.push(sql`coalesce(ev.n, 0) = 0`);
    const page = await selectListItems(
      tx,
      handle.tenantId,
      userId,
      conds,
      q.limit,
      q.cursor ? decodeCursor(q.cursor) : null,
    );
    return {
      items: page.items,
      next_cursor: page.more && page.last ? encodeCursor(page.last.k, page.last.seq) : null,
    };
  });
}

export interface LedgerRevisionDto {
  event_id: string;
  revision: number;
  op: string;
  status: string;
  reason: string | null;
  recorded_at: string;
  actor: string;
  time_precision: string;
  occurred_at: string | null;
  local_date: string | null;
  zone: string;
  facts: ReturnType<typeof factsFromEvent>;
}

export interface LedgerActivityDetail {
  activity: LedgerListItem & {
    opportunity_id: string | null;
    organization_id: string | null;
    source_namespace: string;
    source_key: string | null;
    reclassified_from: string | null;
  };
  revisions: LedgerRevisionDto[];
  evidence: LedgerEvidenceRef[];
  opportunity: {
    id: string;
    type: string;
    variant: string | null;
    label: string;
    role_title: string | null;
    source_url: string | null;
    location: string | null;
  } | null;
  subject: { id: string; kind: string; label: string | null; parent_id: string | null } | null;
  /** Other activities on the same subject (a candidacy's whole timeline), oldest first. */
  timeline: LedgerListItem[];
}

export function getActivityDetail(
  handle: TenantHandle,
  userId: string,
  activityId: string,
): Promise<LedgerActivityDetail> {
  return handle.run(async (tx) => {
    const [a] = await tx
      .select()
      .from(ledgerActivities)
      .where(
        and(eq(ledgerActivities.tenantId, handle.tenantId), eq(ledgerActivities.id, activityId)),
      );
    if (!a || a.userId !== userId) throw new LedgerNotFoundError('activity');
    const events = await tx
      .select()
      .from(ledgerEvents)
      .where(and(eq(ledgerEvents.tenantId, handle.tenantId), eq(ledgerEvents.activityId, a.id)))
      .orderBy(asc(ledgerEvents.revision));
    const revisions = events.map((e): LedgerRevisionDto => ({
      event_id: e.id,
      revision: e.revision,
      op: e.op,
      status: e.status,
      reason: e.reason,
      recorded_at: e.recordedAt.toISOString(),
      actor: e.actor,
      time_precision: e.timePrecision,
      occurred_at: iso(e.occurredAt),
      local_date: e.localDate,
      zone: e.zone,
      facts: factsFromEvent(e),
    }));
    const evidence =
      (await evidenceAsOf(tx, handle.tenantId, userId, [a.id], null, true)).get(a.id) ?? [];
    const info = await tx.execute<Record<string, unknown>>(sql`
      select o.id as o_id, o.type, o.variant, o.label, o.role_title, o.source_url, o.location,
             s.id as s_id, s.kind as s_kind, s.label as s_label, s.parent_id
        from ledger_activities a
        left join ledger_opportunities o on o.tenant_id = a.tenant_id and o.id = a.opportunity_id
        left join ledger_subjects s on s.tenant_id = a.tenant_id and s.id = a.subject_id
       where a.tenant_id = ${handle.tenantId} and a.id = ${a.id}`);
    const x = info.rows[0]!;
    const list = await listLedgerTimeline(tx, handle.tenantId, userId, a.subjectId);
    const self = (await selectListItems(tx, handle.tenantId, userId, [sql`a.id = ${a.id}`], 1))
      .items[0]!;
    return {
      activity: {
        ...self,
        opportunity_id: a.opportunityId,
        organization_id: a.organizationId,
        source_namespace: a.sourceNamespace,
        source_key: a.sourceKey,
        reclassified_from: a.reclassifiedFrom,
      },
      revisions,
      evidence,
      opportunity: x.o_id
        ? {
            id: x.o_id as string,
            type: x.type as string,
            variant: (x.variant as string) ?? null,
            label: x.label as string,
            role_title: (x.role_title as string) ?? null,
            source_url: (x.source_url as string) ?? null,
            location: (x.location as string) ?? null,
          }
        : null,
      subject: x.s_id
        ? {
            id: x.s_id as string,
            kind: x.s_kind as string,
            label: (x.s_label as string) ?? null,
            parent_id: (x.parent_id as string) ?? null,
          }
        : null,
      timeline: list,
    };
  });
}

async function listLedgerTimeline(
  tx: Tx,
  tenantId: string,
  userId: string,
  subjectId: string | null,
): Promise<LedgerListItem[]> {
  if (!subjectId) return [];
  const page = await selectListItems(tx, tenantId, userId, [sql`a.subject_id = ${subjectId}`], 500);
  return page.items.reverse();
}

export interface OrganizationDto {
  id: string;
  display_name: string;
  canonical_domain: string | null;
  city: string | null;
  state: string | null;
  /** Derived from linked opportunities and activities: employer, client, or both. */
  roles: Array<'employer' | 'client'>;
  source_namespace: string;
}

export function listOrganizations(
  handle: TenantHandle,
  userId: string,
  q?: string,
): Promise<OrganizationDto[]> {
  return handle.run(async (tx) => {
    const like = q ? `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
    const r = await tx.execute<Record<string, unknown>>(sql`
      select org.id, org.display_name, org.canonical_domain, org.city, org.state, org.source_namespace,
             exists (select 1 from ledger_opportunities o where o.tenant_id = org.tenant_id and o.organization_id = org.id and o.domain = 'employment')
               or exists (select 1 from ledger_activities a where a.tenant_id = org.tenant_id and a.organization_id = org.id and a.domain = 'employment') as employer,
             exists (select 1 from ledger_opportunities o where o.tenant_id = org.tenant_id and o.organization_id = org.id and o.domain = 'commercial') as client
        from ledger_organizations org
       where org.tenant_id = ${handle.tenantId} and org.user_id = ${userId}
         ${like ? sql`and org.display_name ilike ${like}` : sql``}
       order by org.display_name, org.created_at
       limit 50`);
    return r.rows.map((x) => ({
      id: x.id as string,
      display_name: x.display_name as string,
      canonical_domain: (x.canonical_domain as string) ?? null,
      city: (x.city as string) ?? null,
      state: (x.state as string) ?? null,
      roles: [
        ...(x.employer ? (['employer'] as const) : []),
        ...(x.client ? (['client'] as const) : []),
      ],
      source_namespace: x.source_namespace as string,
    }));
  });
}

/**
 * Dedupe keys of employment openings the owner has a recorded, effective submitted application
 * for (dated or not). Drafts, attempts and voided applications never count.
 *
 * The key comes from the application's effective identity, not from the opportunity as first
 * recorded: an ATS job id when the opening has one (the strongest identity), otherwise the
 * posting address of the application's latest revision, so a correction that changes or adds the
 * address moves the suppression with it. Only an application whose revisions never carried an
 * address falls back to the address the opening was created with.
 */
export function listLedgerSubmittedJobKeys(
  handle: TenantHandle,
  userId: string,
): Promise<string[]> {
  return handle.run(async (tx) => {
    const r = await tx.execute<{
      ats: string | null;
      ats_job_id: string | null;
      posting_url: string | null;
      match_key: string | null;
    }>(sql`
      with eff as (
        select distinct on (e.activity_id) e.activity_id, e.posting_url
          from ledger_events e
         where e.tenant_id = ${handle.tenantId} and e.user_id = ${userId}
         order by e.activity_id, e.revision desc
      )
      select o.ats, o.ats_job_id, eff.posting_url, o.match_key
        from ledger_activities a
        join ledger_opportunities o on o.tenant_id = a.tenant_id and o.id = a.opportunity_id
        left join eff on eff.activity_id = a.id
       where a.tenant_id = ${handle.tenantId} and a.user_id = ${userId}
         and a.domain = 'employment' and a.kind = 'application' and a.status = 'recorded'
         and not a.voided and a.result = 'submitted'`);
    const keys = new Set<string>();
    for (const x of r.rows) {
      if (x.ats && x.ats_job_id)
        keys.add(dedupeKey({ ats: x.ats as DedupeInput['ats'], atsJobId: x.ats_job_id, url: '' }));
      else if (x.posting_url)
        keys.add(dedupeKey({ ats: null, atsJobId: null, url: x.posting_url }));
      else if (x.match_key) keys.add(x.match_key);
    }
    return [...keys];
  });
}
