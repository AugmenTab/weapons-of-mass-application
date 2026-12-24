import { describe, expect, it } from 'vitest';
import type { Extraction } from '../../src/evaluation';
import { evaluateLead, type EvaluateInput } from '../../src/evaluation/engine';
import { withFloor } from './floor';
import { fact, GOOD, input, type Line, type Post } from './post';

/** Several looks at one listing, oldest first. */
function looks(
  posts: Omit<Post, 'source_id'>[],
  over: Parameters<typeof input>[1] = {},
): EvaluateInput {
  const each = posts.map((p) => input(p, over));
  const id = (i: number) => `src-1.v${i + 1}`;
  const source = each[0]!.sources[0]!;
  return {
    ...each[0]!,
    sources: [
      {
        ...source,
        observations: each.map((e, i) =>
          JSON.parse(
            JSON.stringify({ ...e.sources[0]!.observations[0]!, sequence: i + 1 }).replaceAll(
              'src-1.v1',
              id(i),
            ),
          ),
        ),
      },
    ],
    extractions: Object.fromEntries(each.map((e, i) => [id(i), e.extractions['src-1.v1']!])),
  };
}
const HAND: Line = [
  'You write every WebKitUI screen by hand.',
  fact.tech('WebKitUI', 'hand_coding'),
];
const part: Partial<Extraction> = { completeness: 'partial' };
const good = { lines: GOOD };
const goodPart = { lines: GOOD, over: part };
const veto = { lines: [...GOOD, HAND], over: part };
const rejects = (e: EvaluateInput) => {
  const r = evaluateLead(e);
  return [
    r.action,
    r.sources[0]!.findings.filter((f) => f.effect === 'reject').map((f) => [
      f.code,
      ...f.evidence.map((q) => q.snapshot_id),
    ]),
  ];
};
const kept = (at: string) => ['reject', [['vetoed_hand_coding', at]]];

describe('a checked reason to reject stands until a complete text replaces it', () => {
  it('a later partial copy without it, or several', () => {
    expect(rejects(looks([veto, goodPart]))).toEqual(kept('src-1.v1'));
    expect(rejects(looks([veto, goodPart, goodPart]))).toEqual(kept('src-1.v1'));
  });
  it('a partial copy with it after a complete text without it', () => {
    const e = looks([good, veto]);
    expect(rejects(e)).toEqual(kept('src-1.v2'));
    // The complete text is still the one the rest is read from.
    expect(evaluateLead(e).sources[0]!.snapshot_id).toBe('src-1.v1');
    expect(rejects(looks([good, veto, goodPart]))).toEqual(kept('src-1.v2'));
  });
  it('a later complete text lifts it, unless it is cut off or not fully read', () => {
    expect(rejects(looks([veto, good]))).toEqual(['continue', []]);
    expect(rejects(looks([good, veto, good]))).toEqual(['continue', []]);
    const cut = { lines: [...GOOD, 'We make paper and…'] };
    expect(rejects(looks([veto, cut]))).toEqual(kept('src-1.v1'));
    const unread = { lines: [...GOOD, 'Nobody read this.'], over: { ignored: [] } };
    expect(rejects(looks([veto, unread]))).toEqual(kept('src-1.v1'));
  });
  it('a reading nobody checked neither adds a reason nor lifts one', () => {
    const draft = (p: Post) => ({ ...p, over: { ...p.over, reviewed: false } });
    expect(rejects(looks([veto, draft(good)]))).toEqual(kept('src-1.v1'));
    expect(rejects(looks([good, draft(veto)]))[1]).toEqual([]);
  });
  it('the same words in two copies are one reason, and different ones are two', () => {
    expect(rejects(looks([veto, veto]))).toEqual(kept('src-1.v2'));
    const need = (what: string): Post => ({
      lines: [
        [
          `Requires a ${what} license.`,
          fact.need(
            { test: 'experience', competency: what, months: 600, wording: 'at_least' },
            'required',
            'n1',
          ),
        ],
      ],
      over: part,
    });
    const [, found] = rejects(looks([need('Haskell'), need('Python')]));
    expect(found).toHaveLength(2);
    const refs = evaluateLead(looks([need('Haskell'), need('Python')]))
      .sources[0]!.findings.filter((f) => f.effect === 'reject')
      .map((f) => f.ref);
    expect(new Set(refs).size).toBe(2);
  });
  it('pay below the minimum is kept the same way', () => {
    const low = {
      lines: [...GOOD, ['Max $100,000', fact.pay(null, '100000', 'maximum')] as Line],
      over: part,
    };
    expect(rejects(looks([low, goodPart], { items: withFloor() }))).toEqual([
      'reject',
      [['below_minimum', 'src-1.v1']],
    ]);
  });
  it('evaluations saved under the rules before still compute to what they were', () => {
    for (const e of [looks([veto, goodPart]), looks([good, veto])]) {
      expect(evaluateLead(e, 'evaluation/2')).toMatchObject({
        ruleset: 'evaluation/2',
        action: 'review',
      });
    }
  });
});
