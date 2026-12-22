import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { checkContext, OpportunityType, OpportunityVariant } from '../ledger';

/**
 * The input boundary of the early screen: supplied observations of a vacancy, each tied to the
 * exact text it was read from. Nothing here fetches, stores or classifies text. The caller owns
 * acquisition and states the facts; this module checks that every fact points at real evidence.
 *
 * Offsets: `start` (inclusive) and `end` (exclusive) count UTF-16 code units of `text` exactly as
 * supplied, as in `text.slice(start, end)`. No trimming, newline or Unicode normalization. A span
 * never splits a surrogate pair. `sha256` is the lowercase hex SHA-256 of `text` encoded as UTF-8.
 */

export const SCREENING_SCHEMA = 'woma.screening/1';
export const SCREENING_RULESET = 'early-screen/1';

// Ids reach results and logs, so they are opaque tokens that cannot carry listing text.
const Id = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/);

export const UsState = z.enum(
  (
    'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ ' +
    'NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'
  ).split(' '),
);

/** Every switch is explicit: there is no default policy and no partial one. */
export const ScreeningPolicy = z.strictObject({
  ruleset: z.literal(SCREENING_RULESET),
  revision: Id,
  exclusions: z.strictObject({ undisclosed_party: z.boolean(), unrelated_labor: z.boolean() }),
  remote: z.discriminatedUnion('required', [
    z.strictObject({
      required: z.literal(true),
      home: UsState,
      /** Other states worth a portability warning. They never decide anything. */
      portability: z.array(UsState).max(10),
    }),
    z.strictObject({ required: z.literal(false) }),
  ]),
});
export type ScreeningPolicy = z.infer<typeof ScreeningPolicy>;

/**
 * What the vacancy is for, plus how the work is engaged. The two are separate because a staff
 * placement is employment-style work even when it is labeled a contract.
 */
export const ScreeningOpportunity = z.strictObject({
  type: z.union([OpportunityType, z.literal('unclear')]),
  variant: OpportunityVariant.nullable(),
  engagement: z.enum(['employee', 'staff_placement', 'scoped_work', 'unclear']),
});
export type ScreeningOpportunity = z.infer<typeof ScreeningOpportunity>;

export const SourceRole = z.enum([
  'self_hiring_employer',
  'recruiting_firm',
  'staffing_supplier',
  'job_board',
  'aggregator',
  'unknown',
]);
export type SourceRole = z.infer<typeof SourceRole>;

export const Span = z.strictObject({
  snapshot_id: Id,
  start: z.number().int().min(0),
  end: z.number().int().min(1),
});
export type Span = z.infer<typeof Span>;
const Evidence = z.array(Span).min(1).max(20);

export const PartyRole = z.enum(['employer', 'end_client', 'payroll_agency', 'publisher']);
export type PartyRole = z.infer<typeof PartyRole>;

export const PartyStatement = z.discriminatedUnion('disclosure', [
  /** The text names the party. The name must appear in the cited span. */
  z.strictObject({
    disclosure: z.literal('named'),
    role: PartyRole,
    name: z.string().trim().min(1).max(300),
    evidence: Evidence,
  }),
  /** The text says the party is withheld, including "disclosed after contact". */
  z.strictObject({
    disclosure: z.literal('withheld'),
    role: z.enum(['employer', 'end_client']),
    evidence: Evidence,
  }),
  /** A hint that is not a disclosure. Kept so it is visibly not one; it never identifies anyone. */
  z.strictObject({
    disclosure: z.literal('hint'),
    role: z.enum(['employer', 'end_client']),
    basis: z.enum(['logo', 'guess', 'pay_match', 'url_pattern', 'generic_description']),
  }),
]);
export type PartyStatement = z.infer<typeof PartyStatement>;

export const LABOR_KINDS = [
  'restaurant_service',
  'retail_service',
  'warehouse_work',
  'other_operational_labor',
] as const;
export const DutyKind = z.enum([
  'role_work',
  'technical_support',
  'customer_conversation',
  'volunteering',
  'field_observation',
  'site_visit',
  'office_attendance',
  ...LABOR_KINDS,
  'unclassified',
]);
export type DutyKind = z.infer<typeof DutyKind>;

/** One duty. Contradictory wording about the same duty is kept as several statements. */
export const Duty = z.strictObject({
  kind: DutyKind,
  statements: z
    .array(
      z.strictObject({
        obligation: z.enum(['required', 'optional', 'unclear']),
        attendance: z.enum(['in_person', 'remote', 'unclear', 'not_stated']),
        cadence: z.enum(['once', 'recurring', 'unclear', 'not_stated']),
        location: z.string().trim().min(1).max(200).nullable(),
        evidence: Evidence,
      }),
    )
    .min(1)
    .max(20),
});
export type Duty = z.infer<typeof Duty>;

export const WorkMode = z.enum(['remote', 'hybrid', 'onsite', 'unspecified']);
const States = z.array(UsState).min(1).max(51);
export const Residence = z.discriminatedUnion('rule', [
  z.strictObject({ rule: z.literal('anywhere_us') }),
  z.strictObject({ rule: z.literal('only'), states: States }),
  z.strictObject({ rule: z.literal('except'), states: States }),
  /** These states are named as eligible; the text does not say the list is exhaustive. */
  z.strictObject({ rule: z.literal('including'), states: States }),
  z.strictObject({ rule: z.literal('outside_us') }),
  /** Includes a bare country name, which says nothing about where staff may live. */
  z.strictObject({ rule: z.literal('unspecified') }),
]);
export type Residence = z.infer<typeof Residence>;

export const LocationFacts = z.strictObject({
  /** Badges from an alert or board. Preserved, never used as confirmation. */
  labels: z.array(z.strictObject({ mode: WorkMode, evidence: Evidence })).max(20),
  /** What the listing itself says. */
  employer: z
    .array(z.strictObject({ mode: WorkMode, residence: Residence, evidence: Evidence }))
    .max(20),
});

export const Seniority = z.enum([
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
  'unstated',
]);
const Title = z.strictObject({ seniority: Seniority, evidence: Evidence });

export const SectionName = z.enum([
  'title',
  'party',
  'pay',
  'location',
  'description',
  'destination',
  'other',
]);

/**
 * An instant, to the millisecond at most. Finer times are refused: they would compare as equal and
 * let later evidence pass for earlier.
 */
const ObservedAt = z.iso
  .datetime({ offset: true })
  .refine((t) => !/\.\d{4}/.test(t) && !Number.isNaN(Date.parse(t)));

const observed = {
  source_id: Id,
  /** Position in this source's history. Decides order; must agree with `observed_at`. */
  sequence: z.number().int().min(0),
  observed_at: ObservedAt,
  method: z.enum(['page', 'api', 'email', 'manual']),
};
const content = {
  snapshot_id: Id,
  text: z.string().min(1).max(500_000),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
};

export const Capture = z.strictObject({
  kind: z.literal('capture'),
  ...observed,
  ...content,
  /** `summary` is somebody's paraphrase. It can never clear or reject anything. */
  form: z.enum(['listing', 'summary']),
  completeness: z.enum(['complete', 'partial', 'conflicting']),
  sections: z
    .array(
      z.strictObject({
        name: SectionName,
        start: z.number().int().min(0),
        end: z.number().int().min(1),
      }),
    )
    .max(200),
  parties: z.array(PartyStatement).max(50),
  /** Whom the publisher says it hires for, when the text says so. */
  hiring_for: z
    .strictObject({ value: z.enum(['own_team', 'client', 'unclear']), evidence: Evidence })
    .nullable(),
  /** The listing's own link to the original posting, supplied as another source here. */
  linked_original: z.strictObject({ source_id: Id, evidence: Span }).nullable(),
  titles: z.strictObject({ advertised: Title.nullable(), role: Title.nullable() }),
  duties: z.array(Duty).max(100),
  location: LocationFacts,
  /** Omissions: the range that was read and found not to mention the topic. Never a quotation. */
  absences: z
    .array(
      z.strictObject({
        topic: z.enum(['employer', 'end_client', 'duties', 'location']),
        inspected: Span,
      }),
    )
    .max(20),
});
export type Capture = z.infer<typeof Capture>;

/** A retrieval that returned nothing usable. It says nothing about the vacancy. */
export const FailedRetrieval = z.strictObject({
  kind: z.literal('failure'),
  ...observed,
  attempt_id: Id,
  outcome: z.enum(['not_found', 'blocked', 'empty', 'error']),
});
/** The source itself says the vacancy is closed. */
export const Closure = z.strictObject({
  kind: z.literal('closure'),
  ...observed,
  ...content,
  statement: Span,
});

export const Observation = z.discriminatedUnion('kind', [Capture, FailedRetrieval, Closure]);
export type Observation = z.infer<typeof Observation>;

export const ScreeningSource = z.strictObject({
  source_id: Id,
  locator: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('url'), value: z.url({ protocol: /^https?$/ }).max(2000) }),
    z.strictObject({ kind: z.literal('key'), value: z.string().min(1).max(300) }),
  ]),
  role: SourceRole,
  observations: z.array(Observation).min(1).max(500),
});
export type ScreeningSource = z.infer<typeof ScreeningSource>;

export const ScreeningRequest = z.strictObject({
  schema: z.literal(SCREENING_SCHEMA),
  policy: ScreeningPolicy,
  opportunity: ScreeningOpportunity,
  sources: z.array(ScreeningSource).min(1).max(50),
});
export type ScreeningRequest = z.infer<typeof ScreeningRequest>;
export type ScreeningInput = z.input<typeof ScreeningRequest>;

/** Where and what is wrong. Carries no input values, so it is safe to log. */
export interface ScreeningIssue {
  path: string;
  code: string;
}

export const screeningDigest = (text: string): string =>
  createHash('sha256').update(text, 'utf8').digest('hex');

export const observationId = (o: Observation): string =>
  o.kind === 'failure' ? o.attempt_id : o.snapshot_id;

const LEGAL_SUFFIX = / (?:inc|incorporated|llc|ltd|limited|corp|corporation|co|plc|gmbh)$/;

/** Comparison key for a party name: case, accents, punctuation and a legal suffix do not matter. */
export function partyKey(name: string): string {
  const key = name
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
  return key.replace(LEGAL_SUFFIX, '');
}

const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;
const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const splitsPair = (text: string, at: number) =>
  at > 0 && at < text.length && isHigh(text.charCodeAt(at - 1)) && isLow(text.charCodeAt(at));

function rangeIssue(text: string, r: { start: number; end: number }): string | null {
  if (r.start >= r.end || r.end > text.length) return 'invalid_span';
  if (splitsPair(text, r.start) || splitsPair(text, r.end)) return 'invalid_span';
  return text.slice(r.start, r.end).trim() === '' ? 'blank_span' : null;
}

type Add = (path: string, code: string) => void;

function checkCapture(
  c: Capture,
  sources: ReadonlyMap<string, ScreeningSource>,
  at: string,
  add: Add,
) {
  const span = (s: Span, path: string) => {
    if (s.snapshot_id !== c.snapshot_id) add(path, 'unrelated_snapshot');
    else {
      const issue = rangeIssue(c.text, s);
      if (issue) add(path, issue);
      else return c.text.slice(s.start, s.end);
    }
    return null;
  };
  const spans = (list: readonly Span[], path: string) =>
    list.map((s, i) => span(s, `${path}.evidence.${i}`));

  c.sections.forEach((s, i) => {
    const issue = rangeIssue(c.text, s);
    if (issue) add(`${at}.sections.${i}`, issue);
  });
  c.parties.forEach((p, i) => {
    if (p.disclosure === 'hint') return;
    const quotes = spans(p.evidence, `${at}.parties.${i}`);
    if (p.disclosure !== 'named') return;
    const key = partyKey(p.name);
    const cited = quotes.every((q) => q === null || ` ${partyKey(q)} `.includes(` ${key} `));
    if (key === '' || !cited) add(`${at}.parties.${i}.name`, 'name_not_in_evidence');
  });
  if (c.hiring_for) spans(c.hiring_for.evidence, `${at}.hiring_for`);
  for (const which of ['advertised', 'role'] as const) {
    const t = c.titles[which];
    if (t) spans(t.evidence, `${at}.titles.${which}`);
  }
  c.duties.forEach((d, i) =>
    d.statements.forEach((s, j) => spans(s.evidence, `${at}.duties.${i}.statements.${j}`)),
  );
  c.location.labels.forEach((l, i) => spans(l.evidence, `${at}.location.labels.${i}`));
  c.location.employer.forEach((l, i) => spans(l.evidence, `${at}.location.employer.${i}`));
  c.absences.forEach((a, i) => {
    const path = `${at}.absences.${i}`;
    if (span(a.inspected, path) === null) return;
    // An omission holds only for what was read, so the inspected range must span every section.
    const { start, end } = a.inspected;
    if (c.sections.some((s) => s.start < start || s.end > end)) add(path, 'absence_not_inspected');
    const stated =
      a.topic === 'duties'
        ? c.duties.length > 0
        : a.topic === 'location'
          ? c.location.employer.length > 0
          : c.parties.some((p) => p.role === a.topic && p.disclosure !== 'hint');
    if (stated) add(path, 'absence_contradicted');
  });

  if (c.linked_original) {
    const path = `${at}.linked_original`;
    const target = sources.get(c.linked_original.source_id);
    const link = span(c.linked_original.evidence, path);
    if (!target || target.source_id === c.source_id) add(path, 'unknown_original');
    // The whole cited span must be the original's address: a similar or shorter link proves nothing.
    else if (link !== null && link !== target.locator.value) add(path, 'link_mismatch');
  }

  if (c.completeness !== 'complete') return;
  if (c.form === 'summary') add(`${at}.completeness`, 'summary_not_complete');
  for (const name of ['title', 'description'] as const) {
    if (!c.sections.some((s) => s.name === name)) add(`${at}.sections`, `missing_${name}`);
  }
  // A complete listing accounts for every topic: a stated fact, or the range read without one.
  const absent = (topic: string) => c.absences.some((a) => a.topic === topic);
  const party = c.parties.some(
    (p) => (p.role === 'employer' || p.role === 'end_client') && p.disclosure !== 'hint',
  );
  if (!party && !absent('employer')) add(`${at}.parties`, 'unaccounted_topic');
  if (!c.duties.length && !absent('duties')) add(`${at}.duties`, 'unaccounted_topic');
  if (!c.location.employer.length && !absent('location'))
    add(`${at}.location`, 'unaccounted_topic');
}

/**
 * Validates a request and returns it with each source's history deduplicated and in order.
 * Repeated delivery of one observation is harmless; reusing its id for anything else is refused.
 */
export function validateScreening(
  input: unknown,
): { ok: true; request: ScreeningRequest } | { ok: false; issues: ScreeningIssue[] } {
  const parsed = ScreeningRequest.safeParse(input);
  if (!parsed.success) {
    return {
      ok: false,
      issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), code: i.code })),
    };
  }
  const request = parsed.data;
  const issues: ScreeningIssue[] = [];
  const add: Add = (path, code) => issues.push({ path, code });

  const { type, variant } = request.opportunity;
  if (type === 'unclear') {
    if (variant !== null) add('opportunity.variant', 'variant_not_allowed');
  } else {
    for (const i of checkContext(type, variant)) add(`opportunity.${i.field}`, i.code);
  }

  const byId = new Map<string, ScreeningSource>();
  request.sources.forEach((s, i) => {
    if (byId.has(s.source_id)) add(`sources.${i}.source_id`, 'duplicate_source');
    byId.set(s.source_id, s);
  });

  const seen = new Map<string, Observation>();
  const sources = request.sources.map((source, i) => {
    const history: Observation[] = [];
    source.observations.forEach((o, j) => {
      const at = `sources.${i}.observations.${j}`;
      // Checked before repeats are dropped: a copy filed under another source is not a repeat.
      if (o.source_id !== source.source_id) add(`${at}.source_id`, 'source_mismatch');
      const id = observationId(o);
      const earlier = seen.get(id);
      if (earlier) {
        if (!isDeepStrictEqual(earlier, o)) add(at, 'snapshot_reuse');
        return;
      }
      seen.set(id, o);
      if (o.kind !== 'failure') {
        // A lone surrogate has no UTF-8 form, so its digest would not identify the text.
        if (/\p{Surrogate}/u.test(o.text)) add(`${at}.text`, 'invalid_text');
        if (screeningDigest(o.text) !== o.sha256) add(`${at}.sha256`, 'digest_mismatch');
      }
      if (o.kind === 'capture') checkCapture(o, byId, at, add);
      if (o.kind === 'closure') {
        const issue =
          o.statement.snapshot_id !== o.snapshot_id
            ? 'unrelated_snapshot'
            : rangeIssue(o.text, o.statement);
        if (issue) add(`${at}.statement`, issue);
      }
      history.push(o);
    });
    history.sort((a, b) => a.sequence - b.sequence);
    for (let k = 1; k < history.length; k++) {
      const [a, b] = [history[k - 1]!, history[k]!];
      if (a.sequence === b.sequence || Date.parse(a.observed_at) > Date.parse(b.observed_at)) {
        add(`sources.${i}.observations`, 'order_conflict');
        break;
      }
    }
    return { ...source, observations: history };
  });
  return issues.length ? { ok: false, issues } : { ok: true, request: { ...request, sources } };
}
