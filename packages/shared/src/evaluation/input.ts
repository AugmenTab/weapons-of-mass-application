import { z } from 'zod';
import { OpportunityType, OpportunityVariant } from '../ledger';
import { DayDate } from '../owner-profile/dates';
import { SECTIONS, type SectionName } from '../owner-profile/contract';

/**
 * What every later decision pins, so it can be reproduced after the profile, the posting or the
 * rules change. Qualification and verification both take this and answer independently.
 */
export const EvaluationInput = z.strictObject({
  opportunity: z.strictObject({ type: OpportunityType, variant: OpportunityVariant.nullable() }),
  source_id: z.uuid(),
  snapshot_id: z.uuid(),
  /** The frozen set of approved profile revisions. */
  manifest_id: z.uuid(),
  as_of: DayDate,
  ruleset: z.string().min(1).max(60),
  evidence_ids: z.array(z.uuid()).max(200),
});
export type EvaluationInput = z.infer<typeof EvaluationInput>;

export const Uncertainty = z.enum(['none', 'low', 'high']);
export const EvaluationFinding = z.strictObject({
  code: z.string().min(1).max(80),
  reason: z.string().min(1).max(500),
  /** What the finding is about, such as one duty or one location. */
  scope: z.string().max(200).nullable(),
  uncertainty: Uncertainty,
  evidence_ids: z.array(z.string()).max(50),
});
export type EvaluationFinding = z.infer<typeof EvaluationFinding>;

/** A check that did not run, and why. Never read as a pass. */
export const SkippedCheck = z.strictObject({
  check: z.string().min(1).max(80),
  because: z.string().min(1).max(300),
});
export type SkippedCheck = z.infer<typeof SkippedCheck>;

/**
 * Sections without an approved version. Work that depends on one stays a local draft; known
 * exclusions and record keeping go on regardless.
 */
export const missingApprovals = (approved: Partial<Record<SectionName, string | null>>) =>
  SECTIONS.filter((s) => !approved[s]);
