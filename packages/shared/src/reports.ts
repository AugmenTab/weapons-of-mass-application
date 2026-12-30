import { z } from 'zod';
import { COMMERCIAL_KINDS, EMPLOYMENT_KINDS, ExecutionMode, OpportunityType } from './ledger';
import { DEFAULT_ZONE, isRealDate, isValidZone, weekdayOf } from './ledger-time';

/**
 * Report contracts (phase 02). A report has exactly one scope, resolved on the server from the
 * closed `type`: employment history, the reviewed weekly work-search log (a strict subset of
 * employment), or private commercial history. There is no combined type.
 */
export const REPORT_SCHEMA_VERSION = 1;
export const ReportType = z.enum(['employment', 'weekly', 'commercial']);
export type ReportType = z.infer<typeof ReportType>;

/** Template revisions; bump when a rendered layout or field mapping changes. */
export const TEMPLATE_VERSIONS: Record<ReportType, string> = {
  employment: 'employment-history/1',
  weekly: 'work-search-log/1',
  commercial: 'commercial-history/1',
};

export const MAX_REPORT_DAYS = 731;

const id = z.uuid();
const key = z
  .string()
  .min(8)
  .max(100)
  .regex(/^[A-Za-z0-9._:-]+$/);
const date = z.string().refine(isRealDate, 'Use a real calendar date (YYYY-MM-DD).');
const zone = z.string().default(DEFAULT_ZONE).refine(isValidZone, 'Unknown time zone.');

const EmploymentKind = z.enum(EMPLOYMENT_KINDS as unknown as [string, ...string[]]);
const CommercialKind = z.enum(COMMERCIAL_KINDS as unknown as [string, ...string[]]);

const range = {
  version: z.literal(REPORT_SCHEMA_VERSION),
  request_key: key,
  start: date,
  end: date,
  zone,
  /** Display label of the period choice (this week, rolling 30 days, benefit period, ...). */
  period_label: z.string().trim().max(80).nullable().default(null),
};

export const EmploymentFilters = z
  .object({
    organization_id: id.nullable().default(null),
    kinds: z.array(EmploymentKind).max(20).nullable().default(null),
    modes: z.array(ExecutionMode).max(4).nullable().default(null),
    results: z.array(z.string().max(40)).max(20).nullable().default(null),
    evidence: z.enum(['with', 'without']).nullable().default(null),
    subject_id: id.nullable().default(null),
    variant: z.enum(['primary', 'supplemental']).nullable().default(null),
  })
  .strict();
export type EmploymentFilters = z.infer<typeof EmploymentFilters>;

export const CommercialFilters = z
  .object({
    opportunity_type: OpportunityType.exclude(['employment']).nullable().default(null),
    organization_id: id.nullable().default(null),
    kinds: z.array(CommercialKind).max(20).nullable().default(null),
    opportunity_id: id.nullable().default(null),
  })
  .strict();
export type CommercialFilters = z.infer<typeof CommercialFilters>;

export const ReportRequest = z
  .discriminatedUnion('type', [
    z
      .object({
        ...range,
        type: z.literal('employment'),
        filters: EmploymentFilters.default(EmploymentFilters.parse({})),
      })
      .strict(),
    z
      .object({
        ...range,
        type: z.literal('weekly'),
        /** Printed as entered; never an identifier. */
        claimant_name: z.string().trim().max(120).nullable().default(null),
      })
      .strict(),
    z
      .object({
        ...range,
        type: z.literal('commercial'),
        filters: CommercialFilters.default(CommercialFilters.parse({})),
        /** Terms and payment amounts appear only when deliberately requested. */
        include_terms: z.boolean().default(false),
      })
      .strict(),
  ])
  .superRefine((r, ctx) => {
    if (r.start > r.end) {
      ctx.addIssue({ code: 'custom', path: ['end'], message: 'The end date is before the start.' });
      return;
    }
    const days = (Date.parse(`${r.end}T00:00:00Z`) - Date.parse(`${r.start}T00:00:00Z`)) / 864e5;
    if (days + 1 > MAX_REPORT_DAYS) {
      ctx.addIssue({ code: 'custom', path: ['end'], message: 'Choose at most two years.' });
    }
  });
export type ReportRequest = z.infer<typeof ReportRequest>;
export type ReportRequestInput = z.input<typeof ReportRequest>;

export const ExportFormat = z.enum(['pdf', 'csv', 'json']);
export type ExportFormat = z.infer<typeof ExportFormat>;

export const ExportRequest = z
  .object({
    request_key: key,
    formats: z.array(ExportFormat).min(1).max(3),
    /** Bundle the files (and any selected evidence) in one ZIP. */
    zip: z.boolean().default(false),
    /** Exact evidence associations from this report's preview; only with zip. */
    evidence_link_ids: z.array(id).max(200).default([]),
    /** Explicit decision to export an incomplete report with its omissions listed. */
    accept_incomplete: z.boolean().default(false),
  })
  .strict()
  .refine((r) => r.zip || r.evidence_link_ids.length === 0, {
    path: ['evidence_link_ids'],
    message: 'Evidence is only included in a ZIP.',
  });
export type ExportRequest = z.infer<typeof ExportRequest>;
export type ExportRequestInput = z.input<typeof ExportRequest>;

export const SnapshotNotes = z
  .object({
    /** User-entered filing date: the earliest retention review is a year after it. */
    filing_date: date.nullable().default(null),
    /** Keep: an appeal, a hold or an open question. Prevents any retention suggestion. */
    hold: z.boolean().default(false),
  })
  .strict();

export const SelectionInput = z
  .object({
    week_start: date.refine((d) => weekdayOf(d) === 0, 'Weeks start on Sunday.'),
    activity_id: id,
    /** The revision you reviewed; a later correction makes the selection stale. */
    revision: z.number().int().min(1),
    /** Required for assisted entries: you reviewed this one individually. */
    reviewed_assisted: z.boolean().default(false),
  })
  .strict();
export type SelectionInput = z.infer<typeof SelectionInput>;

export const RequirementInput = z
  .object({
    effective_sunday: date.refine((d) => weekdayOf(d) === 0, 'Requirements start on a Sunday.'),
    end_sunday: date
      .refine((d) => weekdayOf(d) === 0, 'The last week is given by its Sunday.')
      .nullable()
      .default(null),
    status: z.enum(['value', 'unknown', 'exempt']),
    value: z.number().int().min(0).max(50).nullable().default(null),
    note: z.string().trim().max(1000).nullable().default(null),
  })
  .strict()
  .superRefine((r, ctx) => {
    if ((r.status === 'value') !== (r.value !== null)) {
      ctx.addIssue({
        code: 'custom',
        path: ['value'],
        message: 'Give a number only when the requirement is a number.',
      });
    }
    if (r.end_sunday && r.end_sunday < r.effective_sunday) {
      ctx.addIssue({ code: 'custom', path: ['end_sunday'], message: 'Ends before it starts.' });
    }
  });
export type RequirementInput = z.infer<typeof RequirementInput>;

export const ReminderKind = z.enum([
  'filing',
  'payment_request',
  'documentation',
  'retention',
  'other',
]);
export const ReminderInput = z
  .object({
    kind: ReminderKind,
    title: z.string().trim().min(1).max(200),
    due_date: date,
    note: z.string().trim().max(1000).nullable().default(null),
  })
  .strict();
export type ReminderInput = z.infer<typeof ReminderInput>;

// ---------------------------------------------------------------------------------------------
// Frozen report data (what a snapshot stores and previews show). Public projections for files
// are made from these by allowlist.
// ---------------------------------------------------------------------------------------------

export interface ReportWarning {
  code:
    | 'empty'
    | 'filtered'
    | 'undated'
    | 'partial_week'
    | 'attachment_unavailable'
    | 'incomplete_provenance'
    | 'possible_duplicate'
    | 'missing_fields'
    | 'blank_fields'
    | 'stale_selection'
    | 'requirement_unknown'
    | 'unsupported_characters';
  message: string;
  /** Public row reference, when the warning is about one row. */
  row_id?: string;
}

export interface ReportEvidence {
  /** Internal association id; used only to select files for a ZIP, never exported. */
  link_id: string;
  row_id: string;
  label: string;
  purpose: 'confirmation' | 'supporting';
  media_type: string;
  byte_count: number;
  sha256: string;
  available: boolean;
  redacted_copy: boolean;
}

export interface ReportRow {
  /** Public row id: stable within a report's revision chain, reveals no internal id. */
  row_id: string;
  /** Internal, private: used for selection checks; stripped from every export. */
  activity_id: string;
  revision: number;
  date: string;
  /** Local HH:MM in the report zone when the time is known; null means "time unknown". */
  time: string | null;
  kind: string;
  category: string;
  result: string | null;
  mode: string;
  method: string;
  variant: string | null;
  opportunity_type: string | null;
  organization: string | null;
  title: string | null;
  candidacy: string | null;
  /** Public address (scheme, host and path only). */
  address: string | null;
  contact: {
    person: string | null;
    intermediary: string | null;
    street: string | null;
    city: string | null;
    state: string | null;
    postal_code: string | null;
    phone: string | null;
    fax: string | null;
    email: string | null;
    web_address: string | null;
  };
  /** Confirmation evidence for a submission (possibly via a later confirmation activity). */
  receipt: 'available' | 'unavailable' | 'none';
  evidence_count: number;
  terms: {
    amount: string;
    currency: string;
    basis: string;
    volume: string | null;
    unit: string | null;
  } | null;
  warnings: string[];
}

export interface EmploymentMetrics {
  submitted: number;
  primary: number;
  supplemental: number;
  personal: number;
  assisted: number;
  autonomous: number;
  unknown_mode: number;
  with_receipt: number;
  confirmations: number;
  interviews: number;
  invitations: number;
  employer_contacts: number;
  job_fairs: number;
  other_actions: number;
  failed: number;
  unconfirmed: number;
  rejections: number;
  offers: number;
  withdrawals: number;
  hired: number;
}

export interface WeekSection {
  week_start: string;
  week_end: string;
  slice_start: string;
  slice_end: string;
  partial: boolean;
  row_ids: string[];
  metrics?: EmploymentMetrics;
  /** Weekly log only. */
  requirement?: { status: 'value' | 'unknown' | 'exempt' | 'none'; value: number | null };
  selected?: number;
  /** value - selected when a number is known and positive, else null. */
  difference?: number | null;
}

export interface CommercialMetrics {
  opportunities: number;
  events: number;
  by_category: Record<string, number>;
  /** Payment observations per currency; present only with include_terms. */
  payments_by_currency?: Record<string, string>;
}

export interface ReportData {
  type: ReportType;
  schema: number;
  template: string;
  range: { start: string; end: string; zone: string; label: string | null };
  filters: Record<string, unknown>;
  generated_at: string;
  claimant_name?: string | null;
  include_terms?: boolean;
  rows: ReportRow[];
  undated: ReportRow[];
  weeks: WeekSection[];
  employment?: EmploymentMetrics;
  commercial?: CommercialMetrics;
  /** Later facts about candidacies in range (outcomes, confirmations), never counted here. */
  later: ReportRow[];
  excluded: Array<{ reason: string; count: number }>;
  warnings: ReportWarning[];
  evidence: ReportEvidence[];
  incomplete: boolean;
}

export const CATEGORY_LABEL: Record<string, string> = {
  submission: 'Application submitted',
  attempt_failed: 'Attempt failed',
  attempt_unconfirmed: 'Attempt unconfirmed',
  confirmation: 'Confirmation received',
  invitation: 'Interview invitation',
  interview: 'Interview',
  employer_contact: 'Employer contact',
  job_fair: 'Job fair',
  outcome: 'Outcome',
  other: 'Other action',
  prospect: 'Prospect action',
  proposal_submitted: 'Proposal submitted',
  proposal_draft: 'Proposal draft',
  proposal_other: 'Proposal (declined or withdrawn)',
  engagement: 'Engagement recorded',
  engagement_ended: 'Engagement ended',
  delivery: 'Delivery',
  acceptance: 'Acceptance',
  acceptance_rejected: 'Delivery not accepted',
  payment: 'Payment observation',
  investigation: 'Investigation',
  experiment: 'Experiment',
  decision: 'Decision',
};
