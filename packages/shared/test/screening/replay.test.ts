import { describe, expect, it } from 'vitest';
import { screenVacancy, type ScreeningRequest, type SourceDecision } from '../../src/screening';
import compact from '../fixtures/screening/disclosure-and-duties.json';
import { expandCompact } from './expand';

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
};

interface Expected {
  status: string;
  reasons: string[];
  next_step: string;
  unresolved?: string[];
  later_checks?: string[];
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
  for (const r of d.reasons) {
    expect(r.scope).toBe(SCOPES[r.code]);
    if (r.code !== 'engagement') expect(r.evidence.length).toBeGreaterThan(0);
  }
  return d;
}

describe('disclosure, duty and attendance scenarios', () => {
  it.each(compact.cases)('$id $title', (c) => {
    check(expandCompact(c), c.expected);
  });
  it('covers all 28', () => {
    expect(new Set(compact.cases.map((c) => c.id)).size).toBe(28);
  });
});
