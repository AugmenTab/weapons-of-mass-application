import { z } from 'zod';
import {
  ActivityKind,
  EvidenceLabel,
  LinkPurpose,
  ContactMethod,
  ContactSnapshot,
  EvidenceClaim,
  ExecutionMode,
  OpportunityType,
  OpportunityVariant,
  Terms,
} from './ledger';
import { OccurredInput } from './ledger-time';

const id = z.uuid();
const key = z
  .string()
  .min(8)
  .max(100)
  .regex(/^[A-Za-z0-9._:-]+$/, 'request key has unexpected characters');
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .transform((s) => (s === '' ? null : s))
    .nullable()
    .default(null);

export const LedgerClassification = z.union([
  z.object({ type: OpportunityType, variant: OpportunityVariant.nullable().default(null) }),
  z.literal('unclassified'),
]);
export type LedgerClassification = z.infer<typeof LedgerClassification>;

/** A new opportunity created alongside an activity (an opening, a client opportunity or an idea). */
export const NewOpportunity = z
  .object({
    label: text(300),
    role_title: text(300),
    url: text(2000),
    ats: z.enum(['ashby', 'greenhouse', 'lever']).nullable().default(null),
    ats_job_id: text(120),
    location: text(200),
    description: text(20000),
  })
  .strict();
export type NewOpportunity = z.infer<typeof NewOpportunity>;

export const NewOrganization = z
  .object({
    display_name: z.string().trim().min(1).max(300),
    canonical_domain: text(253),
    street: text(300),
    city: text(120),
    state: text(60),
    postal_code: text(20),
    phone: text(40),
    web_address: text(2000),
  })
  .strict();
export type NewOrganization = z.infer<typeof NewOrganization>;

/** What a user may say about an activity; corrections change any of these. */
export const ActivityFacts = z
  .object({
    occurred: OccurredInput,
    result: z.string().max(40).nullable().default(null),
    mode: ExecutionMode.default('personal'),
    method: ContactMethod.default('unknown'),
    authorization_ref: text(200),
    evidence_claim: EvidenceClaim.nullable().default(null),
    role_title: text(300),
    posting_url: text(2000),
    contact: ContactSnapshot.default(ContactSnapshot.parse({})),
    description: text(2000),
    terms: Terms.nullable().default(null),
    acceptance_description: text(2000),
    private_note: text(20000),
  })
  .strict();
export type ActivityFacts = z.infer<typeof ActivityFacts>;
export type ActivityFactsInput = z.input<typeof ActivityFacts>;

export const RecordActivityInput = z
  .object({
    idempotency_key: key,
    status: z.enum(['draft', 'recorded']).default('recorded'),
    classification: LedgerClassification,
    kind: ActivityKind,
    /** Existing opportunity, or a new one; neither for an unlinked employment action or a draft. */
    opportunity_id: id.nullable().default(null),
    new_opportunity: NewOpportunity.nullable().default(null),
    /** Existing subject (candidacy, proposal, engagement, ...) within the opportunity. */
    subject_id: id.nullable().default(null),
    subject_label: text(300),
    parent_subject_id: id.nullable().default(null),
    organization_id: id.nullable().default(null),
    new_organization: NewOrganization.nullable().default(null),
    /** Answer to a possible-duplicate warning: link to that candidacy, or confirm a new one. */
    duplicate_decision: z
      .union([
        z.object({ link_to_subject_id: id }).strict(),
        z.object({ confirm_new: z.literal(true) }).strict(),
      ])
      .nullable()
      .default(null),
    facts: ActivityFacts,
  })
  .strict();
export type RecordActivityInput = z.infer<typeof RecordActivityInput>;
export type RecordActivityRequest = z.input<typeof RecordActivityInput>;

export const CorrectActivityInput = z
  .object({
    idempotency_key: key,
    expected_revision: z.number().int().min(1),
    reason: z.string().trim().min(3).max(2000),
    /** Fields to change; everything else carries over from the current revision. */
    changes: ActivityFacts.partial().strict(),
    /** Turn a draft into a recorded activity. */
    finalize: z.boolean().default(false),
  })
  .strict();
export type CorrectActivityInput = z.infer<typeof CorrectActivityInput>;
export type CorrectActivityRequest = z.input<typeof CorrectActivityInput>;

export const VoidActivityInput = z
  .object({
    idempotency_key: key,
    expected_revision: z.number().int().min(1),
    reason: z.string().trim().min(3).max(2000),
  })
  .strict();
export type VoidActivityInput = z.infer<typeof VoidActivityInput>;

export const LedgerListQuery = z
  .object({
    domain: z.enum(['employment', 'commercial', 'unclassified']).optional(),
    q: z.string().trim().max(200).optional(),
    from: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    to: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    kind: ActivityKind.optional(),
    status: z.enum(['draft', 'recorded', 'voided']).optional(),
    evidence: z.enum(['with', 'without']).optional(),
    undated: z.enum(['1', '0']).optional(),
    type: OpportunityType.optional(),
    variant: OpportunityVariant.optional(),
    cursor: z.string().max(500).optional(),
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();
export type LedgerListQuery = z.infer<typeof LedgerListQuery>;

export interface LedgerIssueDto {
  field: string;
  code: string;
  message: string;
}

export interface RecordResult {
  activity_id: string;
  event_id: string;
  revision: number;
  opportunity_id: string | null;
  subject_id: string | null;
  organization_id: string | null;
  warnings: LedgerIssueDto[];
  /** True when this response replays an earlier identical request. */
  replayed: boolean;
}

export const NewEvidenceInput = z
  .object({
    idempotency_key: key,
    domain: z.enum(['employment', 'commercial', 'unclassified']),
    label: EvidenceLabel,
    display_name: z.string().max(400),
    acquired_at: z.iso.datetime({ offset: true }).nullable().default(null),
    source_ref: z.string().trim().max(500).nullable().default(null),
    redaction_of: id.nullable().default(null),
  })
  .strict();
export type NewEvidenceRequest = z.input<typeof NewEvidenceInput>;

export const LinkEvidenceInput = z
  .object({
    idempotency_key: key,
    evidence_id: id,
    purpose: LinkPurpose,
    attestation: z.string().trim().max(2000).nullable().default(null),
  })
  .strict();
export type LinkEvidenceRequest = z.input<typeof LinkEvidenceInput>;

/** CSV import: preview (validation only) and commit (selected valid rows, once per batch key). */
export const ImportFormat = z.enum(['legacy-jobs', 'mixed-v2']);
export const ImportPreviewInput = z
  .object({
    /** The file's text, at most 2 MiB (checked again by the parser). */
    csv: z
      .string()
      .min(1)
      .max(2 * 1024 * 1024),
    format: ImportFormat.nullable().default(null),
    namespace: z.string().trim().max(64).nullable().default(null),
    /** Canonical column -> the file's header, for a layout that is not recognized as-is. */
    mapping: z.record(z.string(), z.string().max(200)).nullable().default(null),
    /** Source organization key -> an existing organization id (explicit cross-source links only). */
    organization_map: z.record(z.string().max(200), id).nullable().default(null),
  })
  .strict();
export type ImportPreviewRequest = z.input<typeof ImportPreviewInput>;
export const ImportCommitInput = ImportPreviewInput.extend({
  batch_key: key,
  include: z.array(z.string().max(200)).max(5000).nullable().default(null),
  /** Explicit "different application" decisions, each bound to the reviewed match. */
  confirm_duplicates: z
    .array(z.object({ external_id: z.string().max(200), match: z.string().max(300) }).strict())
    .max(5000)
    .nullable()
    .default(null),
}).strict();
export type ImportCommitRequest = z.input<typeof ImportCommitInput>;
