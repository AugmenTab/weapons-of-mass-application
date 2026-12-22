import { afterAll, describe, expect, it } from 'vitest';
import { screenVacancy, type ScreeningRequest, type SourceDecision } from '../../src/screening';
import compact from '../fixtures/screening/disclosure-and-duties.json';
import evidence from '../fixtures/screening/evidence.json';
import { expandCompact, expandEvidence, type EvidenceCase } from './expand';

/** Which reasons are about one listing and which about the opening, stated independently. */
const SCOPES: Record<string, string> = {
  undisclosed: 'source',
  identity: 'source',
  incomplete: 'source',
  unrelated: 'role',
  remote: 'role',
  engagement: 'role',
  obligation: 'role',
  attendance: 'role',
  remote_unconfirmed: 'role',
  unavailable: 'source',
  seniority: 'source',
};

interface Expected {
  status: string;
  reasons: string[];
  next_step: string;
  unresolved?: string[];
  later_checks?: string[];
  warnings?: { code: string; states: string[] }[];
  /** Sequence number of the retained complete capture. */
  last_complete?: number;
  latest_retrieval?: string;
  vacancy?: string;
  history?: { sequence: number; status: string; reasons: string[]; superseded: boolean }[];
}

function replay(input: ScreeningRequest): SourceDecision {
  const before = structuredClone(input);
  const result = screenVacancy(input);
  if (!result.ok) throw new Error(JSON.stringify(result.issues));
  expect(input).toEqual(before);
  expect(screenVacancy(structuredClone(input))).toEqual(result);
  return result.decisions.find((d) => d.source_id === 'src-1')!;
}

function check(input: ScreeningRequest, expected: Expected): SourceDecision {
  const d = replay(input);
  expect({
    status: d.status,
    reasons: d.reasons.map((r) => r.code),
    next_step: d.next_step,
    unresolved: d.unresolved.map((r) => r.code),
    later_checks: d.later_checks,
  }).toEqual({
    status: expected.status,
    reasons: expected.reasons,
    next_step: expected.next_step,
    unresolved: expected.unresolved ?? [],
    later_checks: expected.later_checks ?? [],
  });
  expect(d.warnings.map(({ code, states }) => ({ code, states }))).toEqual(expected.warnings ?? []);
  for (const r of d.reasons) {
    expect(r.scope).toBe(SCOPES[r.code]);
    if (r.code !== 'engagement') expect(r.evidence.length).toBeGreaterThan(0);
  }
  return d;
}

/** `pnpm screening:replay` prints what each scenario decided; ordinary test runs stay quiet. */
const traces: string[] = [];
function trace(id: string, d: SourceDecision) {
  const codes = (list: SourceDecision['reasons']) => list.map((r) => r.code).join('+') || '-';
  const open = d.unresolved.length ? ` (open: ${codes(d.unresolved)})` : '';
  traces.push(`${id}  ${d.status.padEnd(12)}  ${codes(d.reasons)}${open}  -> ${d.next_step}`);
}
afterAll(() => {
  if (process.env.WOMA_SCREENING_TRACE !== '1') return;
  const tally = new Map<string, number>();
  for (const t of traces) {
    const status = t.split(/\s+/)[1]!;
    tally.set(status, (tally.get(status) ?? 0) + 1);
  }
  const counts = [...tally].map(([status, n]) => `${n} ${status}`).join(', ');
  process.stdout.write(`\n${traces.join('\n')}\n${traces.length} scenarios: ${counts}\n\n`);
});

describe('disclosure, duty and attendance scenarios', () => {
  it.each(compact.cases)('$id $title', (c) => {
    trace(c.id, check(expandCompact(c), c.expected));
  });
  it('covers all 28', () => {
    expect(new Set(compact.cases.map((c) => c.id)).size).toBe(28);
  });
});

describe('title, location and history scenarios', () => {
  it.each(evidence.cases as ({ id: string; title: string; expected: Expected } & EvidenceCase)[])(
    '$id $title',
    (c) => {
      const input = expandEvidence(c);
      const d = check(input, c.expected);
      trace(c.id, d);
      const { last_complete, latest_retrieval, vacancy, history } = c.expected;
      if (vacancy) expect(d.vacancy).toBe(vacancy);
      if (latest_retrieval) expect(d.latest_retrieval?.outcome).toBe(latest_retrieval);
      if (last_complete) expect(d.last_complete?.sequence).toBe(last_complete);
      if (history) {
        const kept = d.history.map(({ sequence, status, reasons, superseded }) => ({
          sequence,
          status,
          reasons,
          superseded,
        }));
        expect(kept).toEqual(history);
      }
      // Each retained capture is still the exact text that was supplied.
      const digests = input.sources[0]!.observations.flatMap((o) =>
        o.kind === 'capture' ? [o.sha256] : [],
      );
      for (const h of d.history) expect(digests).toContain(h.sha256);
    },
  );
  it('covers all 16', () => {
    expect(new Set(evidence.cases.map((c) => c.id)).size).toBe(16);
  });
});
