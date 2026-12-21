import { KIND_RESULTS, TYPE_KINDS, type ActivityKind, type OpportunityType } from '@wma/shared';

export const KIND_LABEL: Record<string, string> = {
  application: 'Application',
  attempt: 'Unfinished attempt',
  confirmation: 'Confirmation received',
  interview_invitation: 'Interview invitation',
  interview: 'Interview',
  outcome: 'Outcome',
  employer_contact: 'Employer contact',
  job_fair: 'Job fair',
  other: 'Other work-search action',
  prospect: 'Prospect',
  proposal: 'Proposal',
  engagement: 'Engagement',
  delivery: 'Delivery',
  acceptance: 'Acceptance',
  payment: 'Payment observed',
  investigation: 'Investigation',
  experiment: 'Experiment',
  decision: 'Decision',
};

export const RESULT_LABEL: Record<string, string> = {
  submitted: 'Submitted',
  failed: 'Failed',
  unconfirmed: 'Not confirmed',
  received: 'Received',
  completed: 'Completed',
  scheduled: 'Scheduled',
  cancelled: 'Cancelled',
  no_show: 'No show',
  rejected: 'Rejected',
  offer: 'Offer',
  withdrawn: 'Withdrawn',
  hired: 'Hired',
  not_hiring: 'Not hiring',
  other: 'Other',
  no_response: 'No response',
  attended: 'Attended',
  identified: 'Identified',
  draft: 'Draft (not sent)',
  declined: 'Declined',
  agreed: 'Agreed',
  ended: 'Ended',
  delivered: 'Delivered',
  accepted: 'Accepted',
  abandoned: 'Abandoned',
  proceed: 'Proceed',
  pause: 'Pause',
  stop: 'Stop',
};

/** The compact type selector: value is `type` or `type:variant`, plus "not sure yet". */
export const TYPE_CHOICES: Array<{ value: string; label: string }> = [
  { value: 'employment:primary', label: 'Job (primary employment)' },
  { value: 'employment:supplemental', label: 'Job (supplemental employment)' },
  { value: 'deliverable:piecework', label: 'Deliverable: piecework' },
  { value: 'deliverable:batch', label: 'Deliverable: batch' },
  { value: 'consulting', label: 'Consulting' },
  { value: 'managed_service', label: 'Managed service' },
  { value: 'business_idea', label: 'Business idea' },
  { value: 'unclassified', label: 'Not sure yet (kept out of reports until classified)' },
];

export const TYPE_LABEL: Record<string, string> = {
  employment: 'Job',
  deliverable: 'Deliverable',
  consulting: 'Consulting',
  managed_service: 'Managed service',
  business_idea: 'Business idea',
};

export function parseTypeChoice(
  v: string,
): { type: OpportunityType; variant: string | null } | null {
  if (v === 'unclassified') return null;
  const [type, variant] = v.split(':') as [OpportunityType, string | undefined];
  return { type, variant: variant ?? null };
}

export const kindsFor = (type: OpportunityType | null): readonly ActivityKind[] =>
  type ? TYPE_KINDS[type] : (Object.keys(KIND_RESULTS) as ActivityKind[]);

export const resultsFor = (kind: ActivityKind): readonly string[] => KIND_RESULTS[kind];

export const METHOD_LABEL: Record<string, string> = {
  online: 'Online',
  email: 'Email',
  phone: 'Phone',
  in_person: 'In person',
  mail: 'Mail',
  fax: 'Fax',
  video: 'Video call',
  other: 'Other',
  unknown: 'Not recorded',
};

export const MODE_LABEL: Record<string, string> = {
  personal: 'By me',
  assisted: 'Assisted (I authorized it)',
  autonomous: 'Autonomous (historical)',
  unknown: 'Unknown',
};

const dateFmt = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

/** A readable local calendar date; "Date unknown" when missing. Never invents a time. */
export function showDate(
  localDate: string | null,
  occurredAt?: string | null,
  zone?: string,
): string {
  if (!localDate) return 'Date unknown';
  const d = dateFmt.format(new Date(`${localDate}T00:00:00Z`));
  if (!occurredAt || !zone) return d;
  const t = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone: zone,
    timeZoneName: 'short',
  }).format(new Date(occurredAt));
  return `${d}, ${t}`;
}

export const MISSING_LABEL: Record<string, string> = {
  date: 'No date',
  receipt: 'No receipt',
  authorization: 'No authorization ref',
  employer: 'No employer',
  classification: 'Unclassified',
  result: 'No result',
};
