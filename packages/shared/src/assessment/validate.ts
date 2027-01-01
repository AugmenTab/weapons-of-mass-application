import {
  agentsCode,
  establishes,
  FIELD,
  leadsOthers,
  needsLanguage,
  statesPay,
  wantsRefused,
  wearing,
  yearsShort,
} from './grounds';
import { allElsewhere, independentEvidence, toLookInto, type Evidence } from './independent';
import { around, findQuote, passages, type Found } from './passages';
import type { ExclusionPolicy } from './policy';
import { needless } from './questions';
import {
  Assessment,
  ProposedExclusion,
  type Ground,
  type Recommendation,
  type Rule,
} from './shape';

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
  /** Every question as the model asked it. Only those the owner has to answer stay in `kept`. */
  originalQuestions: Assessment['owner_questions'];
  /** The questions that do not reach the owner, and why. */
  suppressed: { question: string; because: string }[];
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

const NOT_THERE = 'the quoted words are not in the posting';
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Words without which a sentence is about coworkers, or about looking after one's own work. */
const SPEAKS_OF: Partial<Record<Rule, RegExp>> = {
  client_contact: /\b(?:clients?|customers?|sales|selling|prospects?|pre-?sales)\b/i,
  leadership:
    /\b(?:direct reports|people manage\w*|manag\w+ (?:a |the |an )?(?:\w+ )?(?:team|people|engineers)|(?:lead|leading|build|building|hire|hiring) (?:a |the |an |our |your )?(?:\w+ ){0,2}(?:team|engineers|organization)|head of|founding)\b/i,
};
/** What our reader kept of the duties or of the requirements is a few words, such as bare headings. */
function isPartial(posting: string): boolean {
  if (!/^Read through a web search on /m.test(posting)) return false;
  const under = (heading: string) =>
    (new RegExp(`^${heading}\\n((?:- .*\\n?)+)`, 'm').exec(posting)?.[1] ?? '')
      .split(/\s+/)
      .filter((w) => /\w/.test(w)).length;
  return under('What you will do') < 25 || under('Requirements') < 25;
}
/**
 * Goes up with every change here that can lower a recommendation. What was assessed before is then
 * judged by it as well, from the answer that is kept.
 */
export const JUDGING = 4;
/** So many demands that the background does not meet are more than a detail. */
const TOO_MANY_GAPS = 3;
/** What an opening lacks to be worth an evening, or null. */
function shortOf(a: Partial<Assessment>, agents: boolean): string | null {
  const rule = (r: Rule) => a.rules?.find((x) => x.rule === r);
  if (rule('place')?.standing !== 'fits') return 'the posting does not say that the place fits';
  const bad = a.rules?.find((r) => r.standing === 'conflicts');
  if (bad) return `${bad.rule} speaks against it: “${bad.posting_quote}”`;
  const needs = a.central ?? [];
  const met = needs.filter(
    (c) =>
      c.standing === 'shown' ||
      c.standing === 'closely_related' ||
      (c.standing === 'agents_do_it' && agents),
  );
  // Agents write code. That alone does not make the applicant the one who is chosen.
  if (!needs.some((c) => c.standing === 'shown' || c.standing === 'closely_related'))
    return 'the background shows nothing of what the job is mostly about';
  return met.length * 2 > needs.length
    ? null
    : 'the background does not show most of what the job is about';
}

/** Why the owner would skip an opening that nothing rules out, or null. */
function notWorthIt(
  a: Partial<Assessment>,
  all: ReturnType<typeof passages>,
  policy: ExclusionPolicy,
): string | null {
  const strain = wearing(all);
  const leads = leadsOthers(all);
  const language = needsLanguage(all, policy);
  const strange = a.central?.find(
    (c) => c.standing === 'not_shown' || (c.standing === 'agents_do_it' && !agentsCode(all)),
  );
  return !statesPay(all)
    ? 'no pay is listed'
    : strain
      ? `it hints at long hours or regular production support: “${strain}”`
      : leads
        ? `it is about leading or mentoring others: “${leads}”`
        : language
          ? `its main language is one that you do not have: “${language}”`
          : strange
            ? `a main part of the job is not in your background: “${strange.posting_quote}”`
            : null;
}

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

  // A rule or a need without its words says nothing. It is shown as not stated, and never as met.
  a.rules = a.rules
    ?.filter((r, i, l) => l.findIndex((x) => x.rule === r.rule) === i)
    .map((r, i) =>
      r.standing === 'not_stated'
        ? { ...r, posting_quote: null }
        : r.posting_quote && look(r.posting_quote, 'posting', `rules[${i}]`) !== 'missing'
          ? r.standing === 'conflicts' && !SPEAKS_OF[r.rule]?.test(r.posting_quote)
            ? { ...r, standing: SPEAKS_OF[r.rule] ? ('unclear' as const) : r.standing }
            : r
          : { ...r, standing: 'not_stated' as const, posting_quote: null },
    );
  a.central = a.central?.map((c, i) => {
    const there = look(c.posting_quote, 'posting', `central[${i}].posting_quote`) !== 'missing';
    const shown =
      c.standing === 'agents_do_it' ||
      c.standing === 'not_shown' ||
      (!!c.background_quote &&
        look(c.background_quote, 'background', `central[${i}].background_quote`) !== 'missing');
    return there && shown ? c : { ...c, standing: 'not_shown' as const, background_quote: null };
  });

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
        ? NOT_THERE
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
  // A reader who points at the ground with the wrong words, or doubts it, takes nothing away from
  // what the posting says. One who says that it is about others, or optional, or that an exception
  // applies contradicts it. Then it is looked into.
  const excepted = (g: Ground) =>
    !!a.exclusions?.some(
      (x) =>
        x.ground === g &&
        (x.exception === 'applies' ||
          x.force === 'optional_or_preferred' ||
          x.speaks_of === 'other_jobs_or_people' ||
          x.speaks_of === 'hiring_process'),
    );
  const independent = independentEvidence(all, policy).filter(
    (e) => !established.includes(e.ground) && !excepted(e.ground),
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
    const missed = toLookInto(all, policy);
    if (missed.length && final !== null)
      change(
        final === 'pursue' ? 'investigate' : final,
        `the posting may state a firm exclusion that was not named: ${missed.map((m) => `${m.ground} (“${m.words.slice(0, 160)}”)`).join(', ')}`,
      );
    // It was thought to be ruled out, on words that are there. That is settled before ranking.
    if (
      (recommendation === 'reject' || recommendation === 'pursue') &&
      refused.some(
        (r) =>
          (r.ground === 'conduct' || r.ground === 'must_learn_refused') && r.because !== NOT_THERE,
      )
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
      else {
        const why = shortOf(a, agentsCode(all));
        if (why) change('investigate', why);
      }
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
  const needs = a.central?.length ?? 0;
  // The words that are there settle it, and not a reader's caution about something ordinary.
  if (
    final === 'investigate' &&
    recommendation === 'investigate' &&
    !notes.length &&
    !refused.length &&
    (a.match === 'strong_match' || a.match === 'reasonable_match') &&
    // What the reader held back for a reason stays back.
    !a.central?.some((c) => c.standing === 'not_shown') &&
    a.rules?.find((r) => r.rule === 'pay')?.standing !== 'unclear' &&
    // One thing that is shown, or something near to everything the job is about.
    (a.central?.some((c) => c.standing === 'shown') ||
      (needs >= 3 && a.central!.every((c) => c.standing === 'closely_related'))) &&
    !shortOf(a, agentsCode(all))
  )
    change(
      'pursue',
      'the place fits, no rule speaks against it, and the background shows the work',
    );
  // Years that nobody makes up for, in any field. Where agents write the code a few are forgiven.
  const short = yearsShort(all, policy);
  if (short && (final === 'pursue' || final === 'investigate')) {
    const why = `it asks for ${Math.ceil(short.years)} years more than you have: “${short.words}”`;
    if (short.years >= 4) change('deprioritize', why);
    else if (final === 'pursue' && short.years >= (agentsCode(all) ? 3 : 1))
      change('investigate', why);
  }
  if (final === 'pursue') {
    const duty = a.rules?.find((r) => r.rule === 'on_call' && r.standing === 'unclear');
    const missing = a.gaps?.filter((g) => g.demand === 'mandatory').length ?? 0;
    const refusedTool = wantsRefused(all, policy);
    if (duty) change('investigate', `there may be on-call duty: “${duty.posting_quote}”`);
    else if (missing >= TOO_MANY_GAPS)
      change('investigate', `it requires ${missing} things that the background does not show`);
    else if (refusedTool)
      change(
        'investigate',
        `it asks for something that you do not want to learn: “${refusedTool}”`,
      );
    else {
      const why = notWorthIt(a, all, policy);
      if (why) change('investigate', why);
    }
  }
  // Headings without what stands under them: the copy that was read is not the whole posting.
  if (final === 'pursue' && isPartial(text.posting))
    change('investigate', 'only a part of the posting could be read');
  // Words of the posting put it somewhere else or hide the employer, though not beyond doubt.
  const against = a.rules?.find(
    (r) => r.standing === 'conflicts' && (r.rule === 'place' || r.rule === 'employer'),
  );
  const away = allElsewhere(all, policy);
  const said = a.rules?.find((r) => r.rule === 'place')?.standing;
  if (away && said === 'conflicts' && final !== 'reject') {
    const remote = all.some((p) => FIELD.test(p.line) && /\bremote\b/i.test(p.words));
    const ground = remote ? 'residence_excluded' : 'office_elsewhere';
    if (!excepted(ground)) {
      established.push(ground);
      change('reject', `it cannot be done from your home: “${away.words}”`);
    }
  }
  if (against && final === 'investigate')
    change('deprioritize', `${against.rule} speaks against it: “${against.posting_quote}”`);
  if (away?.abroad && said !== 'fits' && final === 'investigate')
    change('deprioritize', `it lists only places abroad: “${away.words}”`);
  if (final === null) notes.push('no recommendation');
  const originalQuestions = a.owner_questions ?? [];
  const suppressed: Checked['suppressed'] = [];
  if (a.owner_questions)
    a.owner_questions = originalQuestions.filter(({ question }) => {
      const because =
        final === 'reject'
          ? 'the opening is ruled out'
          : final === 'deprioritize'
            ? 'the opening is at the end of the list, and is asked about when it comes up'
            : needless(question, policy);
      if (because) suppressed.push({ question, because });
      return !because;
    });
  return {
    originalQuestions,
    suppressed,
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
