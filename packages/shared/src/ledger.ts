import { z } from 'zod';

/**
 * Manual activity ledger: the shared contract for opportunity types, activity kinds, results,
 * subjects and terms. Validated at the UI, CSV, API and persistence boundaries.
 *
 * Activity kind says what happened, execution mode who carried it out, and opportunity type what
 * it was for. A proposal is never an application, an accepted quote never a payment and a payment
 * never evidence of a job search.
 */

export const LedgerDomain = z.enum(['employment', 'commercial']);
export type LedgerDomain = z.infer<typeof LedgerDomain>;

export const OpportunityType = z.enum([
  'employment',
  'deliverable',
  'consulting',
  'managed_service',
  'business_idea',
]);
export type OpportunityType = z.infer<typeof OpportunityType>;

export const OpportunityVariant = z.enum(['primary', 'supplemental', 'piecework', 'batch']);
export type OpportunityVariant = z.infer<typeof OpportunityVariant>;

/** Variants each type requires; an empty list means the variant must be absent. */
export const TYPE_VARIANTS: Record<OpportunityType, readonly OpportunityVariant[]> = {
  employment: ['primary', 'supplemental'],
  deliverable: ['piecework', 'batch'],
  consulting: [],
  managed_service: [],
  business_idea: [],
};

export const domainOf = (type: OpportunityType): LedgerDomain =>
  type === 'employment' ? 'employment' : 'commercial';

export const EMPLOYMENT_KINDS = [
  'application',
  'attempt',
  'confirmation',
  'interview_invitation',
  'interview',
  'outcome',
  'employer_contact',
  'job_fair',
  'other',
] as const;
export const COMMERCIAL_KINDS = [
  'prospect',
  'proposal',
  'engagement',
  'delivery',
  'acceptance',
  'payment',
  'investigation',
  'experiment',
  'decision',
] as const;
export const ActivityKind = z.enum([...EMPLOYMENT_KINDS, ...COMMERCIAL_KINDS]);
export type ActivityKind = z.infer<typeof ActivityKind>;

export const kindDomain = (kind: ActivityKind): LedgerDomain =>
  (EMPLOYMENT_KINDS as readonly string[]).includes(kind) ? 'employment' : 'commercial';

/** Which activity kinds each opportunity type admits (the shared contract's table). */
export const TYPE_KINDS: Record<OpportunityType, readonly ActivityKind[]> = {
  employment: EMPLOYMENT_KINDS,
  deliverable: ['prospect', 'proposal', 'engagement', 'delivery', 'acceptance', 'payment'],
  consulting: ['prospect', 'proposal', 'engagement', 'delivery', 'payment'],
  managed_service: ['prospect', 'proposal', 'engagement', 'delivery', 'payment'],
  business_idea: ['investigation', 'experiment', 'decision'],
};

/** Employment actions that need no opening: they still carry an explicit employment context. */
export const UNLINKED_EMPLOYMENT_KINDS: readonly ActivityKind[] = [
  'employer_contact',
  'job_fair',
  'other',
];

/** Closed result vocabularies per kind. */
export const KIND_RESULTS: Record<ActivityKind, readonly string[]> = {
  application: ['submitted'],
  attempt: ['failed', 'unconfirmed'],
  confirmation: ['received'],
  interview_invitation: ['received'],
  interview: ['completed', 'scheduled', 'cancelled', 'no_show'],
  outcome: ['rejected', 'offer', 'withdrawn', 'hired', 'not_hiring', 'other'],
  employer_contact: ['completed', 'no_response'],
  job_fair: ['attended'],
  other: ['completed'],
  prospect: ['identified'],
  proposal: ['draft', 'submitted', 'declined', 'withdrawn'],
  engagement: ['agreed', 'ended'],
  delivery: ['delivered'],
  acceptance: ['accepted', 'rejected'],
  payment: ['received'],
  investigation: ['completed'],
  experiment: ['completed', 'abandoned'],
  decision: ['proceed', 'pause', 'stop'],
};

/** What a kind's activity is about. Employment actions concern a candidacy. */
export const SubjectKind = z.enum([
  'candidacy',
  'prospect',
  'proposal',
  'engagement',
  'delivery',
  'acceptance',
  'payment',
  'investigation',
  'experiment',
  'decision',
]);
export type SubjectKind = z.infer<typeof SubjectKind>;

export const KIND_SUBJECT: Record<ActivityKind, SubjectKind | null> = {
  application: 'candidacy',
  attempt: 'candidacy',
  confirmation: 'candidacy',
  interview_invitation: 'candidacy',
  interview: 'candidacy',
  outcome: 'candidacy',
  employer_contact: null,
  job_fair: null,
  other: null,
  prospect: 'prospect',
  proposal: 'proposal',
  engagement: 'engagement',
  delivery: 'delivery',
  acceptance: 'acceptance',
  payment: 'payment',
  investigation: 'investigation',
  experiment: 'experiment',
  decision: 'decision',
};

/** Allowed parent subject kinds, and whether a parent is required. Parents share the opportunity. */
export const SUBJECT_PARENT: Partial<
  Record<SubjectKind, { kinds: readonly SubjectKind[]; required: boolean }>
> = {
  engagement: { kinds: ['proposal'], required: false },
  delivery: { kinds: ['engagement'], required: false },
  acceptance: { kinds: ['delivery'], required: true },
  payment: { kinds: ['engagement'], required: true },
};

export const ExecutionMode = z.enum(['personal', 'assisted', 'autonomous', 'unknown']);
export type ExecutionMode = z.infer<typeof ExecutionMode>;

export const ContactMethod = z.enum([
  'online',
  'email',
  'phone',
  'in_person',
  'mail',
  'fax',
  'video',
  'other',
  'unknown',
]);
export type ContactMethod = z.infer<typeof ContactMethod>;

/** A historical claim from a source (never an attachment): what the source says was kept. */
export const EvidenceClaim = z.enum(['self_recorded', 'email', 'page', 'none']);
export type EvidenceClaim = z.infer<typeof EvidenceClaim>;

/** Basis of a commercial amount. `payment` is an observed payment; every other basis is a term. */
export const AmountBasis = z.enum([
  'fixed',
  'per_item',
  'per_batch',
  'per_hour',
  'per_day',
  'weekly',
  'monthly',
  'annual',
  'payment',
]);
export type AmountBasis = z.infer<typeof AmountBasis>;

export const AMOUNT_RE = /^\d{1,12}(?:\.\d{1,6})?$/;
export const CURRENCY_RE = /^[A-Z]{3}$/;

export const Terms = z
  .object({
    amount: z.string().regex(AMOUNT_RE, 'amount must be a plain decimal such as 250.00'),
    currency: z.string().regex(CURRENCY_RE, 'currency must be a three-letter code such as USD'),
    basis: AmountBasis,
    volume: z.string().regex(AMOUNT_RE, 'volume must be a plain number').nullable().default(null),
    unit: z.string().trim().max(60).nullable().default(null),
  })
  .strict();
export type Terms = z.infer<typeof Terms>;

export const ContactSnapshot = z
  .object({
    organization_name: z.string().trim().max(300).nullable().default(null),
    /** The advertising intermediary (job board, staffing agency) when distinct from the employer. */
    intermediary: z.string().trim().max(300).nullable().default(null),
    street: z.string().trim().max(300).nullable().default(null),
    city: z.string().trim().max(120).nullable().default(null),
    state: z.string().trim().max(60).nullable().default(null),
    postal_code: z.string().trim().max(20).nullable().default(null),
    phone: z.string().trim().max(40).nullable().default(null),
    fax: z.string().trim().max(40).nullable().default(null),
    email: z.string().trim().max(254).nullable().default(null),
    web_address: z.string().trim().max(2000).nullable().default(null),
    person: z.string().trim().max(200).nullable().default(null),
  })
  .strict();
export type ContactSnapshot = z.infer<typeof ContactSnapshot>;
export const EMPTY_CONTACT: ContactSnapshot = ContactSnapshot.parse({});

export const OpportunityContext = z.discriminatedUnion('type', [
  z.object({ type: z.literal('employment'), variant: z.enum(['primary', 'supplemental']) }),
  z.object({ type: z.literal('deliverable'), variant: z.enum(['piecework', 'batch']) }),
  z.object({ type: z.literal('consulting'), variant: z.null().default(null) }),
  z.object({ type: z.literal('managed_service'), variant: z.null().default(null) }),
  z.object({ type: z.literal('business_idea'), variant: z.null().default(null) }),
]);
export type OpportunityContext = z.infer<typeof OpportunityContext>;

export type LedgerIssue = { field: string; code: string; message: string };

/**
 * Checks a type/variant pair. Missing or unknown classification is an issue, never employment.
 */
export function checkContext(type: unknown, variant: unknown): LedgerIssue[] {
  const t = OpportunityType.safeParse(type);
  if (!t.success) {
    return [
      { field: 'type', code: 'unknown_type', message: 'Choose what this opportunity was for.' },
    ];
  }
  const allowed = TYPE_VARIANTS[t.data];
  const v = variant === '' || variant === undefined ? null : variant;
  if (allowed.length === 0 && v !== null) {
    return [
      { field: 'variant', code: 'variant_not_allowed', message: `${t.data} takes no variant.` },
    ];
  }
  if (allowed.length > 0 && !allowed.includes(v as OpportunityVariant)) {
    return [
      {
        field: 'variant',
        code: 'variant_required',
        message: `${t.data} needs a variant: ${allowed.join(' or ')}.`,
      },
    ];
  }
  return [];
}

/** Checks a kind against the opportunity type and its result against the kind's vocabulary. */
export function checkKind(
  type: OpportunityType,
  kind: ActivityKind,
  result: string | null,
): LedgerIssue[] {
  const issues: LedgerIssue[] = [];
  if (!TYPE_KINDS[type].includes(kind)) {
    issues.push({
      field: 'kind',
      code: 'kind_not_allowed',
      message: `A ${kind.replace('_', ' ')} cannot be recorded on a ${type.replace('_', ' ')} opportunity.`,
    });
  }
  if (result === null || !KIND_RESULTS[kind].includes(result)) {
    issues.push({
      field: 'result',
      code: 'invalid_result',
      message: `Result must be one of: ${KIND_RESULTS[kind].join(', ')}.`,
    });
  }
  return issues;
}

/** Terms rules: employment carries none; only a payment observation uses the payment basis. */
export function checkTerms(kind: ActivityKind, terms: Terms | null): LedgerIssue[] {
  if (!terms) return [];
  if (kindDomain(kind) === 'employment') {
    return [
      { field: 'terms', code: 'terms_not_allowed', message: 'Employment activity has no terms.' },
    ];
  }
  if (kind === 'payment' && terms.basis !== 'payment') {
    return [
      {
        field: 'basis',
        code: 'payment_basis',
        message: 'A payment observation records the amount paid (basis "payment").',
      },
    ];
  }
  if (kind !== 'payment' && terms.basis === 'payment') {
    return [
      {
        field: 'basis',
        code: 'not_a_payment',
        message: 'Only a payment observation can record a paid amount; use a term basis.',
      },
    ];
  }
  return [];
}

/** Whether a parent subject is acceptable for a subject kind. */
export function checkParent(subject: SubjectKind, parent: SubjectKind | null): LedgerIssue[] {
  const rule = SUBJECT_PARENT[subject];
  if (!rule) {
    return parent === null
      ? []
      : [{ field: 'parent', code: 'parent_not_allowed', message: `A ${subject} has no parent.` }];
  }
  if (parent === null) {
    return rule.required
      ? [
          {
            field: 'parent',
            code: 'parent_required',
            message: `A ${subject} must reference its ${rule.kinds.join(' or ')}.`,
          },
        ]
      : [];
  }
  return rule.kinds.includes(parent)
    ? []
    : [
        {
          field: 'parent',
          code: 'parent_kind',
          message: `A ${subject} can only reference a ${rule.kinds.join(' or ')}, not a ${parent}.`,
        },
      ];
}

export const EvidenceLabel = z.enum([
  'receipt',
  'confirmation_page',
  'resume',
  'cover_letter',
  'listing_snapshot',
  'interview',
  'correspondence',
  'other',
]);
export type EvidenceLabel = z.infer<typeof EvidenceLabel>;

export const LinkPurpose = z.enum(['confirmation', 'supporting']);
export type LinkPurpose = z.infer<typeof LinkPurpose>;

export const EVIDENCE_MEDIA_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'text/plain',
  'message/rfc822',
] as const;
export const EvidenceMediaType = z.enum(EVIDENCE_MEDIA_TYPES);
export type EvidenceMediaType = z.infer<typeof EvidenceMediaType>;

export const DEFAULT_EVIDENCE_MAX_BYTES = 15 * 1024 * 1024;

export const UsState = z.enum(
  (
    'AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ ' +
    'NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY'
  ).split(' '),
);
