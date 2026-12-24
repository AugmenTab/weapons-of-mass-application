import { describe, expect, it } from 'vitest';
import {
  checkExtraction,
  Extraction,
  projectPilot,
  uncoveredPassages,
  type PilotScenario,
} from '../../src/evaluation';
import { build, fact, GOOD, run, type Line } from './post';

describe('extraction checks', () => {
  const codes = (over: Partial<Extraction>) => {
    const b = build({
      lines: [...GOOD, ['A 😀 b.', fact.need(fact.years('X', 12), 'required', 'r1')]],
    });
    return checkExtraction(b.supplied.text, { ...b.extraction, ...over }).map((i) => i.code);
  };
  const group = (id: string, members: string[]) => ({
    id,
    op: 'any' as const,
    strength: 'required' as const,
    members,
  });
  it('accepts a good one and names each problem without quoting', () => {
    expect(codes({})).toEqual([]);
    expect(codes({ groups: [group('g', ['nope'])] })).toEqual(['unknown_member']);
    expect(codes({ groups: [group('g', ['r1']), group('h', ['r1'])] })).toEqual([
      'member_of_two_groups',
    ]);
    expect(codes({ groups: [group('g', ['h']), group('h', ['g'])] })).toEqual([
      'circular_group',
      'circular_group',
    ]);
    expect(codes({ groups: [group('r1', ['a1'])] })).toEqual(['duplicate_id', 'unknown_member']);
    expect(codes({ form: 'summary' })).toEqual(['summary_not_complete']);
    expect(codes({ ignored: [{ start: 0, end: 99999 }] })).toEqual(['invalid_span']);
  });
  it('never splits a character', () => {
    const b = build({ lines: [...GOOD, ['A 😀 b.', fact.need(fact.years('X', 12))]] });
    const at = b.supplied.text.indexOf('😀');
    expect(
      checkExtraction(b.supplied.text, {
        ...b.extraction,
        ignored: [{ start: 0, end: at + 1 }],
      }).map((i) => i.code),
    ).toEqual(['invalid_span']);
  });
});

describe('what a fact accounts for', () => {
  const text =
    'We use Haskell. Weekend shifts are required.\r\n😀 — \n  Second line, all of it.  \n';
  const at = (words: string) => {
    const start = text.indexOf(words);
    return { start, end: start + words.length };
  };
  const left = (...words: string[]) =>
    uncoveredPassages(text, { annotations: [], ignored: words.map(at) }).map((r) =>
      text.slice(r.start, r.end),
    );
  it('is the words it cites, and nothing else on the line', () => {
    expect(left()).toEqual([
      'We use Haskell. Weekend shifts are required.',
      'Second line, all of it.',
    ]);
    expect(left('Haskell')).toEqual([
      'We use',
      '. Weekend shifts are required.',
      'Second line, all of it.',
    ]);
    expect(left('We use Haskell.', 'Second line')).toEqual([
      'Weekend shifts are required.',
      ', all of it.',
    ]);
    // Overlapping and nested citations count once.
    expect(left('use Haskell. Weekend', 'Haskell', text.trim())).toEqual([]);
  });
  it('an unrelated clause beside a fact keeps the lead in review, and is named', () => {
    const line = 'We use Haskell. Weekend shifts are required.';
    const p = { lines: [...GOOD, [line, fact.tech('Haskell', 'in_use')] as Line] };
    const b = build(p);
    const annotations = structuredClone(b.extraction.annotations);
    const start = b.supplied.text.indexOf('We use Haskell.');
    annotations.at(-1)!.evidence = [{ start, end: start + 15 }];
    const r = run({ ...p, over: { annotations } });
    expect(run(p).action).toBe('continue');
    expect([r.action, r.review]).toEqual(['review', 'investigate']);
    const f = r.sources[0]!.findings.find((q) => q.code === 'passages_not_read')!;
    expect(f.evidence.map((e) => b.supplied.text.slice(e.start, e.end))).toEqual([
      'Weekend shifts are required.',
    ]);
  });
});

describe('pilot projection', () => {
  const s = (
    over: Partial<PilotScenario> = {},
    hours: Partial<PilotScenario['hours']> = {},
  ): PilotScenario => ({
    name: 'base',
    attempted: '20',
    accepted: '20',
    price_per_unit: '250',
    compute_per_attempt: '3',
    platform_fees: '0',
    rework_cost: '0',
    other_costs: '0',
    ...over,
    hours: {
      review_per_attempt: '0.25',
      rework: '0',
      acquisition: '0',
      support: '0',
      maintenance: '2',
      setup: '12',
      ...hours,
    },
  });
  const go = (x: PilotScenario) =>
    projectPilot({ currency: 'USD', period: 'month', scenarios: [x] })[0]!;
  it('the worked example', () => {
    expect(go(s())).toMatchObject({
      net: '4940.00',
      first_period: { hours: '19.00', per_hour: '260.00' },
      recurring: { hours: '7.00', per_hour: '705.71' },
      problems: [],
    });
    expect(go(s({ accepted: '15' })).net).toBe('3690.00');
  });
  it('is exact, keeps unknowns unknown, and flags what cannot be divided', () => {
    expect(
      go(s({ attempted: '3', accepted: '3', price_per_unit: '0.1', compute_per_attempt: '0' })).net,
    ).toBe('0.30');
    expect(go(s({ platform_fees: null }))).toMatchObject({
      revenue: '5000.00',
      net: null,
      recurring: { hours: '7.00', per_hour: null },
      problems: ['unknown_inputs'],
    });
    expect(go(s({}, { review_per_attempt: '0', maintenance: '0' }))).toMatchObject({
      recurring: { hours: '0.00', per_hour: null },
      problems: ['no_hours'],
    });
    expect(go(s({ accepted: '0' })).net).toBe('-60.00');
    expect(go(s({ accepted: '21' })).problems).toEqual(['accepted_exceeds_attempted']);
  });
});
