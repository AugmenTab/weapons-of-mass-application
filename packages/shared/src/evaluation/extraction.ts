import { z } from 'zod';
import { OpportunityType, OpportunityVariant, UsState } from '../ledger';
import { DayDate, PartialDate } from '../owner-profile/dates';
import {
  Channel,
  City,
  Money,
  PayBasis,
  PayPeriod,
  WorkloadLimit,
} from '../owner-profile/contract';
import {
  DutyKind,
  PartyRole,
  Residence,
  Seniority,
  SourceRole,
  WorkMode,
} from '../screening/vocabulary';

/**
 * What somebody read in one piece of supplied text: a flat list of facts, each citing the exact
 * words, plus how requirements combine. A person, plain rules or a model can fill it in. It says
 * what the text says, never what follows from it.
 *
 * Offsets count UTF-16 code units of the stored text, as in 02R: `text.slice(start, end)`.
 */

export const EXTRACTION_SCHEMA = 'woma.extraction/1';

export const Range = z.strictObject({
  start: z.number().int().min(0),
  end: z.number().int().min(1),
});
export type Range = z.infer<typeof Range>;

const Id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);
const short = z.string().trim().min(1).max(200);
const base = { id: Id, evidence: z.array(Range).min(1).max(10) };

export const Strength = z.enum(['required', 'preferred', 'unclear']);
export type Strength = z.infer<typeof Strength>;
const Obligation = z.enum(['required', 'optional', 'unclear']);
const Cadence = z.enum(['once', 'recurring', 'unclear', 'not_stated']);

/**
 * How AI figures in the work. Each is its own fact: building an AI product says nothing about
 * whether an agent may do the job, and neither does being offered a coding assistant.
 */
export const WorkflowFact = z.enum([
  'ai_product',
  'assistance_offered',
  'assistance_required',
  'agent_implementation',
  'delegation_permitted',
  'independent_repair',
  /** The work itself may not use AI tools. Rules for the application or interview are not this. */
  'ai_forbidden',
]);
export type WorkflowFact = z.infer<typeof WorkflowFact>;

export const StackDemand = z.enum([
  /** Named as in use; who writes it is not said. */
  'in_use',
  'hand_coding',
  'learning',
  'independent_repair',
]);
export type StackDemand = z.infer<typeof StackDemand>;

export const TermName = z.enum([
  // Second jobs
  'overlap_hours',
  'required_availability',
  'exclusivity',
  // Consulting
  'problem',
  'decision_maker',
  'budget',
  'deliverable',
  // Recurring services
  'escalation_window',
  'incident_liability',
  'support_capacity',
  // Units of work
  'billable_unit',
  'volume_commitment',
  'unit_price',
  'input_structure',
  'output_schema',
  'acceptance_test',
  'revision_cap',
  'payment_terms',
  'fees',
  'permitted_tools',
  'automation',
  'confidentiality',
  'reuse_rights',
  // Ideas
  'demand_signal',
  'experiment',
]);
export type TermName = z.infer<typeof TermName>;

/**
 * Where a pay figure applies. `general` is a claim like any other: the reader says the text limits
 * the figure to no place. When that is not certain, the answer is `unknown`.
 */
const PayStates = z.array(UsState).min(1).max(51);
export const PayScope = z.discriminatedUnion('applies', [
  z.strictObject({ applies: z.literal('general') }),
  z.strictObject({ applies: z.literal('included'), states: PayStates }),
  z.strictObject({ applies: z.literal('excluded'), states: PayStates }),
  z.strictObject({ applies: z.literal('unknown') }),
]);
export type PayScope = z.infer<typeof PayScope>;

export const RequirementTest = z.discriminatedUnion('test', [
  /** Months in one named competency, or in software engineering overall when it is null. */
  z.strictObject({
    test: z.literal('experience'),
    competency: short.nullable(),
    months: z.number().int().min(1).max(600),
    /** "Typically five years" describes; "at least five years" demands. */
    wording: z.enum(['at_least', 'typical']),
  }),
  z.strictObject({
    test: z.literal('skill'),
    competency: short,
    level: z.enum(['familiar', 'proficient', 'independent']),
  }),
  /** Wanting to learn something. It asks for no knowledge of it. */
  z.strictObject({ test: z.literal('interest'), competency: short }),
  z.strictObject({
    test: z.literal('education'),
    level: z.enum(['secondary', 'associate', 'bachelor', 'master', 'doctorate']),
    field: short.nullable(),
  }),
  z.strictObject({
    test: z.literal('credential'),
    name: short,
    type: z.enum(['license', 'certification', 'clearance', 'other']),
  }),
  /** Graduation inside a window, whatever else is accepted instead of a degree. */
  z.strictObject({
    test: z.literal('cohort'),
    from: PartialDate.nullable(),
    to: PartialDate.nullable(),
  }),
  z.strictObject({
    test: z.literal('authorization'),
    /** Must be allowed to work, or must not need sponsorship. */
    what: z.enum(['work_authorization', 'no_sponsorship', 'citizenship']),
  }),
  /** A standing that is no credential: being able to get a clearance, or having served. */
  z.strictObject({ test: z.literal('status'), what: z.enum(['clearance_obtainable', 'veteran']) }),
  z.strictObject({ test: z.literal('other'), summary: short }),
]);
export type RequirementTest = z.infer<typeof RequirementTest>;

export const Annotation = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('title'),
    /** The headline of the listing or alert, or what the listing says the role is. */
    where: z.enum(['advertised', 'role']),
    seniority: Seniority,
  }),
  z.strictObject({ ...base, kind: z.literal('party'), role: PartyRole, name: short }),
  z.strictObject({
    ...base,
    kind: z.literal('party_withheld'),
    role: z.enum(['employer', 'end_client']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('hiring_for'),
    value: z.enum(['own_team', 'client', 'unclear']),
  }),
  /** The listing's own link to the original posting. Cites exactly the address. */
  z.strictObject({ ...base, kind: z.literal('original_link') }),
  z.strictObject({
    ...base,
    kind: z.literal('duty'),
    duty: DutyKind,
    obligation: Obligation,
    attendance: z.enum(['in_person', 'remote', 'unclear', 'not_stated']),
    cadence: Cadence,
    location: short.nullable(),
  }),
  /** Being somewhere that is not one of the duties above. */
  z.strictObject({
    ...base,
    kind: z.literal('presence'),
    what: z.enum(['offsite', 'onboarding', 'relocation']),
    obligation: Obligation,
    cadence: Cadence,
  }),
  z.strictObject({ ...base, kind: z.literal('location_badge'), mode: WorkMode }),
  z.strictObject({
    ...base,
    kind: z.literal('location'),
    mode: WorkMode,
    residence: Residence,
    /** Where the office is. A state is null when the text does not make it certain. */
    offices: z
      .array(City.extend({ state: UsState.nullable() }))
      .min(1)
      .max(50)
      .optional(),
    /** The text offers this as one of several ways to choose from. */
    option: z.literal(true).optional(),
    /** Only a field of the board says it. That can speak against a job, and never clears one. */
    board: z.literal(true).optional(),
  }),
  z.strictObject({ ...base, kind: z.literal('relocation_help') }),
  z.strictObject({
    ...base,
    kind: z.literal('requirement'),
    strength: Strength,
    needs: RequirementTest,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('technology'),
    name: short,
    demand: StackDemand,
    strength: Strength,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('workflow'),
    fact: WorkflowFact,
    value: z.enum(['yes', 'no', 'unclear']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('workload'),
    what: WorkloadLimit,
    /** In the unit of `what`. Null when the text gives no number, which is unknown, not zero. */
    value: z.number().min(0).max(100_000).nullable(),
    obligation: Obligation,
  }),
  z.strictObject({
    ...base,
    kind: z.literal('work_style'),
    what: z.enum(['bounded_tasks', 'heavy_ownership', 'forced_output', 'repetitive_work']),
  }),
  z.strictObject({
    ...base,
    kind: z.literal('pay'),
    min: Money.shape.amount.nullable(),
    max: Money.shape.amount.nullable(),
    currency: Money.shape.currency,
    basis: PayBasis,
    period: PayPeriod,
    /** Whether the top figure is an explicit limit or a target. */
    top: z.enum(['maximum', 'target']),
    /**
     * The older way to give the place: null when the text names none, or state codes. Any other
     * wording is kept and never interpreted. Null whenever `scope` is given.
     */
    location: short.nullable(),
    /** Absent in readings saved before `evaluation/2`. */
    scope: PayScope.optional(),
  }),
  z.strictObject({ ...base, kind: z.literal('deadline'), on: DayDate }),
  z.strictObject({
    ...base,
    kind: z.literal('term'),
    term: TermName,
    /** `forbidden` only when the text rules it out, such as automated processing. */
    says: z.enum(['stated', 'forbidden', 'unclear']),
  }),
]);
export type Annotation = z.infer<typeof Annotation>;
export type AnnotationKind = Annotation['kind'];

export const RequirementGroup = z.strictObject({
  id: Id,
  op: z.enum(['all', 'any']),
  strength: Strength,
  /** Requirement or group ids. Anything in no group must hold by itself. */
  members: z.array(Id).min(1).max(50),
});
export type RequirementGroup = z.infer<typeof RequirementGroup>;

export const Extraction = z.strictObject({
  schema: z.literal(EXTRACTION_SCHEMA),
  method: z.enum(['manual', 'parser', 'model']),
  /** Which prompt or parser produced it, so errors can be counted per version. */
  producer: z.string().max(60).nullable(),
  /** Set by the owner after checking it against the text. */
  reviewed: z.boolean(),
  form: z.enum(['listing', 'summary']),
  completeness: z.enum(['complete', 'partial', 'conflicting']),
  annotations: z.array(Annotation).max(400),
  groups: z.array(RequirementGroup).max(50),
  /** Passages the reader looked at and found irrelevant. */
  ignored: z.array(Range).max(400),
  /**
   * Passages of which something was lost: a claim that did not pass, or a part of the reply that
   * could not be used. They stay unread, whatever else cites the same words.
   */
  unread: z.array(Range).max(400).optional(),
});
export type Extraction = z.infer<typeof Extraction>;

export const LeadContext = z.strictObject({
  type: z.union([OpportunityType, z.literal('unclear')]),
  variant: OpportunityVariant.nullable(),
  engagement: z.enum(['employee', 'staff_placement', 'scoped_work', 'unclear']),
  channel: Channel.exclude(['any']),
});
export type LeadContext = z.infer<typeof LeadContext>;
export { SourceRole };

export interface ExtractionIssue {
  path: string;
  code: string;
}

const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;
const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
export function rangeProblem(text: string, r: Range): string | null {
  const splits = (at: number) =>
    at > 0 && at < text.length && isHigh(text.charCodeAt(at - 1)) && isLow(text.charCodeAt(at));
  if (r.start >= r.end || r.end > text.length || splits(r.start) || splits(r.end)) {
    return 'invalid_span';
  }
  return text.slice(r.start, r.end).trim() === '' ? 'blank_span' : null;
}

/** Everything wrong with an extraction for this text. Positions and codes only, no content. */
export function checkExtraction(text: string, x: Extraction): ExtractionIssue[] {
  const issues: ExtractionIssue[] = [];
  const add = (path: string, code: string) => issues.push({ path, code });
  const kinds = new Map<string, 'requirement' | 'group' | 'fact'>();
  const claim = (id: string, kind: 'requirement' | 'group' | 'fact', path: string) => {
    if (kinds.has(id)) add(path, 'duplicate_id');
    kinds.set(id, kind);
  };
  x.annotations.forEach((a, i) => {
    claim(a.id, a.kind === 'requirement' ? 'requirement' : 'fact', `annotations.${i}.id`);
    a.evidence.forEach((r, j) => {
      const p = rangeProblem(text, r);
      if (p) add(`annotations.${i}.evidence.${j}`, p);
    });
    if (a.kind === 'pay' && a.min === null && a.max === null) add(`annotations.${i}`, 'no_amount');
    if (a.kind === 'pay' && a.min !== null && a.max !== null && Number(a.min) > Number(a.max)) {
      add(`annotations.${i}`, 'reversed_range');
    }
    if (a.kind === 'pay' && a.scope && a.location !== null) {
      add(`annotations.${i}.location`, 'two_places');
    }
  });
  x.ignored.forEach((r, i) => {
    const p = rangeProblem(text, r);
    if (p) add(`ignored.${i}`, p);
  });
  x.unread?.forEach((r, i) => {
    const p = rangeProblem(text, r);
    if (p) add(`unread.${i}`, p);
  });
  x.groups.forEach((g, i) => claim(g.id, 'group', `groups.${i}.id`));

  const parent = new Map<string, string>();
  x.groups.forEach((g, i) =>
    g.members.forEach((m, j) => {
      const path = `groups.${i}.members.${j}`;
      const kind = kinds.get(m);
      if (kind !== 'requirement' && kind !== 'group') add(path, 'unknown_member');
      if (parent.has(m)) add(path, 'member_of_two_groups');
      parent.set(m, g.id);
    }),
  );
  x.groups.forEach((g, i) => {
    const seen = new Set<string>();
    for (let at: string | undefined = g.id; at !== undefined; at = parent.get(at)) {
      if (seen.has(at)) {
        add(`groups.${i}`, 'circular_group');
        break;
      }
      seen.add(at);
    }
  });
  if (x.form === 'summary' && x.completeness === 'complete') {
    add('completeness', 'summary_not_complete');
  }
  return issues;
}

/** A reading that says nothing: text nobody has read, or facts nobody has checked. */
export const EMPTY_READING: Extraction = {
  schema: EXTRACTION_SCHEMA,
  method: 'manual',
  producer: null,
  reviewed: false,
  form: 'listing',
  completeness: 'partial',
  annotations: [],
  groups: [],
  ignored: [],
};

/** Where a pay fact applies. Words nobody turned into states stay unknown. */
export function payScope(a: Extract<Annotation, { kind: 'pay' }>): PayScope {
  if (a.scope) return a.scope;
  if (a.location === null) return { applies: 'general' };
  const states = a.location.split(',').map((s) => s.trim());
  return states.every((s) => UsState.safeParse(s).success)
    ? { applies: 'included', states: states as z.infer<typeof PayStates> }
    : { applies: 'unknown' };
}

/**
 * Passages that no fact cites and the reader has not set aside. A fact accounts for the words it
 * cites and for nothing else on the line.
 */
export function uncoveredPassages(
  text: string,
  x: Pick<Extraction, 'annotations' | 'ignored' | 'unread'>,
): Range[] {
  const covered = (x.unread ?? [])
    .reduce(
      (left, u) =>
        left.flatMap((r) =>
          r.end <= u.start || u.end <= r.start
            ? [r]
            : [
                { start: r.start, end: u.start },
                { start: u.end, end: r.end },
              ].filter((q) => q.start < q.end),
        ),
      [...x.annotations.flatMap((a) => a.evidence), ...x.ignored],
    )
    .sort((a, b) => a.start - b.start);
  const out: Range[] = [];
  const gap = (from: number, to: number) => {
    for (const m of text.slice(from, to).matchAll(/[^\r\n]+/g)) {
      const words = m[0].trim();
      if (!/[\p{L}\p{N}]/u.test(words)) continue;
      const start = from + m.index + m[0].indexOf(words);
      out.push({ start, end: start + words.length });
    }
  };
  let at = 0;
  for (const r of covered) {
    if (r.start > at) gap(at, r.start);
    at = Math.max(at, r.end);
  }
  gap(at, text.length);
  return out;
}

/** Lines that nothing cites at all, as `evaluation/1` counted them. */
export function unmappedLines(
  text: string,
  x: Pick<Extraction, 'annotations' | 'ignored'>,
): Range[] {
  const covered = [...x.annotations.flatMap((a) => a.evidence), ...x.ignored];
  const out: Range[] = [];
  let start = 0;
  for (const line of text.split('\n')) {
    const end = start + line.length;
    const [s, e] = [start, end];
    if (/[\p{L}\p{N}]/u.test(line) && !covered.some((r) => r.start < e && r.end > s)) {
      out.push({ start: s, end: e });
    }
    start = end + 1;
  }
  return out;
}

/** Signs that the end of the text is missing. A complete listing may not have any. */
export function looksCut(text: string): boolean {
  const end = text.trimEnd();
  return /(?:…|\.\.\.|\b(?:read|show|see|view) more|continue reading)\W*$/i.test(end);
}
