import type { Capture, Duty, Span } from '../screening/contract';
import {
  looksCut,
  uncoveredPassages,
  unmappedLines,
  type Annotation,
  type Extraction,
  type Range,
} from './extraction';
import { EVALUATION_RULESET, since, type EvaluationRuleset } from './result';

export interface SuppliedText {
  source_id: string;
  snapshot_id: string;
  sequence: number;
  observed_at: string;
  method: 'page' | 'api' | 'email' | 'manual';
  text: string;
  sha256: string;
}

type Of<K extends Annotation['kind']> = Extract<Annotation, { kind: K }>;

const SECTION: Partial<Record<Annotation['kind'], Capture['sections'][number]['name']>> = {
  title: 'title',
  party: 'party',
  party_withheld: 'party',
  hiring_for: 'party',
  original_link: 'destination',
  pay: 'pay',
  location: 'location',
  location_badge: 'other',
};

/**
 * What stands between a reading and a complete one. This is the only place where the text itself is
 * looked at after a person has read it, and it can only hold a lead back.
 */
export function readingGaps(
  text: string,
  x: Extraction,
  ruleset: EvaluationRuleset,
): { unread: Range[]; cut: boolean } {
  const unread = ruleset === 'evaluation/1' ? unmappedLines(text, x) : uncoveredPassages(text, x);
  return { unread, cut: looksCut(text) };
}

/**
 * The 02R capture for one text and what was read in it. Declaring a text complete says the whole
 * of it was read: topics nobody annotated become omissions over the full range, and never facts.
 */
export function toCapture(
  t: SuppliedText,
  x: Extraction,
  sourceByUrl: ReadonlyMap<string, string> = new Map(),
  ruleset: EvaluationRuleset = EVALUATION_RULESET,
): Capture {
  const span = (r: Range): Span => ({ snapshot_id: t.snapshot_id, start: r.start, end: r.end });
  const cite = (a: Annotation) => a.evidence.map(span);
  const all = <K extends Annotation['kind']>(kind: K) =>
    x.annotations.filter((a): a is Of<K> => a.kind === kind);
  const title = (where: 'advertised' | 'role') => {
    const a = all('title').find((q) => q.where === where);
    return a ? { seniority: a.seniority, evidence: cite(a) } : null;
  };
  // Contradictory statements about one kind of duty stay together, as 02R expects.
  const duties = new Map<string, Duty>();
  for (const a of all('duty')) {
    const d = duties.get(a.duty) ?? { kind: a.duty, statements: [] };
    d.statements.push({
      obligation: a.obligation,
      attendance: a.attendance,
      cadence: a.cadence,
      location: a.location,
      evidence: cite(a),
    });
    duties.set(a.duty, d);
  }
  const link = all('original_link')[0]?.evidence[0];
  const target = link && sourceByUrl.get(t.text.slice(link.start, link.end));
  const hiring = all('hiring_for')[0];
  const parties: Capture['parties'] = [
    ...all('party').map((a) => ({
      disclosure: 'named' as const,
      role: a.role,
      name: a.name,
      evidence: cite(a),
    })),
    ...all('party_withheld').map((a) => ({
      disclosure: 'withheld' as const,
      role: a.role,
      evidence: cite(a),
    })),
  ];
  // What only a field of the board says counts here where it speaks against the job. Otherwise it is
  // a label like any other. Beside a statement about an office it stands against that one, and both
  // are kept.
  const attended = all('location').some((a) => a.mode === 'hybrid' || a.mode === 'onsite');
  const label = (a: Extract<Annotation, { kind: 'location' }>) =>
    !attended && a.board === true && a.mode === 'remote' && a.residence.rule !== 'outside_us';
  const employer = all('location')
    .filter((a) => !label(a))
    .map((a) => ({ mode: a.mode, residence: a.residence, evidence: cite(a) }));

  // Unread passages, no title or a cut-off end mean the text was not fully accounted for, whatever
  // was declared. Both the early screen and the later checks go by this.
  const titled = title('advertised') !== null || title('role') !== null;
  const { unread, cut } = readingGaps(t.text, x, ruleset);
  const gaps = !titled || unread.length > 0 || (cut && since(ruleset, 4));
  const completeness = x.completeness === 'complete' && gaps ? 'partial' : x.completeness;
  const whole = { snapshot_id: t.snapshot_id, start: 0, end: t.text.length };
  const stated = (role: string) => parties.some((p) => p.role === role);
  const absences: Capture['absences'] =
    completeness !== 'complete'
      ? []
      : [
          ...(stated('employer') ? [] : [{ topic: 'employer' as const, inspected: whole }]),
          ...(stated('end_client') ? [] : [{ topic: 'end_client' as const, inspected: whole }]),
          ...(duties.size ? [] : [{ topic: 'duties' as const, inspected: whole }]),
          ...(employer.length ? [] : [{ topic: 'location' as const, inspected: whole }]),
        ];
  return {
    kind: 'capture',
    source_id: t.source_id,
    sequence: t.sequence,
    observed_at: t.observed_at,
    method: t.method,
    snapshot_id: t.snapshot_id,
    text: t.text,
    sha256: t.sha256,
    form: x.form,
    completeness,
    sections: [
      ...x.annotations.flatMap((a) => {
        const name = SECTION[a.kind];
        return name ? a.evidence.map((r) => ({ name, start: r.start, end: r.end })) : [];
      }),
      { name: 'description' as const, start: 0, end: t.text.length },
    ].slice(0, 200),
    parties,
    hiring_for: hiring ? { value: hiring.value, evidence: cite(hiring) } : null,
    linked_original:
      link && target && target !== t.source_id ? { source_id: target, evidence: span(link) } : null,
    titles: { advertised: title('advertised'), role: title('role') },
    duties: [...duties.values()],
    location: {
      labels: [...all('location_badge'), ...all('location').filter(label)]
        .slice(0, 20)
        .map((a) => ({ mode: a.mode, evidence: cite(a) })),
      employer,
    },
    absences,
  };
}
