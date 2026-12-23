import { z } from 'zod';
import { DayDate } from '../owner-profile/dates';
import type { Action, EvaluationResult, Finding } from './result';

/**
 * The owner's own call on one evaluation. The original result is never changed. A waiver covers the
 * named points of that evaluation until it expires; it cannot supply a missing fact, clear the
 * early screen or a proven unmet requirement, or allow contacting anyone.
 */
export const OwnerDecision = z.strictObject({
  decision: z.enum(['skip', 'waive']),
  /** The points waived, as `code` or `code:subject`. */
  points: z.array(z.string().min(1).max(300)).max(50),
  rationale: z.string().trim().min(1).max(2000),
  expires_on: DayDate.nullable(),
});
export type OwnerDecision = z.infer<typeof OwnerDecision>;
export type DatedDecision = OwnerDecision & { decided_on: string };

export const pointOf = (f: Pick<Finding, 'code' | 'subject'>): string =>
  f.subject === null ? f.code : `${f.code}:${f.subject}`;

/** Facts and evidence are not the owner's to wave through; preferences and open choices are. */
export function canWaive(f: Finding): boolean {
  if (f.dimension === 'evidence' || f.effect === 'note' || f.effect === 'verify') return false;
  return f.dimension === 'eligibility' ? f.effect === 'owner_choice' : true;
}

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
  const left = source.findings.filter((f) => !(canWaive(f) && waived.has(pointOf(f))));
  const has = (e: Finding['effect']) => left.some((f) => f.effect === e);
  const [action, review]: [Action, Effective['review']] = has('reject')
    ? ['reject', null]
    : has('investigate')
      ? ['review', 'investigate']
      : has('owner_choice')
        ? ['review', 'owner_choice']
        : ['continue', null];
  return { action, review, waived: [...new Set(applied)].sort() };
}
