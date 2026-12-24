import { UsState } from '../ledger';
import {
  EXTRACTION_SCHEMA,
  type Annotation,
  type Extraction,
  type Range,
  type RequirementGroup,
  type Strength,
} from './extraction';

/**
 * First guess at the facts in a pasted posting, from plain rules. It is a starting point for the
 * reader: always partial and unreviewed, so nothing can be cleared on its word. The text is only
 * ever matched against, never followed.
 */

export const PARSER = 'plain-rules/1';

type Draft = Annotation extends infer A
  ? A extends Annotation
    ? Omit<A, 'id' | 'evidence'>
    : never
  : never;

const STATE_NAMES: Record<string, string> = {
  alabama: 'AL',
  alaska: 'AK',
  arizona: 'AZ',
  arkansas: 'AR',
  california: 'CA',
  colorado: 'CO',
  connecticut: 'CT',
  delaware: 'DE',
  florida: 'FL',
  georgia: 'GA',
  hawaii: 'HI',
  idaho: 'ID',
  illinois: 'IL',
  indiana: 'IN',
  iowa: 'IA',
  kansas: 'KS',
  kentucky: 'KY',
  louisiana: 'LA',
  maine: 'ME',
  maryland: 'MD',
  massachusetts: 'MA',
  michigan: 'MI',
  minnesota: 'MN',
  mississippi: 'MS',
  missouri: 'MO',
  montana: 'MT',
  nebraska: 'NE',
  nevada: 'NV',
  'new hampshire': 'NH',
  'new jersey': 'NJ',
  'new mexico': 'NM',
  'new york': 'NY',
  'north carolina': 'NC',
  'north dakota': 'ND',
  ohio: 'OH',
  oklahoma: 'OK',
  oregon: 'OR',
  pennsylvania: 'PA',
  'rhode island': 'RI',
  'south carolina': 'SC',
  'south dakota': 'SD',
  tennessee: 'TN',
  texas: 'TX',
  utah: 'UT',
  vermont: 'VT',
  virginia: 'VA',
  washington: 'WA',
  'west virginia': 'WV',
  wisconsin: 'WI',
  wyoming: 'WY',
};
const NUMBER: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

/** The text with every US state it names replaced by `§`, and their codes. */
function maskStates(line: string): { text: string; states: string[] } {
  const found = new Set<string>();
  let text = line.replaceAll('§', ' ');
  // The longer name first, so West Virginia is not also Virginia.
  for (const [name, code] of Object.entries(STATE_NAMES).sort(([a], [b]) => b.length - a.length)) {
    text = text.replace(new RegExp(`\\b${name}\\b`, 'gi'), () => {
      found.add(code);
      return '§';
    });
  }
  text = text.replace(/\b[A-Z]{2}\b/g, (code, at: number, all: string) => {
    if (!UsState.safeParse(code).success) return code;
    // These are also words, so they only count after a comma, as in "Portland, OR".
    if (WORD_CODES.includes(code) && !/,\s*$/.test(all.slice(0, at))) return code;
    found.add(code);
    return '§';
  });
  return { text, states: [...found].sort() };
}
const WORD_CODES = ['OR', 'IN', 'ME', 'OK', 'HI'];

/** Codes of the US states a text names. */
export const statesIn = (line: string): string[] => maskStates(line).states;

/** Words that turn a named place around, or point somewhere without naming it. */
export const ELSEWHERE =
  /\b(except\w*|exclud\w*|outside|other|rest|not|non|elsewhere|but|besides|beyond|apart|aside|without|minus)\b/i;
const NEGATION = /\b(no|not|never|cannot|nobody|none|ineligible|unavailable)\b|n['’]t\b/i;
const FIGURE = /[$€£]\s?\d/;
/** One figure or one range. */
const FIGURES = /[$€£]\s?\d[\d,.]*\s?k?\b(?:\s*(?:-|–|—|to)\s*[$€£]?\s?\d[\d,.]*\s?k?\b)?/gi;
/** Sentences. "U.S." does not end one. */
const clauses = (line: string) =>
  line.split(/(?<=[.!?])(?<!\bu\.s\.)\s+|\s*[;|•]\s*/i).filter((c) => c.trim());
/**
 * Numbers that are no amount: a list marker, "100%", and "401(k)" where it is named like a benefit.
 * "Up to 401k" or "401k USD" may be money.
 */
const NO_AMOUNT =
  /^\W{0,10}\d{1,2}[.)](?=\s|$)|\b100\s?%|(?<=^\W{0,10}|[,(+&]\s*|\b(?:plus|and|with|offer|including)\s+)401\s?\(?k\b\)?(?!\s*(?:usd|dollars|eur|gbp|per|a|an)\b|\s*[/$€£])/gi;
/**
 * How many separate amounts a text gives. A range is one. Any other number counts too, because
 * "up to 200000" is as much a second amount as "up to $200,000".
 */
const amounts = (text: string) =>
  (text.match(FIGURES)?.length ?? 0) +
  (text
    .replace(FIGURES, ' ')
    .replace(NO_AMOUNT, ' ')
    .match(/\d[\d,.]*/g)?.length ?? 0);

/** Words that can stand around a pay figure without limiting where it applies. */
const PAY_WORDS = new Set(
  `a about additional addition all also an and annual annualized annually annum any anywhere applicable
  approximately are around as at available base based be benefits between bonus bonuses budget but
  by candidate cash commensurate company compensation competitive contract day daily depending
  depends dental discretionary dollars doe dow eligible employees equity estimated excellent
  expected experience for from full fully gross health hire hiring hour hourly hr in include
  included includes including individual insurance is job k level listed location locations may max
  maximum medical min minimum month monthly national nationally nationwide negotiable new not of
  offer offered offering offers on or ote our package paid pay per performance permanent plus
  position posted potential pre qualifications range ranges rate remote remotely retirement role
  salary sign signing skill skills starting starts state states stock target tax the this time to
  total up us usa usd united vacation vision wage we week weekly will with within year yearly yr
  you your`.split(/\s+/),
);
const limits = (text: string) =>
  (text.replace(/\bu\.s\.(a\.)?/gi, 'us').match(/[\p{L}§]+/gu) ?? []).some(
    (w) => WORD_CODES.includes(w) || !PAY_WORDS.has(w.toLowerCase()),
  );
/** States named together, as in "Ohio, Texas and Iowa". */
const LIST = '§(?:(?:\\s*[,/&]\\s*|\\s+)(?:(?:and|or)\\s+)?§)*';

const CITY = /\b[A-Z][\w.]+,\s*(?=[A-Z]{2}\b)/g;
/** Drops the city from "Columbus, OH", but not the state from "Ohio, OR". */
const dropCity = (city: string) => (statesIn(city).length ? city : '');

/** The states a text names are one place, and it says nothing else that might be another. */
function onePlace(text: string): boolean {
  // "Columbus, OH" is in Ohio.
  const { text: masked, states } = maskStates(text.replace(CITY, dropCity));
  const lists = masked.match(new RegExp(LIST, 'g')) ?? [];
  const rest = masked
    .replaceAll('§', ' ')
    .replace(
      /\b(residents?|applicants?|candidates?|living|live|those|who|only|work|working|hybrid|on-?site)\b/gi,
      ' ',
    );
  // Named twice, it is still one place when there is only one state: "Ohio: max N in Ohio".
  return (lists.length === 1 || states.length === 1) && !limits(rest);
}

/**
 * Where the pay in a sentence applies, or null when nothing in it limits that. State codes when
 * they are all there is to say. Anything else is kept in the sentence's own words, wherever they
 * stand, so "outside Ohio" never becomes Ohio and "in Canada" never becomes everywhere.
 */
function payPlace(sentence: string): string | null {
  // One figure is read per sentence. With several, which one counts is not certain.
  if (amounts(sentence) > 1) return `Not clear: ${sentence}`.slice(0, 200).trim();
  return placeNamed(sentence);
}
/** The same, however many figures the sentence holds. */
function placeNamed(sentence: string): string | null {
  const states = statesIn(sentence);
  const rest = withoutFigures(sentence);
  if (!limits(rest) && !(ELSEWHERE.test(rest) && /\b(locations?|states?|us)\b/i.test(rest))) {
    return null;
  }
  if (states.length && !ELSEWHERE.test(rest)) {
    // "Remote in Ohio, max $100,000 in Canada": Ohio is where the work is, not the pay.
    return onePlace(rest) ? states.join(', ') : `Not clear: ${states.join(', ')}`;
  }
  const label = /^([^:]+):/.exec(rest)?.[1];
  const words = (label && limits(label) ? label : rest)
    .replace(/\s+/g, ' ')
    .replace(/^[\s:;,.–-]+|[\s:;,.–-]+$/g, '');
  return words.length <= 200 ? words : `Not clear: ${states.join(', ') || 'places'}`;
}

/** Tells whether pay for a place, as `placeNamed` gives it, may also be pay in given states. */
function covers(place: string | null): (states: string[]) => boolean {
  if (place === null) return () => true;
  const words = place.replace(/^Not clear: /, '');
  const named = statesIn(words);
  const turn = words.search(ELSEWHERE);
  if (turn >= 0 && !statesIn(words.slice(0, turn)).length) {
    // "Outside Texas" takes in Ohio. "Other locations" are not the ones named elsewhere.
    if (named.length) return (states) => states.some((s) => !named.includes(s));
    const others = /\b(other|rest|elsewhere)\b/i.test(words);
    return () => !others;
  }
  if (named.length) return (states) => states.some((s) => named.includes(s));
  // "Canada" is another place. Other words may mean anything.
  const another = onlyScope(words);
  return () => !another;
}

/** Pay on top of the salary, or beside it. */
const AWARD =
  /\b(bonus(es)?|equity|stock|sign|signing|benefits?|insurance|health|medical|dental|vision|retirement|vacation|budget|discretionary|additional|addition|performance)\b/i;
/** Something named as an extra: "plus equity", "and a signing bonus". */
const EXTRA = new RegExp(
  `(?:\\b(?:plus|and|as well as)\\b|\\+)\\s*(?:\\w+ ){0,4}?${AWARD.source}`,
  'i',
);
/**
 * What the figure in a sentence is: pay, an award beside the pay, or possibly either. An award
 * named with the figure is a label for it, as in "$200,000 (equity)", unless it is plainly an
 * extra, as in "$200,000 (plus equity)".
 */
function figureIs(sentence: string): 'pay' | 'award' | 'mixed' {
  const m = sentence.match(FIGURES)?.[0] ?? '';
  const at = sentence.indexOf(m);
  const before = sentence.slice(0, at);
  const after = sentence.slice(at + m.length);
  if (/\bpackage\b/i.test(sentence)) return 'mixed';
  if (/\b(includ\w*|with)\b/i.test(sentence) && AWARD.test(sentence)) return 'mixed';
  // In "$200,000+ equity" the sign may belong to the figure, with or without a space after it.
  const attached = after.startsWith('+');
  const extra = attached ? null : EXTRA.exec(after);
  const label = extra ? after.slice(0, extra.index) : after;
  if (!AWARD.test(`${before} ${label}`)) return 'pay';
  const salary = /\b(salary|base|wage)\b/i;
  // "$200,000 base, bonus and stock": the figure has its label, and a list follows.
  const comma = label.indexOf(',');
  const nearest = `${before} ${comma < 0 ? label : label.slice(0, comma)}`;
  if (!AWARD.test(nearest)) return salary.test(nearest) ? 'pay' : 'mixed';
  return salary.test(nearest) || attached ? 'mixed' : 'award';
}

/** Words that join a place to a figure. */
const JOINS = new Set(
  `in for within outside except excluding not other all any but the states state of and or
  everywhere elsewhere we § ¶`.split(/\s+/),
);
/**
 * Whether the words around a figure only say what is paid and where: "California", "in Canada",
 * "all states but Ohio". A verb, or anything else in small letters, says something more.
 */
function onlyScope(text: string): boolean {
  let named = false;
  let placed = false;
  let people = false;
  const words = text.replace(/\bbased on experience\b/gi, ' ');
  for (const w of maskPlaces(withoutFigures(words)).masked.match(/[\p{L}§¶]+/gu) ?? []) {
    const small = w.toLowerCase();
    const joins =
      JOINS.has(small) || (small !== 'based' && small !== 'only' && PAY_WORDS.has(small));
    // After a name that is no state, only another name may follow: not "Must be", "Based in".
    if (joins ? named && small === w && !PAY_WORDS.has(small) : !/^\p{Lu}/u.test(w)) return false;
    if (joins && named && /^(in|to|be|of|for|from|at|is|with)$/.test(small)) return false;
    if (!joins) named = true;
    placed ||= !joins || w === '§' || w === '¶';
    people ||= HIRING.test(small);
  }
  // "Not hiring in Ohio, max $200,000": beside a place, these may say who can have the job.
  return !(placed && people);
}
/** The pay words that are also about the job or the people, and not only about the money. */
const HIRING =
  /^(available|be|candidate|company|contract|eligible|employees|experience|hire|hiring|job|listed|locations?|new|not|offer|offered|offering|offers|position|posted|remote|remotely|role|starting|starts|will|you|your)$/;

const MODE = /\b(hybrid|on[- ]?site|in[- ](the )?office|remote(ly)?)\b/i;
const ATTENDED = '(?:hybrid|on[- ]?site|in[- ](?:the )?office)';
const ANY_MODE = `(?:${ATTENDED}|remote(?:ly)?)`;
const MODES = `${ANY_MODE}(?:(?:,? (?:or|nor) (?:fully )?|/)${ANY_MODE})*`;
const NOUN =
  '(?: (?:work|working|days?|roles?|positions?|jobs?|options?|schedules?|attendance|visits?|presence|requirements?|arrangements?)){0,2}';
const NO = "(?:\\b(?:no|not|never|without|neither|cannot|non|rather than|instead of)\\b|n['’]t\\b)";
const SMALL =
  '(?:(?:a|an|any|be|the|fully|regular|mandatory|required|available|offer|offering|offered|as|for|to|work|come|have|or) ){0,4}';
const OFFERED =
  '(?:available|offered|an option|possible|required|needed|necessary|permitted|allowed|supported|expected|mandatory|accepted|considered)';
const STOP = '(?=\\W*$|\\s*[,)]| (?:and|but)\\b)';
/** "No on-site work", "not hybrid or on-site": the whole statement, with nothing after it. */
const DENIED_BEFORE = new RegExp(`${NO}[ -]+${SMALL}${MODES}${NOUN}(?: ${OFFERED})?${STOP}`, 'gi');
/** "Hybrid is not available", "on-site: no". */
const DENIED_AFTER = new RegExp(
  `\\b${MODES}${NOUN}(?:(?: (?:is|are|was|will be))?(?:(?: not|n['’]t| never| no longer)(?: currently)? ${OFFERED}| (?:unavailable|excluded|prohibited|impossible|ruled out))|: ?(?:no|not ${OFFERED}|unavailable))(?: at this time| for this (?:role|position|job))?${STOP}`,
  'gi',
);

const END = '\\W*(?:residents?|applicants?|candidates?|(?:due|because) .*|at this time)?\\W*$';
const re = (s: string) => new RegExp(s, 'i');
/** The only wordings read as ruling states out. Each needs all the states it names. */
const RULED_OUT = [
  re(`\\b(?:except(?: for| in)?|excluding|other than)\\s+§${END}`),
  re(
    `\\b(?:not|unavailable)(?: currently)?(?: available| open| offered| eligible| hiring| possible)?(?: in| to)(?: residents of)?\\s+§${END}`,
  ),
  re(`\\b(?:all states|any state|everywhere|anywhere) but(?: in)?\\s+§${END}`),
  re(`(?<=^\\W*(?:fully |100% )?remote(?:ly)?(?: only| work)?)\\W*outside(?: of)?\\s+§\\W*$`),
  re(
    `^\\W*§(?: residents?| applicants?| candidates?)?(?: is| are)?(?: currently)? (?:not (?:eligible|available|accepted|considered|supported)|ineligible|excluded|unavailable)\\W*$`,
  ),
];

/*
 * The plain forms. A sentence settles something only when every part of it is one of these, from
 * its first word to its last. `§` stands for the states it names together and `¶` for the US.
 * Anything else about a place or a way of working is left to the reader, so wording nobody thought
 * of ends in a question and not in an answer.
 */
const plain = (s: string) => new RegExp(`^(?:${s})$`, 'i');
const WHO = '(?:residents|applicants|candidates)';
const NATION = '(?:¶|nationwide|us-?wide)';
const WHERE = `(?:(?:only|to|for|in|within|from|across|throughout|anywhere in|residents of) )*(?:§|${NATION})(?: ${WHO})?(?: only)?`;
const SUBJECT =
  "(?:(?:(?:this|the|our)(?: (?:role|position|job))?(?: is)?|it is|it['’]s|we are|we['’]re)(?: an?)? |an? )?";
const JOB = '(?: (?:work|roles?|positions?|jobs?))?';
const REMOTE = plain(
  `${SUBJECT}(?:(?:fully|100%|completely|entirely) )?remote(?:ly)?${JOB}(?: only)?(?: (?:is|are))?(?: (?:available|open|offered|eligible))?(?: ${WHERE})?`,
);
const ATTENDANCE = plain(
  `${SUBJECT}${ATTENDED}${JOB}(?: only)?(?:(?: (?:is|are))? (?:required|mandatory))?(?: ${WHERE})?`,
);
/** How a hybrid week is divided. Only read next to the word itself. */
const DAYS = plain(
  `\\w+ days?(?: (?:a|per) week)?(?: (?:remote|${ATTENDED}))?(?: (?:a|per) week)?`,
);
const WHERE_ONLY = plain(
  `(?:(?:open|available|offered|hiring) )?${WHERE}(?: (?:are|is))?(?: (?:eligible|welcome))?(?: only)?`,
);
const MUST_LIVE = plain(
  `(?:(?:${WHO}|you) )?must (?:reside|live|be (?:located|based|residents?)) (?:in|within|of) (?:§|${NATION})`,
);
const NOT_OUTSIDE = plain(
  `no (?:work|working|hiring|${WHO})(?: (?:is|are))?(?: (?:permitted|allowed|available))? outside(?: of)? §`,
);
const NOTHING = plain(
  "(?:(?:this|it|the role|this role|you|we|there)(?: (?:is|are|have)|['’](?:s|re))?(?: an?)?)?",
);

type Location = Extract<Annotation, { kind: 'location' }>;
type Residence = Location['residence'];

/** What a sentence, a line or the whole posting says about where and how the work is done. */
interface Place {
  remote: boolean;
  attended: 'hybrid' | 'onsite' | null;
  noRemote: boolean;
  said: Residence[];
  /** Mentions a way of working, or a place, that is not in a plain form. */
  modeUnclear: boolean;
  placeUnclear: boolean;
  /** Holds something that was not understood at all. */
  unread: boolean;
}
const nothing = (): Place => ({
  remote: false,
  attended: null,
  noRemote: false,
  said: [],
  modeUnclear: false,
  placeUnclear: false,
  unread: false,
});

/** The same text with `§` for states named together and `¶` for the US. */
function maskPlaces(text: string) {
  const usa = text
    .replace(/\b(?:the )?(?:united states(?: of america)?|U\.S\.(?:A\.?)?|USA?\b)/g, '¶')
    .replace(/\b(?:the )?united states\b/gi, '¶');
  // "Columbus, OH" is in Ohio.
  const { text: masked, states } = maskStates(usa.replace(CITY, dropCity));
  return { masked: masked.replace(new RegExp(LIST, 'g'), '§'), states };
}

/** May be about a place, in any wording. */
const SOMEWHERE =
  /§|\b(states?|locations?|regions?|countr(y|ies)|resid\w*|liv(e|ing) (in|within|near)|located|based (in|at|near|out)|relocat\w*|commut\w*|offices?|abroad|overseas|citizens?|(exceptions?|exclusions?|restrictions?)( apply)?|(candidates|applicants|employees|hires|you) (must|need to|should) be)\b/i;

/** Reads one sentence, or the part of one before a pay figure. */
function readPlace(sentence: string): Place {
  const out = nothing();
  // Nobody writes one plain sentence this long, and searching it would be slow.
  if (sentence.length > 2000) {
    return { ...out, modeUnclear: MODE.test(sentence), placeUnclear: true, unread: true };
  }
  const { masked, states } = maskPlaces(
    sentence.replace(/^\W*(?:work )?(?:location|workplace|arrangement|work mode)\s*:\s*/i, ''),
  );
  let text = masked;
  const drop = (mark: string) => (m: string) => {
    if (/\bremote/i.test(m)) out.noRemote = true;
    return mark;
  };
  text = text.replace(DENIED_BEFORE, drop(' ')).replace(DENIED_AFTER, drop(' ¤ '));
  // "Remote and hybrid are not available" denies both, though only one stands next to the verb.
  const shared = new RegExp(`${ANY_MODE}${NOUN},? and\\s+¤`, 'i').test(text);
  text = text.replaceAll('¤', ' ');

  const one = (text.match(/§/g) ?? []).length === 1;
  const ruledOut = one ? RULED_OUT.map((r) => r.exec(text)).find((m) => m) : null;
  if (ruledOut && !NEGATION.test(text.slice(0, ruledOut.index))) {
    out.said.push({ rule: 'except', states });
    text = text.slice(0, ruledOut.index);
  }

  const left: string[] = [];
  const parts = text
    .split(/[,()–—]|\s-\s|\b(?:and|but)\b/i)
    .map((p) => p.replace(/^[\s.!;:*•-]+|[\s.!;:*•-]+$/g, '').replace(/\s+/g, ' '));
  for (const part of parts) {
    if (NOTHING.test(part)) continue;
    const where = REMOTE.test(part) || ATTENDANCE.test(part) || WHERE_ONLY.test(part);
    if (REMOTE.test(part)) out.remote = true;
    else if (ATTENDANCE.test(part)) out.attended = /hybrid/i.test(part) ? 'hybrid' : 'onsite';
    else if (DAYS.test(part) && out.attended === 'hybrid') continue;
    else if (MUST_LIVE.test(part) || NOT_OUTSIDE.test(part)) {
      // Having to live in the US narrows nothing that is offered here.
      if (part.includes('§')) out.said.push({ rule: 'only', states });
      continue;
    } else if (!where) {
      left.push(part);
      continue;
    }
    // With two groups of states in one sentence, which is which is not certain.
    if (part.includes('§')) {
      if (one) out.said.push({ rule: /\bonly\b/i.test(part) ? 'only' : 'including', states });
      else out.placeUnclear = true;
    } else if (new RegExp(NATION, 'i').test(part)) out.said.push({ rule: 'anywhere_us' });
  }
  const rest = left.join(', ');
  out.unread = left.length > 0;
  // What is left of a sentence that offers something may limit the offer.
  out.modeUnclear = shared || MODE.test(rest) || (out.unread && (out.remote || !!out.attended));
  out.placeUnclear ||= SOMEWHERE.test(rest);
  return out;
}

/** The one thing several statements add up to, or null when they do not fit together. */
function agreed(said: Residence[]): Residence | null {
  const key = (r: Residence) => JSON.stringify(r);
  const states = (r: Residence) => ('states' in r ? r.states.join() : '');
  // "Nationwide. Not available in Ohio." and "Remote in Ohio. Ohio residents only." add up.
  const rest = said.filter(
    (r) =>
      !(r.rule === 'anywhere_us' && said.some((q) => q.rule === 'except')) &&
      !(r.rule === 'including' && said.some((q) => q.rule === 'only' && states(q) === states(r))),
  );
  return new Set(rest.map(key)).size === 1 ? rest[0]! : null;
}

/** Facts other than pay and location show that a text is about something else. */
const elsewhere = (text: string) =>
  read(text, 'unclear').length > 0 && !SOMEWHERE.test(maskPlaces(text).masked);
/** "We make paper." says something of its own. It must not point back, or at a time or place. */
const ownSubject = (text: string) =>
  /^\W*(we|our (team|company|product|customers))\b/i.test(text) &&
  !/\d|\b(this|that|these|those|it|its|will|then|only|until|after|during|first|later|yet|pay|offer|hir\w+|apply|applies)\b/i.test(
    text,
  ) &&
  !/\b(in|from|at|near|to|for|by) [A-Z]/.test(text) &&
  !MODE.test(text) &&
  !SOMEWHERE.test(maskPlaces(text).masked);
const aside = (text: string) => elsewhere(text) || ownSubject(text) || !/[\p{L}\d]/u.test(text);
const withoutFigures = (text: string) => text.replace(/[$€£]?\s?\d[\d,.]*\s?k?\b/gi, ' ');

/** Reads one sentence of the posting, with or without a pay figure in it. */
function readSentence(sentence: string): Place {
  // How pay is paid out says nothing about the work.
  if (onlyPayout(sentence)) return nothing();
  const c = FIGURE.test(sentence) ? sentence.replace(PAYOUT, ' ') : sentence;
  if (!FIGURE.test(c)) {
    const p = readPlace(c);
    if (p.unread && !p.modeUnclear && !p.placeUnclear && (aside(c) || !limits(c))) p.unread = false;
    return p;
  }
  // Up to the figure it may still be about the work: "Remote in Ohio, up to $100,000".
  const at = c.search(FIGURE);
  const own = c
    .slice(0, at)
    .replace(
      /(?:[\s,:;(–—-]*\b(?:up to|max(?:imum)?|from|at|pay(?:s|ing)?|(?:base )?salary))+\W*$/i,
      '',
    );
  const tail = c.slice(at);
  const offers = MODE.test(own);
  const p = offers ? readPlace(own) : nothing();
  if (MODE.test(tail)) p.modeUnclear = true;
  // "Must be based in California, max $200,000" says where to live before it says what is paid.
  const lives = offers || onlyScope(own) ? null : readPlace(own);
  const plainly = lives && !lives.unread && !lives.placeUnclear;
  if (plainly) {
    p.said.push(...lives.said);
    if (lives.said.some((r) => r.rule === 'except')) p.placeUnclear = true;
  }
  // What is not part of the offer may only say what is paid, and where.
  for (const part of [...(offers || plainly ? [] : [own]), ...tail.split(/[,()–—](?!\d)/)]) {
    // Nor does the time an amount is spread over.
    if (onlyScope(part.replace(TERM, ' '))) continue;
    p.unread = true;
    if (SOMEWHERE.test(maskPlaces(part).masked) || /\p{Lu}/u.test(part.trim())) {
      p.placeUnclear = true;
    }
  }
  // "Remote nationwide, max $200,000, except Ohio" may limit either.
  if (p.remote && /[,(–—-]\D*§/.test(maskPlaces(tail).masked)) p.placeUnclear = true;
  return p;
}

interface ReadLine {
  body: string;
  /** `text` is ordinary text. The others are known for what they are. */
  is: 'text' | 'title' | 'heading' | 'other';
  /** Whether other facts were found on the line, and where each new one goes. */
  add: (d: Draft, evidence?: Range) => void;
}
/** One sentence. The reading below never asks which line it came from. */
interface Sentence {
  text: string;
  is: ReadLine['is'];
  line: number;
  /** Where it stands in its line. */
  at: Range;
  place: Place;
}

function sentencesOf(lines: ReadLine[]): Sentence[] {
  const all = lines.flatMap(({ body, is }, line) => {
    let from = 0;
    return (is === 'text' ? clauses(body) : [body]).map((text): Sentence => {
      const start = body.indexOf(text, from);
      from = start + text.length;
      const place =
        is === 'text' ? readSentence(text) : is === 'title' ? readPlace(text) : nothing();
      return { text, is, line, at: { start, end: from }, place };
    });
  });
  // "California:" above a figure says where the pay applies, not who may live where.
  let paid = false;
  for (let k = all.length - 1; k >= 0; k--) {
    const s = all[k]!;
    if (s.is === 'text' && FIGURE.test(s.text)) paid = payPlace(s.text) === null;
    else if (paid && s.is === 'text' && /:\W*$/.test(s.text) && onlyScope(s.text)) {
      s.place = nothing();
      paid = false;
    } else if (!neutral(s.text) || MODE.test(s.text)) paid = false;
  }
  return all;
}

/** Pay words that say how it is counted. A figure read without them would be another figure. */
const COUNTED =
  /\b(hour|hourly|hr|day|daily|week|weekly|month|monthly|total|ote|contract|package)\b/i;
/** Says nothing that could limit a figure or an offer beside it. */
const neutral = (text: string) =>
  !limits(withoutFigures(text)) && !COUNTED.test(text) && amounts(text) === 0;
/** Neutral, and names no award that a figure beside it could be. */
const neutralToPay = (text: string) => neutral(text) && !AWARD.test(text);

/**
 * The nearest text on one side that is not understood, or null. `known` says whether a sentence is
 * understood; null means it is neutral and the one behind it counts.
 */
function beside(
  all: Sentence[],
  k: number,
  step: 1 | -1,
  known: (s: Sentence) => boolean | null,
): string | null {
  for (let j = k + step; j >= 0 && j < all.length; j += step) {
    const s = all[j]!;
    // A line ending in a colon belongs to what comes after it.
    if (step === 1 && /:\W*$/.test(s.text)) return null;
    const is = known(s);
    // Far off, neutral text says nothing sure any more.
    if (is === false || (is === null && Math.abs(j - k) >= 20)) return s.text;
    if (is) return null;
  }
  return null;
}

/**
 * Adds the location facts. The whole posting is read first and decided once: whatever leaves one
 * offer open leaves every other open too, so no fact can clear or reject what another put in doubt.
 * Returns whether the posting says one clear thing about who may live where.
 */
function addLocations(lines: ReadLine[], all: Sentence[]): boolean {
  const offers = (p: Place) => p.remote || p.attended !== null;
  const known = ({ text, is, place: p }: Sentence): boolean | null => {
    if (is !== 'text') return true;
    if (p.unread) return false;
    return FIGURE.test(text) || aside(text) ? true : null;
  };
  const open = all.some(
    (s, k) =>
      s.place.modeUnclear ||
      (offers(s.place) &&
        (s.place.unread ||
          beside(all, k, 1, known) !== null ||
          beside(all, k, -1, known) !== null)),
  );
  const remote = all.some((s) => s.place.remote);
  const noRemote = all.some((s) => s.place.noRemote);
  const attended = all.some((s) => s.place.attended);
  const modeClear = !open && !(remote && (noRemote || attended));

  const said = all.flatMap((s) => s.place.said);
  const firstPaid = all.findIndex((s) => FIGURE.test(s.text));
  const decided = agreed([...new Map(said.map((r) => [JSON.stringify(r), r])).values()]);
  const placeClear =
    decided !== null &&
    !all.some(
      (s, k) =>
        s.place.placeUnclear ||
        // After a figure it may be the pay that an exclusion limits.
        (firstPaid >= 0 &&
          k > firstPaid &&
          !offers(s.place) &&
          s.place.said.some((r) => r.rule === 'except')),
    );

  const byLine = new Map<number, Place[]>();
  for (const s of all) {
    if (s.is === 'text') byLine.set(s.line, [...(byLine.get(s.line) ?? []), s.place]);
  }
  for (const [line, places] of byLine) {
    if (!places.some((p) => offers(p) || p.noRemote || p.modeUnclear)) continue;
    const way = places.find((p) => p.attended === 'hybrid') ?? places.find((p) => p.attended);
    const mode = way?.attended ?? (places.some((p) => p.remote) ? 'remote' : 'unspecified');
    // A fact claims only what its own line says, and only if the rest of the posting agrees: it
    // must not offer the whole country where another line leaves a state out.
    const own = agreed(places.flatMap((p) => p.said));
    const same = own?.rule === decided?.rule || (own && 'states' in own);
    lines[line]!.add({
      kind: 'location',
      mode: modeClear ? mode : 'unspecified',
      residence: placeClear && own && same ? own : { rule: 'unspecified' },
    });
  }
  return placeClear;
}

/** Adds one pay fact for each sentence with a figure, and says where it applies if that is sure. */
function addPay(lines: ReadLine[], all: Sentence[], placeClear: boolean): void {
  // "Paid weekly." beside a stated rate says nothing about it. Beside any other figure it may be
  // the rate.
  const knownTo = (stated: boolean) => (s: Sentence) =>
    stated && onlyPayout(s.text) ? null : known(s);
  const known = ({ text, is, place: p }: Sentence): boolean | null => {
    if (is === 'other') return true;
    if (neutralToPay(text)) return is === 'title' ? true : null;
    if (is === 'heading') return !COUNTED.test(text) && !AWARD.test(text);
    if (is === 'title') return !SOMEWHERE.test(maskPlaces(text).masked);
    if (FIGURE.test(text)) return true;
    // "Ohio residents are eligible." names the people the posting is for, not a pay area.
    const people = new RegExp(`\\b(?:${WHO}|eligible|reside|live|located|based)\\b`, 'i');
    if (placeClear && p.said.length && !p.unread && people.test(text)) return true;
    return (
      ((p.remote || p.attended !== null) && !p.modeUnclear && !p.placeUnclear && !p.unread) ||
      aside(text)
    );
  };
  // Pay offered for several places, none of them named with a figure.
  const several = new Set(all.flatMap((s) => s.place.said.map((r) => JSON.stringify(r)))).size > 1;
  const about = (stated: boolean) =>
    all.find(
      ({ text, is }) =>
        is === 'text' &&
        !(stated && onlyPayout(text)) &&
        !FIGURE.test(text) &&
        /\b(pay|salar(y|ies)|compensation|wages?|ranges?|rates?|figures?|bands?)\b/i.test(text) &&
        limits(text) &&
        !elsewhere(text),
    )?.text;
  /** The heading a sentence stands under, when it may name a place or a level: "California:". */
  const under: (string | undefined)[] = [];
  let heading: string | undefined;
  for (const { text, is } of all) {
    if (is === 'heading') heading = undefined;
    under.push(heading);
    if (is === 'text' && /:\W*$/.test(text)) heading = neutralToPay(text) ? heading : text;
  }
  const figures = new Map<number, number>();
  for (const s of all) {
    if (s.is === 'text' && FIGURE.test(s.text)) {
      figures.set(s.line, (figures.get(s.line) ?? 0) + 1);
    }
  }
  const found = all.flatMap((s, k) => {
    const pay = s.is === 'text' ? payIn(s.text) : null;
    if (!pay) return [];
    const rate = periodOf(s.text);
    // "$65" with no period is hardly a year's pay.
    const small = Number(pay.max ?? pay.min) < 20_000;
    const period = rate && (rate.stated || !small) ? rate.period : null;
    const text = s.text.replace(PAYOUT, ' ');
    const [is, place] = [figureIs(text), payPlace(text)];
    const basis = is === 'mixed' ? ('total' as const) : pay.basis;
    return [{ s, k, pay, is, place, period, basis, stated: rate?.stated === true }];
  });
  // Pay that no fact holds, or not all of it: a figure of no clear period, and a sentence with
  // several. It still counts as unread for any figure it could be compared with.
  const unread = found.flatMap(({ s, is, period, basis }) => {
    const text = s.text.replace(PAYOUT, ' ').replace(TERM, ' ');
    const several = amounts(text) > 1;
    const salary = /\b(salary|base|wage)\b/i.test(text);
    if (is === 'award' ? !(several && salary) : period !== null && !several) return [];
    // A number with no sign may be in any currency.
    const bare = amounts(text) > (text.match(FIGURES)?.length ?? 0);
    const signs = bare ? null : (text.match(/[$€£]/g) ?? []).map((c) => CURRENCY[c]);
    return [
      {
        s,
        covers: covers(placeNamed(text)),
        currency: (c: string) => !signs || signs.includes(c),
        // "Total $300,000, base $200,000" holds both kinds.
        basis: (b: string) => b === (is === 'award' ? 'base' : basis) || (several && salary),
      },
    ];
  });
  const rival = (f: (typeof found)[number]) => {
    const states = f.place === null ? null : statesIn(f.place);
    return unread.find(
      (u) =>
        u.s !== f.s &&
        u.basis(f.basis) &&
        u.currency(f.pay.currency) &&
        (states === null || u.covers(states)),
    )?.s.text;
  };
  for (const f of found) {
    const { s, k, pay, is, place, period, stated } = f;
    if (period === null) continue;
    let basis: (typeof f)['basis'] | 'equity' | 'variable' = f.basis;
    if (is === 'award') {
      // Many awards are paid once. One is only suggested when it states a rate and is of one kind.
      const equity = /\b(equity|stock)\b/i.test(s.text);
      const bonus = /\bbonus(es)?\b/i.test(s.text);
      if (!stated || /\bsign/i.test(s.text) || equity === bonus) continue;
      basis = equity ? 'equity' : 'variable';
    }
    let location = is === 'mixed' ? `Not clear: ${s.text}`.slice(0, 200).trim() : place;
    if (location === null || /^[A-Z]{2}(, [A-Z]{2})*$/.test(location)) {
      const near = knownTo(stated);
      const by =
        beside(all, k, -1, near) ??
        // A heading after a figure starts something else: "Benefits".
        beside(all, k, 1, (n) => (n.is === 'heading' ? true : near(n))) ??
        under[k] ??
        about(stated) ??
        (is === 'pay' ? rival(f) : undefined);
      if (by || (location === null && several)) {
        location = `Not clear: ${by ?? 'several places'}`.slice(0, 200).trim();
      }
    }
    // Alone on its line it cites the line; otherwise its own words.
    lines[s.line]!.add(
      { ...pay, basis, period, location },
      figures.get(s.line)! > 1 ? s.at : undefined,
    );
  }
}

function seniority(title: string) {
  const t = title.toLowerCase();
  const table = [
    [/\bintern(ship)?\b/, 'intern'],
    [/\b(junior|jr|entry[- ]level|associate)\b/, 'junior'],
    [/\bprincipal\b/, 'principal'],
    [/\bstaff\b/, 'staff'],
    [/\bdirector\b/, 'director'],
    [/\bmanager\b/, 'manager'],
    [/\blead\b/, 'lead'],
    [/\b(senior|sr)\b/, 'senior'],
    [/\b(mid|intermediate)\b/, 'mid'],
  ] as const;
  return table.find(([re]) => re.test(t))?.[1] ?? 'unstated';
}

const amount = (raw: string, k: string | undefined) => {
  const n = raw.replaceAll(',', '');
  return k ? String(Number(n) * 1000) : n;
};

type Period = Extract<Annotation, { kind: 'pay' }>['period'];
const RATES: [Period, RegExp][] = [
  ['hour', /\b(hour|hr|hourly)\b|\/h/i],
  ['day', /\b(day|daily)\b/i],
  ['week', /\b(week|weekly)\b/i],
  ['month', /\b(month|monthly)\b/i],
  ['year', /\b(year|yr|yearly|annum|annual|annually|annualized)\b/i],
];
const OFTEN =
  '(?:(?:(?:once|twice) )?(?:bi|semi)?-?(?:daily|weekly|monthly|annually)|quarterly|(?:(?:once|twice) )?(?:a|per|each|every)(?: other| two)? (?:day|week|month|quarter|year)s?)';
/** How often pay is paid out, which is not the period an amount covers. */
const PAYOUT = new RegExp(
  `\\b(?:paid|payable)(?: out)?(?: in(?: equal)?| on a)? ${OFTEN}(?: (?:basis|installments?|instalments?|payments?))?\\b|\\b(?:with |in )?(?:equal )?${OFTEN} (?:payments?|payouts?|installments?|instalments?)\\b`,
  'gi',
);
/** A sentence that says how often pay is paid out and nothing else: "Salary is paid weekly." */
const onlyPayout = (text: string) => {
  const rest = text.replace(PAYOUT, ' ¤ ');
  return /^\W*(?:(?:(?:the|this|your|our|all) )?(?:(?:base )?(?:salary|salaries|pay|wages)|it|you|employees)(?: (?:is|are|will be))? )?\s*¤\W*$/i.test(
    rest,
  );
};
/** The time an amount is spread over: "vesting annually over 4 years", "a four-year grant". */
const TERM = new RegExp(
  `(?:\\bvest(?:s|ed|ing)?\\b\\s*)?(?:\\b(?:annually|monthly|quarterly)\\s+)?\\b(?:(?:over|across|every)\\s+(?:a\\s+)?)?(?:\\d{1,2}|${Object.keys(NUMBER).join('|')})[- ](?:years?|months?)\\b|\\bquarterly\\b|(?<=\\b(?:equity|stock) )grants?\\b`,
  'gi',
);
/** Several years, or a period no fact can hold. */
const SPAN =
  /\b(years|months|weeks|days|quarter|quarterly|fortnight\w*|project|once|one-time)\b|\b\w+-(year|month|week|day)\b|\b(bi|semi)-?(weekly|monthly|annual\w*)\b/i;

/** The period the figure in a sentence covers, whether it is stated, or null when it is not clear. */
function periodOf(sentence: string): { period: Period; stated: boolean } | null {
  const rest = sentence.replace(PAYOUT, ' ');
  if (SPAN.test(rest)) return null;
  const rates = RATES.filter(([, r]) => r.test(rest)).map(([p]) => p);
  if (rates.length === 1) return { period: rates[0]!, stated: true };
  // "$100,000 paid monthly" may be a rate or a payout. A salary with no period at all is yearly.
  return rates.length || rest !== sentence ? null : { period: 'year', stated: false };
}

const CURRENCY: Record<string, string> = { $: 'USD', '€': 'EUR', '£': 'GBP' };
/** The first pay figure or range in a sentence, without its period. */
function payIn(line: string): Omit<Extract<Draft, { kind: 'pay' }>, 'location' | 'period'> | null {
  const l = line.toLowerCase();
  const pay =
    /([$€£])\s?(\d[\d,]*(?:\.\d+)?)\s?(k)?(?:\s*(?:-|–|—|to)\s*[$€£]?\s?(\d[\d,]*(?:\.\d+)?)\s?(k)?)?/i.exec(
      line,
    );
  if (!pay) return null;
  const currency = CURRENCY[pay[1]!]!;
  const low = amount(pay[2]!, pay[3] ?? (pay[4] ? pay[5] : undefined));
  const high = pay[4] ? amount(pay[4], pay[5]) : null;
  const upTo = /\b(up to|maximum|max)\b/.test(l);
  return {
    kind: 'pay',
    min: upTo && !high ? null : low,
    max: high ?? (upTo ? low : null),
    currency,
    basis: /\b(total|ote)\b/.test(l) ? 'total' : /\bcontract\b/.test(l) ? 'contract' : 'base',
    top: upTo ? 'maximum' : 'target',
  };
}

/** Every fact one line states, but for pay and location. Several facts may share a line. */
function read(line: string, strength: Strength): Draft[] {
  const out: Draft[] = [];
  const l = line.toLowerCase();
  const own: Strength = /\b(preferred|nice to have|a plus|bonus|ideally)\b/.test(l)
    ? 'preferred'
    : /\b(must|required|requires|mandatory|minimum|at least)\b/.test(l)
      ? 'required'
      : strength;

  const years =
    /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s*\+?\s*(?:or more )?years?\b(?:['’])?(.*)/i.exec(
      line,
    );
  if (years) {
    const n = NUMBER[years[1]!.toLowerCase()] ?? Number(years[1]);
    const what =
      /\b(?:in|with|of|using|writing)\s+(?:(?:professional|production|hands-on|paid)\s+)?([A-Z][\w+#.]*)/.exec(
        years[2]!,
      );
    out.push({
      kind: 'requirement',
      strength: own,
      needs: {
        test: 'experience',
        competency: what ? what[1]!.replace(/\.$/, '') : null,
        months: n * 12,
        wording: /\b(typically|usually|generally|around|about)\b/.test(l) ? 'typical' : 'at_least',
      },
    });
  }
  const degree = (
    [
      ['doctorate', /\b(ph\.?d|doctorate)\b/],
      ['master', /\b(master['’]?s|m\.?s\.? degree|graduate degree)\b/],
      [
        'bachelor',
        /\b(bachelor['’]?s?|b\.?s\.?c?\.? (?:degree|in)|undergraduate degree|college degree)\b/,
      ],
    ] as const
  ).find(([, re]) => re.test(l));
  if (degree) {
    const field =
      /\b(?:degree|master['’]?s|bachelor['’]?s?|ph\.?d\.?|doctorate|science|arts)\s+in\s+([a-z][a-z ]*?)(?=\s+(?:or|and|with|from|is|required|preferred|plus)\b|[^a-z ]|$)/i.exec(
        line,
      );
    out.push({
      kind: 'requirement',
      strength: own,
      needs: { test: 'education', level: degree[0], field: field?.[1]!.slice(0, 200) ?? null },
    });
  }
  if (/\b(licen[cs]ed?|licensure)\b/.test(l) && !/software licen/.test(l)) {
    out.push({
      kind: 'requirement',
      strength: own,
      needs: { test: 'credential', name: line.trim().slice(0, 200), type: 'license' },
    });
  }
  if (/\bsecurity clearance\b/.test(l)) {
    out.push({
      kind: 'requirement',
      strength: own,
      needs: { test: 'credential', name: 'Security clearance', type: 'clearance' },
    });
  }
  if (l.includes('sponsor') && /\b(no|not|without|unable to)\b.*\bsponsor/.test(l)) {
    out.push({
      kind: 'requirement',
      strength: 'required',
      needs: { test: 'authorization', what: 'no_sponsorship' },
    });
  } else if (/\bauthorized to work\b/.test(l)) {
    out.push({
      kind: 'requirement',
      strength: 'required',
      needs: { test: 'authorization', what: 'work_authorization' },
    });
  }

  if (
    /\b(confidential client|undisclosed (client|employer)|client name (is )?(withheld|confidential)|name (will be )?(shared|disclosed) (after|upon))\b/.test(
      l,
    )
  ) {
    out.push({ kind: 'party_withheld', role: 'end_client' });
  }
  if (/\b(our client|on behalf of (a|our) client)\b/.test(l))
    out.push({ kind: 'hiring_for', value: 'client' });
  if (/\bon-?call\b/.test(l)) {
    out.push({
      kind: 'workload',
      what: 'on_call',
      value: null,
      obligation: /\b(required|must|rotation)\b/.test(l) ? 'required' : 'unclear',
    });
  }
  if (/\bweekends?\b/.test(l)) {
    out.push({
      kind: 'workload',
      what: 'weekend_work',
      value: null,
      obligation: /\b(required|must)\b/.test(l) ? 'required' : 'unclear',
    });
  }
  const hours = /\b(\d{2,3})\s*\+?\s*(?:hours|hrs)\s*(?:a|per|\/)\s*week\b/i.exec(line);
  if (hours)
    out.push({
      kind: 'workload',
      what: 'typical_hours',
      value: Number(hours[1]),
      obligation: 'required',
    });
  return out;
}

/** "Bachelor's degree or 5 years of experience": both halves came from one line joined by "or". */
const joinsByOr = (line: string) => /\bor\b(?! more\b)/i.test(line);

export function parsePosting(text: string): Extraction {
  const annotations: Annotation[] = [];
  const groups: RequirementGroup[] = [];
  let strength: Strength = 'unclear';
  let titled = false;
  let start = 0;
  const lines: ReadLine[] = [];
  text.split('\n').forEach((raw, i) => {
    const lead = raw.length - raw.trimStart().length;
    const body = raw.trim();
    const at: Range = { start: start + lead, end: start + lead + body.length };
    start += raw.length + 1;
    if (!body) return;
    const add = (d: Draft, own?: Range) => {
      const id = `p${i + 1}-${annotations.length + 1}`;
      const range = own ? { start: at.start + own.start, end: at.start + own.end } : at;
      annotations.push({ ...d, id, evidence: [range] } as Annotation);
      return id;
    };
    const line: ReadLine = { body, is: 'heading', add };
    lines.push(line);
    const heading = body
      .replace(/^[#*\s]+/, '')
      .replace(/[:*\s]+$/, '')
      .toLowerCase();
    if (
      /^(minimum |basic |required )?(requirements|qualifications)$|^(what you('ll)? (need|bring)|must have)$/.test(
        heading,
      )
    ) {
      strength = 'required';
      return;
    }
    if (/^(preferred( qualifications| skills)?|nice to have|bonus( points)?)$/.test(heading)) {
      strength = 'preferred';
      return;
    }
    if (
      /^(responsibilities|about( the role| us)?|benefits|what you('ll)? do|duties|compensation|location)$/.test(
        heading,
      )
    ) {
      strength = 'unclear';
      return;
    }
    if (!titled && body.length <= 120 && !/[.!?]$/.test(body)) {
      titled = true;
      line.is = 'title';
      add({ kind: 'title', where: 'advertised', seniority: seniority(body) });
      return;
    }
    const link = /https?:\/\/[^\s<>"')]+/.exec(raw);
    const named = /^(company|employer|hiring organization|client|end client)\s*:\s*(.+)$/i.exec(
      body,
    );
    if (named && !/confidential|undisclosed|withheld/i.test(named[2]!)) {
      line.is = 'other';
      add({
        kind: 'party',
        role: /client/i.test(named[1]!) ? 'end_client' : 'employer',
        name: named[2]!.trim().slice(0, 200),
      });
      return;
    }
    if (link && /\b(original|apply (at|on)|full posting)\b/i.test(body)) {
      line.is = 'other';
      const s = at.start - lead + link.index;
      const id = `p${i + 1}-${annotations.length + 1}`;
      annotations.push({
        kind: 'original_link',
        id,
        evidence: [{ start: s, end: s + link[0].length }],
      });
      return;
    }
    line.is = 'text';
    const ids = read(body, strength).map((d) => ({ d, id: add(d) }));
    const tests = ids.filter(({ d }) => d.kind === 'requirement');
    if (tests.length > 1 && joinsByOr(body)) {
      groups.push({
        id: `g${i + 1}`,
        op: 'any',
        strength: (tests[0]!.d as Extract<Draft, { kind: 'requirement' }>).strength,
        members: tests.map((t) => t.id),
      });
    }
  });
  const sentences = sentencesOf(lines);
  addPay(lines, sentences, addLocations(lines, sentences));
  return {
    schema: EXTRACTION_SCHEMA,
    method: 'parser',
    producer: PARSER,
    reviewed: false,
    form: 'listing',
    completeness: 'partial',
    annotations,
    groups,
    ignored: [],
  };
}
