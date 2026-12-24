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

/** Words that can stand around a pay figure without limiting where it applies. */
const PAY_WORDS = new Set(
  `a about additional addition all also an and annual annualized annually any anywhere applicable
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

/** Has a figure of its own, or is about the work or something else altogether. */
function readable(sentence: string): boolean {
  if (FIGURE.test(sentence) || !limits(sentence) || aside(sentence)) return true;
  const p = readPlace(sentence);
  return (p.remote || !!p.attended) && !p.modeUnclear && !p.placeUnclear && !p.unread;
}

/**
 * Where the pay on a line applies, or null when nothing on it limits that. State codes when they
 * are all there is to say. Anything else is kept in the line's own words, wherever they stand, so
 * "outside Ohio" never becomes Ohio and "in Canada" never becomes everywhere.
 */
function payPlace(line: string): string | null {
  const place = (part: string): string | null => {
    const states = statesIn(part);
    const all = part.match(FIGURES)?.length ?? 0;
    const rest = part.replace(/[$€£]?\s?\d[\d,.]*\s?k?\b/gi, ' ');
    if (!limits(rest) && !(ELSEWHERE.test(rest) && /\b(locations?|states?|us)\b/i.test(rest))) {
      return null;
    }
    // One figure is read per line. With several, which place it belongs to is not certain.
    if (states.length && all > 1) return `Not clear: ${states.join(', ')}`;
    if (states.length && !ELSEWHERE.test(rest)) {
      // "Remote in Ohio, max $100,000 in Canada": Ohio is where the work is, not the pay.
      return onePlace(rest) ? states.join(', ') : `Not clear: ${states.join(', ')}`;
    }
    const label = /^([^:]+):/.exec(rest)?.[1];
    const plain = (label && limits(label) ? label : rest)
      .replace(/\s+/g, ' ')
      .replace(/^[\s:;,.–-]+|[\s:;,.–-]+$/g, '');
    return plain.length <= 200 ? plain : `Not clear: ${states.join(', ') || 'places'}`;
  };
  // What the figure's own sentence says goes first; otherwise the rest of the line may limit it.
  const all = clauses(line);
  const own = place(all.find((c) => FIGURE.test(c)) ?? line);
  if (own === null) return all.length > 1 && all.every(readable) ? null : place(line);
  return all.every(readable) ? own : `Not clear: ${line}`.slice(0, 200).trim();
}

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
  read(text, 'unclear').some((d) => d.kind !== 'pay') && !SOMEWHERE.test(maskPlaces(text).masked);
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

/** Reads a whole line, sentence by sentence. */
function readLine(line: string): Place {
  const out = nothing();
  let paid = false;
  for (const c of clauses(line)) {
    let p: Place;
    if (FIGURE.test(c)) {
      // Up to the figure it may still be about the work: "Remote in Ohio, up to $100,000".
      const at = c.search(FIGURE);
      const own = c
        .slice(0, at)
        .replace(
          /(?:[\s,:;(–—-]*\b(?:up to|max(?:imum)?|from|at|pay(?:s|ing)?|(?:base )?salary))+\W*$/i,
          '',
        );
      const tail = c.slice(at);
      const about = maskPlaces(c).masked;
      p = MODE.test(own) ? readPlace(own) : nothing();
      if (!MODE.test(own) && MODE.test(c) && !/^\W*remote(ly)?\W*$/i.test(own))
        p.modeUnclear = true;
      if (/\b(resid\w*|liv(e|ing)|located|relocat\w*)\b/i.test(about)) p.placeUnclear = true;
      if (p.remote) {
        // "Remote nationwide, max $200,000, except Ohio" may limit either.
        const after = maskPlaces(tail).masked;
        if (/[,(–—-]\D*§/.test(after)) p.placeUnclear = true;
        else if (!after.includes('§') && limits(withoutFigures(after))) p.unread = true;
      }
      paid = true;
    } else {
      p = readPlace(c);
      // After a figure it may be the pay that a sentence limits.
      if (paid && p.said.some((r) => r.rule === 'except')) p.placeUnclear = true;
      if (p.unread && !p.modeUnclear && !p.placeUnclear && (aside(c) || !limits(c))) {
        p.unread = false;
      }
    }
    out.remote ||= p.remote;
    out.noRemote ||= p.noRemote;
    // Two ways of attending are still attending.
    out.attended = out.attended === 'hybrid' ? 'hybrid' : (p.attended ?? out.attended);
    out.said.push(...p.said);
    out.modeUnclear ||= p.modeUnclear;
    out.placeUnclear ||= p.placeUnclear;
    out.unread ||= p.unread;
  }
  if (out.said.length && !agreed(out.said)) out.placeUnclear = true;
  return out;
}

/** The fact a line gives on its own, or null when it offers no way of working. */
function locationOf(p: Place): Pick<Location, 'mode' | 'residence'> | null {
  if (!p.remote && !p.attended && !p.noRemote && !p.modeUnclear) return null;
  const mode =
    p.modeUnclear || (p.remote && (p.attended || p.noRemote || p.unread))
      ? 'unspecified'
      : (p.attended ?? (p.remote ? 'remote' : 'unspecified'));
  const residence = (!p.placeUnclear && agreed(p.said)) || { rule: 'unspecified' as const };
  return { mode, residence };
}

interface ReadLine {
  body: string;
  /** `text` is ordinary text. The others are known for what they are. */
  is: 'text' | 'title' | 'heading' | 'other';
  facts: Annotation[];
}

/**
 * Reads the lines together. A line break says no more than a full stop, so what another line says
 * about a place, a way of working or pay counts as if it stood beside the fact. Where a fact may
 * be limited by it, the fact is left open; nothing is ever made more certain here.
 */
function settle(lines: ReadLine[]): void {
  const read = lines.map(({ body, is }) =>
    is === 'text' || is === 'title' ? readLine(body) : nothing(),
  );
  /** The nearest text on one side that is not understood, stepping over what is neutral. */
  const beside = (i: number, step: 1 | -1, known: (j: number) => boolean | null) => {
    for (let j = i + step; j >= 0 && j < lines.length; j += step) {
      // A line ending in a colon belongs to what comes after it.
      if (step === 1 && /:\W*$/.test(lines[j]!.body)) return null;
      const k = known(j);
      if (k !== null) return k ? null : lines[j]!.body;
      // This far off, neutral lines say nothing sure any more.
      if (Math.abs(j - i) >= 20) return lines[j]!.body;
    }
    return null;
  };

  const facts = lines.flatMap((l) => l.facts);
  const places = facts.filter((a) => a.kind === 'location');
  const modeUnclear = read.some((p) => p.modeUnclear);
  const noRemote = read.some((p) => p.noRemote);
  // A place given on a line of its own has to agree with every place offered.
  const apart = [
    ...new Map(
      read
        .flatMap((p, i) => (lines[i]!.facts.some((a) => a.kind === 'location') ? [] : p.said))
        .map((r) => [JSON.stringify(r), r]),
    ).values(),
  ];
  const fits = (r: Residence) =>
    apart.every(
      (q) =>
        JSON.stringify(q) === JSON.stringify(r) ||
        ((q.rule === 'only' || q.rule === 'including') &&
          (r.rule === 'only' || r.rule === 'including') &&
          q.states.join() === r.states.join()),
    );
  const placeUnclear = read.some((p) => p.placeUnclear) || places.some((a) => !fits(a.residence));
  lines.forEach((line, i) => {
    for (const a of line.facts) {
      if (a.kind !== 'location') continue;
      const known = (j: number) =>
        lines[j]!.is !== 'text' || FIGURE.test(lines[j]!.body) || !read[j]!.unread;
      const open = beside(i, 1, known) ?? beside(i, -1, known);
      if (modeUnclear || (a.mode === 'remote' && (noRemote || open !== null))) {
        a.mode = 'unspecified';
      }
      if (placeUnclear) a.residence = { rule: 'unspecified' };
    }
  });

  // Pay offered for several places, none of them named with a figure.
  const offered = new Set(read.flatMap((p) => p.said.map((r) => JSON.stringify(r))));
  const about = lines.find(
    ({ body, is }) =>
      is === 'text' &&
      clauses(body).some(
        (c) =>
          !FIGURE.test(c) &&
          /\b(pay|salar(y|ies)|compensation|wages?|ranges?|rates?|figures?|bands?)\b/i.test(c) &&
          limits(c) &&
          !elsewhere(c),
      ),
  )?.body;
  lines.forEach((line, i) => {
    for (const a of line.facts) {
      if (
        a.kind !== 'pay' ||
        (a.location !== null && !/^[A-Z]{2}(, [A-Z]{2})*$/.test(a.location))
      ) {
        continue;
      }
      const known = (j: number): boolean | null => {
        const { body, is } = lines[j]!;
        if (is === 'other') return true;
        if (!limits(withoutFigures(body))) return is === 'title' ? true : null;
        if (is === 'heading') return true;
        if (is === 'title') return !SOMEWHERE.test(maskPlaces(body).masked);
        const p = read[j]!;
        const work = (p.remote || p.attended) && !p.modeUnclear && !p.placeUnclear && !p.unread;
        return FIGURE.test(body) || work || clauses(body).every(aside);
      };
      const by = beside(i, -1, known) ?? beside(i, 1, known) ?? about;
      const several = a.location === null && offered.size > 1;
      if (by || several) {
        a.location = `Not clear: ${by ?? 'several places'}`.slice(0, 200).trim();
      }
    }
  });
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

/** Every fact one line states. Several facts may share a line. */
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

  const pay =
    /([$€£])\s?(\d[\d,]*(?:\.\d+)?)\s?(k)?(?:\s*(?:-|–|—|to)\s*[$€£]?\s?(\d[\d,]*(?:\.\d+)?)\s?(k)?)?/i.exec(
      line,
    );
  if (pay) {
    const currency = { $: 'USD', '€': 'EUR', '£': 'GBP' }[pay[1]!]!;
    const low = amount(pay[2]!, pay[3] ?? (pay[4] ? pay[5] : undefined));
    const high = pay[4] ? amount(pay[4], pay[5]) : null;
    const upTo = /\b(up to|maximum|max)\b/.test(l);
    const period = /\b(hour|hr|hourly)\b|\/h/.test(l)
      ? 'hour'
      : /\bday\b/.test(l)
        ? 'day'
        : /\bmonth/.test(l)
          ? 'month'
          : /\bweek/.test(l)
            ? 'week'
            : 'year';
    out.push({
      kind: 'pay',
      min: upTo && !high ? null : low,
      max: high ?? (upTo ? low : null),
      currency,
      basis: /\b(total|ote)\b/.test(l) ? 'total' : /\bcontract\b/.test(l) ? 'contract' : 'base',
      period,
      top: upTo ? 'maximum' : 'target',
      location: payPlace(line),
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
    const line: ReadLine = { body, is: 'heading', facts: [] };
    lines.push(line);
    const add = (d: Draft) => {
      const id = `p${i + 1}-${annotations.length + 1}`;
      annotations.push({ ...d, id, evidence: [at] } as Annotation);
      return id;
    };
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
    const before = annotations.length;
    const location = locationOf(readLine(body));
    if (location) add({ kind: 'location', ...location });
    const ids = read(body, strength).map((d) => ({ d, id: add(d) }));
    line.facts = annotations.slice(before);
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
  settle(lines);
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
