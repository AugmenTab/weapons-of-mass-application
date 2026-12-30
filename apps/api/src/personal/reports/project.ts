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

/** What was done, in the words of the agency's own examples. */
const LOG_ACTIVITY: Record<string, string> = {
  submission: 'Applied for job',
  interview: 'Interviewed',
  employer_contact: 'Contact with employer',
  job_fair: 'Attended job fair',
  other: 'Other work search',
};
const LOG_HOW: Record<string, string> = {
  online: ' online',
  in_person: ' in person',
  phone: ' by phone',
  email: ' by email',
  mail: ' by mail',
  fax: ' by fax',
  video: ' by video',
};

/**
 * A line of the work-search log: what the agency's form asks for, and nothing else. The form asks
 * for the way of contact only by mail, email and fax.
 */
export function logRow(r: ReportRow) {
  const c = r.contact;
  const place = [c.city, [c.state, c.postal_code].filter(Boolean).join(' ')].filter(Boolean);
  const [y, m, d] = r.date.split('-');
  return {
    date: `${m}/${d}/${y}`,
    activity:
      (LOG_ACTIVITY[r.category] ?? LOG_ACTIVITY.other!) +
      (r.category === 'job_fair' ? '' : (LOG_HOW[r.method] ?? '')),
    job: r.title ?? '',
    // The form takes a street or an internet address. Of the second it is the posting.
    employer: [r.organization, c.street, place.join(', '), c.phone, r.address ?? c.web_address],
    contact: [
      c.person,
      r.method === 'mail' && 'By mail',
      r.method === 'email' && (c.email ? `Email: ${c.email}` : 'Email'),
      r.method === 'fax' && (c.fax ? `Fax: ${c.fax}` : 'Fax'),
    ],
    result: r.result ? (RESULT_TEXT[r.result] ?? r.result) : '',
  };
}

export const TYPE_TITLE: Record<string, string> = {
  employment: 'Employment history',
  weekly: 'Work Search Activity Log',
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
    action: CATEGORY_LABEL[r.category] ?? r.kind,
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
    terms: type === 'commercial' && includeTerms ? r.terms : null,
    opportunity_type: type === 'commercial' ? r.opportunity_type : null,
  };
}

/** The notes a file may carry: none on a record it leaves out, and none on who acted. */
export function publicWarnings(data: ReportData): ReportWarning[] {
  const listed = new Set([...data.rows, ...data.later].map((r) => r.row_id));
  return data.warnings.filter(
    (w) =>
      !['stale_selection', 'incomplete_provenance', 'undated'].includes(w.code) &&
      (!w.row_id || listed.has(w.row_id)),
  );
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
  if (type === 'weekly') return `work-search-log-${start}-to-${end}.${ext}`;
  return `${type}-history-${start}-to-${end}-r${revision}.${ext}`;
}
