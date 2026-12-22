import {
  partyKey,
  type Capture,
  type PartyRole,
  type ScreeningSource,
  type Span,
} from './contract';
import { absent, excerpts, type EvidenceRef, type Finding } from './findings';

/** The posting a listing links to, with the complete capture to judge it by, if there is one. */
export type LinkedOriginal = { source: ScreeningSource; capture: Capture | null };

const named = (c: Capture, role: PartyRole) =>
  c.parties.flatMap((p) =>
    p.disclosure === 'named' && p.role === role
      ? [{ key: partyKey(p.name), spans: p.evidence }]
      : [],
  );
export const partyKeys = (c: Capture, role: PartyRole): Set<string> =>
  new Set(named(c, role).map((p) => p.key));

const disjoint = (a: readonly { key: string }[], b: readonly { key: string }[]) =>
  a.length > 0 && b.length > 0 && !a.some((x) => b.some((y) => x.key === y.key));

/** Captures of one source that name different parties in the same role. */
export function renamedParties(source_id: string, history: readonly Capture[]): Finding[] {
  return (['employer', 'end_client'] as const).flatMap((role) => {
    const seen = history.map((c) => named(c, role));
    const clash = seen.some((a, i) => seen.slice(i + 1).some((b) => disjoint(a, b)));
    const spans = seen.flat().flatMap((p) => p.spans);
    return clash
      ? [{ code: 'identity', effect: 'review', evidence: excerpts(source_id, spans) } as const]
      : [];
  });
}

/** Whether the publisher hires for its own team, so its own name is the disclosure. */
export function isDirect(source: ScreeningSource, c: Capture): boolean {
  if (c.hiring_for) return c.hiring_for.value === 'own_team';
  return source.role === 'self_hiring_employer';
}

export type Listed = { source: ScreeningSource; captures: readonly Capture[] };

/**
 * Linked listings of one opening that name different employers, or different end clients. Each side
 * is taken at the last capture that named the role: a later one that is silent settles nothing.
 * Roles are never mixed, and a firm that only runs payroll or publishes is not a rival employer.
 */
export function linkedPartyConflicts(a: Listed, b: Listed): Finding[] {
  const parties = ({ source, captures }: Listed, role: 'employer' | 'end_client') => {
    const perCapture = captures.map((c) => {
      const all = named(c, role);
      if (isDirect(source, c)) return all;
      const operators = new Set([...partyKeys(c, 'publisher'), ...partyKeys(c, 'payroll_agency')]);
      return all.filter((p) => !operators.has(p.key));
    });
    return perCapture.findLast((list) => list.length > 0) ?? [];
  };
  return (['employer', 'end_client'] as const).flatMap((role): Finding[] => {
    const [ours, theirs] = [parties(a, role), parties(b, role)];
    if (!disjoint(ours, theirs)) return [];
    const evidence = [
      ...excerpts(
        a.source.source_id,
        ours.flatMap((p) => p.spans),
      ),
      ...excerpts(
        b.source.source_id,
        theirs.flatMap((p) => p.spans),
      ),
    ];
    return [{ code: 'identity', effect: 'review', evidence }];
  });
}

/** Whether a later capture still names whoever the earlier one named, in each role. */
export function samePartiesAs(earlier: Capture, later: Capture): boolean {
  return (['employer', 'end_client'] as const).every((role) => {
    const [before, after] = [named(earlier, role), named(later, role)];
    return !before.length || (after.length > 0 && !disjoint(before, after));
  });
}

/**
 * Whether the text discloses where the work is: the employer, or the end client for a placement.
 * Hints, a publisher's own name and a payroll agency never count. Naming a party is disclosure
 * only; whether the source may represent it is a later check.
 */
export function screenParties(
  source: ScreeningSource,
  c: Capture,
  placement: boolean,
  original: LinkedOriginal | null,
): Finding[] {
  const id = source.source_id;
  const findings: Finding[] = [];
  const push = (code: Finding['code'], effect: Finding['effect'], evidence: EvidenceRef[]) =>
    findings.push({ code, effect, evidence });
  const quote = (...spans: (readonly Span[])[]) => excerpts(id, spans.flat());

  const direct = isDirect(source, c);
  const employers = named(c, 'employer');
  const clients = named(c, 'end_client');
  const operators = [...named(c, 'publisher'), ...named(c, 'payroll_agency')];
  const isOperator = (p: { key: string }) => operators.some((o) => o.key === p.key);

  // Identity statements that contradict each other.
  const dispute = (evidence: EvidenceRef[]) => push('identity', 'review', evidence);
  for (const [role, parties] of [
    ['employer', employers],
    ['end_client', clients],
  ] as const) {
    if (new Set(parties.map((p) => p.key)).size > 1) dispute(quote(...parties.map((p) => p.spans)));
    const withheld = c.parties.flatMap((p) =>
      p.disclosure === 'withheld' && p.role === role ? p.evidence : [],
    );
    if (!withheld.length) continue;
    if (parties.length) dispute(quote(...parties.map((p) => p.spans), withheld));
    // A direct employer may keep its own customers private; that hides nothing about the job.
    else if (role === 'employer' || !direct || placement) {
      push('undisclosed', 'reject', quote(withheld));
    }
  }
  const borrowed = direct ? [] : clients.filter(isOperator);
  if (borrowed.length) dispute(quote(...borrowed.map((p) => p.spans)));
  if (c.hiring_for?.value === 'unclear') dispute(quote(c.hiring_for.evidence));
  if (c.hiring_for?.value === 'client' && source.role === 'self_hiring_employer') {
    dispute(quote(c.hiring_for.evidence));
  }
  if (original?.capture) {
    const theirs = { source: original.source, captures: [original.capture] };
    findings.push(...linkedPartyConflicts({ source, captures: [c] }, theirs));
  }
  if (findings.length) return findings;

  // Who hires is unknown, so neither a name nor its absence settles anything.
  if (source.role === 'unknown' && !c.hiring_for) {
    push('identity', c.completeness === 'partial' ? 'note' : 'review', [
      { kind: 'observation', source_id: id, observation_id: c.snapshot_id },
    ]);
    return findings;
  }

  if (placement ? clients.length : direct ? employers.length || operators.length : clients.length) {
    return findings;
  }
  if (!direct && !placement) {
    const others = employers.filter((p) => !isOperator(p));
    if (others.length && source.role !== 'staffing_supplier') return findings;
    // A staffing supplier's "employer" may only run payroll; a recruiter naming itself may be
    // hiring for itself. Neither is settled by the text.
    const unsettled =
      source.role === 'staffing_supplier'
        ? others
        : c.hiring_for
          ? []
          : employers.filter((p) => partyKeys(c, 'publisher').has(p.key));
    if (unsettled.length) {
      push('identity', 'review', quote(...unsettled.map((p) => p.spans)));
      return findings;
    }
  }

  const here: EvidenceRef[] = [
    { kind: 'observation', source_id: id, observation_id: c.snapshot_id },
  ];
  if (original && c.linked_original) {
    const link = quote([c.linked_original.evidence]);
    // An original nobody could read is a gap to recover, not a concealment.
    if (!original.capture) return [{ code: 'incomplete', effect: 'review', evidence: link }];
    const theirs = screenParties(original.source, original.capture, placement, null);
    const evidence = [...link, ...theirs.flatMap((f) => f.evidence)];
    if (theirs.some((f) => f.effect === 'reject')) {
      return [{ code: 'undisclosed', effect: 'reject', evidence }];
    }
    return theirs.length ? [{ code: 'identity', effect: 'review', evidence }] : [];
  }
  if (c.completeness !== 'complete') return [{ code: 'identity', effect: 'note', evidence: here }];
  if (direct && !placement) {
    const absences = c.absences.filter((a) => a.topic === 'employer');
    return [{ code: 'identity', effect: 'review', evidence: absent(id, absences) }];
  }
  // Omission is proven only by the range read for the party this listing still had to name.
  const topic =
    placement || source.role === 'staffing_supplier' || employers.length
      ? 'end_client'
      : 'employer';
  const absences = c.absences.filter((a) => a.topic === topic);
  return absences.length
    ? [{ code: 'undisclosed', effect: 'reject', evidence: absent(id, absences) }]
    : [{ code: 'identity', effect: 'review', evidence: here }];
}
