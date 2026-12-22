/**
 * Public projections of frozen report data, by allowlist. Every export format is made from
 * these, never from the snapshot's private fields (internal ids, revisions, exclusion reasons,
 * filter ids, evidence associations).
 */
import { CATEGORY_LABEL, type ReportData, type ReportRow, type ReportWarning } from '@wma/shared';

export const KIND_TEXT: Record<string, string> = {
  application: 'Application',
  attempt: 'Unfinished attempt',
  confirmation: 'Confirmation received',
  interview_invitation: 'Interview invitation',
  interview: 'Interview',
  outcome: 'Outcome',
  employer_contact: 'Employer contact',
  job_fair: 'Job fair',
  other: 'Other work-search action',
};

export const RESULT_TEXT: Record<string, string> = {
  submitted: 'Application filed',
  failed: 'Failed',
  unconfirmed: 'Not confirmed',
  received: 'Received',
  completed: 'Completed',
  scheduled: 'Scheduled',
  cancelled: 'Cancelled',
  no_show: 'No show',
  rejected: 'Not selected (rejection)',
  offer: 'Offer',
  withdrawn: 'Withdrawn',
  hired: 'Hired',
  not_hiring: 'Not hiring',
  other: 'Other',
  no_response: 'No response',
  attended: 'Attended',
  identified: 'Identified',
  draft: 'Draft',
  declined: 'Declined',
  agreed: 'Agreed',
  ended: 'Ended',
  delivered: 'Delivered',
  accepted: 'Accepted',
  proceed: 'Proceed',
  pause: 'Pause',
  stop: 'Stop',
  abandoned: 'Abandoned',
};

export const METHOD_TEXT: Record<string, string> = {
  online: 'Online',
  email: 'Email',
  phone: 'Phone',
  in_person: 'In person',
  mail: 'Mail',
  fax: 'Fax',
  video: 'Video',
  other: 'Other',
  unknown: 'Unknown',
};

export const MODE_TEXT: Record<string, string> = {
  personal: 'By me',
  assisted: 'Assisted',
  autonomous: 'Autonomous',
  unknown: 'Unknown',
};

/** Work-search log activity type (the log's category, not an agency code). */
export const WEEKLY_ACTIVITY_TEXT: Record<string, string> = {
  submission: 'Applied for a job',
  interview: 'Interviewed',
  employer_contact: 'Contacted an employer',
  job_fair: 'Attended a job fair',
  other: 'Other work-search activity',
};

export const TYPE_TITLE: Record<string, string> = {
  employment: 'Employment history',
  weekly: 'Work search activity log',
  commercial: 'Commercial history (private)',
};

export interface PublicRow {
  row_id: string;
  date: string | null;
  time: string | null;
  action: string;
  category: string;
  organization: string | null;
  title: string | null;
  address: string | null;
  method: string | null;
  result: string | null;
  mode: string | null;
  job_type: string | null;
  receipt: 'available' | 'unavailable' | 'none' | null;
  evidence_files: number | null;
  contact: ReportRow['contact'] | null;
  terms: ReportRow['terms'];
  opportunity_type: string | null;
}

export function publicRow(
  type: ReportData['type'],
  r: ReportRow,
  includeTerms: boolean,
): PublicRow {
  const employment = type !== 'commercial';
  return {
    row_id: r.row_id,
    date: r.date || null,
    time: r.time,
    action:
      type === 'weekly'
        ? (WEEKLY_ACTIVITY_TEXT[r.category] ?? 'Other work-search activity')
        : (CATEGORY_LABEL[r.category] ?? r.kind),
    category: r.category,
    organization: r.organization,
    title: r.title,
    address: employment ? r.address : null,
    method: employment ? (METHOD_TEXT[r.method] ?? r.method) : null,
    result: r.result ? (RESULT_TEXT[r.result] ?? r.result) : null,
    mode: employment ? (MODE_TEXT[r.mode] ?? r.mode) : null,
    job_type: employment ? (r.variant === 'supplemental' ? 'Supplemental' : 'Primary') : null,
    receipt: employment ? r.receipt : null,
    evidence_files: r.evidence_count,
    contact: type === 'weekly' ? r.contact : null,
    terms: type === 'commercial' && includeTerms ? r.terms : null,
    opportunity_type: type === 'commercial' ? r.opportunity_type : null,
  };
}

/**
 * The notes an export may carry. The frozen warnings are written for the owner's own review and
 * may name a record the report leaves out (a weekly selection that went stale). An export says
 * how many were left out and why, never which: no employer, no row id. Only a note about a row
 * the export itself lists keeps its text.
 */
export function publicWarnings(data: ReportData): ReportWarning[] {
  const listed = new Set(
    [...data.rows, ...(data.type === 'weekly' ? [] : data.undated), ...data.later].map(
      (r) => r.row_id,
    ),
  );
  const out = data.warnings.filter(
    (w) => w.code !== 'stale_selection' && (!w.row_id || listed.has(w.row_id)),
  );
  const leftOut = data.warnings.length - out.length;
  if (leftOut) {
    out.push({
      code: 'stale_selection',
      message: `${leftOut} selected ${leftOut === 1 ? 'action is' : 'actions are'} left out: changed after being selected and not confirmed again.`,
    });
  }
  return out;
}

/** Filters, with any internal id replaced by the fact that it was used. */
export function publicFilters(filters: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(filters)) {
    if (v === null || v === undefined) continue;
    out[k] = /_id$/.test(k) ? 'one selected record' : v;
  }
  return out;
}

export function exportFileName(
  type: string,
  start: string,
  end: string,
  revision: number,
  ext: string,
): string {
  return `woma-${type}-${start}-to-${end}-r${revision}.${ext}`;
}
