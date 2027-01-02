import type { SectionName, Workplace } from '../owner-profile/contract';
import type { SourceDecision } from '../screening/screen';
import type { SkippedCheck } from './input';
import type { WorkflowFact } from './extraction';
import type { RequirementResult } from './requirements';

export const EVALUATION_SCHEMA = 'woma.evaluation/1';
/**
 * 1: saved before Phase 04R. Kept so those evaluations can be computed again.
 * 2: only checked facts count, a fact accounts for its own words, and pay places are data.
 * 3: a checked reason to reject stands until a later complete text replaces it.
 * 4: only listing text rejects or replaces, and a text that looks cut off is never a complete one.
 * 5: readings by fixed rules count while the rules still give them. They never lift what the owner
 *    checked, and hold no longer than their text. Nothing of something is within every limit.
 * 6: conditions in a title are read like any others, and a title that is not understood is unread.
 * 7: ranked workplaces and cities, writing by hand, forbidden AI tools, gaps and standing count,
 *    where the owner set a rule for them. Without one, everything is as in 6.
 * 8: the fixed rules read whole sentences and the fields of a board (`posting-forms/3`).
 * 9: what a model read counts beside the rules, while its words still pass every check made here.
 * 10: a skill is known by its other names, and years that are firmly demanded and clearly not there
 *    reject, whatever is said about gaps, unless agents do the work.
 * 11: a skill is known behind praise and size, an office abroad is one also when no way of working is
 *    named, and what a model read more fully in a field of the board stands for that field.
 */
export type EvaluationRuleset =
  | 'evaluation/1'
  | 'evaluation/2'
  | 'evaluation/3'
  | 'evaluation/4'
  | 'evaluation/5'
  | 'evaluation/6'
  | 'evaluation/7'
  | 'evaluation/8'
  | 'evaluation/9'
  | 'evaluation/10'
  | 'evaluation/11';
export const EVALUATION_RULESET = 'evaluation/11' satisfies EvaluationRuleset;
/** Whether a ruleset has what the numbered one introduced. */
export const since = (
  ruleset: EvaluationRuleset,
  n: 2 | 3 | 4 | 5 | 7 | 8 | 9 | 10 | 11,
): boolean => Number(ruleset.split('/')[1]) >= n;

export type Dimension =
  'eligibility' | 'daily_work' | 'workload' | 'terms' | 'compensation' | 'principles' | 'evidence';

/**
 * What one finding does. `investigate` is something to look up; `owner_choice` only the owner can
 * settle; `verify` waits for the verification step without holding anything up; `note` is shown.
 */
export type Effect = 'reject' | 'owner_choice' | 'investigate' | 'verify' | 'note';

export interface Cite {
  source_id: string;
  snapshot_id: string;
  start: number;
  end: number;
}
export interface Finding {
  dimension: Dimension;
  code: string;
  effect: Effect;
  /** About this listing only, or about the job wherever it is listed. */
  scope: 'source' | 'role';
  /** What it is about, such as a technology, a credential or a limit, as recorded in the facts. */
  subject: string | null;
  /**
   * The one requirement, group, statement or profile item of one source this rests on. Null where
   * the code and subject already say it all, and mean the same on every listing.
   */
  ref: string | null;
  evidence: Cite[];
  /** Approved profile items it rests on. */
  profile_ids: string[];
}

export type Action = 'reject' | 'review' | 'continue';

export interface SourceEvaluation {
  source_id: string;
  snapshot_id: string | null;
  screening: SourceDecision | null;
  /** Null when no check past the early screen ran. */
  requirements: RequirementResult | null;
  workflow: Partial<Record<WorkflowFact, 'yes' | 'no' | 'unclear' | 'unknown'>> | null;
  findings: Finding[];
  skipped: SkippedCheck[];
  action: Action;
  review: 'investigate' | 'owner_choice' | null;
}

export interface EvaluationResult {
  schema: typeof EVALUATION_SCHEMA;
  ruleset: EvaluationRuleset;
  strategy:
    | 'primary'
    | 'supplemental'
    | 'consulting'
    | 'recurring_service'
    | 'deliverable'
    | 'idea'
    | 'unclear';
  /** `continue` only opens verification. Nothing here approves, holds or contacts anyone. */
  action: Action;
  review: 'investigate' | 'owner_choice' | null;
  /** The source the action rests on. */
  source_id: string;
  sources: SourceEvaluation[];
  /** Separate from the action: a repeat keeps its own reasons and is only not acted on again. */
  duplicate: { kind: 'submitted' | 'other_lead'; reference: string } | null;
  priority: {
    level: 'higher' | 'normal' | 'lower' | 'none';
    because: string[];
    /** The best way of working on offer that the owner accepts. Lower `order` is better. */
    place?: { mode: Workplace; city: string | null; order: number };
  };
  /** At most one question, the one whose answer could change the action. Never sent. */
  question: { code: string; subject: string | null } | null;
  missing_approvals: SectionName[];
}
