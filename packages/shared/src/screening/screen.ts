import {
  observationId,
  validateScreening,
  type Capture,
  type ScreeningIssue,
  type ScreeningOpportunity,
  type ScreeningPolicy,
  type ScreeningRequest,
  type ScreeningSource,
} from './contract';
import { screenDuties } from './duties';
import { decide, type Finding, type Reason, type ScreeningStatus } from './findings';
import { isDirect, screenParties, type LinkedOriginal } from './parties';

/** The one thing a caller may do next. None of them applies, contacts anyone or ranks. */
export type NextStep =
  /** Drop this listing. The employer and the opening are not affected. */
  | 'stop_source'
  /** Drop the opening, wherever it is listed. */
  | 'stop_role'
  /** Get the listing text again. */
  | 'recover_source'
  /** Decide whether this is employment before screening it. */
  | 'classify_engagement'
  | 'resolve_internally'
  /** Go on to `later_checks`, all of which come before any shortlist. */
  | 'run_later_checks'
  | 'commercial_evaluator';

export type LaterCheck = 'employer_identity' | 'representation';

export interface SourceDecision {
  source_id: string;
  status: ScreeningStatus;
  /** Everything that decided the status, in a fixed order. */
  reasons: Reason[];
  /** Open facts that did not decide it. */
  unresolved: Reason[];
  next_step: NextStep;
  later_checks: LaterCheck[];
}

export type ScreeningResult =
  | { ok: false; issues: ScreeningIssue[] }
  | {
      ok: true;
      schema: string;
      policy: { ruleset: string; revision: string };
      /** One per source, by source id. Sources are never merged into one verdict. */
      decisions: SourceDecision[];
    };

/** Employment, commercial work with its own path, or not clear enough to say. */
function applicability(o: ScreeningOpportunity): 'employment' | 'commercial' | 'unclear' {
  if (o.type === 'unclear' || o.engagement === 'unclear') return 'unclear';
  if (o.engagement === 'staff_placement') return 'employment';
  const scoped = o.engagement === 'scoped_work';
  if (o.type === 'employment') return scoped ? 'unclear' : 'employment';
  return scoped ? 'commercial' : 'unclear';
}

const captures = (s: ScreeningSource) =>
  s.observations.flatMap((o): Capture[] => (o.kind === 'capture' ? [o] : []));

function findOriginal(request: ScreeningRequest, c: Capture): LinkedOriginal | null {
  const link = c.linked_original;
  const source = link && request.sources.find((s) => s.source_id === link.source_id);
  if (!source) return null;
  return {
    source,
    capture: captures(source).findLast((x) => x.completeness === 'complete') ?? null,
  };
}

/** Everything one capture establishes under the policy, whichever rule fails first. */
function screenCapture(request: ScreeningRequest, source: ScreeningSource, c: Capture): Finding[] {
  const { policy } = request;
  const placement = request.opportunity.engagement === 'staff_placement';
  const findings = [
    ...screenParties(source, c, placement, findOriginal(request, c)),
    ...screenDuties(c.source_id, c, policy),
  ].filter((f) => f.code !== 'undisclosed' || policy.exclusions.undisclosed_party);
  const here = [
    { kind: 'observation' as const, source_id: c.source_id, observation_id: c.snapshot_id },
  ];
  if (c.completeness === 'partial') {
    findings.push({ code: 'incomplete', effect: 'review', evidence: here });
  }
  if (c.completeness === 'conflicting' && !findings.some((f) => f.effect === 'review')) {
    findings.push({ code: 'conflict', effect: 'review', evidence: here });
  }
  return findings;
}

function nextStep(status: ScreeningStatus, reasons: readonly Reason[]): NextStep {
  if (status === 'continue') return 'run_later_checks';
  if (status === 'out_of_scope') return 'commercial_evaluator';
  if (status === 'reject') {
    return reasons.some((r) => r.scope === 'role') ? 'stop_role' : 'stop_source';
  }
  const has = (...codes: string[]) => reasons.some((r) => codes.includes(r.code));
  if (has('engagement')) return 'classify_engagement';
  return has('incomplete', 'unavailable') ? 'recover_source' : 'resolve_internally';
}

function screenSource(request: ScreeningRequest, source: ScreeningSource): SourceDecision {
  const base = { source_id: source.source_id, unresolved: [], later_checks: [] };
  const scope = applicability(request.opportunity);
  if (scope === 'commercial') {
    return { ...base, status: 'out_of_scope', reasons: [], next_step: 'commercial_evaluator' };
  }
  if (scope === 'unclear') {
    const reasons: Reason[] = [{ code: 'engagement', scope: 'role', evidence: [] }];
    return { ...base, status: 'review', reasons, next_step: 'classify_engagement' };
  }

  const current = captures(source).at(-1);
  const findings: Finding[] = current
    ? screenCapture(request, source, current)
    : [
        {
          code: 'incomplete',
          effect: 'review',
          evidence: source.observations.map((o) => ({
            kind: 'observation',
            source_id: source.source_id,
            observation_id: observationId(o),
          })),
        },
      ];
  const decision = decide(findings);
  const later_checks: LaterCheck[] =
    decision.status !== 'continue' || !current
      ? []
      : isDirect(source, current)
        ? ['employer_identity']
        : ['employer_identity', 'representation'];
  return {
    source_id: source.source_id,
    ...decision,
    next_step: nextStep(decision.status, decision.reasons),
    later_checks,
  };
}

/**
 * Screens supplied vacancy evidence against an explicit policy, before any costly work. Pure and
 * deterministic: no clock, network, model, stored data or account settings, and the input is
 * never changed. Text inside a listing is only ever cited, never followed.
 *
 * `continue` means "eligible for later checks", nothing more. No result is an application, an
 * approval or a work-search activity.
 */
export function screenVacancy(input: unknown): ScreeningResult {
  const valid = validateScreening(input);
  if (!valid.ok) return valid;
  const { request } = valid;
  const policy: Pick<ScreeningPolicy, 'ruleset' | 'revision'> = request.policy;
  return {
    ok: true,
    schema: request.schema,
    policy: { ruleset: policy.ruleset, revision: policy.revision },
    decisions: request.sources
      .map((s) => screenSource(request, s))
      .sort((a, b) => (a.source_id < b.source_id ? -1 : 1)),
  };
}
