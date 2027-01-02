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
  const { rules = [], central = [] } = c.kept;
  const fit = central.reduce(
    (n, x) => n + { shown: 8, agents_do_it: 6, closely_related: 3, not_shown: -4 }[x.standing],
    0,
  );
  const against = rules.filter((r) => r.standing === 'conflicts').length;
  const rest =
    fit -
    against * 10 +
    (match ? MATCH[match] * 0.75 : 25) +
    Math.min(strengths.length, 6) * 2 +
    Math.min(shown, 4) -
    Math.min(must, 5) * 5 -
    Math.min(uncertainties.length, 5);
  // Not ruled out, since the grounds do not hold or were not named. It still comes after the others.
  const doubt =
    c.final === 'reject'
      ? 0
      : (c.recommendation === 'reject' ? 100 : 0) + (c.independent.length ? 40 : 0);
  // Whole, since it is kept as such.
  return Math.max(0, Math.round(step + Math.max(0, Math.min(99, rest)) - doubt));
}
