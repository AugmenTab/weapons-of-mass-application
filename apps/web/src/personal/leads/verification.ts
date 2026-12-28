import type {
  Check,
  Decision,
  Match,
  OpeningInput,
  OrganizationInput,
  RelationInput,
  standing,
  Topic,
} from '@wma/shared/verification';
import type { Assessment, Dossier } from '@wma/shared/research';
import { request } from '../../api';
import type { Field } from '../profile/fields';
import type { LeadSummary } from './api';
import { OUTCOME } from './explain';

const V = '/api/verification';
export interface DecisionView {
  id: string;
  number: number;
  result: Decision;
  standing: ReturnType<typeof standing>;
}
export interface Verification {
  organizations: (OrganizationInput & { id: string; version: number })[];
  openings: (OpeningInput & { id: string })[];
  relations: (RelationInput & { id: string })[];
  links: {
    source_id: string;
    opening_id: string | null;
    reason: string;
    at: string;
    rule: string | null;
  }[];
  suggestions: (Match & { other_lead_id: string })[];
  checks: { id: string; recorded_at: string; check: Check }[];
  decisions: DecisionView[];
  /** Absent from an app that is older than this page. */
  research?: {
    /** Whether a standard is switched on. Without one it is shown and decides nothing. */
    counts: boolean;
    employers: {
      organization_id: string;
      dossier: Dossier;
      identified: boolean;
      assessments: (Assessment & { label: string })[];
    }[];
  };
  evidence: { kept: number; failed_looks: number; damaged: string[]; unfinished_reads: number };
}
const post = <T>(path: string, json: unknown) => request<T>('POST', `${V}${path}`, { json });
export const verificationApi = {
  get: (lead: string) => request<Verification>('GET', `${V}/leads/${lead}`),
  decide: (lead: string) => post<DecisionView>(`/leads/${lead}/decide`, {}),
  organization: (o: OrganizationInput) => post<{ id: string }>('/organizations', o),
  opening: (o: OpeningInput) => post<{ id: string }>('/openings', o),
  relation: (o: RelationInput) => post<{ id: string }>('/relations', o),
  check: (c: Record<string, unknown>) => post<{ id: string }>('/checks', c),
  answer: (a: {
    question_key: string;
    answer: 'accept' | 'exclude';
    rationale: string;
    expires_on: string | null;
  }) => post('/answers', a),
  link: (
    source: string,
    opening_id: string | null,
    expected_opening_id: string | null,
    reason: string,
  ) =>
    request('PUT', `${V}/sources/${source}/link`, {
      json: { opening_id, expected_opening_id, reason },
    }),
};

const says = (...options: string[]): Field => ({
  key: 'says',
  label: 'It shows',
  type: 'choice',
  options,
});
export interface TopicForm {
  label: string;
  scope: 'organization_id' | 'opening_id' | 'source_id';
  help: string;
  blank: Record<string, unknown>;
  fields: Field[];
}
export const TOPICS: Record<Topic, TopicForm> = {
  identity: {
    label: 'The organization is real',
    scope: 'organization_id',
    help: 'Quote a page somebody else put up, such as a public register. An employer’s own site, its boards and its listings cannot vouch for it.',
    blank: { says: 'confirmed' },
    fields: [says('confirmed', 'doubtful')],
  },
  board: {
    label: 'It uses this job board',
    scope: 'organization_id',
    help: 'Quote the link to the board from the organization’s own site.',
    blank: { tenant: '', says: 'endorsed' },
    fields: [
      { key: 'tenant', label: 'Board', type: 'text', help: 'Such as greenhouse:acme.' },
      says('endorsed', 'denied'),
    ],
  },
  job: {
    label: 'Its own site lists this job',
    scope: 'opening_id',
    help: 'Quote the link to exactly this posting from the organization’s own site. It counts for this posting only, and for fourteen days.',
    blank: { posting: '', says: 'listed' },
    fields: [
      { key: 'posting', label: 'Posting', type: 'text', help: 'Such as greenhouse:acme/42.' },
      says('listed', 'denied'),
    ],
  },
  vacancy: {
    label: 'The vacancy is open',
    scope: 'opening_id',
    help: 'Counts for seven days, from the employer’s site or a board it uses.',
    blank: { says: 'open' },
    fields: [says('open', 'closed', 'unclear')],
  },
  route: {
    label: 'Where to apply',
    scope: 'opening_id',
    help: 'Counts for three days. WoMA keeps the address and never opens it.',
    blank: { url: '', says: 'available' },
    fields: [
      { key: 'url', label: 'Application address', type: 'text' },
      says('available', 'temporarily_down', 'disabled'),
    ],
  },
  authority: {
    label: 'This publisher may take applications',
    scope: 'source_id',
    help: 'Only the employer’s own site can say so.',
    blank: { says: 'authorized' },
    fields: [says('authorized', 'refused', 'unclear')],
  },
  remote: {
    label: 'The employer confirms remote work',
    scope: 'opening_id',
    help: 'Needed when an agency or another site wrote the listing.',
    blank: { says: 'confirmed' },
    fields: [says('confirmed', 'refuted', 'unclear')],
  },
  burden: {
    label: 'What applying takes',
    scope: 'opening_id',
    help: 'From the text only. Do not open the form for this.',
    blank: { items: [], later_stages: 'unknown' },
    fields: [
      { key: 'later_stages', label: 'Later stages', type: 'choice', options: ['known', 'unknown'] },
    ],
  },
  conduct: {
    label: 'What the organization does',
    scope: 'organization_id',
    help: 'Documented acts of the organization itself. Never about who works there or where they live.',
    blank: {
      division: null,
      category: '',
      relation: 'none_found',
      period: 'current',
      role_contributes: 'unknown',
      role_opening_id: null,
    },
    fields: [
      { key: 'category', label: 'Category of your principle', type: 'text' },
      {
        key: 'relation',
        label: 'Connection',
        type: 'choice',
        options: [
          'none_found',
          'own_activity',
          'institutional_purpose',
          'material_support',
          'direct_services',
          'procurement',
          'ownership',
          'research_agreement',
          'partnership',
          'incidental_customer',
          'geography',
          'unclear',
        ],
      },
      {
        key: 'period',
        label: 'When',
        type: 'choice',
        options: ['current', 'historical', 'discontinued', 'unresolved'],
      },
      {
        key: 'role_contributes',
        label: 'Would this role contribute',
        type: 'choice',
        options: ['yes', 'no', 'unknown'],
      },
      { key: 'division', label: 'Only this division', type: 'text', optional: true },
    ],
  },
  payer: {
    label: 'Who pays is verified',
    scope: 'organization_id',
    help: 'For paid work. Use evidence apart from the listing and any broker.',
    blank: { says: 'verified' },
    fields: [says('verified', 'unverifiable')],
  },
  term: {
    label: 'A contract term',
    scope: 'opening_id',
    help: 'For paid work. Only the client’s own words count. Say so when a term does not apply.',
    blank: { term: 'fees', says: 'acceptable' },
    fields: [
      {
        key: 'term',
        label: 'Term',
        type: 'choice',
        options: [
          'fees',
          'upfront_payment',
          'approval_discretion',
          'unpaid_test',
          'disputes',
          'account_restrictions',
          'automation',
          'confidentiality',
          'ip_assignment',
          'data_destination',
          'sample_authorization',
        ],
      },
      says('acceptable', 'restrictive', 'forbidden', 'unclear', 'not_applicable'),
    ],
  },
};

export const STANDING: Record<DecisionView['standing'], string> = {
  verified: 'Verified for now',
  hold: 'Hold: the way to apply is down',
  review: 'Review',
  closed: 'Closed',
  reject: 'Reject',
  recheck: 'Out of date: check again',
};
export const STATE: Record<string, string> = {
  verified: 'Verified',
  negative: 'Speaks against it',
  conflicting: 'Sources disagree',
  stale: 'Too old',
  unverified: 'Not verified',
  not_needed: 'Not needed',
};
const FOUND: Record<string, string> = {
  not_eligible: 'This listing was already excluded',
  skipped_by_owner: 'You skipped this lead',
  no_evidence: 'There is no text for this source',
  eligibility_open: 'The evaluation still has open points',
  lead_not_settled: 'Another listing of this job has a reason against it or an open point',
  text_damaged: 'A saved text of this listing is damaged',
  evidence_damaged: 'A saved text quoted here is damaged. Restore a backup',
  opening_not_linked: 'Say which opening this listing is about',
  listing_unavailable: 'The listing could not be read the last time',
  identity_doubtful: 'The organization may not be who the listing says',
  board_denied: 'The organization does not use this board',
  authority_refused: 'The employer does not let this publisher take applications',
  authority_unclear: 'It is unclear whether this publisher may take applications',
  remote_refuted: 'The employer does not offer this remotely',
  remote_unclear: 'The employer is unclear about remote work',
  vacancy_closed: 'The employer says it is closed',
  vacancy_unclear: 'It is unclear whether the vacancy is open',
  destination_unverified: 'The application address does not belong to the employer',
  postings_conflict: 'The employer’s own listings of this opening carry different numbers',
  destination_other_posting: 'The application address belongs to another posting',
  route_down: 'The application form is down for the moment',
  route_disabled: 'The application form was switched off',
  obligation_unclear: 'It is unclear whether this is required',
  unpaid_test: 'An unpaid test is required',
  unbounded_unpaid_test: 'An unpaid test without a stated length is required',
  required_item: 'Required to apply',
  later_stages_unknown: 'Later stages are not described',
  payer_unverifiable: 'Nobody can verify who pays',
  automation_forbidden: 'Automated processing is not allowed',
  term_restrictive: 'This term is restrictive',
  term_forbidden: 'This is not allowed',
  term_unclear: 'This term is unclear',
  principles_not_approved: 'Your principles are not approved',
  conduct_not_checked: 'Not looked into yet',
  conduct_unverified: 'What was found is too weak to clear it',
  conduct_other_division: 'Only another division was looked into',
  conduct_stale: 'Looked into too long ago',
  nothing_found: 'Looked into, nothing found',
  incidental: 'Only an incidental connection',
  accepted_by_rule: 'Accepted by your rule',
  excluded_by_rule: 'Excluded by your rule',
  related_organization: 'This is about a related organization',
  continuity_unclear: 'This is about a former parent or an earlier organization',
  connection_unclear: 'The connection is unclear',
  evidence_disagrees: 'The evidence disagrees',
  division_unknown: 'This is about one division, and the opening’s division is not known',
  period_unclear: 'It is unclear whether this still goes on',
  no_longer_current: 'This is in the past',
  your_rule_asks: 'Your rule asks you to decide',
  no_rule_for_relation: 'Your principle has no rule for this connection',
  needs_independent_evidence: 'Only weak or second-hand evidence supports this',
  incidental_but_excluded: 'Your rule excludes even an incidental connection',
  research_identity: 'A page by somebody else shows who this employer is',
  research_violation: 'Public pages show what your rule excludes',
  research_ambiguous: 'Public pages leave a question only you can answer',
  research_unfinished: 'Public pages raise a doubt, and more has to be read first',
  research_contradictory: 'Public pages disagree',
  research_adequate: 'Enough public pages were read, and nothing of the kind was found',
  research_insufficient: 'Too little was read about the employer to say',
  research_disagrees: 'Public pages say something else than what is on record',
  role_contribution: 'It is not shown that this role would contribute',
};
export function found(f: { topic: string; code: string; subject: string | null }): string {
  const generic = /_(conflicting|stale|unverified)$/.exec(f.code)?.[1];
  const label = TOPICS[f.topic as Topic]?.label;
  const text =
    FOUND[f.code] ?? (generic && label ? `${label}: ${STATE[generic]!.toLowerCase()}` : f.code);
  return f.subject ? `${text} (${f.subject.replaceAll('_', ' ')})` : text;
}

/** Where a lead stands now, in one line: how far it was verified, or else how it was judged. */
export const whereItStands = (l: LeadSummary): string =>
  !l.latest
    ? 'Not evaluated'
    : l.latest.effective.action === 'continue' && l.verification
      ? STANDING[l.verification]
      : OUTCOME(l.latest.effective);
