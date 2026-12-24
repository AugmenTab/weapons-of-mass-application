import { z } from 'zod';
import { DayDate } from '../owner-profile/dates';
import type { Action, EvaluationResult, Finding, SourceEvaluation } from './result';

/**
 * The owner's own call on one evaluation. The original result is never changed. A waiver covers the
 * named points of that evaluation until it expires; it cannot supply a missing fact, clear the
 * early screen, a proven unmet requirement or what another listing of the job proved, or allow
 * contacting anyone.
 */
export const OwnerDecision = z.strictObject({
  decision: z.enum(['skip', 'waive']),
  /** The points waived, as `pointOf` names them. */
  points: z.array(z.string().min(1).max(300)).max(50),
  rationale: z.string().trim().min(1).max(2000),
  expires_on: DayDate.nullable(),
});
export type OwnerDecision = z.infer<typeof OwnerDecision>;
export type DatedDecision = OwnerDecision & { decided_on: string };

/**
 * Names one finding. Two licenses, or two figures over one limit, are two points, so waiving one
 * leaves the other open. Only a technology shares its point across listings, on purpose.
 */
export const pointOf = (f: Pick<Finding, 'code' | 'subject' | 'ref'>): string =>
  f.ref ? `${f.code}@${f.ref}` : f.subject === null ? f.code : `${f.code}:${f.subject}`;

/** Facts and evidence are not the owner's to wave through; preferences and open choices are. */
export function canWaive(f: Finding): boolean {
  if (f.dimension === 'evidence' || f.effect === 'note' || f.effect === 'verify') return false;
  return f.dimension === 'eligibility' ? f.effect === 'owner_choice' : true;
}

/**
 * Whether a listing proves a reason to reject the job itself, wherever it is listed. A waived point
 * about daily work means the same on every listing, so it is waived here too. Other points, such as
 * an amount over a limit, can differ between listings and stand until settled.
 */
export const blocksRole = (s: SourceEvaluation, waived: ReadonlySet<string> = new Set()): boolean =>
  (s.screening?.status === 'reject' && s.screening.reasons.some((q) => q.scope === 'role')) ||
  s.findings.some(
    (f) =>
      f.effect === 'reject' &&
      f.scope === 'role' &&
      !(f.dimension === 'daily_work' && canWaive(f) && waived.has(pointOf(f))),
  );

export interface Effective {
  action: Action | 'skipped';
  review: EvaluationResult['review'];
  waived: string[];
}

/** What stands on a given day, after decisions that have not expired. */
export function effective(
  result: EvaluationResult,
  decisions: readonly DatedDecision[],
  asOf: string,
): Effective {
  const live = decisions.filter(
    (d) => d.decided_on <= asOf && (!d.expires_on || asOf < d.expires_on),
  );
  if (live.some((d) => d.decision === 'skip'))
    return { action: 'skipped', review: null, waived: [] };
  const waived = new Set(live.flatMap((d) => d.points));
  const source = result.sources.find((s) => s.source_id === result.source_id)!;
  const applied = source.findings.filter((f) => canWaive(f) && waived.has(pointOf(f))).map(pointOf);
  const plain = { action: result.action, review: result.review, waived: [] };
  if (!applied.length || source.screening?.status === 'reject') return plain;
  // Checked again here, because the other listings were only compared before anything was waived.
  const contested = result.sources.some((s) => s !== source && blocksRole(s, waived));
  const left = source.findings.filter(
    (f) => f.code !== 'sources_disagree' && !(canWaive(f) && waived.has(pointOf(f))),
  );
  const has = (e: Finding['effect']) => left.some((f) => f.effect === e);
  const [action, review]: [Action, Effective['review']] = has('reject')
    ? ['reject', null]
    : has('investigate') || contested
      ? ['review', 'investigate']
      : has('owner_choice')
        ? ['review', 'owner_choice']
        : ['continue', null];
  return { action, review, waived: [...new Set(applied)].sort() };
}
