import {
  SCREENING_RULESET,
  SCREENING_SCHEMA,
  screeningDigest,
  type Capture,
  type Duty,
  type Observation,
  type PartyStatement,
  type Residence,
  type ScreeningPolicy,
  type ScreeningRequest,
  type ScreeningSource,
  type SourceRole,
  type Span,
} from '../../src/screening';

/**
 * Builds synthetic listings: every fact becomes a line of text plus the span that cites it, so the
 * production function always receives evidence it can check. Knows nothing about expected results.
 */

type Obligation = Duty['statements'][number]['obligation'];
type Attendance = Duty['statements'][number]['attendance'];
type Mode = Capture['location']['employer'][number]['mode'];
type SeniorityName = NonNullable<Capture['titles']['role']>['seniority'];

export interface DutyFact {
  kind: Duty['kind'];
  /** One [obligation, attendance, wording] per statement about the duty. */
  says: [Obligation, Attendance, string][];
}
export interface ListingFacts {
  source_id?: string;
  snapshot_id?: string;
  sequence?: number;
  form?: Capture['form'];
  completeness?: Capture['completeness'];
  advertised?: [SeniorityName, string] | null;
  role?: [SeniorityName, string] | null;
  parties?: (
    | { role: PartyStatement['role']; name: string }
    | { role: 'employer' | 'end_client'; withheld: string }
    | { role: 'employer' | 'end_client'; hint: 'logo' | 'guess' | 'generic_description' }
  )[];
  hiring_for?: 'own_team' | 'client' | 'unclear' | null;
  link?: { source_id: string; url: string } | null;
  duties?: DutyFact[];
  labels?: Mode[];
  location?: { mode: Mode; residence: Residence }[];
  pay?: string;
  /** Uncited text, such as instructions a listing might try to smuggle in. */
  extra?: string;
}

export const REMOTE_OK: NonNullable<ListingFacts['location']> = [
  { mode: 'remote', residence: { rule: 'including', states: ['OH', 'OR'] } },
];

export function at(sequence: number): string {
  return new Date(Date.UTC(2026, 11, 1, 12, sequence)).toISOString();
}

export function listing(facts: ListingFacts = {}): Capture {
  const f = {
    source_id: 'src-1',
    sequence: 1,
    form: 'listing' as const,
    completeness: 'complete' as const,
    advertised: ['unstated', 'Engineer'] as [SeniorityName, string] | null,
    role: ['unstated', 'Engineer'] as [SeniorityName, string] | null,
    parties: [{ role: 'employer', name: 'Juniper Example' }] as NonNullable<
      ListingFacts['parties']
    >,
    duties: [] as DutyFact[],
    location: REMOTE_OK,
    ...facts,
  };
  const snapshot_id = f.snapshot_id ?? `${f.source_id}.v${f.sequence}`;
  let text = '';
  const sections: Capture['sections'] = [];
  const line = (name: Capture['sections'][number]['name'], prefix: string, cited: string): Span => {
    const start = text.length + prefix.length;
    sections.push({ name, start: text.length, end: start + cited.length });
    text += `${prefix}${cited}\n`;
    return { snapshot_id, start, end: start + cited.length };
  };

  const title = (label: string, t: [SeniorityName, string] | null) =>
    t && { seniority: t[0], evidence: [line('title', label, t[1])] };
  const titles = {
    advertised: title('Headline: ', f.advertised),
    role: title('Role: ', f.role),
  };
  const parties = f.parties.map((p): PartyStatement => {
    if ('hint' in p) return { disclosure: 'hint', role: p.role, basis: p.hint };
    if ('withheld' in p) {
      const evidence = [line('party', '', p.withheld)];
      return { disclosure: 'withheld', role: p.role, evidence };
    }
    const evidence = [line('party', `${p.role}: `, p.name)];
    return { disclosure: 'named', role: p.role, name: p.name, evidence };
  });
  const hiring_for = f.hiring_for
    ? { value: f.hiring_for, evidence: [line('party', 'Hiring for: ', f.hiring_for)] }
    : null;
  const linked_original = f.link
    ? { source_id: f.link.source_id, evidence: line('destination', 'Original: ', f.link.url) }
    : null;
  if (f.pay) line('pay', 'Pay: ', f.pay);
  const labels = (f.labels ?? []).map((mode) => ({
    mode,
    evidence: [line('other', 'Badge: ', mode)],
  }));
  const employer = f.location.map((l) => {
    const states = 'states' in l.residence ? ` ${l.residence.states.join(', ')}` : '';
    const wording = `${l.mode}, residence ${l.residence.rule}${states}`;
    return { ...l, evidence: [line('location', 'Location: ', wording)] };
  });
  line('description', '', 'Build and run internal software.');
  const duties = f.duties.map((d) => ({
    kind: d.kind,
    statements: d.says.map(([obligation, attendance, wording]) => ({
      obligation,
      attendance,
      cadence: 'not_stated' as const,
      location: null,
      evidence: [line('description', '- ', wording)],
    })),
  }));
  if (f.extra) line('description', '', f.extra);

  const inspected = { snapshot_id, start: 0, end: text.length };
  const stated = (role: string) => parties.some((p) => p.role === role && p.disclosure !== 'hint');
  const absences: Capture['absences'] = [];
  if (f.completeness === 'complete') {
    if (!stated('employer')) absences.push({ topic: 'employer', inspected });
    if (!stated('end_client')) absences.push({ topic: 'end_client', inspected });
    if (!duties.length) absences.push({ topic: 'duties', inspected });
    if (!employer.length) absences.push({ topic: 'location', inspected });
  }
  return {
    kind: 'capture',
    source_id: f.source_id,
    snapshot_id,
    sequence: f.sequence,
    observed_at: at(f.sequence),
    method: 'page',
    form: f.form,
    completeness: f.completeness,
    text,
    sha256: screeningDigest(text),
    sections,
    parties,
    hiring_for,
    linked_original,
    titles,
    duties,
    location: { labels, employer },
    absences,
  };
}

export function failure(
  outcome: 'not_found' | 'blocked' | 'empty' | 'error',
  sequence = 1,
  source_id = 'src-1',
): Observation {
  const attempt_id = `${source_id}.t${sequence}`;
  return {
    kind: 'failure',
    source_id,
    attempt_id,
    sequence,
    observed_at: at(sequence),
    method: 'page',
    outcome,
  };
}

export function closure(sequence: number, source_id = 'src-1'): Observation {
  const text = 'This position is no longer accepting applications.';
  const snapshot_id = `${source_id}.c${sequence}`;
  return {
    kind: 'closure',
    source_id,
    snapshot_id,
    sequence,
    observed_at: at(sequence),
    method: 'page',
    text,
    sha256: screeningDigest(text),
    statement: { snapshot_id, start: 0, end: text.length },
  };
}

export function source(
  role: SourceRole,
  observations: Observation[],
  source_id = 'src-1',
): ScreeningSource {
  const locator = { kind: 'url' as const, value: `https://${source_id}.example/jobs/1` };
  return { source_id, locator, role, observations };
}

export const POLICY: ScreeningPolicy = {
  ruleset: SCREENING_RULESET,
  revision: 'synthetic-1',
  exclusions: { undisclosed_party: true, unrelated_labor: true },
  remote: { required: true, home: 'OH', portability: ['OR'] },
};

export function request(
  sources: ScreeningSource[],
  over: Partial<ScreeningRequest> = {},
): ScreeningRequest {
  return {
    schema: SCREENING_SCHEMA,
    policy: POLICY,
    opportunity: { type: 'employment', variant: 'primary', engagement: 'employee' },
    sources,
    ...over,
  };
}
