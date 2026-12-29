import { establishes, overlooked } from './grounds';
import { independentEvidence, type Evidence } from './independent';
import { around, findQuote, passages, type Found } from './passages';
import type { ExclusionPolicy } from './policy';
import { Assessment, ProposedExclusion, type Ground, type Recommendation } from './shape';

/**
 * What WoMA makes of an assessment. A rejection needs a ground that the policy has and that the
 * words of the posting establish. A quote that is really there only shows where it comes from. One
 * faulty field costs that field, and nothing here ever permits an application.
 */
export interface Checked {
  recommendation: Recommendation | null;
  final: Recommendation | null;
  /** Grounds that hold. A rejection always has one. */
  established: Ground[];
  /** Exact sentences establishing a ground independently of the model. */
  independent: Evidence[];
  /** Retain the original questions for audit. Only actionable ones go in kept. */
  originalQuestions: Assessment['owner_questions'];
  refused: { ground: string; because: string }[];
  /** Why the final recommendation is another one, or what should be looked at. */
  notes: string[];
  /** Fields that were set aside, by path. */
  faults: { at: string; what: string }[];
  quotes: Record<'posting' | 'background', Record<Found, number>>;
  /** Everything that was usable, as the model wrote it. */
  kept: Partial<Assessment>;
  permits: 'nothing';
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

export function checkAssessment(
  output: unknown,
  text: { posting: string; background: string },
  policy: ExclusionPolicy,
): Checked {
  const faults: Checked['faults'] = [];
  const quotes: Checked['quotes'] = {
    posting: { exact: 0, typography: 0, missing: 0 },
    background: { exact: 0, typography: 0, missing: 0 },
  };
  const kept: Record<string, unknown> = {};
  if (!isObject(output)) faults.push({ at: '', what: 'no object' });
  const o = isObject(output) ? output : {};
  for (const k of Object.keys(o))
    if (!(k in Assessment.shape)) faults.push({ at: k, what: 'unknown field' });
  for (const [k, field] of Object.entries(Assessment.shape)) {
    const all = field.safeParse(o[k]);
    if (all.success) kept[k] = all.data;
    else if (k === 'exclusions' || !Array.isArray(o[k])) faults.push({ at: k, what: 'not usable' });
    if (all.success || !Array.isArray(o[k])) continue;
    // A list with a faulty entry keeps the others.
    const item = k === 'exclusions' ? ProposedExclusion : Assessment.shape[k as 'gaps'].element;
    kept[k] = (o[k] as unknown[]).flatMap((v, i) => {
      const one = item.safeParse(v);
      if (!one.success) faults.push({ at: `${k}[${i}]`, what: 'not usable' });
      return one.success ? [one.data] : [];
    });
  }
  const a = kept as Partial<Assessment>;
  const look = (quote: string, from: 'posting' | 'background', at: string): Found => {
    const f = findQuote(quote, text[from]);
    quotes[from][f]++;
    if (f === 'missing') faults.push({ at, what: `not in the ${from}` });
    return f;
  };
  a.strengths?.forEach((s, i) => {
    look(s.background_quote, 'background', `strengths[${i}].background_quote`);
    look(s.posting_quote, 'posting', `strengths[${i}].posting_quote`);
  });
  a.gaps?.forEach((g, i) => look(g.posting_quote, 'posting', `gaps[${i}].posting_quote`));
  a.preferences?.forEach((p, i) =>
    look(p.posting_quote, 'posting', `preferences[${i}].posting_quote`),
  );

  const all = passages(text.posting);
  const established: Ground[] = [];
  const refused: Checked['refused'] = [];
  a.exclusions?.forEach((x, i) => {
    const found = x.posting_quotes.map((q, n) =>
      look(q, 'posting', `exclusions[${i}].posting_quotes[${n}]`),
    );
    const said = x.posting_quotes.flatMap((q) => around(q, all));
    const about =
      x.ground === 'conduct' ||
      x.ground === 'excluded_employer' ||
      x.ground === 'employer_not_named';
    const because =
      found.includes('missing') || !said.length
        ? 'the quoted words are not in the posting'
        : x.speaks_of !== 'this_job' && !(about && x.speaks_of === 'employer_or_product')
          ? 'by its own account the words are not about this job'
          : x.force !== 'required' && !about
            ? 'by its own account it is not required'
            : x.exception !== 'none'
              ? 'by its own account an exception may apply'
              : null;
    const v = because
      ? { holds: false as const, because }
      : establishes(x.ground, { said, all, policy });
    if (v.holds) established.push(x.ground);
    else refused.push({ ground: x.ground, because: v.because });
  });

  const notes: string[] = [];
  const recommendation = a.recommendation ?? null;
  let final = recommendation;
  const change = (to: Recommendation, why: string) => {
    final = to;
    notes.push(why);
  };
  // The weakest thing that can be said of it without a ground to exclude it.
  const open = (): Recommendation => (a.match === 'poor_match' ? 'deprioritize' : 'investigate');
  const independent = independentEvidence(all, policy).filter(
    (e) => !established.includes(e.ground) && !refused.some((r) => r.ground === e.ground),
  );
  for (const e of independent) {
    established.push(e.ground);
    notes.push(`posting establishes ${e.ground}: “${e.words}”`);
  }
  if (established.length) {
    if (final !== 'reject') change('reject', 'a policy exclusion is established');
  } else {
    if (final === 'reject')
      change(open(), 'no exclusion is established, so the opening is not ruled out');
    const missed = overlooked(all, policy);
    if (missed.length && final !== null)
      change(
        final === 'pursue' ? 'investigate' : final,
        `the posting may state a firm exclusion that was not named: ${missed.map((m) => `${m.ground} (“${m.words.slice(0, 160)}”)`).join(', ')}`,
      );
    if (
      final !== null &&
      refused.some((r) => r.ground === 'conduct' || r.ground === 'must_learn_refused')
    )
      change('investigate', 'confirm the possible exclusion before ranking');
    if (final === 'pursue') {
      if (
        !a.match ||
        !a.explanation ||
        !a.exclusions ||
        faults.some((f) => f.at.startsWith('exclusions'))
      )
        change('investigate', 'a part that is needed to go on is missing');
      else if (refused.length)
        change('investigate', 'it names an exclusion that is not established');
      else if (a.match === 'poor_match') change('deprioritize', 'it calls the match poor');
      else if (a.match === 'insufficient_evidence')
        change('investigate', 'it could not judge the match');
    }
  }
  // A weak ranking needs a material weakness. Resolve inconsistent rankings
  // internally without promoting the role directly to pursue.
  if (
    final === 'deprioritize' &&
    recommendation === 'deprioritize' &&
    (a.match === 'reasonable_match' ||
      a.match === 'strong_match' ||
      (a.match === 'stretch' &&
        a.gaps?.length &&
        a.gaps.every((g) => g.demand !== 'mandatory') &&
        a.gaps.some((g) =>
          around(g.posting_quote, all).some((p) =>
            /\b(?:desirable|preferred|nice to have)\b/i.test(p.heading),
          ),
        )))
  )
    change('investigate', 'check whether the gaps actually outweigh the fit');
  if (final === null) notes.push('no recommendation');
  const originalQuestions = a.owner_questions ?? [];
  if (a.owner_questions)
    a.owner_questions = originalQuestions.filter(({ question }) => {
      if (final === 'reject' || !final) return false;
      if (
        /\bif\b/i.test(question) &&
        /\binterview\b/i.test(question) &&
        /\b(?:travel|attend|in.person)\b/i.test(question)
      ) {
        notes.push('research the actual interview location before asking about travel');
        return false;
      }
      return true;
    });
  return {
    originalQuestions,
    independent,
    recommendation,
    final,
    established,
    refused,
    notes,
    faults,
    quotes,
    kept: a,
    permits: 'nothing',
  };
}
