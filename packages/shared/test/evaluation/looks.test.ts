import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { EvaluationResult, EvaluationRuleset } from '../../src/evaluation';
import { evaluateLead, type EvaluateInput } from '../../src/evaluation/engine';
import { withFloor } from './floor';
import {
  cut,
  duty,
  good,
  goodPart,
  looks,
  onsite,
  part,
  SEQUENCES,
  summary,
  veto,
  whole,
  type Look,
} from './looks';
import { CONSULT, fact, GOOD, type Line, type Post } from './post';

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
});

describe('a summary is not listing text', () => {
  const effects = (e: EvaluateInput) => {
    const r = evaluateLead(e);
    const f = r.sources[0]!.findings.find((q) => q.code === 'vetoed_hand_coding');
    return [r.action, r.sources[0]!.screening!.status, f?.effect, f?.evidence[0]!.snapshot_id];
  };
  it('it never rejects, beside a complete listing or alone, and what it says stays visible', () => {
    expect(effects(looks([good, summary(veto)]))).toEqual([
      'continue',
      'continue',
      'verify',
      'src-1.v2',
    ]);
    expect(effects(looks([summary(veto)]))).toEqual([
      'review',
      'review',
      'investigate',
      'src-1.v1',
    ]);
    expect(effects(looks([goodPart, summary(veto)])).slice(0, 3)).toEqual([
      'review',
      'review',
      'verify',
    ]);
  });
  it('it never lifts or hides what the listing says', () => {
    for (const later of [summary(goodPart), summary(veto)]) {
      expect(rejects(looks([veto, later]))).toEqual(kept('src-1.v1'));
      expect(evaluateLead(looks([veto, later])).sources[0]!.snapshot_id).toBe('src-1.v1');
    }
    expect(rejects(looks([good, veto, summary(veto)]))).toEqual(kept('src-1.v2'));
  });
  it('it clears nothing for work the early screen does not judge either', () => {
    const lead = CONSULT;
    const r = evaluateLead(looks([summary(goodPart)], { lead }));
    expect(r.action).toBe('review');
    expect(r.sources[0]!.findings.map((f) => f.code)).toContain('only_a_summary');
    expect(rejects(looks([summary(veto)], { lead }))[1]).toEqual([]);
  });
});

describe('a text that looks cut off replaces nothing, in the early screen or after it', () => {
  const screened = (posts: Look[]) => {
    const r = evaluateLead(looks(posts));
    const s = r.sources[0]!.screening!;
    return [r.action, s.status, s.reasons.map((q) => q.code)];
  };
  it.each([
    ['unrelated', duty],
    ['remote', onsite],
  ])('%s stands after a cut copy, like after a partial one', (code, look) => {
    for (const first of [look, whole(look)]) {
      expect(screened([first, cut])).toEqual(['reject', 'reject', [code]]);
      expect(screened([first, goodPart])).toEqual(['reject', 'reject', [code]]);
    }
  });
  it('a genuine complete correction is still shown as a conflict to look into', () => {
    expect(screened([duty, good])).toEqual(['review', 'review', ['conflicting_update']]);
    expect(screened([onsite, good])).toEqual(['review', 'review', ['conflicting_update']]);
  });
  it('a cut text alone is incomplete, and never clears', () => {
    expect(screened([cut])).toEqual(['review', 'review', ['incomplete']]);
    expect(evaluateLead(looks([cut])).sources[0]!.findings.map((f) => f.code)).toContain(
      'text_looks_cut',
    );
  });
});

describe('results made by the rules before', () => {
  const saved = readFileSync(new URL('./saved/evaluation-looks.jsonl', import.meta.url), 'utf8')
    .trim()
    .split('\n')
    .map(
      (l) =>
        JSON.parse(l) as { name: string; ruleset: EvaluationRuleset; result: EvaluationResult },
    );
  it.each(saved.map((s) => [s.ruleset, s.name, s] as const))(
    '%s computes again exactly: %s',
    (ruleset, name, s) => {
      const again = evaluateLead(looks(SEQUENCES[name]!, {}, ruleset), ruleset);
      expect(JSON.parse(JSON.stringify(again))).toEqual(s.result);
    },
  );
});
