import type { EvaluationRuleset, Extraction } from '../../src/evaluation';
import { toCapture } from '../../src/evaluation/capture';
import type { EvaluateInput } from '../../src/evaluation/engine';
import { build, fact, GOOD, input, type Line, type Post } from './post';

export type Look = Omit<Post, 'source_id'>;

/** Several looks at one listing, oldest first. */
export function looks(
  posts: Look[],
  over: Parameters<typeof input>[1] = {},
  ruleset?: EvaluationRuleset,
): EvaluateInput {
  const made = posts.map((p, i) => {
    const { supplied, extraction } = build(p);
    return { t: { ...supplied, sequence: i + 1, snapshot_id: `src-1.v${i + 1}` }, x: extraction };
  });
  const first = input(posts[0]!, over);
  return {
    ...first,
    sources: [
      {
        ...first.sources[0]!,
        observations: made.map(({ t, x }) => toCapture(t, x, new Map(), ruleset)),
      },
    ],
    extractions: Object.fromEntries(made.map(({ t, x }) => [t.snapshot_id, x])),
  };
}

export const part: Partial<Extraction> = { completeness: 'partial' };
const HAND: Line = [
  'You write every WebKitUI screen by hand.',
  fact.tech('WebKitUI', 'hand_coding'),
];
const SHIFTS: Line = [
  'Two checkout shifts a month are required.',
  {
    kind: 'duty',
    duty: 'retail_service',
    obligation: 'required',
    attendance: 'in_person',
    cadence: 'recurring',
    location: null,
  },
];
const ONSITE: Line = [
  'You work in our office every day.',
  { kind: 'location', mode: 'onsite', residence: { rule: 'unspecified' } },
];
export const good: Look = { lines: GOOD };
export const goodPart: Look = { lines: GOOD, over: part };
export const cut: Look = { lines: [...GOOD, 'We make paper and…'] };
export const veto: Look = { lines: [...GOOD, HAND], over: part };
/** Ruled out by the early screen, by a duty and by the place of work. */
export const duty: Look = { lines: [...GOOD, SHIFTS], over: part };
export const onsite: Look = { lines: [...GOOD.slice(0, 2), ONSITE], over: part };
export const whole = (p: Look): Look => ({ ...p, over: { ...p.over, completeness: 'complete' } });
export const summary = (p: Look): Look => ({ ...p, over: { ...p.over, form: 'summary' } });

/** Sequences whose results under the earlier rules are kept in `saved/evaluation-looks.jsonl`. */
export const SEQUENCES: Record<string, Look[]> = {
  'veto, partial': [veto, goodPart],
  'complete, veto': [good, veto],
  'veto, complete': [veto, good],
  'veto, cut': [veto, cut],
  'complete, summary of a veto': [good, summary(veto)],
  'summary of a veto': [summary(veto)],
  'veto, summary without it': [veto, summary(goodPart)],
  'duty, cut': [duty, cut],
  'complete duty, cut': [whole(duty), cut],
  'duty, partial': [duty, goodPart],
  'onsite, cut': [onsite, cut],
  'duty, complete': [duty, good],
};
