import { createHash } from 'node:crypto';
import {
  EXTRACTION_SCHEMA,
  type Annotation,
  type Extraction,
  type LeadContext,
  type RequirementGroup,
} from '../../src/evaluation';
import { toCapture } from '../../src/evaluation/capture';
import { evaluateLead, type EvaluateInput } from '../../src/evaluation/engine';
import { parseItems, SECTIONS, type SectionItems } from '../../src/owner-profile';
import type { SourceRole } from '../../src/screening';

/** Builds synthetic postings line by line: each fact cites the line it was written on. */
export type Fact = Annotation extends infer A
  ? A extends Annotation
    ? Omit<A, 'id' | 'evidence'> & { id?: string }
    : never
  : never;
export type Line = string | [string, ...Fact[]];

export interface Post {
  source_id?: string;
  role?: SourceRole;
  url?: string;
  lines: Line[];
  groups?: RequirementGroup[];
  over?: Partial<Extraction>;
}

const f = <T extends Fact>(x: T): Fact => x;
export const fact = {
  title: (seniority: 'mid' | 'senior' | 'junior' | 'unstated' = 'unstated') =>
    f({ kind: 'title', where: 'role', seniority }),
  employer: (name: string) => f({ kind: 'party', role: 'employer', name }),
  remote: f({ kind: 'location', mode: 'remote', residence: { rule: 'including', states: ['OH'] } }),
  tech: (
    name: string,
    demand: 'in_use' | 'hand_coding' | 'learning' | 'independent_repair',
    strength: 'required' | 'preferred' | 'unclear' = 'required',
  ) => f({ kind: 'technology', name, demand, strength }),
  ai: (
    fact: Extract<Annotation, { kind: 'workflow' }>['fact'],
    value: 'yes' | 'no' | 'unclear' = 'yes',
  ) => f({ kind: 'workflow', fact, value }),
  need: (
    needs: Extract<Annotation, { kind: 'requirement' }>['needs'],
    strength: 'required' | 'preferred' | 'unclear' = 'required',
    id?: string,
  ) => f({ kind: 'requirement', needs, strength, ...(id ? { id } : {}) }),
  years: (
    competency: string | null,
    months: number,
    wording: 'at_least' | 'typical' = 'at_least',
  ) => ({ test: 'experience', competency, months, wording }) as const,
  load: (
    what: Extract<Annotation, { kind: 'workload' }>['what'],
    value: number | null,
    obligation: 'required' | 'optional' | 'unclear' = 'required',
  ) => f({ kind: 'workload', what, value, obligation }),
  pay: (min: string | null, max: string | null, top: 'maximum' | 'target' = 'target') =>
    f({
      kind: 'pay',
      min,
      max,
      currency: 'USD',
      basis: 'base',
      period: 'year',
      top,
      location: null,
    }),
};

export const GOOD: Line[] = [
  ['Internal Tools Engineer', fact.title()],
  ['Company: Juniper Example', fact.employer('Juniper Example')],
  ['Fully remote. Ohio residents are eligible.', fact.remote],
];

export function build(p: Post) {
  const source_id = p.source_id ?? 'src-1';
  let text = '';
  const annotations: Annotation[] = [];
  const ignored: Extraction['ignored'] = [];
  for (const l of p.lines) {
    const [line, ...facts] = typeof l === 'string' ? [l] : l;
    const at = { start: text.length, end: text.length + line.length };
    text += `${line}\n`;
    if (!facts.length) ignored.push(at);
    for (const x of facts) {
      let evidence = at;
      if (x.kind === 'original_link') {
        const start = at.start + line.indexOf('http');
        evidence = { start, end: at.end };
      }
      annotations.push({
        id: `a${annotations.length + 1}`,
        ...x,
        evidence: [evidence],
      } as Annotation);
    }
  }
  const extraction: Extraction = {
    schema: EXTRACTION_SCHEMA,
    method: 'manual',
    producer: null,
    reviewed: true,
    form: 'listing',
    completeness: 'complete',
    annotations,
    groups: p.groups ?? [],
    ignored,
    ...p.over,
  };
  const supplied = {
    source_id,
    snapshot_id: `${source_id}.v1`,
    sequence: 1,
    observed_at: '2026-12-20T12:00:00Z',
    method: 'manual' as const,
    text,
    sha256: createHash('sha256').update(text).digest('hex'),
  };
  return { p, source_id, extraction, supplied };
}

const known = { state: 'stated', confidence: 'documented', sources: [] };
const paid = (competency: string, start: string, end: string | null, over = {}) => ({
  ...known,
  id: competency.toLowerCase(),
  kind: 'experience',
  competency,
  basis: 'paid_production',
  authorship: 'independent',
  periods: [{ start, end }],
  ...over,
});

/** A fictional owner. */
export function profile(over: Partial<Record<keyof SectionItems, unknown[]>> = {}): SectionItems {
  const base: Record<string, unknown[]> = {
    facts: [
      {
        ...known,
        id: 'job',
        kind: 'employment',
        organization: 'Example Mill',
        title: 'Engineer',
        arrangement: 'salaried',
        engineering: true,
        employed: { start: '2020-01', end: '2025-08' },
        active: [{ start: '2020-01', end: '2025-01' }],
      },
      paid('Haskell', '2020-01-01', '2025-01-01'),
      paid('Python', '2024-01-01', '2024-06-01'),
    ],
    preferences: [
      { ...known, id: 'home', kind: 'location', fully_remote: true, home: 'OH', portability: [] },
      { ...known, id: 'out', kind: 'exclusions', undisclosed_party: true, unrelated_labor: true },
      {
        ...known,
        id: 'webkit',
        kind: 'stack',
        technology: 'WebKitUI',
        interest: 'unwanted',
        veto_hand_coding: true,
        veto_required_learning: true,
      },
      {
        ...known,
        id: 'hs',
        kind: 'stack',
        technology: 'Haskell',
        interest: 'preferred',
        veto_hand_coding: false,
        veto_required_learning: false,
      },
    ],
    answers: [],
    principles: [],
    employers: [],
    commercial: [],
    ...over,
  };
  return Object.fromEntries(
    SECTIONS.map((s) => [s, parseItems(s, base[s])]),
  ) as unknown as SectionItems;
}
export const EMPLOYEE: LeadContext = {
  type: 'employment',
  variant: 'primary',
  engagement: 'employee',
  channel: 'direct',
};

export const CONSULT: LeadContext = {
  type: 'consulting',
  variant: null,
  engagement: 'scoped_work',
  channel: 'direct',
};

export function input(
  posts: Post | Post[],
  over: Partial<EvaluateInput> & { items?: SectionItems } = {},
): EvaluateInput {
  const built = (Array.isArray(posts) ? posts : [posts]).map(build);
  const byUrl = new Map(built.flatMap((b) => (b.p.url ? [[b.p.url, b.source_id] as const] : [])));
  const { items, ...rest } = over;
  return {
    lead: EMPLOYEE,
    sources: built.map((b) => ({
      source_id: b.source_id,
      locator: b.p.url ? { kind: 'url', value: b.p.url } : { kind: 'key', value: b.source_id },
      role: b.p.role ?? 'self_hiring_employer',
      observations: [toCapture(b.supplied, b.extraction, byUrl)],
    })),
    extractions: Object.fromEntries(built.map((b) => [b.supplied.snapshot_id, b.extraction])),
    profile: {
      as_of: '2026-12-21',
      items: items ?? profile(),
      revisions: Object.fromEntries(
        SECTIONS.map((s) => [s, `${s}-r1`]),
      ) as EvaluateInput['profile']['revisions'],
    },
    duplicate: null,
    ...rest,
  };
}
export const run = (posts: Post | Post[], over: Parameters<typeof input>[1] = {}) =>
  evaluateLead(input(posts, over));

/** What decided: every finding that is not merely shown. */
export const why = (r: ReturnType<typeof run>, source = 0) =>
  r.sources[source]!.findings.filter((x) => x.effect !== 'note' && x.effect !== 'verify').map(
    (x) => x.code,
  );
