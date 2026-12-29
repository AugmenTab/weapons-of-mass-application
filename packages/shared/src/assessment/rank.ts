import type { Checked } from './validate';

/**
 * Where an opening stands among the others. It only orders them: what the checked recommendation
 * says comes first, and nothing here rules anything out or permits an application.
 */
const STEP = { pursue: 300, investigate: 200, deprioritize: 100, reject: 0 } as const;
const MATCH = {
  strong_match: 80,
  reasonable_match: 55,
  insufficient_evidence: 35,
  stretch: 25,
  poor_match: 0,
} as const;
export function rankOf(c: Checked): number {
  const step = c.final === null ? 150 : STEP[c.final];
  const { match, strengths = [], gaps = [], preferences = [], uncertainties = [] } = c.kept;
  const must = gaps.filter((g) => g.demand === 'mandatory').length;
  const shown = preferences.filter((p) => p.standing === 'shown').length;
  const rest =
    (match ? MATCH[match] : 30) +
    Math.min(strengths.length, 6) * 2 +
    Math.min(shown, 4) -
    Math.min(must, 5) * 5 -
    Math.min(uncertainties.length, 5);
  // Not ruled out, since the grounds do not hold or were not named. It still comes after the others.
  const doubt =
    c.final === 'reject'
      ? 0
      : (c.recommendation === 'reject' ? 100 : 0) + (c.independent.length ? 40 : 0);
  return Math.max(0, step + Math.max(0, Math.min(99, rest)) - doubt);
}
