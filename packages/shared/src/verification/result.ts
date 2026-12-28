import type { EvaluationResult, SkippedCheck } from '../evaluation';
import type { Topic } from './contract';

export const DECISION_SCHEMA = 'woma.decision/1';
/**
 * 2: one lead-wide eligibility, scoped corrections and exact tenants. 3: a route agrees with every
 * official copy, contribution keeps its unit, and the evaluation's basis is part of the input.
 * 4: listings of one opening agree with each other, and only current acts make a role contribute.
 * 5: a board address counts only when its whole path is one the board uses.
 * 6: an empty step in that path makes it another path.
 * 7: the order in which checks and answers were recorded decides which is the newer. Two whose
 * order nobody knows have to agree.
 * 8: a link on the employer's own site to one posting vouches for that posting.
 * Earlier decisions are shown as they were made. They are not computed again.
 */
export const DECISION_RULESET = 'verification/8';

/**
 * `verified`: eligible, and every check stands for now. `hold`: the same, but the way to apply is
 * down for the moment. `closed`: the employer says the vacancy is gone. None of them is permission
 * to contact anyone.
 */
export type Outcome = 'reject' | 'closed' | 'review' | 'hold' | 'verified';

export type CheckState =
  'verified' | 'negative' | 'conflicting' | 'stale' | 'unverified' | 'not_needed';

export interface VerificationFinding {
  topic: Topic | 'link' | 'eligibility' | 'listing';
  code: string;
  effect: 'reject' | 'closed' | 'hold' | 'owner_choice' | 'investigate' | 'note';
  subject: string | null;
  /** Every record considered, including those that disagree or have expired. */
  check_ids: string[];
  profile_ids: string[];
  /** Set when only the owner can settle it. The same evidence never asks twice. */
  question_key: string | null;
}

export interface SourceVerification {
  source_id: string;
  outcome: Outcome;
  review: 'investigate' | 'owner_choice' | null;
  /**
   * Whether the employer lets this publisher collect applications. About the publisher only: a
   * closed or excluded opening keeps it, and it never says that one could be sent now.
   */
  may_collect: boolean;
  states: Partial<Record<Topic, CheckState>>;
  findings: VerificationFinding[];
  skipped: SkippedCheck[];
}

export interface Decision {
  schema: typeof DECISION_SCHEMA;
  ruleset: typeof DECISION_RULESET;
  as_of: string;
  outcome: Outcome;
  review: 'investigate' | 'owner_choice' | null;
  /** The source the outcome rests on. */
  source_id: string;
  opening_id: string | null;
  organization_id: string | null;
  /** Where an application would go. Only for a `verified` opening nobody applied to yet. */
  destination: string | null;
  sources: SourceVerification[];
  /** Separate from the outcome. A repeat keeps its reasons and must not be acted on again. */
  duplicate: EvaluationResult['duplicate'];
  /** First day it has to be made again. */
  valid_until: string;
  permission_to_contact: false;
}

/**
 * What a stored decision is worth today. `changed` says whether anything it rested on is different
 * now, which only the store can tell. Later steps must ask the store, not read `outcome`.
 */
export const standing = (
  d: Pick<Decision, 'outcome' | 'as_of' | 'valid_until' | 'ruleset'>,
  today: string,
  changed = false,
): Outcome | 'recheck' =>
  changed || d.ruleset !== DECISION_RULESET || today >= d.valid_until || today < d.as_of
    ? 'recheck'
    : d.outcome;
