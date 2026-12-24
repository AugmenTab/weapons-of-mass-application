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

/** The states a text names are one place, and it says nothing else that might be another. */
function onePlace(text: string): boolean {
  // "Columbus, OH" is in Ohio.
  const plain = text.replace(/\b[A-Z][\w.]+,\s*(?=[A-Z]{2}\b)/g, (city) =>
    statesIn(city).length ? city : '',
  );
  const { text: masked, states } = maskStates(plain);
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
  return place(clauses(line).find((c) => FIGURE.test(c)) ?? line) ?? place(line);
}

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
const WORDS = (n: number) => `(?:(?!(?:but|and|with)\\b)\\w[\\w'’]* ){0,${n}}?`;
/** Remote work denied in any way, plainly or not. Doubt here must not become an offer. */
const REMOTE_DENIED = [
  new RegExp(`(?:${NO}|\\banything but\\b)[ -]+${WORDS(6)}remote(?:ly)?\\b`, 'i'),
  new RegExp(
    `\\bremote(?:ly)?(?: ${WORDS(4)}(?:(?:not|never|no|cannot|unavailable|prohibited|impossible|excluded|denied|ended|discontinued)\\b|\\w+n['’]t\\b)|: ?(?:no|not|false|unavailable)\\b)`,
    'i',
  ),
];
/** A denial that holds only sometimes. */
const CONDITION =
  /\b(unless|until|first|initial\w*|after|during|yet|before|except(?! (?:for |in )?§))\b/i;

/**
 * A question, a small amount, an option, or something said about a mode that is not plainly yes.
 * No list of ways to say no is complete, so "remote work is off the table" ends here too.
 */
const DOUBTED = [
  new RegExp(`\\b${ANY_MODE}\\b.*\\?`, 'i'),
  new RegExp(
    `\\b(?:zero|little|limited|partial(?:ly)?|partly|occasional(?:ly)?|sometimes|some|minimal|temporar(?:y|ily)|initially|formerly|previously|semi)[ -]+${ANY_MODE}\\b`,
    'i',
  ),
  new RegExp(`\\b${ATTENDED}${NOUN}(?: (?:is|are))? (?:optional|possible|negotiable)\\b`, 'i'),
  new RegExp(
    `\\b${ANY_MODE} ${WORDS(4)}(?:is|are|was|were|has|have|had|will|would|may|might|can|could|should)\\b(?! (?:(?:also|currently|fully|be|only) )*(?:available|offered|possible|supported|welcome|open|allowed|permitted|eligible|required|based|located|limited|restricted|done|performed|fine|for|in|within|anywhere|§))`,
    'i',
  ),
];

interface Modes {
  /** The clause without the hybrid or on-site work it plainly rules out. */
  text: string;
  remote: boolean;
  attended: 'hybrid' | 'onsite' | null;
  noRemote: boolean;
  unclear: boolean;
}

/** Which modes one clause offers and which it rules out, each on its own. */
function clauseModes(clause: string): Modes {
  // Nobody writes one plain sentence this long, and searching it would be slow.
  if (clause.length > 2000) {
    const unclear = MODE.test(clause);
    return { text: clause, remote: false, attended: null, noRemote: false, unclear };
  }
  let text = maskStates(clause).text;
  let noRemote = false;
  let unclear = false;
  let ruledOut = false;
  const drop = (mark: string) => (m: string) => {
    ruledOut = true;
    if (/\bremote/i.test(m)) noRemote = true;
    return mark;
  };
  text = text.replace(DENIED_BEFORE, drop(' ')).replace(DENIED_AFTER, drop(' ¤ '));
  // "Remote and hybrid are not available" denies both, though only one stands next to the verb.
  if (new RegExp(`${ANY_MODE}${NOUN},? and\\s+¤`, 'i').test(text)) unclear = true;
  if (ruledOut && CONDITION.test(text)) unclear = true;
  if (REMOTE_DENIED.some((r) => r.test(text))) noRemote = true;
  const near = new RegExp(
    `${NO}[ -]+${WORDS(6)}${ATTENDED}\\b|\\b${ATTENDED}(?: ${WORDS(4)}(?:not|never|no|cannot|unavailable|excluded)\\b| ${WORDS(4)}\\w+n['’]t\\b|: ?no\\b)`,
    'i',
  );
  if (near.test(text) || DOUBTED.some((r) => r.test(text))) unclear = true;
  return {
    // The states go back in: this text is read again for who may live where.
    text: noRemote || !ruledOut ? clause : withoutAttended(clause),
    remote: !noRemote && /\bremote(ly)?\b/i.test(text),
    attended: /\bhybrid\b/i.test(text)
      ? 'hybrid'
      : new RegExp(`\\b${ATTENDED}\\b`, 'i').test(text)
        ? 'onsite'
        : null,
    noRemote,
    unclear,
  };
}
const withoutAttended = (clause: string) =>
  clause.replace(DENIED_BEFORE, ' ').replace(DENIED_AFTER, ' ');

type Mode = Extract<Annotation, { kind: 'location' }>['mode'];

/**
 * The work mode a line offers, or null when it offers none. Ruling hybrid out does not make a job
 * hybrid, and ruling remote out never leaves it remote. What does not fit together is unspecified.
 */
function modeOf(line: string): Mode | null {
  const parts = clauses(line);
  const all = parts.map(clauseModes);
  const attended = all.filter((m) => m.attended);
  const remote = all.some((m) => m.remote);
  const noRemote = all.some((m) => m.noRemote);
  // "Remote? No."
  const answered = parts.some((c, i) => i > 0 && /^\W*(no|not|nope|never)\W*$/i.test(c));
  if (all.some((m) => m.unclear) || (answered && parts.some((c) => MODE.test(c)))) {
    return 'unspecified';
  }
  if (attended.some((m) => m.attended === 'hybrid')) return 'hybrid';
  // "Remote, on-site twice a year" is neither, until somebody reads it.
  if (attended.length) return remote ? 'unspecified' : 'onsite';
  if (noRemote) return 'unspecified';
  return remote ? 'remote' : null;
}

type Residence = Extract<Annotation, { kind: 'location' }>['residence'];
const MODE = /\b(hybrid|on[- ]?site|in[- ](the )?office|remote(ly)?)\b/i;
const ELIGIBLE =
  /\b(residents?|eligib\w*|ineligible|live|living|reside|residing|located|based|(un)?available|hir(e|ing)|candidates?|applicants?|work(ing)?|open to)\b/i;
const END = '\\W*(?:residents?|applicants?|candidates?|(?:due|because) .*|at this time)?\\W*$';
const re = (s: string) => new RegExp(s, 'i');
/** The only wordings read as ruling states out. Each needs all the states it names. */
const RULED_OUT = [
  re(`\\b(?:except(?: for| in)?|excluding|other than)\\s+${LIST}${END}`),
  re(
    `\\b(?:not|unavailable)(?: currently)?(?: available| open| offered| eligible| hiring| possible)?(?: in| to)(?: residents of)?\\s+${LIST}${END}`,
  ),
  re(`\\b(?:all|any|every|everywhere|anywhere)\\b[\\w ]* but(?: in)?\\s+${LIST}${END}`),
  re(`^\\W*(?:fully |100% )?remote(?:ly)?(?: only| work)?\\W*outside(?: of)?\\s+${LIST}\\W*$`),
  re(
    `^\\W*${LIST}(?: residents?| applicants?| candidates?)?(?: is| are)?(?: currently)? (?:not (?:eligible|available|accepted|considered|supported)|ineligible|excluded|unavailable)\\W*$`,
  ),
];
const ONLY_THERE = [
  re(`\\b(?:no|not|cannot|never)\\b[^,§]{0,30}\\boutside(?: of)?\\s+${LIST}${END}`),
  re(`\\bonly\\b(?: (?:in|for|to|from|within|open|available|residents|of|the))*\\s+${LIST}`),
  re(`${LIST}(?: residents?| applicants?| candidates?| based)*\\W* only\\b`),
];

/** What one clause says about where the person may live; null when it says nothing about it. */
function clauseResidence(clause: string): Residence | null {
  const { text, states } = maskStates(clause);
  if (!states.length) {
    if (!/\b(anywhere in the (us|u\.s\.|united states)|us-?wide|nationwide)\b/i.test(text)) {
      return null;
    }
    return ELSEWHERE.test(text) || NEGATION.test(text)
      ? { rule: 'unspecified' }
      : { rule: 'anywhere_us' };
  }
  const every = (m: RegExpExecArray | null) =>
    m !== null && !(text.slice(0, m.index) + text.slice(m.index + m[0].length)).includes('§');
  const [double, ...only] = ONLY_THERE.map((r) => every(r.exec(text)));
  if (double) return { rule: 'only', states };
  const out = RULED_OUT.map((r) => r.exec(text)).find(every);
  if (out && !NEGATION.test(text.slice(0, out.index))) return { rule: 'except', states };
  if (ELSEWHERE.test(text) || NEGATION.test(text)) return { rule: 'unspecified' };
  return { rule: only.some(Boolean) ? 'only' : 'including', states };
}

/**
 * Who may live where, from the sentences about the work and not the one about pay. Sentences that
 * do not fit together, and wording that is not plain, leave it unspecified for the reader.
 */
function residenceOf(line: string): { residence: Residence; unclear: boolean } {
  const said: Residence[] = [];
  let paid = false;
  for (const raw of clauses(line)) {
    const c = clauseModes(raw).text;
    let own = c;
    if (FIGURE.test(c)) {
      // Up to the figure it may still be about the work: "Remote in Ohio, up to $100,000".
      const at = c.search(FIGURE);
      own = c.slice(0, at);
      paid = true;
      // "Remote nationwide, max $200,000, except Ohio" may limit either.
      const tail = maskStates(c.slice(at)).text;
      if (/[,(–—-]\D*§/.test(tail) && (ELSEWHERE.test(tail) || NEGATION.test(tail))) {
        said.push({ rule: 'unspecified' });
      }
      if (!MODE.test(own)) {
        if (MODE.test(c) && statesIn(c).length) said.push({ rule: 'unspecified' });
        continue;
      }
      if (statesIn(own).length && ELSEWHERE.test(own)) {
        said.push({ rule: 'unspecified' });
        continue;
      }
    } else if (!MODE.test(c) && !ELIGIBLE.test(c)) {
      // A sentence of its own may still take back what the others offer: "Except Ohio."
      const r = statesIn(c).length ? clauseResidence(c) : null;
      if (r?.rule === 'except' && !paid) said.push(r);
      else if (r || restricts(c)) said.push({ rule: 'unspecified' });
      continue;
    }
    const r = clauseResidence(own) ?? (restricts(own) ? { rule: 'unspecified' as const } : null);
    if (r) said.push(r);
  }
  // "Nationwide. Not available in Ohio." and "Remote in Ohio. Ohio residents only." add up.
  const key = (r: Residence) => JSON.stringify(r);
  const states = (r: Residence) => ('states' in r ? r.states.join() : '');
  const rest = said.filter(
    (r) =>
      !(r.rule === 'anywhere_us' && said.some((q) => q.rule === 'except')) &&
      !(r.rule === 'including' && said.some((q) => q.rule === 'only' && states(q) === states(r))),
  );
  const plain = rest.length > 0 && new Set(rest.map(key)).size === 1 ? rest[0]! : null;
  const residence = plain ?? { rule: 'unspecified' };
  return { residence, unclear: said.length > 0 && residence.rule === 'unspecified' };
}

/** Takes some places back, whether or not it names them: "Ohio is excluded", "some states only". */
function restricts(text: string): boolean {
  const masked = maskStates(text.replace(/\b(the )?(united states|u\.s\.a?\.?)/gi, ' us ')).text;
  if (
    !/§|\b(states?|locations?|regions?|countr(y|ies)|places?|areas?|residents?)\b/i.test(masked)
  ) {
    return /^\W*(some |other |certain )?(exceptions?|exclusions?|restrictions?)\b/i.test(masked);
  }
  return (
    ELSEWHERE.test(masked) ||
    NEGATION.test(masked) ||
    /\b(only|some|certain|select(ed)?|specific|limited|restrict\w*|exceptions?)\b/i.test(masked)
  );
}

/**
 * A line may take back what another one offers: "Remote nationwide", then "Except Ohio." The place
 * or mode offered is then left open, because which of them it belongs to is not certain.
 */
function settle(lines: { body: string; facts: Annotation[] }[]): void {
  const places = lines.flatMap(({ facts }) => facts.filter((a) => a.kind === 'location'));
  if (!places.length) return;
  const unclearMode = places.some((a) => a.mode === 'unspecified');
  const takenBack = lines.some(({ body, facts }) =>
    facts.some((a) => a.kind === 'location')
      ? residenceOf(body).unclear
      : clauses(body).some((c) => !FIGURE.test(c) && restricts(c)),
  );
  for (const a of places) {
    if (unclearMode && a.mode === 'remote') a.mode = 'unspecified';
    if (takenBack) a.residence = { rule: 'unspecified' };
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
  if (/\b(no|not|without|unable to)\b.*\bsponsor/.test(l)) {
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

  const mode = modeOf(line);
  if (mode) {
    out.push({ kind: 'location', mode, residence: residenceOf(line).residence });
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
  const lines: { body: string; facts: Annotation[] }[] = [];
  text.split('\n').forEach((raw, i) => {
    const lead = raw.length - raw.trimStart().length;
    const body = raw.trim();
    const at: Range = { start: start + lead, end: start + lead + body.length };
    start += raw.length + 1;
    if (!body) return;
    const line = { body, facts: [] as Annotation[] };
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
      add({ kind: 'title', where: 'advertised', seniority: seniority(body) });
      return;
    }
    const link = /https?:\/\/[^\s<>"')]+/.exec(raw);
    const named = /^(company|employer|hiring organization|client|end client)\s*:\s*(.+)$/i.exec(
      body,
    );
    if (named && !/confidential|undisclosed|withheld/i.test(named[2]!)) {
      add({
        kind: 'party',
        role: /client/i.test(named[1]!) ? 'end_client' : 'employer',
        name: named[2]!.trim().slice(0, 200),
      });
      return;
    }
    if (link && /\b(original|apply (at|on)|full posting)\b/i.test(body)) {
      const s = at.start - lead + link.index;
      const id = `p${i + 1}-${annotations.length + 1}`;
      annotations.push({
        kind: 'original_link',
        id,
        evidence: [{ start: s, end: s + link[0].length }],
      });
      return;
    }
    const before = annotations.length;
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
