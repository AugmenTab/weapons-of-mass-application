/**
 * The report model: pure functions from the phase 01 read model (rows effective at a frozen
 * record cursor) to frozen report data. The caller has already resolved the owner and the
 * scope's domain before querying, so commercial rows never reach an employment or weekly build
 * and employment rows never reach a commercial build.
 */
import { createHash } from 'node:crypto';
import {
  addDays,
  CATEGORY_LABEL,
  type CommercialMetrics,
  type EmploymentMetrics,
  localDateOf,
  localTimeOf,
  REPORT_SCHEMA_VERSION,
  type ReportData,
  type ReportEvidence,
  type ReportRequest,
  type ReportRow,
  type ReportWarning,
  TEMPLATE_VERSIONS,
  type WeekSection,
  weekStart,
} from '@wma/shared';
import type { LedgerReadRow } from '../ledger/read';

export interface WeeklySelection {
  week_start: string;
  activity_id: string;
  revision: number;
  reviewed_assisted: boolean;
}

export interface RequirementRow {
  effective_sunday: string;
  end_sunday: string | null;
  status: 'value' | 'unknown' | 'exempt';
  value: number | null;
  ordinal: number;
}

export interface BuildContext {
  request: ReportRequest;
  rows: LedgerReadRow[];
  generatedAt: Date;
  /** Salt for public row ids: the report chain's root id. */
  rowSalt: string;
  /** Whether an evidence file is present and intact now (by evidence id). */
  fileAvailable: (evidenceId: string) => boolean;
  selections?: WeeklySelection[];
  requirements?: RequirementRow[];
}

// ---------------------------------------------------------------------------------------------
// Row projection
// ---------------------------------------------------------------------------------------------

export function publicRowId(salt: string, activityId: string): string {
  return `r-${createHash('sha256').update(`${salt}:${activityId}`).digest('hex').slice(0, 12)}`;
}

/** Scheme, host and path only: no credentials, query tokens or fragments. */
export function publicAddress(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return `${u.protocol}//${u.host}${u.pathname === '/' ? '' : u.pathname}`;
  } catch {
    return null;
  }
}

export function categoryOf(kind: string, result: string | null): string {
  switch (kind) {
    case 'application':
      return 'submission';
    case 'attempt':
      return result === 'failed' ? 'attempt_failed' : 'attempt_unconfirmed';
    case 'interview_invitation':
      return 'invitation';
    case 'proposal':
      return result === 'submitted'
        ? 'proposal_submitted'
        : result === 'draft'
          ? 'proposal_draft'
          : 'proposal_other';
    case 'engagement':
      return result === 'ended' ? 'engagement_ended' : 'engagement';
    case 'acceptance':
      return result === 'accepted' ? 'acceptance' : 'acceptance_rejected';
    default:
      return CATEGORY_LABEL[kind] ? kind : 'other';
  }
}

interface Dated {
  row: LedgerReadRow;
  date: string | null;
  time: string | null;
}

function dateOf(row: LedgerReadRow, zone: string): Dated {
  if (row.time_precision === 'instant' && row.occurred_at) {
    const ms = Date.parse(row.occurred_at);
    return { row, date: localDateOf(ms, zone), time: localTimeOf(ms, zone) };
  }
  if (row.time_precision === 'date') return { row, date: row.local_date, time: null };
  return { row, date: null, time: null };
}

/** Chronological: local date, then known times (unknown time sorts after), then record order. */
function compareDated(a: Dated, b: Dated): number {
  if (a.date !== b.date) return (a.date ?? '9999') < (b.date ?? '9999') ? -1 : 1;
  if (a.time !== b.time) {
    if (a.time === null) return 1;
    if (b.time === null) return -1;
    return a.time < b.time ? -1 : 1;
  }
  return BigInt(a.row.first_seq) < BigInt(b.row.first_seq) ? -1 : 1;
}

const emptyContact = (c: Record<string, string | null>) => ({
  person: c.person ?? null,
  intermediary: c.intermediary ?? null,
  street: c.street ?? null,
  city: c.city ?? null,
  state: c.state ?? null,
  postal_code: c.postal_code ?? null,
  phone: c.phone ?? null,
  fax: c.fax ?? null,
  email: c.email ?? null,
  web_address: publicAddress(c.web_address),
});

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

function weekSections(start: string, end: string): WeekSection[] {
  const out: WeekSection[] = [];
  for (let ws = weekStart(start); ws <= end; ws = addDays(ws, 7)) {
    const we = addDays(ws, 6);
    const sliceStart = ws < start ? start : ws;
    const sliceEnd = we > end ? end : we;
    out.push({
      week_start: ws,
      week_end: we,
      slice_start: sliceStart,
      slice_end: sliceEnd,
      partial: sliceStart !== ws || sliceEnd !== we,
      row_ids: [],
    });
  }
  return out;
}

const zeroEmployment = (): EmploymentMetrics => ({
  submitted: 0,
  primary: 0,
  supplemental: 0,
  personal: 0,
  assisted: 0,
  autonomous: 0,
  unknown_mode: 0,
  with_receipt: 0,
  confirmations: 0,
  interviews: 0,
  invitations: 0,
  employer_contacts: 0,
  job_fairs: 0,
  other_actions: 0,
  failed: 0,
  unconfirmed: 0,
  rejections: 0,
  offers: 0,
  withdrawals: 0,
  hired: 0,
});

/** Exact decimal addition of non-negative decimal strings. */
export function addDecimal(a: string, b: string): string {
  const scale = Math.max((a.split('.')[1] ?? '').length, (b.split('.')[1] ?? '').length);
  const toInt = (s: string) => {
    const [w, f = ''] = s.split('.');
    return BigInt(`${w}${f.padEnd(scale, '0')}`);
  };
  const sum = (toInt(a) + toInt(b)).toString().padStart(scale + 1, '0');
  return scale ? `${sum.slice(0, -scale)}.${sum.slice(-scale)}` : sum;
}

function baseData(
  ctx: BuildContext,
): Omit<
  ReportData,
  'rows' | 'undated' | 'weeks' | 'later' | 'excluded' | 'warnings' | 'evidence' | 'incomplete'
> {
  const r = ctx.request;
  return {
    type: r.type,
    schema: REPORT_SCHEMA_VERSION,
    template: TEMPLATE_VERSIONS[r.type],
    range: { start: r.start, end: r.end, zone: r.zone, label: r.period_label },
    filters: r.type === 'weekly' ? {} : { ...r.filters },
    generated_at: ctx.generatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------------------------
// Employment population (employment history and the weekly log)
// ---------------------------------------------------------------------------------------------

interface Candidacy {
  first: Dated | null;
  undatedOnly: boolean;
  receipt: 'available' | 'unavailable' | 'none';
  confirmationLinks: Array<{ row: LedgerReadRow; link: LedgerReadRow['evidence'][number] }>;
}

function employmentModel(ctx: BuildContext) {
  const zone = ctx.request.zone;
  const all = ctx.rows
    .filter((r) => r.domain === 'employment' && r.status === 'recorded' && !r.voided)
    .map((r) => dateOf(r, zone));
  // Candidacies: first actual submission, and confirmation evidence from any of their activities.
  const cands = new Map<string, Candidacy>();
  for (const d of [...all].sort(compareDated)) {
    if (!d.row.subject_id) continue;
    const c = cands.get(d.row.subject_id) ?? {
      first: null,
      undatedOnly: false,
      receipt: 'none' as const,
      confirmationLinks: [],
    };
    if (d.row.kind === 'application' && d.row.result === 'submitted') {
      if (d.date && (!c.first || compareDated(d, c.first) < 0)) c.first = d;
      if (!d.date && !c.first) c.undatedOnly = true;
    }
    for (const link of d.row.evidence) {
      if (link.purpose === 'confirmation' && !link.removed_at) {
        c.confirmationLinks.push({ row: d.row, link });
      }
    }
    cands.set(d.row.subject_id, c);
  }
  for (const c of cands.values()) {
    if (c.first) c.undatedOnly = false;
    if (c.confirmationLinks.length) {
      c.receipt = c.confirmationLinks.some(
        (x) => x.link.blob_state === 'available' && ctx.fileAvailable(x.link.evidence_id),
      )
        ? 'available'
        : 'unavailable';
    }
  }
  const isFirstSubmission = (d: Dated) =>
    d.row.kind === 'application' &&
    d.row.result === 'submitted' &&
    !!d.row.subject_id &&
    (cands.get(d.row.subject_id)?.first?.row.activity_id === d.row.activity_id ||
      (cands.get(d.row.subject_id)?.undatedOnly ?? false));

  const project = (d: Dated, extraWarnings: string[] = []): ReportRow => {
    const r = d.row;
    const cand = r.subject_id ? cands.get(r.subject_id) : undefined;
    const ownConfirmation = r.evidence.filter((e) => e.purpose === 'confirmation' && !e.removed_at);
    const receipt =
      r.kind === 'application'
        ? (cand?.receipt ?? 'none')
        : ownConfirmation.length
          ? ownConfirmation.some(
              (e) => e.blob_state === 'available' && ctx.fileAvailable(e.evidence_id),
            )
            ? 'available'
            : 'unavailable'
          : 'none';
    const warnings = [...extraWarnings];
    if (r.mode === 'assisted' && !r.authorization_ref) warnings.push('incomplete_provenance');
    if (r.kind === 'application' && r.result === 'submitted' && !isFirstSubmission(d)) {
      warnings.push('possible_duplicate');
    }
    return {
      row_id: publicRowId(ctx.rowSalt, r.activity_id),
      activity_id: r.activity_id,
      revision: r.revision,
      date: d.date ?? '',
      time: d.time,
      kind: r.kind,
      category: categoryOf(r.kind, r.result),
      result: r.result,
      mode: r.mode,
      method: r.method,
      variant: r.opportunity_variant,
      opportunity_type: r.opportunity_type,
      organization: r.organization_name ?? r.contact.organization_name ?? null,
      title: r.role_title ?? r.opportunity_label ?? null,
      candidacy: r.subject_id ? publicRowId(ctx.rowSalt, r.subject_id) : null,
      // A follow-up (interview, confirmation) rarely repeats the posting address: fall back to the
      // address its opportunity was recorded with, then the contact's website.
      address:
        publicAddress(r.posting_url) ??
        publicAddress(r.opportunity_url) ??
        publicAddress(r.contact.web_address),
      contact: emptyContact(r.contact),
      receipt,
      evidence_count: r.evidence.filter((e) => !e.removed_at).length,
      terms: null,
      warnings,
    };
  };

  function metricsOf(rows: Dated[]): EmploymentMetrics {
    const m = zeroEmployment();
    const seen = new Set<string>();
    for (const d of rows) {
      const r = d.row;
      const cat = categoryOf(r.kind, r.result);
      if (cat === 'submission') {
        if (!isFirstSubmission(d) || seen.has(r.subject_id!)) continue;
        seen.add(r.subject_id!);
        m.submitted++;
        if (r.opportunity_variant === 'supplemental') m.supplemental++;
        else m.primary++;
        if (r.mode === 'personal') m.personal++;
        else if (r.mode === 'assisted') m.assisted++;
        else if (r.mode === 'autonomous') m.autonomous++;
        else m.unknown_mode++;
        if (cands.get(r.subject_id!)?.receipt === 'available') m.with_receipt++;
      } else if (cat === 'attempt_failed') m.failed++;
      else if (cat === 'attempt_unconfirmed') m.unconfirmed++;
      else if (cat === 'confirmation') m.confirmations++;
      else if (cat === 'invitation') m.invitations++;
      else if (cat === 'interview') {
        if (r.result === 'completed') m.interviews++;
      } else if (cat === 'employer_contact') m.employer_contacts++;
      else if (cat === 'job_fair') m.job_fairs++;
      else if (cat === 'outcome') {
        if (r.result === 'rejected') m.rejections++;
        else if (r.result === 'offer') m.offers++;
        else if (r.result === 'withdrawn') m.withdrawals++;
        else if (r.result === 'hired') m.hired++;
      } else m.other_actions++;
    }
    return m;
  }

  return { all, cands, project, metricsOf, isFirstSubmission };
}

function evidenceFor(
  ctx: BuildContext,
  rows: ReportRow[],
  source: Map<string, LedgerReadRow>,
  cands?: Map<string, Candidacy>,
): ReportEvidence[] {
  const out = new Map<string, ReportEvidence>();
  const add = (rowId: string, link: LedgerReadRow['evidence'][number]) => {
    if (link.removed_at || out.has(link.link_id)) return;
    out.set(link.link_id, {
      link_id: link.link_id,
      row_id: rowId,
      label: link.label,
      purpose: link.purpose,
      media_type: link.media_type,
      byte_count: link.byte_count,
      sha256: link.sha256,
      available: link.blob_state === 'available' && ctx.fileAvailable(link.evidence_id),
      redacted_copy: link.redaction_of !== null,
    });
  };
  for (const row of rows) {
    const src = source.get(row.activity_id)!;
    for (const link of src.evidence) add(row.row_id, link);
    // A submission's receipt may sit on a later confirmation known by the cutoff.
    if (cands && row.kind === 'application' && src.subject_id) {
      for (const x of cands.get(src.subject_id)?.confirmationLinks ?? []) add(row.row_id, x.link);
    }
  }
  return [...out.values()];
}

/**
 * A linked receipt that cannot be read is a material omission of any report listing its action;
 * one never attached is not. Named once per application, on the submission when it is listed,
 * else on the listed action that holds the file. The message describes only the listed row,
 * never the later confirmation a receipt may sit on.
 */
function missingReceiptWarnings(listed: ReportRow[]): ReportWarning[] {
  const missing = listed.filter((x) => x.receipt === 'unavailable');
  const namedOnSubmission = new Set(
    missing.filter((x) => x.kind === 'application').map((x) => x.candidacy),
  );
  return missing
    .filter((x) => x.kind === 'application' || !namedOnSubmission.has(x.candidacy))
    .map((row) => {
      const counted = row.kind === 'application' && row.date !== '';
      return {
        code: 'attachment_unavailable',
        message: `The receipt file for ${row.organization ?? 'an application'}${row.title ? ` (${row.title})` : ''} is missing or damaged; it is ${counted ? 'counted' : 'listed'} without a receipt.`,
        row_id: row.row_id,
      };
    });
}

export function buildEmploymentReport(ctx: BuildContext): ReportData {
  const r = ctx.request;
  if (r.type !== 'employment') throw new Error('employment request expected');
  const m = employmentModel(ctx);
  const f = r.filters;
  const keep = (d: Dated) => {
    const row = d.row;
    if (f.organization_id && row.organization_id !== f.organization_id) return false;
    if (f.kinds && !f.kinds.includes(row.kind)) return false;
    if (f.modes && !f.modes.includes(row.mode as never)) return false;
    if (f.results && !(row.result && f.results.includes(row.result))) return false;
    if (f.subject_id && row.subject_id !== f.subject_id) return false;
    if (f.variant && row.opportunity_variant !== f.variant) return false;
    if (f.evidence) {
      const has =
        row.evidence.some((e) => !e.removed_at) ||
        (row.kind === 'application' &&
          !!row.subject_id &&
          m.cands.get(row.subject_id)?.receipt === 'available');
      if ((f.evidence === 'with') !== has) return false;
    }
    return true;
  };
  const filtered = m.all.filter(keep);
  const inRange = filtered
    .filter((d) => d.date !== null && d.date >= r.start && d.date <= r.end)
    .sort(compareDated);
  const undated = filtered.filter((d) => d.date === null).sort(compareDated);
  const rows = inRange.map((d) => m.project(d));
  const weeks = weekSections(r.start, r.end).map((w) => {
    const ds = inRange.filter((d) => d.date! >= w.slice_start && d.date! <= w.slice_end);
    return {
      ...w,
      row_ids: ds.map((d) => publicRowId(ctx.rowSalt, d.row.activity_id)),
      metrics: m.metricsOf(ds),
    };
  });
  // Later facts about candidacies submitted in range, shown apart and never counted. They come
  // from the filtered population like every other row. Receipts do not: a submission's receipt
  // may sit on a later confirmation that the filters leave out.
  const inRangeCands = new Set(
    inRange
      .filter((d) => d.row.kind === 'application' && d.row.subject_id)
      .map((d) => d.row.subject_id!),
  );
  const later = filtered
    .filter(
      (d) =>
        d.date !== null && d.date > r.end && d.row.subject_id && inRangeCands.has(d.row.subject_id),
    )
    .sort(compareDated)
    .map((d) => m.project(d));

  const warnings: ReportWarning[] = [];
  if (rows.length === 0)
    warnings.push({ code: 'empty', message: 'Nothing recorded in this period matches.' });
  const filterNames = Object.entries(f)
    .filter(([, v]) => v !== null)
    .map(([k]) => k);
  if (filterNames.length) {
    warnings.push({
      code: 'filtered',
      message: `Filtered by ${filterNames.join(', ')}: totals cover only the matching records.`,
    });
  }
  if (undated.length) {
    warnings.push({
      code: 'undated',
      message: `${undated.length} ${undated.length === 1 ? 'activity has' : 'activities have'} no date and ${undated.length === 1 ? 'is' : 'are'} not in any dated total.`,
    });
  }
  if (weeks.some((w) => w.partial)) {
    warnings.push({
      code: 'partial_week',
      message: 'The period starts or ends mid-week; partial weeks are labeled.',
    });
  }
  const undatedRows = undated.map((d) => m.project(d));
  warnings.push(...missingReceiptWarnings([...rows, ...undatedRows]));
  for (const row of rows) {
    const src = m.all.find((d) => d.row.activity_id === row.activity_id)!;
    if (row.warnings.includes('incomplete_provenance')) {
      warnings.push({
        code: 'incomplete_provenance',
        message: `${row.organization ?? 'An entry'}: assisted history without an authorization reference.`,
        row_id: row.row_id,
      });
    }
    if (row.warnings.includes('possible_duplicate') && src) {
      warnings.push({
        code: 'possible_duplicate',
        message: `${row.organization ?? 'An application'}: a second submission for the same application is not counted again.`,
        row_id: row.row_id,
      });
    }
  }
  const source = new Map(m.all.map((d) => [d.row.activity_id, d.row]));
  return {
    ...baseData(ctx),
    rows,
    undated: undatedRows,
    weeks,
    employment: m.metricsOf(inRange),
    later,
    excluded: [],
    warnings,
    evidence: evidenceFor(ctx, rows, source, m.cands),
    incomplete: warnings.some((w) => w.code === 'attachment_unavailable'),
  };
}

// ---------------------------------------------------------------------------------------------
// Weekly work-search log: only reviewed, selected employment actions
// ---------------------------------------------------------------------------------------------

/** Categories that can be a work-search action (incoming decisions and attempts never are). */
export const WEEKLY_CATEGORIES = new Set([
  'submission',
  'interview',
  'employer_contact',
  'job_fair',
  'other',
]);

export function requirementFor(
  reqs: RequirementRow[],
  sunday: string,
): { status: 'value' | 'unknown' | 'exempt' | 'none'; value: number | null } {
  const hit = reqs
    .filter((q) => q.effective_sunday <= sunday && (!q.end_sunday || q.end_sunday >= sunday))
    .sort((a, b) => b.ordinal - a.ordinal)[0];
  return hit ? { status: hit.status, value: hit.value } : { status: 'none', value: null };
}

export type SelectState =
  'selectable' | 'needs_review' | 'not_creditable' | 'not_an_action' | 'outside_week';

/** Whether an employment activity may be selected for a week's log, and why not. */
export function selectability(
  row: LedgerReadRow,
  d: { date: string | null },
  week: string,
  isFirst: boolean,
): SelectState {
  if (!d.date || d.date < week || d.date > addDays(week, 6)) return 'outside_week';
  const cat = categoryOf(row.kind, row.result);
  if (!WEEKLY_CATEGORIES.has(cat)) return 'not_an_action';
  if (cat === 'submission' && !isFirst) return 'not_an_action';
  if (cat === 'interview' && row.result !== 'completed') return 'not_an_action';
  if (row.mode === 'autonomous' || row.mode === 'unknown') return 'not_creditable';
  if (row.mode === 'assisted') return 'needs_review';
  return 'selectable';
}

export function buildWeeklyReport(ctx: BuildContext): ReportData {
  const r = ctx.request;
  if (r.type !== 'weekly') throw new Error('weekly request expected');
  const m = employmentModel(ctx);
  const byId = new Map(m.all.map((d) => [d.row.activity_id, d]));
  const sections = weekSections(r.start, r.end);
  const selections = (ctx.selections ?? []).filter((s) =>
    sections.some((w) => w.week_start === s.week_start),
  );
  const chosen: Dated[] = [];
  const warnings: ReportWarning[] = [];
  const excluded = new Map<string, number>();
  const exclude = (reason: string) => excluded.set(reason, (excluded.get(reason) ?? 0) + 1);
  const chosenIds = new Set<string>();
  for (const s of selections) {
    const d = byId.get(s.activity_id);
    const w = sections.find((x) => x.week_start === s.week_start)!;
    if (!d) {
      exclude('Selected, but voided or no longer an employment activity');
      continue;
    }
    if (d.row.revision !== s.revision) {
      exclude('Selected before a correction: reconfirm');
      warnings.push({
        code: 'stale_selection',
        message: `${d.row.organization_name ?? 'A selected action'} changed after you selected it; reconfirm it to include it.`,
        row_id: publicRowId(ctx.rowSalt, d.row.activity_id),
      });
      continue;
    }
    const state = selectability(d.row, d, s.week_start, m.isFirstSubmission(d));
    if (state === 'outside_week' || (d.date && (d.date < w.slice_start || d.date > w.slice_end))) {
      exclude('Selected, but now dated outside this week or period: reconfirm');
      warnings.push({
        code: 'stale_selection',
        message: `${d.row.organization_name ?? 'A selected action'} is now dated outside the selected week.`,
        row_id: publicRowId(ctx.rowSalt, d.row.activity_id),
      });
      continue;
    }
    if (state === 'not_an_action') {
      exclude('Not a work-search action (confirmation, attempt, incoming decision)');
      continue;
    }
    if (state === 'not_creditable' || (state === 'needs_review' && !s.reviewed_assisted)) {
      exclude(
        state === 'not_creditable'
          ? 'Autonomous or unknown mode'
          : 'Assisted entry not individually reviewed',
      );
      continue;
    }
    chosen.push(d);
    chosenIds.add(d.row.activity_id);
  }
  // What was not selected, by reason (employment only; nothing else is in this population).
  for (const d of m.all) {
    if (
      chosenIds.has(d.row.activity_id) ||
      selections.some((s) => s.activity_id === d.row.activity_id)
    )
      continue;
    if (!d.date) {
      exclude('Undated');
      continue;
    }
    if (d.date < r.start || d.date > r.end) continue;
    const state = selectability(d.row, d, weekStart(d.date), m.isFirstSubmission(d));
    exclude(
      state === 'not_an_action'
        ? 'Not a work-search action (confirmation, attempt, incoming decision)'
        : state === 'not_creditable'
          ? 'Autonomous or unknown mode'
          : 'Not selected',
    );
  }
  chosen.sort(compareDated);
  const rows = chosen.map((d) => m.project(d));
  const weeks = sections.map((w) => {
    const ids = chosen
      .filter((d) => d.date! >= w.slice_start && d.date! <= w.slice_end)
      .map((d) => publicRowId(ctx.rowSalt, d.row.activity_id));
    const requirement = requirementFor(ctx.requirements ?? [], w.week_start);
    const difference =
      requirement.status === 'value' && requirement.value !== null
        ? Math.max(requirement.value - ids.length, 0)
        : null;
    return { ...w, row_ids: ids, requirement, selected: ids.length, difference };
  });
  if (rows.length === 0)
    warnings.push({ code: 'empty', message: 'No actions are selected for this log.' });
  if (weeks.some((w) => w.partial)) {
    warnings.push({
      code: 'partial_week',
      message: 'This log covers part of a week; it is labeled partial.',
    });
  }
  if (weeks.some((w) => w.requirement?.status === 'unknown' || w.requirement?.status === 'none')) {
    warnings.push({
      code: 'requirement_unknown',
      message: 'The number of required searches is unknown for at least one week.',
    });
  }
  warnings.push(...missingReceiptWarnings(rows));
  for (const row of rows) {
    const missing: string[] = [];
    if (!row.organization) missing.push('employer');
    if (!row.address && !row.contact.street && !row.contact.phone && !row.contact.email) {
      missing.push('address, website, phone or email');
    }
    if (row.method === 'unknown') missing.push('contact method');
    if (missing.length) {
      row.warnings.push('missing_fields');
      warnings.push({
        code: 'missing_fields',
        message: `${row.organization ?? 'A selected action'}: missing ${missing.join('; ')}.`,
        row_id: row.row_id,
      });
    }
    // Agencies ask for these too. Not every employer publishes them, so they make no draft of it.
    const c = row.contact;
    const blank = [
      !c.phone && 'phone number',
      !(c.city && c.state && c.postal_code) && 'city, state and ZIP',
    ].filter(Boolean);
    const message = `${row.organization ?? 'A selected action'}: the ${blank.join(' and the ')} ${blank.length > 1 ? 'are' : 'is'} blank.`;
    // Two applications to one employer lack the same, and it is said once.
    if (blank.length && !warnings.some((w) => w.message === message))
      warnings.push({ code: 'blank_fields', message, row_id: row.row_id });
  }
  if (rows.length && !r.claimant_name)
    warnings.push({ code: 'blank_fields', message: 'Your name is blank.' });
  const source = new Map(m.all.map((d) => [d.row.activity_id, d.row]));
  return {
    ...baseData(ctx),
    claimant_name: r.claimant_name,
    rows,
    undated: [],
    weeks,
    later: [],
    excluded: [...excluded.entries()].map(([reason, count]) => ({ reason, count })),
    warnings,
    evidence: evidenceFor(ctx, rows, source, m.cands),
    incomplete: warnings.some((w) =>
      [
        'partial_week',
        'missing_fields',
        'stale_selection',
        'empty',
        'attachment_unavailable',
      ].includes(w.code),
    ),
  };
}

// ---------------------------------------------------------------------------------------------
// Commercial history (private)
// ---------------------------------------------------------------------------------------------

export function buildCommercialReport(ctx: BuildContext): ReportData {
  const r = ctx.request;
  if (r.type !== 'commercial') throw new Error('commercial request expected');
  const f = r.filters;
  const all = ctx.rows
    .filter((x) => x.domain === 'commercial' && x.status === 'recorded' && !x.voided)
    .filter((x) => !f.opportunity_type || x.opportunity_type === f.opportunity_type)
    .filter((x) => !f.organization_id || x.organization_id === f.organization_id)
    .filter((x) => !f.kinds || f.kinds.includes(x.kind))
    .filter((x) => !f.opportunity_id || x.opportunity_id === f.opportunity_id)
    .map((x) => dateOf(x, r.zone));
  const inRange = all
    .filter((d) => d.date !== null && d.date >= r.start && d.date <= r.end)
    .sort(compareDated);
  const undated = all.filter((d) => d.date === null).sort(compareDated);
  const project = (d: Dated): ReportRow => ({
    row_id: publicRowId(ctx.rowSalt, d.row.activity_id),
    activity_id: d.row.activity_id,
    revision: d.row.revision,
    date: d.date ?? '',
    time: d.time,
    kind: d.row.kind,
    category: categoryOf(d.row.kind, d.row.result),
    result: d.row.result,
    mode: d.row.mode,
    method: d.row.method,
    variant: d.row.opportunity_variant,
    opportunity_type: d.row.opportunity_type,
    organization: d.row.organization_name ?? d.row.contact.organization_name ?? null,
    title: d.row.opportunity_label,
    candidacy: d.row.opportunity_id ? publicRowId(ctx.rowSalt, d.row.opportunity_id) : null,
    address: null,
    contact: emptyContact({}),
    receipt: 'none',
    evidence_count: d.row.evidence.filter((e) => !e.removed_at).length,
    terms: r.include_terms ? d.row.terms : null,
    warnings: [],
  });
  const rows = inRange.map(project);
  const byCategory: Record<string, number> = {};
  for (const row of rows) byCategory[row.category] = (byCategory[row.category] ?? 0) + 1;
  const metrics: CommercialMetrics = {
    opportunities: new Set(inRange.map((d) => d.row.opportunity_id).filter(Boolean)).size,
    events: rows.length,
    by_category: byCategory,
  };
  if (r.include_terms) {
    const pay: Record<string, string> = {};
    for (const d of inRange) {
      const t = d.row.terms;
      if (d.row.kind === 'payment' && t && t.basis === 'payment') {
        pay[t.currency] = addDecimal(pay[t.currency] ?? '0', t.amount);
      }
    }
    metrics.payments_by_currency = pay;
  }
  const warnings: ReportWarning[] = [];
  if (rows.length === 0)
    warnings.push({ code: 'empty', message: 'Nothing recorded in this period matches.' });
  const filterNames = Object.entries(f)
    .filter(([, v]) => v !== null)
    .map(([k]) => k);
  if (filterNames.length) {
    warnings.push({ code: 'filtered', message: `Filtered by ${filterNames.join(', ')}.` });
  }
  if (undated.length) {
    warnings.push({
      code: 'undated',
      message: `${undated.length} undated commercial ${undated.length === 1 ? 'record is' : 'records are'} not in this period.`,
    });
  }
  const source = new Map(all.map((d) => [d.row.activity_id, d.row]));
  return {
    ...baseData(ctx),
    include_terms: r.include_terms,
    rows,
    undated: undated.map(project),
    weeks: weekSections(r.start, r.end).map((w) => ({
      ...w,
      row_ids: inRange
        .filter((d) => d.date! >= w.slice_start && d.date! <= w.slice_end)
        .map((d) => publicRowId(ctx.rowSalt, d.row.activity_id)),
    })),
    commercial: metrics,
    later: [],
    excluded: [],
    warnings,
    evidence: evidenceFor(ctx, rows, source),
    incomplete: false,
  };
}

export function buildReport(ctx: BuildContext): ReportData {
  switch (ctx.request.type) {
    case 'employment':
      return buildEmploymentReport(ctx);
    case 'weekly':
      return buildWeeklyReport(ctx);
    case 'commercial':
      return buildCommercialReport(ctx);
  }
}
