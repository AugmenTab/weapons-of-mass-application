import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkExtraction, Extraction, type EvaluationResult } from '../../src/evaluation';
import { toCapture } from '../../src/evaluation/capture';
import { evaluateLead, type EvaluateInput } from '../../src/evaluation/engine';
import { build, input } from './post';
import { withFloor } from './floor';

/**
 * Readings and results saved by the version before Phase 04R, some of them made by the removed
 * parser (`plain-rules/1`). They have to open and compute again exactly, without that parser.
 */
interface Saved {
  name: string;
  home: string;
  text: string;
  extraction: Extraction;
  result: EvaluationResult;
}
const saved = readFileSync(new URL('./saved/evaluation-1.jsonl', import.meta.url), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l) as Saved);

const again = (s: Saved, ruleset?: 'evaluation/1') => {
  const lines = s.text.slice(0, -1).split('\n');
  const made = input({ lines, over: s.extraction }, { items: withFloor(s.home) });
  const { supplied } = build({ lines });
  expect(supplied.text).toBe(s.text);
  if (ruleset) {
    made.sources[0]!.observations = [toCapture(supplied, s.extraction, new Map(), ruleset)];
  }
  return evaluateLead(made, ruleset);
};

describe('evaluations that rest on the first version of the fixed rules', () => {
  const rows = readFileSync(new URL('./saved/evaluation-5.jsonl', import.meta.url), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { name: string; input: EvaluateInput; result: EvaluationResult });
  it.each(rows.map((s) => [s.name, s] as const))('compute again exactly: %s', (_n, s) => {
    expect(JSON.parse(JSON.stringify(evaluateLead(s.input, 'evaluation/5')))).toEqual(s.result);
  });
  it('count for nothing when judged anew, until the text is read again', () => {
    for (const s of rows) {
      expect(s.result.action).toBe('continue');
      expect(evaluateLead(s.input).action).toBe('review');
    }
  });
});

describe('evaluations saved before ranked workplaces and the rules about writing by hand', () => {
  const rows = readFileSync(new URL('./saved/evaluation-6.jsonl', import.meta.url), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { name: string; input: EvaluateInput; result: EvaluationResult });
  it.each(rows.map((s) => [s.name, s] as const))('compute again exactly: %s', (_n, s) => {
    expect(JSON.parse(JSON.stringify(evaluateLead(s.input, 'evaluation/6')))).toEqual(s.result);
  });
  it('and come to the same outcome when judged anew by a profile without the new rules', () => {
    for (const s of rows) {
      const { action, review, priority } = evaluateLead(s.input);
      expect({ action, review, priority }).toEqual({
        action: s.result.action,
        review: s.result.review,
        priority: s.result.priority,
      });
    }
  });
});

describe('evaluations that rest on what the second version of the fixed rules read', () => {
  const rows = readFileSync(new URL('./saved/evaluation-7.jsonl', import.meta.url), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { name: string; input: EvaluateInput; result: EvaluationResult });
  it.each(rows.map((s) => [s.name, s] as const))('compute again exactly: %s', (_n, s) => {
    expect(JSON.parse(JSON.stringify(evaluateLead(s.input, s.result.ruleset)))).toEqual(s.result);
  });
  it('and that reading alone decides nothing when judged anew: it has to be read again', () => {
    for (const s of rows) expect(evaluateLead(s.input).action).toBe('review');
  });
});

describe('evaluations saved before what a model read could count', () => {
  const rows = readFileSync(new URL('./saved/evaluation-8.jsonl', import.meta.url), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { name: string; input: EvaluateInput; result: EvaluationResult });
  it.each(rows.map((s) => [s.name, s] as const))('compute again exactly: %s', (_n, s) => {
    expect(JSON.parse(JSON.stringify(evaluateLead(s.input, 'evaluation/8')))).toEqual(s.result);
  });
  it('and come to the same outcome when judged anew, where no model read anything', () => {
    for (const s of rows) expect(evaluateLead(s.input).action).toBe(s.result.action);
  });
});

describe('evaluations saved before skills were known by other names', () => {
  const rows = readFileSync(new URL('./saved/evaluation-9.jsonl', import.meta.url), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { name: string; input: EvaluateInput; result: EvaluationResult });
  it.each(rows.map((s) => [s.name, s] as const))('compute again exactly: %s', (_n, s) => {
    expect(JSON.parse(JSON.stringify(evaluateLead(s.input, 'evaluation/9')))).toEqual(s.result);
  });
  it('judged anew, a clear lack of years rejects and another name is understood', () => {
    expect(
      Object.fromEntries(
        rows.map((s) => [s.name, [s.result.action, evaluateLead(s.input).action]]),
      ),
    ).toEqual({
      'eight years, sixty months recorded, gaps: no rule': ['reject', 'reject'],
      'eight years, sixty months recorded, gaps: accept': ['continue', 'reject'],
      'eight years, sixty months recorded, gaps: review': ['review', 'reject'],
      'eight years of Haskell, gaps: no rule': ['reject', 'reject'],
      'eight years of Haskell, gaps: accept': ['continue', 'reject'],
      'eight years of Haskell, gaps: review': ['review', 'reject'],
      'another spelling of a vetoed name, gaps: no rule': ['review', 'reject'],
      'another spelling of a vetoed name, gaps: accept': ['review', 'reject'],
      'another spelling of a vetoed name, gaps: review': ['review', 'reject'],
      'another name of a recorded skill, gaps: no rule': ['review', 'continue'],
      'another name of a recorded skill, gaps: accept': ['continue', 'continue'],
      'another name of a recorded skill, gaps: review': ['review', 'continue'],
    });
  });
});

describe('evaluations saved before bare names of skills and fuller readings of a place', () => {
  const rows = readFileSync(new URL('./saved/evaluation-10.jsonl', import.meta.url), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l) as { name: string; input: EvaluateInput; result: EvaluationResult });
  it.each(rows.map((s) => [s.name, s] as const))('compute again exactly: %s', (_n, s) => {
    expect(JSON.parse(JSON.stringify(evaluateLead(s.input, 'evaluation/10')))).toEqual(s.result);
  });
  it('judged anew, an office elsewhere rejects and a veto holds behind praise', () => {
    expect(
      Object.fromEntries(
        rows.map((s) => [s.name, [s.result.action, evaluateLead(s.input).action]]),
      ),
    ).toEqual({
      'an office the board leaves open and the text names': ['review', 'reject'],
      'an office abroad with no way of working': ['review', 'reject'],
      'praise before a vetoed name': ['review', 'reject'],
    });
  });
});

describe('evaluations saved by the earlier rules', () => {
  it.each(saved.map((s) => [s.name, s] as const))('compute again exactly: %s', (_n, s) => {
    expect(JSON.parse(JSON.stringify(Extraction.parse(s.extraction)))).toEqual(s.extraction);
    expect(checkExtraction(s.text, s.extraction)).toEqual([]);
    expect(JSON.parse(JSON.stringify(again(s, 'evaluation/1')))).toEqual(s.result);
  });

  it('a parser’s unchecked facts no longer decide anything when judged anew', () => {
    const drafts = saved.filter((s) => s.name.startsWith('plain-rules/1, unchecked'));
    expect(drafts.map((s) => s.result.action)).toContain('reject');
    for (const s of drafts) {
      const r = again(s);
      expect([s.extraction.producer, r.ruleset, r.action]).toEqual([
        'plain-rules/1',
        'evaluation/11',
        'review',
      ]);
      expect(r.sources[0]!.findings.map((f) => f.code)).toContain('not_checked_by_owner');
    }
  });

  it('a place in words is left open when judged anew, and codes are read as codes', () => {
    const now = (name: string) => {
      const s = saved.find((q) => q.name === `written place: ${name}`)!;
      return again(s).sources[0]!.findings.find((f) => f.dimension === 'compensation')!.code;
    };
    expect(['Ohio for OH', 'Outside Ohio for OH', 'Tier 2 for OH'].map(now)).toEqual(
      Array(3).fill('pay_location_unclear'),
    );
    expect(['OR for OR', 'CA, OR for OR', 'HI, TX for HI', 'OK for OK'].map(now)).toEqual(
      Array(4).fill('below_minimum'),
    );
    expect(now('OK for TX')).toBe('pay_location_unclear');
  });
});
