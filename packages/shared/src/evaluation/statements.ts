import type { Annotation, Range } from './extraction';

/**
 * What a posting says in whole sentences and in the fields of its board, for the third version of
 * the fixed rules. Each rule names the statement it stands for and gives up on any word that could
 * turn it around: a negation, a wish, somebody's past, another role. What it gives up on stays
 * unread, so it can hold a lead back and never clear one.
 */

type Bare<A> = A extends Annotation ? Omit<A, 'id' | 'evidence'> : never;
export type Fact = Bare<Annotation>;
export interface Read {
  fact: Fact;
  at: Range[];
}
type Place = Extract<Fact, { kind: 'location' }>;
type Mode = 'remote' | 'hybrid' | 'onsite';
type Office = NonNullable<Place['offices']>[number];
export interface Statement {
  words: string;
  at: Range;
  /** Under a heading for what is only wished for, or one that may turn a statement around. */
  under: 'plain' | 'preferred' | 'turned';
}

/** Cities that are written without a state and mean one place. A name shared by several is not. */
const US_CITIES: Record<string, Office['state']> = {
  'san francisco': 'CA',
  sf: 'CA',
  'san francisco bay area': 'CA',
  'bay area': 'CA',
  'new york': 'NY',
  'new york city': 'NY',
  nyc: 'NY',
  brooklyn: 'NY',
  'los angeles': 'CA',
  'san diego': 'CA',
  'palo alto': 'CA',
  'menlo park': 'CA',
  'mountain view': 'CA',
  'foster city': 'CA',
  sunnyvale: 'CA',
  seattle: 'WA',
  boston: 'MA',
  chicago: 'IL',
  denver: 'CO',
  austin: 'TX',
  dallas: 'TX',
  houston: 'TX',
  atlanta: 'GA',
  miami: 'FL',
  orlando: 'FL',
  philadelphia: 'PA',
  pittsburgh: 'PA',
  honolulu: 'HI',
  'salt lake city': 'UT',
  minneapolis: 'MN',
};
const ABROAD_CITIES = new Set(
  (
    'london|paris|berlin|munich|hamburg|amsterdam|madrid|barcelona|lisbon|toronto|montreal|vancouver|' +
    'são paulo|sao paulo|buenos aires|bogota|bogotá|ciudad de méxico|mexico city|medellín|belgrade|' +
    'warsaw|vilnius|yerevan|tel aviv|bengaluru|bangalore|mumbai|singapore|seoul|tokyo|beijing|' +
    'shanghai|hong kong|sydney|canberra|melbourne|stockholm|copenhagen|oslo|zurich|zürich'
  ).split('|'),
);
/** Countries and regions without the United States. "Georgia" is a state here. */
const ABROAD = new Set(
  (
    'united kingdom|uk|great britain|england|scotland|ireland|france|germany|spain|portugal|italy|' +
    'netherlands|belgium|austria|switzerland|poland|serbia|north macedonia|ukraine|romania|bulgaria|' +
    'croatia|greece|turkey|armenia|lithuania|latvia|estonia|finland|sweden|norway|denmark|iceland|' +
    'czech republic|czechia|hungary|slovakia|slovenia|canada|mexico|brazil|argentina|colombia|chile|' +
    'peru|uruguay|india|pakistan|china|japan|south korea|taiwan|vietnam|thailand|philippines|' +
    'indonesia|malaysia|australia|new zealand|israel|egypt|south africa|nigeria|kenya|' +
    'united arab emirates|uae|europe|eu|emea|apac|latam|latin america|asia|ontario|quebec|' +
    'british columbia|karnataka|antioquia|on|bc|qc'
  ).split('|'),
);
const US =
  /^(?:the )?(?:us|usa|u\.s\.|u\.s\.a\.|united states|united states of america|us only|anywhere in the us)$/i;

interface Somewhere {
  offices: Office[];
  /** The way of working that the words themselves name. */
  mode: Mode | null;
  region: 'us' | 'abroad' | null;
  /** Some of the words are not understood. */
  open: boolean;
}
/** Reads the words a board or a sentence uses for places. */
export function somewhere(words: string, stateOf: (s: string) => Office['state']): Somewhere {
  const out: Somewhere = { offices: [], mode: null, region: null, open: false };
  const modes = new Set<Mode>();
  const regions = new Set<'us' | 'abroad'>();
  const flat = words
    .replace(/washington,? d\.?c\.?/gi, 'Washington, DC')
    .replace(/\bin[- ]office\b/gi, () => (modes.add('onsite'), ','))
    .replace(/\bon-?site\b/gi, () => (modes.add('onsite'), ','))
    .replace(/\bhybrid\b/gi, () => (modes.add('hybrid'), ','))
    .replace(/\b(?:fully )?remote(?: accepted)?\b/gi, () => (modes.add('remote'), ','));
  const parts = flat
    .split(/[,;|/()]| or | and | within | in |:|\s[-–—]\s/)
    .map((s) => s.replace(/\b(?:hq|headquarters|office)\b/gi, '').trim())
    .filter((s) => /[\p{L}]/u.test(s) && !/^(?:or|and|in|distributed)$/i.test(s));
  for (let i = 0; i < parts.length; i++) {
    const [here, next] = [parts[i]!, parts[i + 1]];
    const key = here.toLowerCase();
    const own = US_CITIES[key];
    let state = next === undefined ? null : stateOf(next);
    // "Austin, New York" may name two cities, and "Buffalo, New York" names one. A city that is
    // known settles it. Otherwise nobody can tell.
    if (state && /^(?:new york|washington)$/i.test(next!) && own !== state) {
      if (own) state = null;
      else if (!US.test(here) && !ABROAD.has(key) && !ABROAD_CITIES.has(key)) {
        out.open = true;
        continue;
      }
    }
    if (state && !US.test(here) && !ABROAD.has(key)) {
      out.offices.push({ city: here, state });
      i++;
    } else if (US.test(here)) regions.add('us');
    else if (own) out.offices.push({ city: here, state: own });
    else if (next !== undefined && ABROAD.has(next.toLowerCase()) && !ABROAD.has(key)) {
      out.offices.push({ city: here, state: null });
      regions.add('abroad');
      i++;
    } else if (ABROAD_CITIES.has(key)) {
      out.offices.push({ city: here, state: null });
      regions.add('abroad');
    } else if (ABROAD.has(key)) regions.add('abroad');
    else out.open = true;
  }
  if (modes.size === 1) out.mode = [...modes][0]!;
  else if (modes.size > 1) out.open = true;
  // One place in the country is enough for somebody who lives in it.
  out.region = regions.has('us') ? 'us' : regions.has('abroad') ? 'abroad' : null;
  return out;
}

const home = (region: Somewhere['region']): Place['residence'] =>
  region === 'us'
    ? { rule: 'anywhere_us' }
    : region === 'abroad'
      ? { rule: 'outside_us' }
      : { rule: 'unspecified' };

const PARTLY =
  /\b(?:stipend|allowance|budget|reimburse\w*|equipment|set-?up|occasional(?:ly)?|(?:one|two|three|four|a few|some|[1-4])(?: ?(?:-|–|to|or) ?\w+)? (?:days?|weeks?|months?)|(?:on|every) (?:mon|tues|wednes|thurs|fri)days?)\b/i;
/** Remote work and where from, in whatever words stand between. */
const WIDE =
  /\bremote(?:ly)?\b[^.;]{0,60}\b(?:anywhere|any (?:us |u\.s\. )?state|nationwide|united states|usa?|u\.s)\b/i;

/** Whether a sentence may offer this job as remote work. Anything not clearly else may. */
export function mayBeRemote(s: string): boolean {
  if (!/\bremote(?:ly)?\b|\bwork from (?:home|anywhere)\b/i.test(s)) return false;
  if (/^remote: yes$/i.test(s)) return false;
  // What is said about some other roles, the team, a tool or the interview.
  if (
    /\ba few roles\b|\bnot (?:considering|offering|open to|a remote|available)\b|\bno remote\b/i.test(
      s,
    )
  )
    return false;
  // From home always, unless the sentence says for how much of the time, or is about its costs.
  if (/\bwork from (?:home|anywhere)\b/i.test(s)) return !PARTLY.test(s);
  if (WIDE.test(s) && !/\bremote (?:teams?|teammates|colleagues|coworkers)\b/i.test(s)) return true;
  return (
    /\b(?:role|position|job|opportunity|candidates?|applicants?|you)\b/i.test(s) ||
    /\b(?:option|optional|possible|available|eligible|flexib\w*|open to|or remote|fully remote|100% remote|remote[- ](?:first|friendly|ok|work))\b/i.test(
      s,
    ) ||
    /#LI-Remote/i.test(s)
  );
}

const HERE = String.raw`(?:US|USA|U\.S\.(?:A\.)?|United States|North America)`;
const LIVES = String.raw`(?:[Cc]andidates?|[Aa]pplicants?|[Ll]ocated|[Bb]ased|[Rr]esid\w+|[Ll]ive|[Ee]ligible|[Hh]ir(?:e|ing)|[Oo]pen to)`;
const FROM_US = new RegExp(`\\b${LIVES}\\b[^.]{0,80}\\b${HERE}|\\b${HERE}[^.]{0,80}\\b${LIVES}\\b`);
/** Whether a sentence may let people in the United States apply after all. */
export const mayTakeUs = (s: string): boolean => FROM_US.test(s) && !/clearance/i.test(s);

/**
 * Pay as a board shows it: "$150K - $180K". Which year or what kind of pay it is does not stand
 * there, so its top is never taken for the most that is offered.
 */
export function boardPay(value: string): Fact | null {
  const m = /^(\$[\d.,]+k?) ?[-–—] ?(\$[\d.,]+k?)$/i.exec(value.trim());
  if (!m) return null;
  const [min, max] = [figure(m[1]!.slice(1)), figure(m[2]!.slice(1))];
  if (!(Number(min) >= 20_000 && Number(min) <= Number(max))) return null;
  return {
    kind: 'pay',
    min,
    max,
    currency: 'USD',
    basis: 'base',
    period: 'year',
    top: 'target',
    location: null,
    scope: { applies: 'general' },
  };
}

/** The way of working a board names, however it writes it. Null: not one of these, or not certain. */
const modeOf = (value: string): Mode | null => {
  const s = value.toLowerCase().replace(/[^\p{L}\d]/gu, '');
  if (/^(?:(?:fully|100)?remote(?:first|only)?|workfromhome|wfh|telecommute)$/.test(s))
    return 'remote';
  if (/^hybrid(?:remote)?$/.test(s)) return 'hybrid';
  return /^(?:(?:fully)?onsite|(?:in)?office|officebased|inperson)$/.test(s) ? 'onsite' : null;
};

export interface Field {
  name: string;
  value: string;
  at: Range;
}
/**
 * Where the work is, from the fields the employer filled in on its board. An office with a named
 * city, or a region for remote work, is a statement. The flag "Remote: yes" is not: boards set it
 * for hybrid jobs too. `may` holds the sentences that may say otherwise after all: with one of them
 * the fields settle nothing against the owner.
 */
export function fromFields(
  fields: readonly Field[],
  may: { remote: readonly Range[]; us: readonly Range[] },
  stateOf: (s: string) => Office['state'],
): Read[] {
  const where = fields.filter((f) => /^(?:other |available )?locations?$/i.test(f.name));
  const types = fields.filter((f) => /^workplace type$/i.test(f.name));
  const named = new Set(types.map((f) => modeOf(f.value)));
  // A word nobody knows, or two that disagree, may mean anything. The fields settle nothing then.
  if (named.has(null) || named.size > 1) return [];
  const [type] = named;
  const typed = types[0];
  const parts = where.flatMap((f) =>
    // Each place by itself, so that "or Remote within" belongs to its own part only.
    f.value.split(/;| or (?=remote)/i).map((words) => ({ f, ...somewhere(words, stateOf) })),
  );
  const remote = parts.filter((p) => p.mode === 'remote' || (type === 'remote' && !p.mode));
  const attended = parts.filter((p) => !remote.includes(p));
  const mode = type && type !== 'remote' ? type : (attended.find((p) => p.mode)?.mode ?? null);
  const out: Read[] = [];
  const at = (ps: typeof parts) =>
    [...new Set([...(typed ? [typed] : []), ...ps.map((p) => p.f)])].map((f) => f.at).slice(0, 10);

  if (remote.length) {
    const regions = new Set(remote.map((p) => (p.open ? null : p.region)));
    // A region that is not certain leaves the question open.
    const abroad = !regions.has('us') && !regions.has(null);
    const doubt = abroad ? may.us : [];
    const region = regions.has('us') ? 'us' : abroad && !doubt.length ? 'abroad' : null;
    out.push({
      fact: { kind: 'location', mode: 'remote', residence: home(region) },
      at: [...at(remote), ...doubt].slice(0, 10),
    });
  }
  if (mode && mode !== 'remote') {
    const offices = attended.flatMap((p) => p.offices);
    const known = offices.length > 0 && attended.every((p) => !p.open);
    out.push({
      fact: {
        kind: 'location',
        mode,
        residence: { rule: 'unspecified' },
        ...(known ? { offices: offices.slice(0, 50) } : {}),
      },
      at: at(attended),
    });
    if (!remote.length && may.remote.length)
      out.push({
        fact: { kind: 'location', mode: 'remote', residence: { rule: 'unspecified' } },
        at: may.remote.slice(0, 10),
      });
  }
  // Several entries on one board are places to choose from.
  for (const r of out) {
    const place = r.fact as Place;
    if (out.length > 1) place.option = true;
    place.board = true;
  }
  return out;
}

const PAST =
  /\b(?:experienced?|years|proven|previous(?:ly)?|prior|familiar\w*|comfortable|exposure|history|background|have (?:been|carried|run|owned)|you(?:'|’)ve|homelab|compensat\w*|paid|policy|stipend|allowance|bonus)\b/i;
const NOT =
  /\b(?:no|not|none|never|cannot|unable|without|can(?:'|’)t|needn(?:'|’)t|zero|don(?:'|’)t|doesn(?:'|’)t|isn(?:'|’)t|won(?:'|’)t|optional|voluntary|volunteer)\b/i;
const MAYBE =
  /\b(?:may|might|could|sometimes|potential(?:ly)?|possibl[ey]|if needed|as needed|depending|some teams|certain teams)\b/i;

const CALL = /\b(?:on[- ]?call|pager)\b/i;
const DUTY =
  /\b(?:participat(?:e|es|ing|ion)|tak(?:e|ing) part|shar(?:e|ing)|join(?:ing)?|be(?:ing)? (?:a )?part of|serv(?:e|ing)|rotat(?:e|ing)|carry(?:ing)?|provid(?:e|ing)|contribut(?:e|ing) to|requires?|must)\b[^.;]{0,80}$/i;
/** What a sentence says about being on call, or null where it does not say that it is a duty. */
function onCall(s: string): 'required' | 'unclear' | null {
  const m = CALL.exec(s);
  if (!m) return null;
  const head = s.slice(0, m.index);
  const rest = s.slice(m.index);
  // What takes it back or puts it in the past stands before it or in the same clause. "Improve the
  // user experience" further on says nothing about it.
  const clause = head + rest.split(/[,;:—–]|\s(?:while|and|to|which)\s/i)[0]!;
  if (PAST.test(clause) || NOT.test(clause)) return null;
  if (/\b(?:optional|voluntary|volunteer)\b/i.test(s)) return null;
  if (/\bnot (?:\w+ )?(?:required|mandatory|necessary|expected|obligatory)\b/i.test(s)) return null;
  const named = /^(?:on[- ]?call) (?:rotations?|coverage|support|shifts?|dut(?:y|ies))\b/i.test(
    rest,
  );
  const said =
    DUTY.test(head) ||
    /(?:\bwill|['’]ll) (?:also )?be $/i.test(head) ||
    (named && /\bincluding (?:\w+ )?$/i.test(head));
  if (!said) return null;
  // "Requires on-call, which may include weekends" is required all the same.
  return MAYBE.test(head) ? 'unclear' : 'required';
}

const wish = (s: string) =>
  /\b(?:a plus|beneficial|preferred|nice to have|bonus|not (?:necessary|required))\b/i.test(s);

/** One sentence at a time. Empty: nothing in it is certain, and it stays unread. */
export function readStatement(
  { words, under }: Statement,
  stateOf: (s: string) => Office['state'],
): Fact[] {
  if (under === 'turned') return [];
  const s = words.replace(/[.!]$/, '').trim();

  const clearance =
    /^(?:must (?:have|hold) )?(?:an? )?active (?:u\.?s\.? )?(?:government )?(?:security )?clearance(?:,? or (?:the )?(?:eligibility|ability)(?: and willingness)? to obtain (?:one|an? (?:u\.?s\.? )?(?:security )?clearance))?(?:,? is (?:an? )?[\w ,]+)?$/i.test(
      s,
    ) ||
    /^(?:(?:u\.?s\.? )?security clearance or )?(?:the )?(?:eligibility|ability)(?: and willingness)? to obtain an? (?:u\.?s\.? )?(?:security )?clearance(?: is required)?$/i.test(
      s,
    );
  if (clearance) {
    const strength = under === 'preferred' || wish(s) ? 'preferred' : 'required';
    return /\bobtain\b/i.test(s)
      ? // Holding one is the other way to meet it, so being able to get one is what it takes.
        [{ kind: 'requirement', strength, needs: { test: 'status', what: 'clearance_obtainable' } }]
      : [
          {
            kind: 'requirement',
            strength,
            needs: { test: 'credential', name: 'Security clearance', type: 'clearance' },
          },
        ];
  }
  if (under === 'preferred') return [];

  if (
    /^(?:we (?:offer|provide) )?relocation (?:assistance|support|package)(?: (?:is )?(?:available|provided|offered))?$/i.test(
      s,
    )
  )
    return [{ kind: 'relocation_help' }];

  const duty = onCall(s);
  if (duty) return [{ kind: 'workload', what: 'on_call', value: null, obligation: duty }];

  const hours =
    /\b(?:expect|requires?|commit(?:ment)?|average)\b[^.;]*?\b(\d{2}) ?hours?(?: ?\/ ?| per | a | each )week\b/i.exec(
      s,
    );
  if (
    hours &&
    !NOT.test(s.slice(0, hours.index + hours[0].length).replace(/\bno core hours\b/i, ''))
  )
    return [
      {
        kind: 'workload',
        what: 'typical_hours',
        value: Number(hours[1]),
        obligation: MAYBE.test(s) ? 'unclear' : 'required',
      },
    ];

  const based =
    /^this (?:is an?|role is an?|position is an?|role is|position is) (?:full-time,? )?(hybrid|on-?site|in-office|in-person) (?:role|position|job|opportunity)?,? ?(?:(?:based|located) )?(?:in|at|out of|with \w+ in-office days (?:per|a) week in) ([^.;]+?)(?:, in the office on [\w, ]+)?$/i.exec(
      s,
    );
  if (based && !NOT.test(s)) {
    const w = somewhere(based[2]!, stateOf);
    if (!w.open && !w.mode && w.offices.length)
      return [
        {
          kind: 'location',
          mode: based[1]!.toLowerCase() === 'hybrid' ? 'hybrid' : 'onsite',
          residence: { rule: 'unspecified' },
          offices: w.offices,
        },
      ];
  }
  const away =
    /^this (?:is an?|role is an?|position is an?|role is|position is) (?:fully |100% )?remote(?: (?:role|position|job|opportunity))?(?:,? (?:based |open to (?:candidates|applicants) )?(?:in|within|from) ([^.;]+))?$/i.exec(
      s,
    );
  if (away && !NOT.test(s)) {
    const w = away[1] ? somewhere(away[1], stateOf) : null;
    if (!w) return [{ kind: 'location', mode: 'remote', residence: { rule: 'unspecified' } }];
    if (!w.open && !w.offices.length && w.region)
      return [{ kind: 'location', mode: 'remote', residence: home(w.region) }];
  }
  return [];
}

const RANGE =
  /\$ ?(\d{2,3}(?:,\d{3})|\d{2,3}(?:\.\d)?k)(?:\.00)?(?: usd)? ?(?:-|–|—|to) ?\$ ?(\d{2,3}(?:,\d{3})|\d{2,3}(?:\.\d)?k)(?:\.00)?\b/gi;
const figure = (s: string) =>
  String(/k$/i.test(s) ? Math.round(Number(s.slice(0, -1)) * 1000) : Number(s.replace(/,/g, '')));
/**
 * Yearly base pay from a sentence, when it is the only range in the whole text. With several, which
 * one applies is a question of its own. The top of a published range is the most that is offered.
 */
export function onlyPay(text: string, all: readonly Statement[]): Read | null {
  if ([...text.matchAll(RANGE)].length !== 1) return null;
  const s = all.find((x) => [...x.words.matchAll(RANGE)].length === 1);
  const m = s && [...s.words.matchAll(RANGE)][0];
  if (!m || s.under !== 'plain') return null;
  const [min, max] = [figure(m[1]!), figure(m[2]!)];
  const yearly = /\b(?:salary|base (?:pay|compensation)|annual(?:ly)?|per year)\b/i.test(s.words);
  const other =
    /\b(?:ote|on[- ]target|total|equity|bonus|commission|hour(?:ly)?|month(?:ly)?|contract|intern\w*|cad|aud)\b/i;
  if (!yearly || other.test(s.words) || Number(min) > Number(max) || Number(max) < 20_000)
    return null;
  const placed = /\b(?:in|within|based|located|location|us|u\.s\.|united states|zone|tier)\b/i.test(
    s.words.replace(m[0], ''),
  );
  return {
    at: [s.at],
    fact: {
      kind: 'pay',
      min,
      max,
      currency: 'USD',
      basis: 'base',
      period: 'year',
      top: /\b(?:estimate\w*|typical\w*|approx\w*|around|starting|target)\b/i.test(s.words)
        ? 'target'
        : 'maximum',
      location: null,
      scope: { applies: placed ? 'unknown' : 'general' },
    },
  };
}

const TURNED =
  /\b(?:not|n(?:'|’)t|never|former(?:ly)?|previous(?:ly)?|other (?:roles|teams|openings)|faq)\b/i;
const WISHED =
  /\b(?:nice|bonus|prefer\w*|plus|ideal\w*|optional\w*|extra|desir\w*|stand out|brownie)\b/i;
/** What a heading does to the lines below it. */
export const headingTurns = (words: string): Statement['under'] =>
  TURNED.test(words) ? 'turned' : WISHED.test(words) ? 'preferred' : 'plain';

/** A line in its sentences, each with its own place in the text. */
export function sentences(words: string, start: number): { words: string; at: Range }[] {
  const out: { words: string; at: Range }[] = [];
  let from = 0;
  const cut = (to: number) => {
    const raw = words.slice(from, to);
    const s = raw.trim();
    const at = start + from + raw.indexOf(s);
    if (s) out.push({ words: s, at: { start: at, end: at + s.length } });
    from = to;
  };
  for (const m of words.matchAll(
    /(?<!\b(?:U\.S|e\.g|i\.e|Inc|St|D\.C|vs))[.!?]\s+(?=[\p{Lu}“"#])/gu,
  ))
    cut(m.index + 1);
  cut(words.length);
  return out;
}
