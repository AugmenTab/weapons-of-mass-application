import { z } from 'zod';
import { DayDate, PartialDate } from '../owner-profile/dates';
import { RelationKind } from '../owner-profile/contract';

/**
 * What the owner established about an organization, an opening and the way to apply. Every record
 * is a statement with a scope, quoted support and an expiry. A later record corrects an earlier
 * one from the same source; it never replaces the row.
 */

const Id = z.uuid();
const short = z.string().trim().min(1).max(200);

export const Quote = z.strictObject({
  observation_id: Id,
  /** Exact words, found once in that text. */
  quote: z.string().min(3).max(2000),
});
/**
 * The rules that may record a check, in the version that counts. What an earlier version recorded
 * stays on record and is not used: it was found by looser rules.
 */
export const CHECK_RULES = [
  'board-link/6',
  'job-link/1',
  'reference-page/6',
  'listed-today/1',
  'employer-board-says/1',
  'form-fields/6',
] as const;
export type CheckRule = (typeof CHECK_RULES)[number];
export const ruleCounts = (rule: string | undefined): boolean =>
  rule === undefined || (CHECK_RULES as readonly string[]).includes(rule);

const common = {
  evidence: z.array(Quote).min(1).max(10),
  confidence: z.enum(['low', 'medium', 'high']),
  effective_from: DayDate.nullable(),
  /** First day it no longer holds. */
  effective_until: DayDate.nullable(),
  /** Look again from this day. Some topics expire sooner whatever is entered. */
  expires_on: DayDate,
  note: z.string().trim().max(1000).nullable(),
  /** The fixed rule that recorded it, such as `board-link/6`. Absent: the owner did. */
  rule: z
    .string()
    .regex(/^[a-z][a-z-]{1,40}\/\d{1,3}$/)
    .optional(),
};

export const TermTopic = z.enum([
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
]);

export const BurdenItem = z.strictObject({
  what: z.enum(['essay', 'test', 'account', 'attachment', 'interview', 'other']),
  obligation: z.enum(['required', 'optional', 'unclear']),
  /** Estimated effort, or null when nobody says. */
  minutes: z.number().int().min(1).max(100_000).nullable(),
  paid: z.enum(['yes', 'no', 'not_stated']),
});

export const Check = z.discriminatedUnion('topic', [
  /** The organization exists and is who the listing says. */
  z.strictObject({
    ...common,
    topic: z.literal('identity'),
    organization_id: Id,
    says: z.enum(['confirmed', 'doubtful']),
  }),
  /** The organization uses this board. Only its own site can say so. */
  z.strictObject({
    ...common,
    topic: z.literal('board'),
    organization_id: Id,
    tenant: short,
    says: z.enum(['endorsed', 'denied']),
  }),
  /**
   * The organization's own site lists this one posting. It counts for that posting on that board and
   * for nothing else there. Only the organization's own site can say so.
   */
  z.strictObject({
    ...common,
    topic: z.literal('job'),
    opening_id: Id,
    /** Provider, region, board and number, as in `greenhouse:acme/42`. */
    posting: z
      .string()
      .regex(/^(?:greenhouse|lever|ashby)(?:-eu)?:[^/\s][^/]*\/[\w-]+$/)
      .max(200),
    says: z.enum(['listed', 'denied']),
  }),
  z.strictObject({
    ...common,
    topic: z.literal('vacancy'),
    opening_id: Id,
    says: z.enum(['open', 'closed', 'unclear']),
  }),
  /** The employer lets this publisher collect applications. */
  z.strictObject({
    ...common,
    topic: z.literal('authority'),
    source_id: Id,
    says: z.enum(['authorized', 'refused', 'unclear']),
  }),
  z.strictObject({
    ...common,
    topic: z.literal('route'),
    opening_id: Id,
    /** Where an application would go. Kept, never opened. */
    url: z.string().max(2000),
    says: z.enum(['available', 'temporarily_down', 'disabled']),
  }),
  z.strictObject({
    ...common,
    topic: z.literal('remote'),
    opening_id: Id,
    says: z.enum(['confirmed', 'refuted', 'unclear']),
  }),
  z.strictObject({
    ...common,
    topic: z.literal('conduct'),
    organization_id: Id,
    /** Null: the organization as a whole. */
    division: short.nullable(),
    /** The neutral tag a private principle is filed under. */
    category: z.string().regex(/^[a-z][a-z0-9_]{0,59}$/),
    /** `none_found`: looked, and found nothing. */
    relation: z.union([RelationKind, z.literal('none_found'), z.literal('unclear')]),
    period: z.enum(['current', 'historical', 'discontinued', 'unresolved']),
    /** Whether the role below would contribute to it. */
    role_contributes: z.enum(['yes', 'no', 'unknown']),
    /** The one opening that was judged for. It says nothing about any other role there. */
    role_opening_id: Id.nullable().default(null),
  }),
  z.strictObject({
    ...common,
    topic: z.literal('burden'),
    opening_id: Id,
    items: z.array(BurdenItem).max(30),
    later_stages: z.enum(['known', 'unknown']),
  }),
  /** Who pays, checked apart from any broker. */
  z.strictObject({
    ...common,
    topic: z.literal('payer'),
    organization_id: Id,
    says: z.enum(['verified', 'unverifiable']),
  }),
  z.strictObject({
    ...common,
    topic: z.literal('term'),
    opening_id: Id,
    term: TermTopic,
    says: z.enum(['acceptable', 'restrictive', 'forbidden', 'unclear', 'not_applicable']),
  }),
]);
export type Check = z.infer<typeof Check>;
export type Topic = Check['topic'];

/** Days a record may be relied on after its evidence was seen, whatever expiry was entered. */
export const MAX_AGE: Record<Topic, number> = {
  route: 3,
  vacancy: 7,
  remote: 14,
  job: 14,
  burden: 14,
  authority: 30,
  payer: 30,
  term: 30,
  board: 180,
  identity: 180,
  conduct: 180,
};

export const OrganizationInput = z.strictObject({
  name: short,
  /** Its own web domain, such as example.com. Never a shared job board. */
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/)
    .refine(
      (d) => !/(^|\.)(greenhouse\.io|lever\.co|ashbyhq\.com)$/.test(d),
      'That is a shared job board.',
    )
    .nullable(),
});
export type OrganizationInput = z.infer<typeof OrganizationInput>;

/** How two organizations relate, and when. Decisions never travel along these by themselves. */
export const RelationInput = z.strictObject({
  from_id: Id,
  to_id: Id,
  kind: z.enum(['parent_of', 'renamed_to', 'spun_off', 'acquired', 'successor_of']),
  starts: z.union([PartialDate, z.literal('unknown')]),
  /** Null: still so. */
  ends: z.union([PartialDate, z.literal('unknown')]).nullable(),
  evidence: z.array(Quote).min(1).max(10),
});
export type RelationInput = z.infer<typeof RelationInput>;

export const OpeningInput = z.strictObject({
  organization_id: Id,
  title: short,
  /** The employer's own number for it. */
  requisition: short.nullable(),
  division: short.nullable(),
});
export type OpeningInput = z.infer<typeof OpeningInput>;

/** The owner's answer to one question. It holds for that exact policy, scope and evidence. */
export const AnswerInput = z.strictObject({
  question_key: z.string().regex(/^[0-9a-f]{64}$/),
  answer: z.enum(['accept', 'exclude']),
  rationale: z.string().trim().min(1).max(2000),
  expires_on: DayDate.nullable(),
});
export type AnswerInput = z.infer<typeof AnswerInput>;
