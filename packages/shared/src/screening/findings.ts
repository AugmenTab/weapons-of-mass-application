import type { Capture, Duty, Span } from './contract';

/**
 * Every reason code, in the order results list them. Exclusions come first. `source` reasons are
 * about one listing and never about the employer; `role` reasons follow the opening itself.
 */
export const REASONS = {
  undisclosed: 'source',
  unrelated: 'role',
  remote: 'role',
  engagement: 'role',
  identity: 'source',
  incomplete: 'source',
  unavailable: 'source',
  closed: 'source',
  conflicting_update: 'role',
  conflict: 'source',
  obligation: 'role',
  duty_unclear: 'role',
  attendance: 'role',
  remote_unconfirmed: 'role',
  seniority: 'source',
} as const satisfies Record<string, 'source' | 'role'>;
export type ReasonCode = keyof typeof REASONS;
export const REASON_ORDER = Object.keys(REASONS) as ReasonCode[];

/** Positions only. Results never carry listing text, names or addresses. */
export type EvidenceRef =
  | {
      kind: 'excerpt' | 'absence';
      source_id: string;
      snapshot_id: string;
      start: number;
      end: number;
    }
  | { kind: 'observation'; source_id: string; observation_id: string };

/**
 * `reject` is a proven exclusion, `review` an unresolved fact that blocks clearance, and `note` a
 * gap already covered by a broader reason (what a partial listing did not show).
 */
export interface Finding {
  code: ReasonCode;
  effect: 'reject' | 'review' | 'note';
  evidence: EvidenceRef[];
  /** The duty behind a duty exclusion, so only wording about that duty can dispute it. */
  duty?: Duty['kind'];
}

export interface Reason {
  code: ReasonCode;
  scope: 'source' | 'role';
  evidence: EvidenceRef[];
}
export type ScreeningStatus = 'reject' | 'review' | 'continue' | 'out_of_scope';

export const excerpts = (source_id: string, spans: readonly Span[]): EvidenceRef[] =>
  spans.map((s) => ({ kind: 'excerpt', source_id, ...s }));

export const absent = (source_id: string, checks: Capture['absences']): EvidenceRef[] =>
  checks.map((a) => ({ kind: 'absence', source_id, ...a.inspected }));

const refKey = (e: EvidenceRef) =>
  e.kind === 'observation'
    ? [e.source_id, e.observation_id, '', '', e.kind]
    : [
        e.source_id,
        e.snapshot_id,
        String(e.start).padStart(7, '0'),
        String(e.end).padStart(7, '0'),
        e.kind,
      ];

/** One reason per code, in the fixed order, with its evidence sorted and without repeats. */
function collect(findings: readonly Finding[]): Reason[] {
  return REASON_ORDER.flatMap((code) => {
    const matching = findings.filter((f) => f.code === code);
    if (!matching.length) return [];
    const refs = new Map(matching.flatMap((f) => f.evidence).map((e) => [refKey(e).join('|'), e]));
    const evidence = [...refs].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, e]) => e);
    return [{ code, scope: REASONS[code], evidence }];
  });
}

/** Reject, then Review, then Continue. Whatever did not decide is kept as unresolved. */
export function decide(findings: readonly Finding[]): {
  status: 'reject' | 'review' | 'continue';
  reasons: Reason[];
  unresolved: Reason[];
} {
  const status = (['reject', 'review'] as const).find((e) => findings.some((f) => f.effect === e));
  const reasons = collect(findings.filter((f) => f.effect === status));
  const decisive = new Set(reasons.map((r) => r.code));
  return {
    status: status ?? 'continue',
    reasons,
    unresolved: collect(findings.filter((f) => !decisive.has(f.code))),
  };
}
