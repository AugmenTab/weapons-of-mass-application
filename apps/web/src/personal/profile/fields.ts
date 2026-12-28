import {
  AnswerItem,
  Authorship,
  Basis,
  Channel,
  Focus,
  PayBasis,
  PayPeriod,
  RelationKind,
  Stance,
  UsState,
  WorkloadLimit,
  type ProfileItem,
  type SectionName,
} from '@wma/shared/owner-profile';

/** How each field of each kind is edited. The contract itself is checked by the server. */
export type Field = { key: string; label: string; help?: string } & (
  | {
      type: 'text' | 'long' | 'day' | 'number' | 'list' | 'period' | 'periods' | 'money';
      optional?: boolean;
    }
  | { type: 'yesno' }
  | { type: 'yesno-unknown' }
  | { type: 'choice'; options: readonly string[] }
  | { type: 'away' | 'rules' | 'cities' }
);
type Kind = { label: string; fields: Field[]; blank: Record<string, unknown> };

const text = (key: string, label: string, optional = false, help?: string): Field => ({
  key,
  label,
  type: 'text',
  optional,
  help,
});
const long = (key: string, label: string, optional = false): Field => ({
  key,
  label,
  type: 'long',
  optional,
});
const choice = (key: string, label: string, options: readonly string[], help?: string): Field => ({
  key,
  label,
  type: 'choice',
  options,
  help,
});
const yes = (key: string, label: string): Field => ({ key, label, type: 'yesno' });
const stance = (key: string, label: string) => choice(key, label, Stance.options);
const wording = long('approved_wording', 'Wording allowed in drafts', true);
const disclosure = choice('disclosure', 'Who may see it', ['private', 'public']);
const pub = { approved_wording: null, disclosure: 'private' };
const authorship = choice('authorship', 'Who did the work', Authorship.options);
const basis = choice('basis', 'Kind of work', Basis.options);

export const KINDS: Record<SectionName, Record<string, Kind>> = {
  facts: {
    employment: {
      label: 'Job',
      fields: [
        text('organization', 'Employer'),
        text('title', 'Title'),
        choice('arrangement', 'Arrangement', [
          'salaried',
          'contract',
          'fellowship',
          'internship',
          'unknown',
        ]),
        yes('engineering', 'Software engineering work'),
        { key: 'employed', label: 'Employed, on paper', type: 'period' },
        {
          key: 'active',
          label: 'Actually working',
          type: 'periods',
          optional: true,
          help: 'Leave empty if not recorded. Then nothing counts as proven.',
        },
        { key: 'away', label: 'Furlough or leave', type: 'away' },
        wording,
        disclosure,
      ],
      blank: {
        organization: '',
        title: '',
        arrangement: 'unknown',
        engineering: false,
        employed: { start: '', end: null },
        active: null,
        away: [],
        ...pub,
      },
    },
    experience: {
      label: 'Skill',
      fields: [
        text('competency', 'Skill'),
        basis,
        authorship,
        { key: 'periods', label: 'When', type: 'periods' },
        wording,
        disclosure,
      ],
      blank: { competency: '', basis: 'unknown', authorship: 'unknown', periods: [], ...pub },
    },
    project: {
      label: 'Project or training',
      fields: [
        text('name', 'Name'),
        long('description', 'Description', true),
        { key: 'technologies', label: 'Technologies', type: 'list' },
        basis,
        authorship,
        { key: 'period', label: 'When', type: 'period', optional: true },
        wording,
        disclosure,
      ],
      blank: {
        name: '',
        description: null,
        technologies: [],
        basis: 'personal_project',
        authorship: 'unknown',
        period: null,
        ...pub,
      },
    },
    education: {
      label: 'Education',
      fields: [
        text('institution', 'School', true),
        choice('level', 'Level', [
          'none',
          'secondary',
          'associate',
          'bachelor',
          'master',
          'doctorate',
          'other',
        ]),
        text('field', 'Subject', true),
        { key: 'completed', label: 'Completed', type: 'yesno-unknown' },
        text('completed_on', 'Completed on', true, 'YYYY, YYYY-MM or YYYY-MM-DD'),
        wording,
        disclosure,
      ],
      blank: {
        institution: null,
        level: 'other',
        field: null,
        completed: null,
        completed_on: null,
        ...pub,
      },
    },
    credential: {
      label: 'License or certificate',
      fields: [
        text('name', 'Name'),
        choice('type', 'Type', ['license', 'certification', 'clearance', 'other']),
        { key: 'expires_on', label: 'Expires', type: 'day', optional: true },
        wording,
        disclosure,
      ],
      blank: { name: '', type: 'certification', expires_on: null, ...pub },
    },
    identity: {
      label: 'Contact detail',
      fields: [
        choice('field', 'Detail', ['name', 'email', 'phone', 'location', 'link']),
        text('value', 'Value'),
        wording,
        disclosure,
      ],
      blank: { field: 'name', value: '', ...pub },
    },
  },
  preferences: {
    location: {
      label: 'Location',
      fields: [
        yes('fully_remote', 'Only fully remote work'),
        choice('home', 'Home state', UsState.options),
        {
          key: 'portability',
          label: 'Other states of interest',
          type: 'list',
          help: 'For information only.',
        },
      ],
      blank: { fully_remote: true, home: '', portability: [] },
    },
    exclusions: {
      label: 'Early exclusions',
      fields: [
        yes('undisclosed_party', 'Reject when the employer is not named'),
        yes('unrelated_labor', 'Reject required nontechnical labor'),
      ],
      blank: { undisclosed_party: true, unrelated_labor: true },
    },
    presence: {
      label: 'In-person duty',
      fields: [
        choice('what', 'Duty', [
          'office',
          'client_site',
          'offsite',
          'onboarding',
          'field_work',
          'nontechnical_duty',
          'relocation',
        ]),
        stance('when_required', 'When required'),
      ],
      blank: { what: 'office', when_required: 'review' },
    },
    workload: {
      label: 'Workload limit',
      fields: [
        choice('what', 'Limit on', WorkloadLimit.options),
        {
          key: 'limit',
          label: 'Most that is acceptable',
          type: 'number',
          optional: true,
          help: 'Empty: any amount counts.',
        },
        stance('beyond', 'Beyond that'),
      ],
      blank: { what: 'typical_hours', limit: null, beyond: 'review' },
    },
    stack: {
      label: 'Technology',
      fields: [
        text('technology', 'Technology'),
        choice('interest', 'Interest', ['preferred', 'tolerated', 'unwanted']),
        yes('veto_hand_coding', 'Reject if I must write it by hand'),
        yes('veto_required_learning', 'Reject if learning it is required'),
      ],
      blank: {
        technology: '',
        interest: 'tolerated',
        veto_hand_coding: false,
        veto_required_learning: false,
      },
    },
    compensation: {
      label: 'Minimum pay',
      fields: [
        choice('channel', 'Channel', Channel.options),
        choice('arrangement', 'Arrangement', ['any', 'employee', 'contract']),
        text(
          'employer',
          'Only for this employer',
          true,
          'A one-off exception. It applies nowhere else.',
        ),
        { key: 'minimum', label: 'Minimum', type: 'money', optional: true },
        choice('basis', 'Of', PayBasis.options),
        choice('period', 'Per', PayPeriod.options),
      ],
      blank: {
        channel: 'any',
        arrangement: 'any',
        employer: null,
        minimum: null,
        basis: 'base',
        period: 'year',
      },
    },
    role: {
      label: 'Kind of role',
      fields: [
        stance('individual_contributor', 'Individual contributor'),
        stance('intermediate_level', 'Intermediate level'),
        stance('repetitive_work', 'Repetitive work'),
        stance('ownership_heavy', 'Heavy ownership'),
      ],
      blank: {
        individual_contributor: 'accept',
        intermediate_level: 'accept',
        repetitive_work: 'accept',
        ownership_heavy: 'review',
      },
    },
    workplace: {
      label: 'Remote, hybrid and offices',
      fields: [
        {
          key: 'order',
          label: 'Acceptable ways of working, best first',
          type: 'list',
          help: 'remote, hybrid, onsite. One you leave out is rejected.',
        },
        { key: 'cities', label: 'Office city', type: 'cities' },
        choice('relocation_help', 'Help with moving', ['improves_rank', 'no_effect']),
      ],
      blank: { order: ['remote'], cities: [], relocation_help: 'no_effect' },
    },
    hand_coding: {
      label: 'Writing code by hand',
      fields: [
        {
          key: 'willing',
          label: 'Willing to write by hand',
          type: 'list',
          help: 'Willing is not the same as able. Separate with commas.',
        },
        { key: 'ask', label: 'Ask me about', type: 'list' },
        stance('others', 'Any other language required by hand'),
      ],
      blank: { willing: [], ask: [], others: 'review' },
    },
    ai_forbidden: {
      label: 'Jobs that forbid AI tools',
      fields: [
        stance('when_forbidden', 'When the work may not use AI'),
        { key: 'except', label: 'Fine for work in', type: 'list' },
      ],
      blank: { when_forbidden: 'review', except: [] },
    },
    gaps: {
      label: 'Gaps in experience',
      fields: [
        choice(
          'years',
          'Fewer years than asked for',
          Stance.options,
          'A job that firmly demands at least a year more than you recorded is rejected, unless agents do the work.',
        ),
        choice(
          'skills',
          'A skill I do not have',
          Stance.options,
          'Accept shows the gap and goes on. It is never called met.',
        ),
      ],
      blank: { years: 'review', skills: 'review' },
    },
    eligibility: {
      label: 'Clearance and service',
      fields: [
        { key: 'can_obtain_clearance', label: 'I can obtain a clearance', type: 'yesno-unknown' },
        { key: 'veteran', label: 'I am a veteran', type: 'yesno-unknown' },
      ],
      blank: { can_obtain_clearance: null, veteran: null },
    },
    focus: {
      label: 'Field of work',
      fields: [
        choice('what', 'Field', Focus.options),
        choice(
          'interest',
          'Interest',
          ['preferred', 'unwanted'],
          'Changes the order, never the outcome.',
        ),
      ],
      blank: { what: 'backend', interest: 'preferred' },
    },
    priority: {
      label: 'Priority',
      fields: [
        choice('what', 'What matters', [
          'daily_work',
          'compensation',
          'stability',
          'interview_burden',
          'workload',
          'delegation',
        ]),
        { key: 'rank', label: 'Rank (1 is first)', type: 'number' },
      ],
      blank: { what: 'daily_work', rank: 1 },
    },
  },
  answers: {
    answer: {
      label: 'Standard answer',
      fields: [
        choice('topic', 'Topic', AnswerItem.shape.topic.options),
        text('question', 'Question', true),
        long('answer', 'Answer', true),
      ],
      blank: { topic: 'other', question: null, answer: null },
    },
  },
  principles: {
    principle: {
      label: 'Principle',
      fields: [
        text('label', 'Name'),
        text(
          'category',
          'Neutral tag',
          false,
          'Lowercase letters, digits and _. Evidence is filed under this tag.',
        ),
        { key: 'rules', label: 'Rules', type: 'rules' },
      ],
      blank: { label: '', category: '', rules: [] },
    },
  },
  employers: {
    precedent: {
      label: 'Employer decision',
      fields: [
        text('organization', 'Organization'),
        text('division', 'Division', true),
        text('topic', 'About'),
        choice('decision', 'Decision', ['allow', 'exclude', 'hold']),
        long('rationale', 'Why'),
        { key: 'effective_from', label: 'From', type: 'day' },
        { key: 'expires_on', label: 'Until', type: 'day', optional: true },
      ],
      blank: {
        organization: '',
        division: null,
        topic: '',
        decision: 'hold',
        rationale: '',
        effective_from: '',
        expires_on: null,
      },
    },
  },
  commercial: {
    service: {
      label: 'Service',
      fields: [
        text('name', 'Name'),
        long('description', 'Description'),
        { key: 'evidence', label: 'Fact ids that show it', type: 'list' },
      ],
      blank: { name: '', description: '', evidence: [] },
    },
    client_evidence: {
      label: 'Client-approved evidence',
      fields: [
        choice('topic', 'Topic', [
          'engineering_practice',
          'agent_tooling',
          'haskell',
          'dsl',
          'deterministic_verification',
          'other',
        ]),
        long('wording', 'Wording'),
        text('fact_id', 'Fact id', false, 'An approved paid job or skill, never a hobby project.'),
        yes('client_approved', 'The client agreed to this'),
      ],
      blank: { topic: 'other', wording: '', fact_id: '', client_approved: false },
    },
    capacity: {
      label: 'Capacity',
      fields: [
        { key: 'hours_per_week', label: 'Hours a week', type: 'number' },
        text('meeting_windows', 'Meeting times', true),
        long('commitments', 'Existing commitments', true),
      ],
      blank: { hours_per_week: 0, meeting_windows: null, commitments: null },
    },
    minimum_return: {
      label: 'Minimum return',
      fields: [
        { key: 'minimum', label: 'Minimum', type: 'money' },
        choice('per', 'Per', ['hour', 'project', 'month']),
      ],
      blank: { minimum: { amount: '', currency: 'USD' }, per: 'hour' },
    },
    cost: {
      label: 'Cost',
      fields: [
        text('name', 'Name'),
        { key: 'cost', label: 'Cost', type: 'money' },
        choice('per', 'Per', ['month', 'year', 'project', 'attempt']),
      ],
      blank: { name: '', cost: { amount: '', currency: 'USD' }, per: 'month' },
    },
    tool: {
      label: 'Tool',
      fields: [
        text('name', 'Name'),
        yes('permitted', 'I may use it'),
        choice('client_data', 'Client data', [
          'never',
          'with_written_permission',
          'allowed',
          'unknown',
        ]),
      ],
      blank: { name: '', permitted: true, client_data: 'unknown' },
    },
    component: {
      label: 'Reusable component',
      fields: [
        text('name', 'Name'),
        choice('reuse', 'Rights', ['owned', 'licensed', 'restricted', 'unknown']),
      ],
      blank: { name: '', reuse: 'unknown' },
    },
    restriction: {
      label: 'Restriction',
      fields: [
        choice('topic', 'About', ['confidentiality', 'ip_ownership', 'contract', 'exclusivity']),
        long('description', 'Description'),
      ],
      blank: { topic: 'confidentiality', description: '' },
    },
  },
};
export const RELATIONS = RelationKind.options;
export const STANCES = Stance.options;

export const SECTION_LABEL: Record<SectionName, string> = {
  facts: 'Career facts',
  preferences: 'Preferences',
  answers: 'Standard answers',
  principles: 'Private principles',
  employers: 'Employer decisions',
  commercial: 'Commercial',
};

export const words = (s: string) => {
  const t = s.replaceAll('_', ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
};

export function titleOf(item: ProfileItem): string {
  switch (item.kind) {
    case 'employment':
      return `${item.title}, ${item.organization}`;
    case 'experience':
      return item.competency;
    case 'identity':
      return `${words(item.field)}: ${item.value}`;
    case 'education':
      return [words(item.level), item.field, item.institution].filter(Boolean).join(', ');
    case 'project':
    case 'credential':
    case 'service':
    case 'cost':
    case 'tool':
    case 'component':
      return item.name;
    case 'stack':
      return item.technology;
    case 'presence':
    case 'workload':
    case 'priority':
    case 'focus':
      return words(item.what);
    case 'compensation':
      return item.employer ?? `${words(item.channel)} channel`;
    case 'answer':
      return item.question ?? words(item.topic);
    case 'principle':
      return item.label;
    case 'precedent':
      return item.division ? `${item.organization}, ${item.division}` : item.organization;
    case 'client_evidence':
    case 'restriction':
      return words(item.topic);
    default:
      return KINDS.preferences[item.kind]?.label ?? KINDS.commercial[item.kind]?.label ?? item.kind;
  }
}

const show = (v: unknown): string => {
  if (v === null || v === undefined || v === '') return 'Not recorded';
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (Array.isArray(v)) return v.length ? v.map(show).join('; ') : 'None';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('start' in o) return `${show(o.start)} to ${o.end === null ? 'now' : show(o.end)}`;
    if ('city' in o) return `${String(o.city)}, ${String(o.state)}`;
    if ('amount' in o) return `${String(o.amount)} ${String(o.currency)}`;
    return Object.values(o).map(show).join(' ');
  }
  return typeof v === 'string' && /^[a-z]+(_[a-z]+)*$/.test(v) ? words(v) : String(v);
};

/** Label and value of every field, for reading and for comparing two versions. */
/** What a field is called on the form, and its value in words. */
export const fieldLabel = (section: SectionName, kind: string, key: string): string =>
  KINDS[section][kind]?.fields.find((f) => f.key === key)?.label ?? words(key);
export const inWords = (v: unknown): string => show(v);

export const lines = (section: SectionName, item: ProfileItem): [string, string][] => [
  ['State', words(item.state)],
  ['Confidence', words(item.confidence)],
  ...(KINDS[section][item.kind]?.fields ?? []).map((f): [string, string] => [
    f.label,
    show((item as Record<string, unknown>)[f.key]),
  ]),
  ['Private note', show(item.private_note)],
];
