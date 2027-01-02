import { z } from 'zod';
import { isPronounsLabel, isSelfIdentificationLabel } from '../self-identification';
import { UsState } from '../ledger';

export { UsState };
import { cannotFitWithin, DayDate, PartialDate, Period } from './dates';
import { nameKey } from './rules';

/**
 * The owner's private profile: six sections, versioned and approved on their own. Each is a list
 * of items with stable ids. Editing changes a draft; approving freezes an immutable revision.
 */

export const PROFILE_SCHEMA = 'woma.owner-profile/1';

export const SECTIONS = [
  'facts',
  'preferences',
  'answers',
  'principles',
  'employers',
  'commercial',
] as const;
export const SectionName = z.enum(SECTIONS);
export type SectionName = z.infer<typeof SectionName>;

const short = z.string().trim().min(1).max(200);
const long = z.string().trim().min(1).max(4000);
export const ItemId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/, 'Not a valid item id.');

export const SourceRef = z
  .strictObject({
    source_id: z.uuid(),
    /** UTF-16 range of the stored text this came from, when it came from one. */
    start: z.number().int().min(0).nullable().default(null),
    end: z.number().int().min(1).nullable().default(null),
  })
  .refine(
    (s) => (s.start === null ? s.end === null : s.end !== null && s.start < s.end),
    'A range needs a start and a later end, or neither.',
  );

/** Whether the range selects whole characters inside `body`, counted as JavaScript counts them. */
export function rangeFits(s: z.infer<typeof SourceRef>, body: string | null): boolean {
  if (s.start === null || s.end === null) return true;
  if (body === null || s.end > body.length) return false;
  const splits = (at: number) =>
    /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(body.slice(at - 1, at + 1));
  return !(s.start > 0 && splits(s.start)) && !splits(s.end);
}

const base = {
  id: ItemId,
  /** `absent` is a known gap ("I do not have this"), which is not the same as `unknown`. */
  state: z.enum(['stated', 'absent', 'unknown', 'disputed']),
  confidence: z.enum(['documented', 'remembered', 'unverified']),
  sources: z.array(SourceRef).max(20).default([]),
  last_reviewed: DayDate.nullable().default(null),
  /** Never leaves this machine. */
  private_note: z.string().trim().max(4000).nullable().default(null),
};

export const Authorship = z.enum(['independent', 'agent_assisted', 'agent_written', 'unknown']);
export type Authorship = z.infer<typeof Authorship>;
export const Basis = z.enum([
  'paid_production',
  'training',
  'personal_project',
  'volunteer',
  'unknown',
]);

const factBase = {
  ...base,
  /** The only words about this fact that may ever appear in a draft. */
  approved_wording: z.string().trim().min(1).max(1000).nullable().default(null),
  disclosure: z.enum(['private', 'public']).default('private'),
};

export const FactItem = z.discriminatedUnion('kind', [
  z.strictObject({
    ...factBase,
    kind: z.literal('identity'),
    field: z.enum(['name', 'email', 'phone', 'location', 'link']),
    value: short,
  }),
  z.strictObject({
    ...factBase,
    kind: z.literal('employment'),
    organization: short,
    title: short,
    arrangement: z.enum(['salaried', 'contract', 'fellowship', 'internship', 'unknown']),
    /** Whether the work was software engineering. */
    engineering: z.boolean(),
    /** Formal employment, as on paper. */
    employed: Period,
    /** When the work was actually done. Null when nobody has said. */
    active: z.array(Period).max(20).nullable(),
    /** Furlough, paid leave and similar: employed, not working. */
    away: z
      .array(
        z.strictObject({ period: Period, reason: z.enum(['furlough', 'paid_leave', 'other']) }),
      )
      .max(20)
      .default([]),
  }),
  z.strictObject({
    ...factBase,
    kind: z.literal('experience'),
    /** One named skill. Which names mean the same is written down in `competency.ts`. */
    competency: short,
    basis: Basis,
    authorship: Authorship,
    periods: z.array(Period).max(30),
  }),
  z.strictObject({
    ...factBase,
    kind: z.literal('project'),
    name: short,
    description: long.nullable(),
    technologies: z.array(short).max(50),
    basis: Basis,
    authorship: Authorship,
    period: Period.nullable(),
  }),
  z.strictObject({
    ...factBase,
    kind: z.literal('education'),
    institution: short.nullable(),
    level: z.enum(['none', 'secondary', 'associate', 'bachelor', 'master', 'doctorate', 'other']),
    field: short.nullable(),
    /** Null when the record does not say. Never assumed from dates. */
    completed: z.boolean().nullable(),
    completed_on: PartialDate.nullable(),
  }),
  z.strictObject({
    ...factBase,
    kind: z.literal('credential'),
    name: short,
    type: z.enum(['license', 'certification', 'clearance', 'other']),
    expires_on: DayDate.nullable(),
  }),
]);
export type FactItem = z.infer<typeof FactItem>;

export const Stance = z.enum(['exclude', 'review', 'accept']);
export type Stance = z.infer<typeof Stance>;
export const Channel = z.enum(['direct', 'agency', 'board', 'referral', 'any']);
export type Channel = z.infer<typeof Channel>;
export const Money = z.strictObject({
  amount: z.string().regex(/^\d{1,12}(\.\d{1,4})?$/, 'Use digits, with a dot for decimals.'),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Use a three-letter currency code.'),
});
export type Money = z.infer<typeof Money>;
export const PayBasis = z.enum(['base', 'total', 'variable', 'equity', 'contract']);
export const PayPeriod = z.enum(['hour', 'day', 'week', 'month', 'year', 'project']);
export const WorkloadLimit = z.enum([
  'typical_hours',
  'peak_hours',
  'weekend_work',
  'on_call',
  'response_minutes',
  'meeting_hours',
  'overtime',
  'interruptions',
  'customer_load',
  'monitoring',
  'throughput',
  'repair_hours',
  'time_zone_overlap_hours',
]);
export type WorkloadLimit = z.infer<typeof WorkloadLimit>;

/** The ways of working a job can have, in no order. */
export const Workplace = z.enum(['remote', 'hybrid', 'onsite']);
export type Workplace = z.infer<typeof Workplace>;
export const City = z.strictObject({ city: short, state: UsState });
export type City = z.infer<typeof City>;
/** Fields of work a title can name. */
export const Focus = z.enum([
  'backend',
  'data',
  'machine_learning',
  'functional',
  'agent_workflow',
  'frontend',
  'mobile',
  'infrastructure',
  'security',
  'embedded',
  'management',
]);
export type Focus = z.infer<typeof Focus>;

export const PreferenceItem = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('location'),
    fully_remote: z.boolean(),
    home: UsState,
    /** Other states worth knowing about. They never decide anything. */
    portability: z.array(UsState).max(10),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('exclusions'),
    undisclosed_party: z.boolean(),
    unrelated_labor: z.boolean(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('presence'),
    what: z.enum([
      'office',
      'client_site',
      'offsite',
      'onboarding',
      'field_work',
      'nontechnical_duty',
      'relocation',
    ]),
    when_required: Stance,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('workload'),
    what: WorkloadLimit,
    /** The most that is acceptable, in the unit of `what`. Null: any amount triggers the stance. */
    limit: z.number().min(0).max(100_000).nullable(),
    beyond: Stance,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('stack'),
    technology: short,
    interest: z.enum(['preferred', 'tolerated', 'unwanted']),
    /** Reject when the job requires writing it by hand. */
    veto_hand_coding: z.boolean(),
    /** Reject when the job requires learning it, or enthusiasm for learning it. */
    veto_required_learning: z.boolean(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('compensation'),
    channel: Channel,
    arrangement: z.enum(['employee', 'contract', 'any']),
    /** Set for a one-off exception. It applies to this employer and no other. */
    employer: short.nullable(),
    minimum: Money.nullable(),
    basis: PayBasis,
    period: PayPeriod,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('role'),
    individual_contributor: Stance,
    intermediate_level: Stance,
    repetitive_work: Stance,
    ownership_heavy: Stance,
  }),
  /** Ways of working and offices that are acceptable, the best first. Anything else is not. */
  z.strictObject({
    ...base,
    kind: z.literal('workplace'),
    order: z.array(Workplace).min(1).max(3),
    /** Where an office may be. A city stands for itself, never for its state or its region. */
    cities: z.array(City).max(50),
    relocation_help: z.enum(['improves_rank', 'no_effect']),
  }),
  /** Who may be asked to write what by hand. It says nothing about what the owner can do. */
  z.strictObject({
    ...base,
    kind: z.literal('hand_coding'),
    willing: z.array(short).max(60),
    /** Not settled: a job that requires these by hand is asked about. */
    ask: z.array(short).max(60),
    others: Stance,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('ai_forbidden'),
    when_forbidden: Stance,
    /** Fine all the same where the work is done in one of these. */
    except: z.array(short).max(60),
  }),
  /**
   * Fewer years than asked for, or a skill that is not there. Licenses and degrees stay apart, and
   * so do years that are firmly demanded and clearly not there: those reject.
   */
  z.strictObject({
    ...base,
    kind: z.literal('gaps'),
    years: Stance,
    skills: Stance,
  }),
  /** Only ever compared with what a job demands. It never answers a question on a form. */
  z.strictObject({
    ...base,
    kind: z.literal('eligibility'),
    can_obtain_clearance: z.boolean().nullable(),
    veteran: z.boolean().nullable(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('focus'),
    what: Focus,
    interest: z.enum(['preferred', 'unwanted']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('priority'),
    what: z.enum([
      'daily_work',
      'compensation',
      'stability',
      'interview_burden',
      'workload',
      'delegation',
    ]),
    rank: z.number().int().min(1).max(20),
  }),
]);
export type PreferenceItem = z.infer<typeof PreferenceItem>;

export const AnswerItem = z.strictObject({
  ...base,
  kind: z.literal('answer'),
  topic: z.enum([
    'work_authorization',
    'sponsorship',
    'citizenship',
    'compensation',
    'start_date',
    'notice_period',
    'legal',
    'other',
  ]),
  question: short.nullable(),
  answer: long.nullable(),
});
export type AnswerItem = z.infer<typeof AnswerItem>;

export const RelationKind = z.enum([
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
]);
export type RelationKind = z.infer<typeof RelationKind>;

export const PrincipleItem = z.strictObject({
  ...base,
  kind: z.literal('principle'),
  label: short,
  /** The neutral tag evidence is filed under, so evidence never has to state the principle. */
  category: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/, 'Use lowercase letters, digits and _.'),
  /** What a proven relation means. A relation that is not listed goes to review. */
  rules: z.array(z.strictObject({ relation: RelationKind, stance: Stance })).max(20),
});
export type PrincipleItem = z.infer<typeof PrincipleItem>;

export const EmployerItem = z.strictObject({
  ...base,
  kind: z.literal('precedent'),
  organization: short,
  /** Null: the organization as a whole. Never extended to parents, siblings or successors. */
  division: short.nullable(),
  topic: short,
  decision: z.enum(['allow', 'exclude', 'hold']),
  rationale: long,
  effective_from: DayDate,
  expires_on: DayDate.nullable(),
});
export type EmployerItem = z.infer<typeof EmployerItem>;

export const CommercialItem = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('service'),
    name: short,
    description: long,
    /** Fact ids that show it was done. */
    evidence: z.array(ItemId).max(20),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('client_evidence'),
    topic: z.enum([
      'engineering_practice',
      'agent_tooling',
      'haskell',
      'dsl',
      'deterministic_verification',
      'other',
    ]),
    wording: long,
    /** The fact this is about. It must be paid work, never a hobby project. */
    fact_id: ItemId,
    client_approved: z.boolean(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('capacity'),
    hours_per_week: z.number().min(0).max(168),
    meeting_windows: z.string().trim().max(500).nullable(),
    commitments: z.string().trim().max(2000).nullable(),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('minimum_return'),
    minimum: Money,
    per: z.enum(['hour', 'project', 'month']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('cost'),
    name: short,
    cost: Money,
    per: z.enum(['month', 'year', 'project', 'attempt']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('tool'),
    name: short,
    permitted: z.boolean(),
    client_data: z.enum(['never', 'with_written_permission', 'allowed', 'unknown']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('component'),
    name: short,
    reuse: z.enum(['owned', 'licensed', 'restricted', 'unknown']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('restriction'),
    topic: z.enum(['confidentiality', 'ip_ownership', 'contract', 'exclusivity']),
    description: long,
  }),
]);
export type CommercialItem = z.infer<typeof CommercialItem>;

export const SECTION_ITEM = {
  facts: FactItem,
  preferences: PreferenceItem,
  answers: AnswerItem,
  principles: PrincipleItem,
  employers: EmployerItem,
  commercial: CommercialItem,
} as const;
export type SectionItems = { [S in SectionName]: z.infer<(typeof SECTION_ITEM)[S]>[] };
export type ProfileItem = SectionItems[SectionName][number];

export interface ProfileIssue {
  field: string;
  code: string;
  message: string;
}

export const parseItems = <S extends SectionName>(section: S, items: unknown): SectionItems[S] =>
  z.array(SECTION_ITEM[section]).max(500).parse(items) as SectionItems[S];

/**
 * Problems a single item's shape cannot show. `approvedOn`, the day of approval, adds what an
 * approved item must satisfy.
 */
export function checkItems(
  section: SectionName,
  items: readonly ProfileItem[],
  approvedOn: string | null = null,
): ProfileIssue[] {
  const issues: ProfileIssue[] = [];
  const strict = approvedOn !== null;
  const add = (i: number, field: string, code: string, message: string) =>
    issues.push({ field: `items.${i}.${field}`, code, message });
  const ids = new Set<string>();
  items.forEach((item, i) => {
    if (ids.has(item.id)) add(i, 'id', 'duplicate_id', 'Two items have the same id.');
    ids.add(item.id);
    if (strict && item.state === 'disputed') {
      add(i, 'state', 'disputed', 'Settle the disagreement before approving this.');
    }
    if (strict && item.state === 'stated' && !item.sources.length && section === 'facts') {
      add(i, 'sources', 'source_required', 'Say where this comes from before approving it.');
    }
    if (
      strict &&
      item.kind === 'employment' &&
      item.state === 'stated' &&
      item.active?.some((a) => cannotFitWithin(a, item.employed, approvedOn))
    ) {
      add(
        i,
        'active',
        'active_outside_employment',
        'Some active work falls outside the employment dates. Correct either before approving.',
      );
    }
    if ('disclosure' in item && item.disclosure === 'public' && item.state !== 'stated') {
      add(i, 'disclosure', 'not_a_claim', 'Only a stated fact can be public.');
    }
    if (item.kind === 'answer') {
      const asked = item.question ?? '';
      if (isSelfIdentificationLabel(asked) || isPronounsLabel(asked)) {
        add(i, 'question', 'self_identification', selfIdentificationMessage);
      }
      if (item.state === 'stated' && !item.answer) {
        add(i, 'answer', 'answer_required', 'Enter the answer, or mark it unknown.');
      }
    }
  });
  if (section === 'preferences') {
    for (const kind of [
      'location',
      'exclusions',
      'role',
      'workplace',
      'hand_coding',
      'ai_forbidden',
      'gaps',
      'eligibility',
    ] as const) {
      const all = items.flatMap((x, i) => (x.kind === kind ? [i] : []));
      if (all.length > 1) add(all[1]!, 'kind', 'only_one', 'Only one of these can exist.');
    }
    checkTogether(items as readonly PreferenceItem[], add);
    const scopes = new Set<string>();
    items.forEach((x, i) => {
      if (x.kind !== 'compensation' || x.state !== 'stated') return;
      const scope = JSON.stringify([x.employer && nameKey(x.employer), x.channel, x.arrangement]);
      if (scopes.has(scope)) {
        add(i, 'kind', 'same_scope', 'Another minimum already covers exactly this. Keep one.');
      }
      scopes.add(scope);
    });
  }
  return issues;
}

/** Two preferences that cannot both hold. Neither is picked for the owner. */
function checkTogether(
  items: readonly PreferenceItem[],
  add: (i: number, field: string, code: string, message: string) => void,
) {
  const said = items.filter((x) => x.state === 'stated');
  const vetoed = new Set(
    said.flatMap((x) => (x.kind === 'stack' && x.veto_hand_coding ? [nameKey(x.technology)] : [])),
  );
  items.forEach((x, i) => {
    if (x.state !== 'stated') return;
    if (x.kind === 'workplace') {
      if (new Set(x.order).size !== x.order.length)
        add(i, 'order', 'repeated', 'Name each way of working once.');
      if (said.some((y) => y.kind === 'location' && y.fully_remote))
        add(i, 'order', 'contradicts', 'Your location says only fully remote work. Keep one.');
      if (x.order.some((o) => o !== 'remote') && !x.cities.length)
        add(i, 'cities', 'cities_required', 'Name the cities where an office may be.');
    }
    if (x.kind === 'hand_coding') {
      const ask = new Set(x.ask.map(nameKey));
      if (x.willing.some((w) => vetoed.has(nameKey(w)) || ask.has(nameKey(w))))
        add(i, 'willing', 'contradicts', 'Something here is refused or left open elsewhere.');
    }
  });
}

const selfIdentificationMessage =
  'Demographic questions are always refused or left blank, so no answer is stored for them.';
