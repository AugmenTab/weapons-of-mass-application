import { describe, expect, it } from 'vitest';
import { canWaive, effective, type DatedDecision } from '../../src/evaluation';
import { fact, GOOD, run } from './post';

const r = run({
  lines: [
    ...GOOD,
    ['WebKitUI by hand.', fact.tech('WebKitUI', 'hand_coding')],
    ['VueKit.', fact.tech('VueKit', 'in_use')],
  ],
});
const waive = (points: string[], over: Partial<DatedDecision> = {}): DatedDecision => ({
  decision: 'waive',
  points,
  rationale: 'x',
  expires_on: null,
  decided_on: '2026-12-01',
  ...over,
});
const on = '2026-12-21';

describe('owner decisions', () => {
  it('waive only the named points, for as long as they were given', () => {
    const veto = 'vetoed_hand_coding:WebKitUI';
    const stack = 'who_implements_unknown:VueKit';
    expect(effective(r, [], on)).toMatchObject({ action: 'reject', waived: [] });
    expect(effective(r, [waive([veto])], on)).toMatchObject({ action: 'review', waived: [veto] });
    expect(effective(r, [waive([veto, stack])], on).action).toBe('continue');
    expect(effective(r, [waive(['vetoed_hand_coding'])], on).action).toBe('reject');
    expect(effective(r, [waive([veto], { expires_on: on })], on).action).toBe('reject');
    expect(effective(r, [waive([veto], { decided_on: '2027-01-01' })], on).action).toBe('reject');
    expect(effective(r, [waive([], { decision: 'skip' })], on).action).toBe('skipped');
    expect(r.action).toBe('reject');
  });
  it('cannot supply evidence, meet a requirement or clear the early screen', () => {
    const partial = run({ lines: GOOD, over: { completeness: 'partial' } });
    const codes = partial.sources[0]!.findings.map((f) => f.code);
    expect(effective(partial, [waive(codes)], on).action).toBe('review');
    const short = run({
      lines: [...GOOD, ['5 years of Python.', fact.need(fact.years('Python', 60))]],
    });
    expect(short.sources[0]!.findings.filter(canWaive)).toEqual([]);
    expect(effective(short, [waive(['time_short'])], on).action).toBe('reject');
  });
});
