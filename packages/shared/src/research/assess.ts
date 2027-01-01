import type { PrincipleItem } from '../owner-profile/contract';
import { nameKey } from '../owner-profile/rules';
import { INDEPENDENT, type Dossier, type Statement, type Subject } from './contract';
import type { Need, Standard } from './standard';

/**
 * Compares what public pages say about an employer with one principle. Pure, and the only place
 * where the two meet. Finding nothing is a result only after the pages that would say so were read.
 */

export type ResearchResult =
  /** The employer's own words or a record of it show what the principle excludes. */
  | 'violation'
  /** Something credible that may be, and only the owner can say. */
  | 'ambiguous'
  /** Sources that can both know disagree. */
  | 'contradictory'
  /** Enough was read to know what it does, and nothing of the kind was in it. */
  | 'adequate'
  /** Too little was read, or could be. */
  | 'insufficient';

export interface Reason {
  code: string;
  subject: Subject | null;
  /** Positions in the dossier's `statements`. */
  statements: number[];
}
export interface Assessment {
  category: string;
  result: ResearchResult;
  /** Why it is that. */
  reasons: Reason[];
  /** What is still to be read before the owner is worth asking, or anything can be cleared. */
  missing: Reason[];
  /** What speaks the other way, or was looked at and does not count. */
  noted: Reason[];
  /** First day it no longer holds. */
  until: string;
}

const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/**
 * Who puts a page up, by its site: two languages of one encyclopedia are one publisher. Endings such
 * as `co.uk` are guessed by their form. A wrong guess only makes two publishers one.
 */
const publisherOf = (url: string) => {
  const parts = new URL(url).hostname.toLowerCase().split('.');
  const shared = /^(?:ac|co|com|edu|go|gob|gouv|gov|govt|ne|net|or|org)$/;
  const n = parts.length > 2 && parts.at(-1)!.length === 2 && shared.test(parts.at(-2)!) ? 3 : 2;
  return parts.slice(-n).join('.');
};
/** First day that pages are too old, going by the one that was read first. */
export const staleFrom = (d: Dossier, s: Standard): string =>
  addDays(
    [d.as_of, ...d.sources.map((x) => x.retrieved_at.slice(0, 10))].sort()[0]!,
    s.max_age_days,
  );

/**
 * Whether somebody else's page shows who this is: it names the employer and its own domain. Only a
 * page that was read to its end counts, as for everything else that speaks for having read enough.
 */
export function identified(d: Dossier): boolean {
  const plain = (t: string) =>
    ` ${nameKey(t)
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()} `;
  const name = plain(d.employer.name);
  return d.identity.some((q) => {
    const s = d.sources.find((x) => x.id === q.source);
    return (
      s?.ok === true &&
      s.read_in_full &&
      INDEPENDENT.includes(s.publisher) &&
      s.names_domain &&
      plain(q.quote).includes(name)
    );
  });
}

export function assess(
  d: Dossier,
  standard: Standard,
  principle: Pick<PrincipleItem, 'category' | 'rules'>,
  /** The unit the opening is in, where that is known. */
  division: string | null,
  as_of: string,
): Assessment {
  const reasons: Reason[] = [];
  const missing: Reason[] = [];
  const noted: Reason[] = [];
  const say = (to: Reason[], code: string, subject: Subject | null, statements: number[] = []) => {
    const had = to.find((r) => r.code === code && r.subject === subject);
    if (had) had.statements = [...new Set([...had.statements, ...statements])];
    else to.push({ code, subject, statements });
  };
  const read = d.sources.flatMap((s) => (s.ok && s.read_in_full ? [s] : []));
  const until = staleFrom(d, standard);
  const done = (result: ResearchResult): Assessment => ({
    category: principle.category,
    result,
    reasons,
    missing,
    noted,
    until,
  });
  const rule = standard.requirements.find((r) => r.category === principle.category);
  if (!rule) {
    say(missing, 'no_requirement', null);
    return done('insufficient');
  }
  if (!standard.readers.includes(d.reader)) say(missing, 'reader_not_accepted', null);
  if (as_of >= until || as_of < d.as_of) say(missing, 'out_of_date', null);
  const usable = missing.length === 0;

  // What was found, for and against.
  const strong: number[] = [];
  const denied: number[] = [];
  d.statements.forEach((s: Statement, i) => {
    const watched = rule.watches.includes(s.field);
    const asks = watched || rule.asks.includes(s.field);
    if (!asks && !rule.counts.includes(s.field)) return;
    const from = d.sources.find((x) => x.id === s.source);
    if (!from?.ok) return;
    if (s.says === 'does_not') {
      denied.push(i);
      say(noted, 'denied', s.subject, [i]);
      return;
    }
    const stance = principle.rules.find((r) => r.relation === s.connection)?.stance;
    if (
      s.connection === 'regulation' ||
      s.connection === 'geography' ||
      (s.connection === 'incidental_customer' && stance !== 'exclude') ||
      stance === 'accept'
    )
      return say(noted, 'incidental', s.subject, [i]);
    const always = !watched && rule.always_asks.includes(s.connection);
    if ((s.weight === 'minor' && !always) || (watched && s.weight === 'material'))
      return say(noted, 'side_matter', s.subject, [i]);
    if (asks && !always && (s.period === 'historical' || s.period === 'discontinued'))
      return say(noted, 'in_the_past', s.subject, [i]);
    const doubt =
      s.entity !== 'employer'
        ? 'about_another_entity'
        : s.says === 'unclear'
          ? 'unclear_words'
          : // It shows nothing about this job, and clears nothing either.
            s.division !== null && division !== null && nameKey(s.division) !== nameKey(division)
            ? 'other_division'
            : s.standing === 'alleged'
              ? 'not_settled'
              : s.period !== 'current'
                ? 'not_current'
                : s.weight !== 'central' &&
                    !(s.weight === 'material' && (asks || rule.shown_at === 'material'))
                  ? 'extent_unclear'
                  : // Its own word, or a record somebody else keeps. An investor's praise is neither.
                    from.publisher !== 'employer' && !INDEPENDENT.includes(from.publisher)
                    ? 'needs_independent_evidence'
                    : asks
                      ? 'field_asks'
                      : stance !== 'exclude'
                        ? stance
                          ? 'your_rule_asks'
                          : 'no_rule_for_relation'
                        : s.division !== null && division === null
                          ? 'division_unknown'
                          : s.connection !== 'own_activity' &&
                              s.connection !== 'institutional_purpose' &&
                              !rule.by_itself.includes(s.connection)
                            ? // The same question the recorded checks ask: does this job take part?
                              'role_contribution'
                            : null;
    if (doubt) say(reasons, doubt, s.subject, [i]);
    else strong.push(i);
  });

  // What was read.
  const ownPages = read.filter((s) => s.publisher === 'employer');
  const others = new Set(
    read.filter((s) => INDEPENDENT.includes(s.publisher)).map((s) => publisherOf(s.final_url)),
  );
  if (ownPages.length < standard.employer_pages) say(missing, 'few_employer_pages', null);
  if (others.size < standard.independent_publishers) say(missing, 'few_independent_pages', null);
  if (!identified(d)) say(missing, 'identity_not_shown', null);
  if (d.employer.parent) {
    const about = d.statements.flatMap((s, i) =>
      s.entity === 'parent' && (s.subject === 'business' || s.subject === 'purpose') ? [i] : [],
    );
    const says = about.some((i) => {
      const s = d.statements[i]!;
      return (
        s.says === 'does' &&
        s.standing !== 'alleged' &&
        s.period === 'current' &&
        (s.weight === 'central' || s.weight === 'material') &&
        read.some((x) => x.id === s.source)
      );
    });
    // What was found and does not settle it is named, so that it can be looked at.
    if (!says) say(missing, 'parent_not_read', 'ownership', about);
  }
  const met = (n: Need): boolean => {
    const stated = d.statements.some((s) => {
      const from = read.find((x) => x.id === s.source);
      return (
        from !== undefined &&
        s.subject === n.subject &&
        s.entity === 'employer' &&
        s.says !== 'unclear' &&
        // What is over does not say how it is today, and a side matter not what it does or is for.
        // One customer among many is a side matter too, but it does say who the customers are.
        s.period === 'current' &&
        (s.weight !== 'minor' || !['business', 'purpose'].includes(s.subject)) &&
        (n.from === 'anyone' || (n.from === 'employer') === (from.publisher === 'employer')) &&
        (n.from !== 'independent' || INDEPENDENT.includes(from.publisher))
      );
    });
    if (stated && n.by === 'statement') return true;
    if (n.by === 'statement') return false;
    // Somebody has to have asked the question of those very pages and got a whole answer, also where
    // that is silence. What another page says, or what a page says in part, settles nothing for them.
    const answers = (id: string) =>
      d.looks
        .filter((l) => l.subject === n.subject && l.sources?.includes(id))
        .map((l) => l.result);
    return n.pages.every((p) => {
      const those = read
        .filter((s) => p.publishers.includes(s.publisher) && p.kinds.includes(s.kind))
        .map((s) => answers(s.id));
      return (
        !those.some((a) => a.includes('partly')) &&
        those.some((a) => a.length > 0 && a.every((r) => r === 'described' || r === 'silent'))
      );
    });
  };
  for (const n of rule.needs) if (!met(n)) say(missing, 'not_covered', n.subject);

  if (!usable) return done('insufficient');
  if (strong.length) {
    const at = (i: number) => d.statements[i]!;
    const denies = (i: number, j: number) =>
      at(i).field === at(j).field &&
      at(i).entity === at(j).entity &&
      at(i).connection === at(j).connection;
    const by = (i: number) => d.sources.find((x) => x.id === at(i).source)!;
    // What nobody denies is shown, whatever is said about the rest. And where two others show the
    // same independently, the employer's own word against it does not make it an open question.
    const told = (j: number) =>
      new Set(
        strong
          .filter((k) => at(k).field === at(j).field && at(k).connection === at(j).connection)
          .filter((k) => INDEPENDENT.includes(by(k).publisher))
          .map((k) => publisherOf(by(k).final_url)),
      ).size >= 2;
    const settled = strong.filter(
      (j) => !denied.some((i) => denies(i, j) && !(by(i).publisher === 'employer' && told(j))),
    );
    if (!settled.length) {
      const against = denied.filter((i) => strong.some((j) => denies(i, j)));
      say(reasons, 'sources_disagree', null, [...strong, ...against]);
      return done('contradictory');
    }
    reasons.length = 0;
    say(reasons, 'shown', null, settled);
    return done('violation');
  }
  if (reasons.length) return done('ambiguous');
  return done(missing.length ? 'insufficient' : 'adequate');
}
