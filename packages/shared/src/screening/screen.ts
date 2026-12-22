import {
  observationId,
  validateScreening,
  type Capture,
  type Observation,
  type ScreeningIssue,
  type ScreeningOpportunity,
  type ScreeningPolicy,
  type ScreeningRequest,
  type ScreeningSource,
} from './contract';
import {
  confirmsRemote,
  portabilityWarnings,
  screenLocation,
  screenTitles,
  type ScreeningWarning,
} from './claims';
import { screenDuties, statesOptional } from './duties';
import {
  decide,
  excerpts,
  REASONS,
  type Finding,
  type Reason,
  type ReasonCode,
  type ScreeningStatus,
} from './findings';
import { isDirect, renamedParties, screenParties, type LinkedOriginal } from './parties';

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
  warnings: ScreeningWarning[];
  /** The newest complete listing text. A failed retrieval never replaces it. */
  last_complete: { snapshot_id: string; sequence: number; sha256: string } | null;
  /** How the newest retrieval went, whatever evidence is held. */
  latest_retrieval: { outcome: RetrievalOutcome; sequence: number } | null;
  /** `closed` only when the source says so. A page that is gone proves nothing. */
  vacancy: 'listed' | 'closed' | 'unknown';
  /** Every distinct capture and what it establishes by itself, oldest first. */
  history: CaptureRecord[];
}

export type RetrievalOutcome = 'captured' | 'closed' | 'not_found' | 'blocked' | 'empty' | 'error';

export interface CaptureRecord {
  snapshot_id: string;
  sequence: number;
  sha256: string;
  form: Capture['form'];
  completeness: Capture['completeness'];
  /** A later complete listing replaced it as the current description. */
  superseded: boolean;
  status: ScreeningStatus;
  reasons: ReasonCode[];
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
    ...screenLocation(c.source_id, c, policy),
    ...screenTitles(c.source_id, c),
  ].filter((f) => f.code !== 'undisclosed' || policy.exclusions.undisclosed_party);
  const here = [
    { kind: 'observation' as const, source_id: c.source_id, observation_id: c.snapshot_id },
  ];
  if (c.form === 'summary') {
    // A paraphrase is not listing text: it can point at a question but settles nothing.
    return [
      ...findings.map((f): Finding => ({ ...f, effect: 'note' })),
      { code: 'incomplete', effect: 'review', evidence: here },
    ];
  }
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

interface Standing {
  source: ScreeningSource;
  /** The current description: the last complete listing and anything captured after it. */
  basis: Capture[];
  current: Capture | undefined;
  findings: Finding[];
  history: CaptureRecord[];
  closed: boolean;
}

/** What one source establishes over its whole history, without looking at other sources. */
function assess(request: ScreeningRequest, source: ScreeningSource): Standing {
  const id = source.source_id;
  const all = captures(source);
  const listings = all.filter((c) => c.form === 'listing');
  const complete = listings.findLast((c) => c.completeness === 'complete');
  const isCurrent = (o: { sequence: number }) => !complete || o.sequence >= complete.sequence;
  const basis = (listings.length ? listings : all).filter(isCurrent);
  const own = new Map(all.map((c) => [c, screenCapture(request, source, c)]));
  const findings = basis.flatMap((c) => own.get(c)!);
  const observed = (o: Observation) =>
    ({ kind: 'observation', source_id: id, observation_id: observationId(o) }) as const;

  const closures = source.observations.filter((o) => o.kind === 'closure' && isCurrent(o));
  if (closures.length) {
    const evidence = closures.flatMap((o) =>
      o.kind === 'closure' ? excerpts(id, [o.statement]) : [],
    );
    findings.push({ code: 'closed', effect: 'review', evidence });
  }
  const failures = source.observations.filter((o) => o.kind === 'failure');
  if (!all.length && !closures.length) {
    findings.push({ code: 'incomplete', effect: 'review', evidence: failures.map(observed) });
  }
  const latest = latestRetrieval(source);
  if (listings.length && !closures.length && latest?.kind === 'failure') {
    findings.push({ code: 'unavailable', effect: 'review', evidence: [observed(latest)] });
  }

  // A revision that quietly drops a proven exclusion conflicts with what was seen before.
  const rejected = new Set(findings.filter((f) => f.effect === 'reject').map((f) => f.code));
  for (const c of listings.filter((x) => !isCurrent(x))) {
    for (const f of own.get(c)!) {
      if (f.effect === 'reject' && REASONS[f.code] === 'role' && !rejected.has(f.code)) {
        findings.push({ code: 'conflicting_update', effect: 'review', evidence: f.evidence });
      }
    }
  }
  findings.push(...renamedParties(id, listings));

  const history = all.map((c): CaptureRecord => {
    const { status, reasons } = decide(own.get(c)!);
    return {
      snapshot_id: c.snapshot_id,
      sequence: c.sequence,
      sha256: c.sha256,
      form: c.form,
      completeness: c.completeness,
      superseded: !isCurrent(c),
      status,
      reasons: reasons.map((r) => r.code),
    };
  });
  const current = complete ?? basis.at(-1);
  return { source, basis, current, findings, history, closed: closures.length > 0 };
}

/** The newest attempt to read the listing itself. A summary is not one. */
const latestRetrieval = (s: ScreeningSource) =>
  s.observations.findLast((o) => o.kind !== 'capture' || o.form === 'listing');

/** Sources proven to list the same opening: only an exact link in current listing text counts. */
function sameOpening(standings: readonly Standing[], from: Standing): Standing[] {
  const links = (a: Standing, b: Standing) =>
    a.basis.some(
      (c) => c.form === 'listing' && c.linked_original?.source_id === b.source.source_id,
    );
  const group = new Set([from]);
  for (const a of group) {
    for (const b of standings) if (links(a, b) || links(b, a)) group.add(b);
  }
  group.delete(from);
  return [...group];
}

/**
 * Exclusions about the opening hold wherever it is listed, and so do closures and unresolved
 * conflicts about it; a listing's own disclosure failure does
 * not travel. A listing that says the opposite makes it a conflict to resolve, never a clearance.
 */
function carried(policy: ScreeningPolicy, to: Standing, linked: readonly Standing[]): Finding[] {
  const { remote } = policy;
  return linked.flatMap((from) =>
    from.findings.flatMap((f): Finding[] => {
      if (f.code === 'closed' || f.code === 'conflicting_update') return [f];
      if (f.effect !== 'reject' || (f.code !== 'unrelated' && f.code !== 'remote')) return [];
      const { code } = f;
      const denied = to.basis.some(
        (c) =>
          c.form === 'listing' &&
          (statesOptional(c, code) ||
            (code === 'remote' && remote.required && confirmsRemote(c, remote.home))),
      );
      return [denied ? { ...f, code: 'conflicting_update', effect: 'review' } : f];
    }),
  );
}

function conclude(
  request: ScreeningRequest,
  standing: Standing,
  standings: readonly Standing[],
): SourceDecision {
  const { source, current, history } = standing;
  const latest = latestRetrieval(source);
  const complete = current?.completeness === 'complete' ? current : null;
  const facts = {
    last_complete: complete && {
      snapshot_id: complete.snapshot_id,
      sequence: complete.sequence,
      sha256: complete.sha256,
    },
    latest_retrieval: latest
      ? {
          outcome:
            latest.kind === 'failure'
              ? latest.outcome
              : latest.kind === 'closure'
                ? ('closed' as const)
                : ('captured' as const),
          sequence: latest.sequence,
        }
      : null,
    vacancy: standing.closed
      ? ('closed' as const)
      : latest && latest === complete
        ? ('listed' as const)
        : ('unknown' as const),
  };

  const scope = applicability(request.opportunity);
  if (scope !== 'employment') {
    // The employment rules say nothing here, so no capture gets an employment verdict either.
    const status = scope === 'commercial' ? 'out_of_scope' : 'review';
    const reasons: Reason[] =
      scope === 'commercial' ? [] : [{ code: 'engagement', scope: 'role', evidence: [] }];
    return {
      source_id: source.source_id,
      status,
      reasons,
      unresolved: [],
      next_step: nextStep(status, reasons),
      later_checks: [],
      warnings: [],
      ...facts,
      history: history.map((h) => ({ ...h, status, reasons: reasons.map((r) => r.code) })),
    };
  }

  const linked = carried(request.policy, standing, sameOpening(standings, standing));
  const decision = decide([...standing.findings, ...linked]);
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
    warnings:
      current?.form === 'listing'
        ? portabilityWarnings(source.source_id, current, request.policy)
        : [],
    ...facts,
    history,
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
  const { policy } = request;
  const standings = request.sources.map((s) => assess(request, s));
  return {
    ok: true,
    schema: request.schema,
    policy: { ruleset: policy.ruleset, revision: policy.revision },
    decisions: standings
      .map((s) => conclude(request, s, standings))
      .sort((a, b) => (a.source_id < b.source_id ? -1 : 1)),
  };
}
