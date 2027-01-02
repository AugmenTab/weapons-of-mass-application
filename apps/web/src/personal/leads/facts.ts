import { WorkloadLimit, PayBasis, PayPeriod } from '@wma/shared/owner-profile';
import {
  payScope,
  StackDemand,
  Strength,
  TermName,
  WorkflowFact,
  type Annotation,
  type Extraction,
} from '@wma/shared/evaluation';
import { words, type Field } from '../profile/fields';

/** The kinds of fact a reader can record, and the form for each. Keys may be paths. */
export interface FactForm {
  label: string;
  blank: Record<string, unknown>;
  fields: Field[];
}
const pick = (key: string, label: string, options: readonly string[], help?: string): Field => ({
  key,
  label,
  type: 'choice',
  options,
  help,
});
const text = (key: string, label: string, optional = false): Field => ({
  key,
  label,
  type: 'text',
  optional,
});
const strength = pick('strength', 'How firmly it is asked', Strength.options);
const obligation = pick('obligation', 'Obligation', ['required', 'optional', 'unclear']);
const cadence = pick('cadence', 'How often', ['once', 'recurring', 'unclear', 'not_stated']);
const mode = pick('mode', 'Work mode', ['remote', 'hybrid', 'onsite', 'unspecified']);
const need = (label: string, needs: Record<string, unknown>, fields: Field[]): FactForm => ({
  label,
  blank: { kind: 'requirement', strength: 'required', needs },
  fields: [...fields, strength],
});

export const FACTS: Record<string, FactForm> = {
  title: {
    label: 'Title',
    blank: { kind: 'title', where: 'role', seniority: 'unstated' },
    fields: [
      pick(
        'where',
        'Where',
        ['role', 'advertised'],
        'Role: what the job is. Advertised: a headline or alert.',
      ),
      pick('seniority', 'Level', [
        'unstated',
        'intern',
        'junior',
        'mid',
        'senior',
        'lead',
        'staff',
        'principal',
        'manager',
        'director',
        'executive',
      ]),
    ],
  },
  party: {
    label: 'Named organization',
    blank: { kind: 'party', role: 'employer', name: '' },
    fields: [
      text('name', 'Name, as written'),
      pick('role', 'What it is', ['employer', 'end_client', 'payroll_agency', 'publisher']),
    ],
  },
  party_withheld: {
    label: 'Organization withheld',
    blank: { kind: 'party_withheld', role: 'end_client' },
    fields: [pick('role', 'Who is not named', ['employer', 'end_client'])],
  },
  hiring_for: {
    label: 'Whom they hire for',
    blank: { kind: 'hiring_for', value: 'client' },
    fields: [pick('value', 'For', ['own_team', 'client', 'unclear'])],
  },
  original_link: {
    label: 'Link to the original posting',
    blank: { kind: 'original_link' },
    fields: [],
  },
  location: {
    label: 'Location rule',
    blank: {
      kind: 'location',
      mode: 'remote',
      residence: { rule: 'unspecified', states: [] },
      offices: [],
      option: false,
    },
    fields: [
      mode,
      pick('residence.rule', 'Who may live where', [
        'unspecified',
        'anywhere_us',
        'including',
        'only',
        'except',
        'outside_us',
      ]),
      {
        key: 'residence.states',
        label: 'States',
        type: 'list',
        help: 'Two-letter codes, separated by commas.',
      },
      { key: 'offices', label: 'Office city', type: 'cities' },
      {
        key: 'option',
        label: 'One of several ways to choose from',
        type: 'yesno',
        help: 'Only when the text offers the choice.',
      },
    ],
  },
  relocation_help: {
    label: 'Help with moving',
    blank: { kind: 'relocation_help' },
    fields: [],
  },
  location_badge: {
    label: 'Location badge',
    blank: { kind: 'location_badge', mode: 'remote' },
    fields: [mode],
  },
  duty: {
    label: 'Duty',
    blank: {
      kind: 'duty',
      duty: 'role_work',
      obligation: 'required',
      attendance: 'not_stated',
      cadence: 'not_stated',
      location: null,
    },
    fields: [
      pick('duty', 'Duty', [
        'role_work',
        'technical_support',
        'customer_conversation',
        'office_attendance',
        'site_visit',
        'field_observation',
        'volunteering',
        'restaurant_service',
        'retail_service',
        'warehouse_work',
        'other_operational_labor',
        'unclassified',
      ]),
      obligation,
      pick('attendance', 'Attendance', ['in_person', 'remote', 'unclear', 'not_stated']),
      cadence,
      text('location', 'Where', true),
    ],
  },
  presence: {
    label: 'Offsite, onboarding or relocation',
    blank: { kind: 'presence', what: 'offsite', obligation: 'required', cadence: 'not_stated' },
    fields: [pick('what', 'What', ['offsite', 'onboarding', 'relocation']), obligation, cadence],
  },
  experience: need(
    'Experience required',
    { test: 'experience', competency: null, months: 12, wording: 'at_least' },
    [
      text('needs.competency', 'In what (empty: engineering overall)', true),
      { key: 'needs.months', label: 'Months', type: 'number' },
      pick('needs.wording', 'Wording', ['at_least', 'typical']),
    ],
  ),
  skill: need('Skill required', { test: 'skill', competency: '', level: 'familiar' }, [
    text('needs.competency', 'Skill'),
    pick('needs.level', 'Level', ['familiar', 'proficient', 'independent']),
  ]),
  interest: need('Interest in learning', { test: 'interest', competency: '' }, [
    text('needs.competency', 'In what'),
  ]),
  education: need('Degree', { test: 'education', level: 'bachelor', field: null }, [
    pick('needs.level', 'Level', ['secondary', 'associate', 'bachelor', 'master', 'doctorate']),
    text('needs.field', 'Subject', true),
  ]),
  credential: need('License or certificate', { test: 'credential', name: '', type: 'license' }, [
    text('needs.name', 'Name'),
    pick('needs.type', 'Type', ['license', 'certification', 'clearance', 'other']),
  ]),
  cohort: need('Graduation window', { test: 'cohort', from: null, to: null }, [
    text('needs.from', 'From (YYYY or YYYY-MM)', true),
    text('needs.to', 'To (YYYY or YYYY-MM)', true),
  ]),
  authorization: need('Legal requirement', { test: 'authorization', what: 'work_authorization' }, [
    pick('needs.what', 'What', ['work_authorization', 'no_sponsorship', 'citizenship']),
  ]),
  status: need('Clearance or service', { test: 'status', what: 'clearance_obtainable' }, [
    pick('needs.what', 'What', ['clearance_obtainable', 'veteran']),
  ]),
  other: need('Another requirement', { test: 'other', summary: '' }, [
    text('needs.summary', 'In short'),
  ]),
  technology: {
    label: 'Technology',
    blank: { kind: 'technology', name: '', demand: 'in_use', strength: 'required' },
    fields: [
      text('name', 'Technology'),
      pick(
        'demand',
        'What is asked of you',
        StackDemand.options,
        'In use: the text does not say who writes it.',
      ),
      strength,
    ],
  },
  workflow: {
    label: 'How AI is used',
    blank: { kind: 'workflow', fact: 'ai_product', value: 'yes' },
    fields: [
      pick('fact', 'The text is about', WorkflowFact.options),
      pick('value', 'It says', ['yes', 'no', 'unclear']),
    ],
  },
  workload: {
    label: 'Workload',
    blank: { kind: 'workload', what: 'typical_hours', value: null, obligation: 'required' },
    fields: [
      pick('what', 'What', WorkloadLimit.options),
      {
        key: 'value',
        label: 'Amount',
        type: 'number',
        optional: true,
        help: 'Empty when no number is given.',
      },
      obligation,
    ],
  },
  work_style: {
    label: 'Style of work',
    blank: { kind: 'work_style', what: 'bounded_tasks' },
    fields: [
      pick('what', 'What it shows', [
        'bounded_tasks',
        'heavy_ownership',
        'forced_output',
        'repetitive_work',
      ]),
    ],
  },
  pay: {
    label: 'Pay',
    blank: {
      kind: 'pay',
      min: null,
      max: null,
      currency: 'USD',
      basis: 'base',
      period: 'year',
      top: 'target',
      location: null,
      // The reader has to say so when a figure applies everywhere.
      scope: { applies: 'unknown', states: [] },
    },
    fields: [
      text('min', 'From', true),
      text('max', 'To', true),
      text('currency', 'Currency'),
      pick('basis', 'Of', PayBasis.options),
      pick('period', 'Per', PayPeriod.options),
      pick('top', 'The top figure is', ['target', 'maximum']),
      pick(
        'scope.applies',
        'Where it applies',
        ['unknown', 'general', 'included', 'excluded'],
        'General: the text limits it to no place. Included or excluded: only in, or everywhere but, the states below.',
      ),
      {
        key: 'scope.states',
        label: 'States',
        type: 'list',
        help: 'Two-letter codes, separated by commas.',
      },
    ],
  },
  deadline: {
    label: 'Deadline',
    blank: { kind: 'deadline', on: '' },
    fields: [{ key: 'on', label: 'Last day', type: 'day' }],
  },
  term: {
    label: 'Contract term',
    blank: { kind: 'term', term: 'problem', says: 'stated' },
    fields: [
      pick('term', 'Term', TermName.options),
      pick('says', 'The text', ['stated', 'forbidden', 'unclear']),
    ],
  },
};

export const formOf = (a: Annotation): string => (a.kind === 'requirement' ? a.needs.test : a.kind);

export const getPath = (o: unknown, path: string): unknown =>
  path.split('.').reduce<unknown>((v, k) => (v as Record<string, unknown> | null)?.[k], o);
export function setPath(
  o: Record<string, unknown>,
  path: string,
  value: unknown,
): Record<string, unknown> {
  const [head, ...rest] = path.split('.');
  return {
    ...o,
    [head!]: rest.length
      ? setPath((o[head!] ?? {}) as Record<string, unknown>, rest.join('.'), value)
      : value,
  };
}

const TAKES_STATES = ['including', 'only', 'except', 'included', 'excluded'];
/** The list of states only matters for some rules. */
export const shows = (f: Field, v: Record<string, unknown>): boolean => {
  const at = /^(\w+)\.states$/.exec(f.key)?.[1];
  if (!at) return true;
  const o = v[at] as { rule?: string; applies?: string } | undefined;
  return TAKES_STATES.includes(o?.rule ?? o?.applies ?? '');
};

/** What the form starts from for a recorded fact. An older pay fact shows how its place is read. */
export function startOf(a: Annotation): { form: string; values: Record<string, unknown> } {
  const { id, evidence, ...values } =
    a.kind === 'pay'
      ? { ...a, scope: payScope(a) }
      : a.kind === 'location'
        ? { ...a, offices: a.offices ?? [], option: a.option ?? false, board: undefined }
        : a;
  void id;
  void evidence;
  return { form: formOf(a), values };
}

const codes = (states?: string[]) =>
  (states ?? []).map((s) => s.trim().toUpperCase()).filter((s) => s !== '');

/** The form's values as the contract wants them. A wrong state code is left in, to be refused. */
export function finish(v: Record<string, unknown>): Record<string, unknown> {
  if (v.kind === 'location') {
    const { rule, states } = v.residence as { rule: string; states?: string[] };
    const { offices, option, ...rest } = v;
    const cities = ((offices ?? []) as { city: string; state: string | null }[])
      .map((o) => ({ city: o.city.trim(), state: o.state || null }))
      .filter((o) => o.city !== '');
    return {
      ...rest,
      ...(cities.length ? { offices: cities } : {}),
      ...(option ? { option: true } : {}),
      residence: TAKES_STATES.includes(rule) ? { rule, states: codes(states) } : { rule },
    };
  }
  if (v.kind === 'pay') {
    const { applies, states } = v.scope as { applies: string; states?: string[] };
    const digits = (m: unknown) => (typeof m === 'string' ? m.replace(/[,\s]/g, '') || null : m);
    return {
      ...v,
      min: digits(v.min),
      max: digits(v.max),
      currency: String(v.currency).trim().toUpperCase(),
      location: null,
      scope: TAKES_STATES.includes(applies) ? { applies, states: codes(states) } : { applies },
    };
  }
  return v;
}

const APPLIES = {
  general: 'everywhere',
  unknown: 'place unclear',
  included: 'only in',
  excluded: 'everywhere but',
};

const shown = (v: unknown): string =>
  typeof v === 'object' && v !== null && 'city' in v
    ? [v.city, (v as { state?: string | null }).state].filter(Boolean).join(' ')
    : String(v);

/** One line saying what was recorded. */
export function describe(a: Annotation): string {
  const f = FACTS[formOf(a)]!;
  const parts = f.fields.flatMap((x) => {
    if (x.key.startsWith('scope.')) return [];
    const v = getPath(a, x.key);
    if (v === null || v === undefined || v === '' || (Array.isArray(v) && !v.length)) return [];
    return [
      Array.isArray(v)
        ? v.map(shown).join('; ')
        : v === true
          ? 'one of several ways'
          : typeof v === 'string' && /^[a-z_]+$/.test(v)
            ? words(v).toLowerCase()
            : String(v),
    ];
  });
  if (a.kind === 'pay') {
    const scope = payScope(a);
    // Words saved by an older version are shown as they were written.
    const written = !a.scope && scope.applies === 'unknown' ? ` (“${a.location}”)` : '';
    const states = 'states' in scope ? ` ${scope.states.join(', ')}` : '';
    parts.push(APPLIES[scope.applies] + states + written);
  }
  return parts.length ? `${f.label}: ${parts.join(', ')}` : f.label;
}

/** One requirement, or one group with everything in it. */
export function describePart(x: Extraction, id: string): string {
  const g = x.groups.find((q) => q.id === id);
  if (!g) {
    const a = x.annotations.find((q) => q.id === id);
    return a ? describe(a) : 'a missing fact';
  }
  const list = g.members.map((m) => describePart(x, m)).join(' / ');
  return `${g.op === 'any' ? 'Any one is enough' : 'All together'} (${g.strength}): ${list}`;
}
/** How a requirement is joined with others, from the outermost group in. */
function describeJoin(x: Extraction, id: string): string {
  const up = x.groups.find((g) => g.members.includes(id));
  if (up) return describeJoin(x, up.id);
  return x.groups.some((g) => g.id === id)
    ? describePart(x, id)
    : `By itself: ${describePart(x, id)}`;
}
/** The ways these requirements are joined, each once. */
export const joinsOf = (x: Extraction, ids: readonly string[]): string[] => [
  ...new Set(ids.map((id) => describeJoin(x, id))),
];
/** Every requirement joined with one of these, directly or further out. */
export function joinedWith(x: Extraction, ids: readonly string[]): string[] {
  const up = (id: string): string => {
    const g = x.groups.find((q) => q.members.includes(id));
    return g ? up(g.id) : id;
  };
  const down = (id: string): string[] =>
    x.groups.find((g) => g.id === id)?.members.flatMap(down) ?? [id];
  return [...new Set(ids.map(up))].flatMap(down);
}
