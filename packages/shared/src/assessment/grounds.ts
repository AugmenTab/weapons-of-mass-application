import { isCityAbroad, mayBeRemote, mayTakeUs } from '../evaluation/statements';
import type { ExclusionPolicy } from './policy';
import type { Passage } from './passages';
import type { Ground } from './shape';

/**
 * Whether the words behind a proposed exclusion state its condition. Each test asks for what has to
 * be there, in the sentence itself, and then for whatever would take it back. It does not try to
 * understand every way of saying a thing: words it does not recognize establish nothing, and the
 * matter stays open. So a gap here costs a question, and never a good opening.
 */
export type Verdict = { holds: true } | { holds: false; because: string };
const yes: Verdict = { holds: true };
const no = (because: string): Verdict => ({ holds: false, because });

export interface Case {
  /** The sentences that were quoted. */
  said: readonly Passage[];
  /** The whole posting. */
  all: readonly Passage[];
  policy: ExclusionPolicy;
}

export const NEGATED =
  /\b(?:no|not|never|none|nor|neither|without|cannot|isn['’]t|aren['’]t|don['’]t|doesn['’]t|won['’]t|needn['’]t|zero)\b/i;
const OPTIONAL =
  /\b(?:optional(?:ly)?|voluntar\w+|volunteers?|if you (?:like|want|wish|choose)|may (?:choose|opt)|opt[- ]in|a plus|nice to have|bonus points?|preferred|preferably|ideally|desir(?:ed|able)|not (?:required|mandatory|necessary|expected))\b/i;
const MAYBE = /\b(?:may|might|could|sometimes|potentially|possibly|depending|some teams)\b/i;
export const HIRING =
  /\b(?:interview\w*|applications?|applying|apply|assessments?|take-?home|hiring process|recruit\w+ process|cover letters?|r[eé]sum[eé]s?|screening)\b/i;
/** Without a clause that only says what it may bring with it: "an on-call rotation, which may …". */
export const core = (s: string) => s.replace(/,? (?:which|that) (?:may|might|could|can)\b.*$/i, '');
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** A name as a word of its own. Names are written as they are: "Go" is no "go". */
const names = (s: string, list: readonly string[]) =>
  list.filter((n) => new RegExp(`(?<![\\w#+.])${escape(n)}(?![\\w#+])`).test(s));
/** The first sentence that states it, or why none does. */
const oneOf = (said: readonly Passage[], test: (p: Passage) => string | null): Verdict => {
  const why = said.map(test);
  return why.includes(null) ? yes : no(why[0] ?? 'the quoted words are not in the posting');
};

export const FIELD = /^(?:(?:other |available )?locations?|workplace(?: type)?|office)\s*:\s*/i;
const ATTENDS =
  /\b(?:on-?site|in[- ]office|in[- ]person|hybrid|in (?:the|our) [\w ,.-]{0,40}offices?|office\b[^.;]{0,30}\bdays?|days?\b[^.;]{0,30}\boffice|based in|located in|commut\w+|relocat\w+)\b/i;
const REMOTE_FIELD = /\bremote\b|\banywhere\b/i;
const HOME_COUNTRY = /\b(?:United States|USA?|U\.S\.(?:A\.)?|North America|Americas)(?![\w])/;
const fields = (c: Case) =>
  [...new Set(c.all.map((p) => p.line))]
    .filter((l) => FIELD.test(l))
    .map((l) => l.replace(FIELD, ''));
/** Some days at home do not take away the office. */
const PARTLY_REMOTE =
  /\bremote(?:ly)?\b[^.;]{0,40}\b(?:some|a few|certain|one|two|three|four|[1-4])(?: \w+)? days?\b|\b(?:one|two|three|four|[1-4]) days? (?:\w+ ){0,2}remote\b/i;
/** Whether anything in the posting may let the job be done remotely from the applicant's home. */
function mayWorkFromHome(c: Case): boolean {
  const from = fields(c).filter((f) => REMOTE_FIELD.test(f));
  // "Remote - Europe" is no way in. A bare "Remote" is one, unless every place named is abroad.
  if (from.some((f) => HOME_COUNTRY.test(f))) return true;
  if (from.some((f) => !ABROAD.test(f)) && !onlyAbroad(c)) return true;
  return c.all.some(
    (p) =>
      !FIELD.test(p.line) &&
      mayBeRemote(p.words) &&
      !/\b(?:not|no|isn['’]t)\b[^.;]{0,20}\bremote\b|\bremote\b[^.;]{0,25}\bnot\b/i.test(p.words) &&
      !PARTLY_REMOTE.test(p.words) &&
      !limitsHome(p, c),
  );
}
export const STATES =
  /\b(?:Alabama|Alaska|Arizona|Arkansas|California|Colorado|Connecticut|Delaware|Florida|Georgia|Hawaii|Idaho|Illinois|Indiana|Iowa|Kansas|Kentucky|Louisiana|Maine|Maryland|Massachusetts|Michigan|Minnesota|Mississippi|Missouri|Montana|Nebraska|Nevada|New Hampshire|New Jersey|New Mexico|New York|North Carolina|North Dakota|Ohio|Oklahoma|Oregon|Pennsylvania|Rhode Island|South Carolina|South Dakota|Tennessee|Texas|Utah|Vermont|Virginia|Washington|West Virginia|Wisconsin|Wyoming|A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADINOST]|N[CDHJMVY]|OH|OK|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\b/g;
export const ABROAD =
  /\b(?:Canada|Ontario|Quebec|British Columbia|Alberta|(?<!New )Mexico|Brazil|Argentina|Colombia|United Kingdom|UK|England|Scotland|Ireland|Germany|France|Spain|Portugal|Italy|Poland|Romania|Netherlands|Belgium|Switzerland|Austria|Sweden|Norway|Denmark|Finland|Estonia|Czechia|Ukraine|Turkey|Israel|India|Pakistan|Singapore|Japan|Korea|China|Taiwan|Hong Kong|Vietnam|Philippines|Indonesia|Australia|New Zealand|South Africa|Nigeria|Kenya|Egypt|UAE|Europe(?:an)?|EU|EMEA|EEA|APAC|LATAM|Latin America|Asia|Africa)\b/;
/** One has to live there, or only people from there are taken. */
const MUST_LIVE =
  /\b(?:must|need(?:s|ed)? to|have to|has to|required to)(?: (?:be|currently|physically|also|permanently|already|legally|either)){0,3} (?:locat\w+|based|resid\w+|live|living)(?: \w+){0,4} (?:in|within|of)\b|\bonly (?:open|available)(?: \w+)? (?:to|in|for)\b|\b(?:open|available|restricted|limited) (?:only |exclusively )?to (?:\w+ ){0,2}(?:candidates|applicants|people|residents|those)\b[^.;]{0,30}\b(?:in|from|within|of)\b|\bcan only (?:hire|employ|accept|consider)\b|\bonly (?:hir(?:e|ing)|employ\w*|accept\w*|consider\w*)\b|\bavailable\b[^.;]{0,30}\bfollowing states\b|\b(?:in|from)\b[^.;]{0,80}\bonly\W*$/i;
const NOT_LIVING =
  /\b(?:accommodations?|e-?mail|mail|salary|pay|compensation|range|sponsor\w*|visas?|notices?|privacy|qualified applicants|overlap|colleagues|travel\w*|office|excludes?|excluding|except|other than|other states|unable|cannot|not|don['’]t)\b/i;
/** Whether a sentence keeps the job for people of places that leave out the applicant's home. */
export function limitsHome(p: Passage, { policy: { home } }: Pick<Case, 'policy'>): boolean {
  if (!home) return false;
  const s = p.words;
  const own = new RegExp(`\\b(?:${escape(home.state)}|${home.code})\\b`);
  if (own.test(s))
    return new RegExp(
      `\\b(?:not|except|excluding|excludes?|other than|outside|unable)\\b[^.;]{0,120}\\b(?:${escape(home.state)}|${home.code})\\b`,
      'i',
    ).test(s);
  if (/\b(?:preferr\w+|ideally|preferably|a plus|nationwide|any state)\b/i.test(s)) return false;
  if (FIELD.test(p.line)) {
    // Where an office is limits nobody. Only a place beside remote work does.
    if (HOME_COUNTRY.test(s)) return false;
    if (/(?:^|[;:/|])\s*(?:fully )?remote\s*(?:$|[;/|])/i.test(s) && /[;/|]/.test(s)) return false;
    return REMOTE_FIELD.test(s) && ((s.match(STATES) ?? []).length > 0 || ABROAD.test(s));
  }
  // Said of where one has to live, and not of pay, notices, visits or places that are left out.
  if (!MUST_LIVE.test(s) || NOT_LIVING.test(s)) return false;
  const some = (s.match(STATES) ?? []).length > 0;
  // "In the US, in one of these states: ..."
  return HOME_COUNTRY.test(s)
    ? some && /\b(?:states?|following|only)\b/i.test(s)
    : some || ABROAD.test(s);
}
/** All places are abroad and the work is remote: then it is remote from there. */
function onlyAbroad(c: Case): boolean {
  const all = fields(c);
  const places = all.filter((f) => !/^(?:fully )?remote\W*$|^hybrid\W*$|^on-?site\W*$/i.test(f));
  return (
    all.some((f) => REMOTE_FIELD.test(f)) &&
    places.length > 0 &&
    places.every(
      (f) =>
        !HOME_COUNTRY.test(f) &&
        !(f.match(STATES) ?? []).length &&
        f
          .replace(/\(.*?\)/g, '')
          .split(/[;/]/)
          .every((x) => ABROAD.test(x) || isCityAbroad(x.split(',')[0]!.trim())),
    )
  );
}

/** Places that say nothing about where the work is done. */
const NOWHERE =
  /:\s*(?:(?:United States(?: of America)?|USA?|North America|Americas|Distributed|Global|Worldwide|Various|Multiple(?: locations)?|Flexible|TBD|Hybrid|On-?site|In[- ]Office)[\s;,/|.-]*)+$/i;
const office = (c: Case): Verdict => {
  const { all, policy, said } = c;
  if (!said.some((p) => FIELD.test(p.line) || ATTENDS.test(p.words)))
    return no('the quoted words say nothing about where the work is done');
  if (said.every((p) => NEGATED.test(p.words) || OPTIONAL.test(p.words)))
    return no('the quoted words do not require an office');
  const about = all.filter((p) => FIELD.test(p.line) || ATTENDS.test(p.words));
  const accepted = policy.offices.map((o) => o.split(',')[0]!.trim());
  if (about.some((p) => names(p.words, accepted).length)) return no('an accepted office is named');
  if (mayWorkFromHome(c)) return no('the posting may allow remote work');
  if (onlyAbroad(c)) return no('the work is remote, from abroad');
  const place = about.some(
    (p) =>
      (FIELD.test(p.line) &&
        !REMOTE_FIELD.test(p.words) &&
        /:\s*\p{Lu}/u.test(p.words) &&
        !/:\s*(?:hybrid|on-?site|in[- ]office)\W*$/i.test(p.words) &&
        !NOWHERE.test(p.words)) ||
      /\b(?:in|at|to|from|our)\s+(?:the |our |downtown |central )?(?!US\b|United States\b)\p{Lu}\p{L}+/u.test(
        p.words,
      ),
  );
  return place ? yes : no('no place outside the accepted ones is named');
};
const residence = (c: Case): Verdict => {
  if (!c.policy.home) return no('the policy names no home');
  const accepted = c.policy.offices.map((o) => o.split(',')[0]!.trim());
  if (c.all.some((p) => FIELD.test(p.line) && names(p.words, accepted).length))
    return no('an accepted office is named');
  const field = (p: Passage) => FIELD.test(p.line);
  if (
    c.all.some(
      (q) =>
        !field(q) &&
        /\b(?:work from home|remote(?:ly)?|welcome|eligible|hir(?:e|ing)|open to|(?:candidates|applicants|residents) (?:in|of|from))\b/i.test(
          q.words,
        ) &&
        !HIRING.test(q.words.replace(/\b(?:apply|applicants?)\b/gi, '')) &&
        HOME_COUNTRY.test(q.words) &&
        !limitsHome(q, c) &&
        !NEGATED.test(q.words),
    )
  )
    return no('another passage may take people of the home country');
  // A sentence that limits stands, also under a badge that says "Remote - US".
  if (c.said.some((p) => !field(p) && limitsHome(p, c))) return yes;
  if (!c.said.some((p) => field(p) && (limitsHome(p, c) || onlyAbroad(c))))
    return no('the quoted words do not leave out the applicant’s home');
  return c.all.some((p) =>
    field(p)
      ? !limitsHome(p, c) &&
        (HOME_COUNTRY.test(p.words) || (p.words.match(STATES) ?? []).length > 0)
      : !HIRING.test(p.words) && mayTakeUs(p.words),
  )
    ? no('another passage may take applicants from the whole country')
    : yes;
};

/** Every yearly amount in dollars, also the upper end without a sign: "$90K - 130K". */
export const dollarsOf = (s: string): number[] =>
  [
    ...s
      .replace(
        /(\$\s?[\d,.]+\s?k?)(\s*(?:-|–|—|to|and|\/)\s*)(?=\d)/gi,
        (_, a: string, b: string) => `${a}${b}$`,
      )
      .matchAll(/\$\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s?(k)?/gi),
  ]
    .map((m) => Number(m[1]!.replace(/,/g, '')) * (m[2] ? 1000 : 1))
    .map((n, i, l) => (n < 1000 && l.some((x) => x >= 15_000) ? n * 1000 : n))
    .filter((n) => n >= 15_000 && n < 1_000_000);
const MONEY = /(?:(US|USD|CA|C|A|AU)?\s?([$€£]))\s?(\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?)\s?(k|m)?\b/gi;
export const amounts = (s: string) =>
  [...s.matchAll(MONEY)].map((m) => ({
    dollars: m[2] === '$' && !/^(?:ca?|au?)$/i.test(m[1] ?? ''),
    value:
      Number(m[3]!.replace(/,/g, '')) *
      (/k/i.test(m[4] ?? '') ? 1000 : /m/i.test(m[4] ?? '') ? 1e6 : 1),
  }));
const OTHER_PAY =
  /\b(?:ote|on[- ]target|total (?:comp\w*|rewards)|equity|bonus|commission|stipend|per (?:hour|month|day)|hour(?:ly)?|monthly|contract|cad|aud|raised|funding|revenue|valu\w+|series [a-e])\b|\/\s?(?:hr|hour|mo)\b/i;
const pay = ({ said, all, policy }: Case): Verdict => {
  const floor = policy.minimum_base;
  if (floor === null) return no('the policy sets no minimum');
  // What comes on top of the base is not part of it: "$70K - $90K plus equity and bonus".
  const base = (s: string) =>
    s.replace(
      /(?:\s*[,;+]|\s+(?:plus|and|with|as well as))[^.$]*\b(?:equity|bonus\w*|commission|benefits|stock)\b.*$/i,
      '',
    );
  const yearly = (p: Passage) =>
    OTHER_PAY.test(base(p.words))
      ? []
      : amounts(base(p.words)).filter((a) => a.dollars && a.value >= 15_000);
  const quoted = said.flatMap(yearly);
  if (!quoted.length) return no('the quoted words state no yearly base salary in US dollars');
  // A higher band counts even when its line also speaks of a bonus.
  const banded = all.filter(
    (p) => /\b(?:salary|pay|base)\b/i.test(p.words) && !/\bOTE\b|on[- ]target|total/i.test(p.words),
  );
  const top = Math.max(
    ...all.flatMap(yearly).map((a) => a.value),
    ...said.flatMap((p) => dollarsOf(base(p.words))),
    ...banded.flatMap((p) => dollarsOf(base(p.words))),
  );
  return top < floor ? yes : no('a base salary that is high enough is stated');
};

const CALL = /\b(?:on[- ]?call|pager(?:duty)?)\b/i;
const CALL_DUTY =
  /\b(?:participat\w*|rotat\w*|shifts?|shar(?:e|ing)|join(?:ing)?|tak(?:e|es|ing)|carry(?:ing)?|cover(?:age|ing)?|dut(?:y|ies)|responsib\w+|requir\w+|expected|provid\w+|includ\w+|support|must|schedules?|serv(?:e|ing)|be on[- ]?call)\b/i;
const callDuty = (p: Passage): string | null =>
  !CALL.test(p.words)
    ? 'the quoted words do not speak of on-call duty'
    : NEGATED.test(p.words)
      ? 'the quoted words may deny it'
      : p.wished ||
          OPTIONAL.test(p.words) ||
          MAYBE.test(core(p.words)) ||
          // What somebody has done before is not what they will do.
          /\b(?:experienced?|exposure|background|history|years|participated|improving)\b[^.;]{0,60}\bon[- ]?call\b/i.test(
            p.words,
          )
        ? 'the quoted words do not make it a duty'
        : /\b(?:tool\w*|software|product|customers?|empathy|platform for|years|paid for|allowance|stipend)\b/i.test(
              p.words,
            ) && !/\b(?:participat\w*|must|requir\w+|join\w*)\b/i.test(p.words)
          ? 'the quoted words speak of something else than a duty'
          : CALL_DUTY.test(p.words)
            ? null
            : 'the quoted words do not make it a duty';

const HOURS = /\b(\d{2,3})\s*(\+)?\s*(?:(?:-|–|—|to)\s*(\d{2,3})\s*)?\+?\s*[- ]?hours?\b/gi;
const hoursOver =
  (most: number | null) =>
  (p: Passage): string | null => {
    if (most === null) return 'the policy sets no limit';
    if (!/\bweek(?:s|ly)?\b/i.test(p.words)) return 'the quoted words state no hours a week';
    if (NEGATED.test(p.words) || OPTIONAL.test(p.words) || MAYBE.test(p.words))
      return 'the quoted words do not require the hours';
    const over = [...p.words.matchAll(HOURS)].some(
      (m) => Number(m[1]) > most || (Number(m[1]) === most && Number(m[3] ?? 0) > most),
    );
    return over ? null : 'the hours stated are within the limit';
  };

const LABOR =
  /\b(?:warehouse|forklift|heavy lifting|lift (?:up to )?\d+|janitorial|cleaning|cashier|retail (?:floor|shifts?)|store shifts?|kitchen|waiting tables|front desk|delivery driv\w+|manual labou?r|assembly line|security guard)\b/i;

const YEARS =
  /\b(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen)\s*(?:\(\d+\)\s*)?(\+|plus)?\s*(?:(?:-|–|—|to|or|and(?= \d+\+? years))\s*(\d{1,2})\s*\+?)?\s*(?:or more |full )?(?:years?|yrs?)\b['’]?/gi;
const NUMBER: Record<string, number> = {
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
  fifteen: 15,
};
/** What may stand between the years and the field without changing it. */
const FILLER =
  /^(?:\s|,|(?:of|in|as an?|an?|the|with|total|overall|full[- ]time|hands[- ]on|progressive|professional(?:ly)?|industry|commercial|practical|proven|solid|strong|work(?:ing)?|paid|post[- ]\w+|experience|experienced|relevant to the role)(?![\w-]))+/i;
/** Software engineering as such, or a part of it that takes in all of it. */
export const ENGINEERING =
  /^(?:(?:software|backend|back-end|full[- ]?stack|web|application|general|computer)\b[ /,-]*(?:and |or )?)*(?:(?:software|backend|back-end|full[- ]?stack) (?:engineer\w*|develop\w*|programm\w*|systems?|services?)|software|programming|coding|engineering experience|(?:building|developing|writing|shipping|designing)(?:,? (?:and )?\w+ing)* (?:\w+ ){0,2}(?:software|backend|web|applications|services|systems))\b/i;
/** Another way to qualify. An equivalent role is the same work under another name, and none. */
export const ANOTHER_WAY =
  /\b(?:or equivalent(?! (?:roles?|positions?|titles?|jobs?|functions?)\b)|equivalent (?:experience|combination|practical)|or (?:an? )?(?:master|bachelor|ph\.?d|degree)\w*|in lieu|or \d+\+? years?|or comparable|combination of)\b/i;
const SOFT =
  /\b(?:typically|usually|generally|around|about|approximately|roughly|ideally|ideal|preferr?\w*|prefer(?:ably)?|desir\w+|nice|a plus|bonus|recommended|suggested|or so)\b|~\s?\d/i;
/**
 * Engineers here have agents or AI tools write code. Building agents for customers is something else,
 * so "AI agents" alone does not show it.
 */
const AGENTS_CODE =
  /\b(?:claude code|codex|(?:github |microsoft )?copilot|cursor|windsurf|(?:coding|code) (?:agents?|assistants?|harness\w*)|agentic (?:coding|engineering|development|software development)|AI[- ](?:assisted|native|driven|augmented|powered|first) (?:(?:software|product) )?(?:development|engineering|coding|developer|engineer|SDLC)|AI (?:coding|development|developer|engineering) tools?|agent[- ](?:directed|written|assisted) (?:code|development)|vibe[- ]cod\w+)\b/i;
export const agentsCode = (all: readonly Passage[]): boolean =>
  all.some(
    (p) =>
      AGENTS_CODE.test(p.words) &&
      !NEGATED.test(p.words) &&
      !UNBANNED.test(p.words) &&
      !forHiring(p) &&
      !/\b(?:database|SQL|mouse|text) cursor|\bcursors\b/i.test(p.words),
  );
/** "Go, Java or another language": then it need not be the one that is refused. */
const ANY_OTHER =
  /\b(?:or|and\/or) (?:any |an)?(?:other|another|similar|comparable|equivalent|related)\b|\bor (?:similar|equivalent|comparable)\b|\b(?:any|one or more|at least one|one of) (?:\w+ ){0,3}languages?\b|\b(?:such as|e\.g\.|for example)/i;
/** Asked for: a technology that the policy does not want to be learned, where nobody says that agents write it. */
export function wantsRefused(all: readonly Passage[], policy: ExclusionPolicy): string | null {
  if (agentsCode(all)) return null;
  const p = all.find(
    (x) =>
      /require|need|must|qualif|looking for|bring|you have|who you are|skills|fit|candidate|stack|about you/i.test(
        x.heading,
      ) &&
      !x.wished &&
      !SOFT.test(x.words) &&
      !OPTIONAL.test(x.words) &&
      !NEGATED.test(x.words) &&
      !ANY_OTHER.test(x.words) &&
      names(x.words, policy.refuses_to_learn).length > 0,
  );
  return p ? p.words : null;
}
/** What the posting itself asks for: no wish, no alternative, nothing taken back. */
const firm = (p: Passage) =>
  !p.wished && !SOFT.test(p.words) && !OPTIONAL.test(p.words) && !NEGATED.test(p.words);
const SUM = /[$€£]\s?\d|\b\d[\d,.]*\s?(?:k\b|USD|CAD|EUR|GBP)/i;
/** Sums that are no pay: what a company raised or is worth, and what comes on top. */
const NO_PAY =
  /\b(?:raised|valuation|funding|revenue|series [a-e]|industry|stipend|allowance|reimburse\w*|bonus of|budget|per month|monthly)\b/i;
export const statesPay = (all: readonly Passage[]): boolean =>
  all.some((p) => {
    const words = p.words.replace(/\b401\s?\(?k\)?/gi, '');
    return (
      SUM.test(words) &&
      (/\b(?:salary|pay|wage|compensation) (?:range|for|is|of)\b/i.test(words) ||
        !NO_PAY.test(words))
    );
  });

const LONG_HOURS =
  /\b(?:not|never|without|stop|don['’]t) (?:be )?(?:count|watch)\w* (?:the |their |your )?(?:hours|clock)\b|\b(?:long|extended|extra|grueling) hours\b|\bnights (?:and|or|&) weekends\b|\b(?:evenings|nights) (?:and|or|&|\/) weekends\b|\b996\b|\b(?:5[1-9]|[6-9]\d)\+? hours (?:a|per|each) week\b/i;
const NO_LONG_HOURS =
  /\b(?:no|never require\w*|don['’]t (?:expect|ask|believe)\w*) (?:\w+ ){0,3}(?:long|extended|extra) hours\b|\bno (?:nights|evenings)\b/i;
const SUPPORT =
  /\b(?:who avoid|provide|providing|perform|rotat\w+|regular|ongoing|daily|24\/7|after[- ]hours|weekend) (?:\w+ )?(?:production|customer|application|technical|on-?call)? ?support\b|\b(?:debug and solve|resolve|respond to|handle) (?:critical )?(?:production (?:issues|incidents|outages)|incidents)\b|\bincident handling\b/i;
/** Words that hint at long hours or at looking after production as a regular duty, or null. */
export function wearing(all: readonly Passage[]): string | null {
  const hours = all.find((p) => LONG_HOURS.test(p.words) && !NO_LONG_HOURS.test(p.words));
  return (
    hours?.words ??
    all.find((p) => !p.wished && !OPTIONAL.test(p.words) && SUPPORT.test(p.words))?.words ??
    null
  );
}

const LEADS =
  /^(?:\W*)mentor\b|\b(?:and|to|enjoys?|excited to|will) mentor(?:ing)?\b|\bmentorship, helping\b|\b(?:technical|tech|team) lead\b(?! (?:who|will|and you))|\blead(?:ing)? (?:a |the |an |our |your )?(?:\w+ ){0,2}(?:team|engineers|pod)\b|\blead (?:the )?technical (?:work|direction)\b|\bteaching team members\b|\bpeople manage\w*\b/i;
/** Words that make the job one of leading or teaching others, or null. */
export const leadsOthers = (all: readonly Passage[]): string | null =>
  all.find((p) => firm(p) && LEADS.test(p.words) && !/\b(?:benefit|offer|about)/i.test(p.heading))
    ?.words ?? null;

const COMMAND =
  /\b(?:hands-on|proficien\w+|fluen\w+|expert\w*|strong|deep|solid|advanced|primarily|mainly)\b/i;
/** Asks for command of a language the applicant does not write, and of no other. Agents do not make up for that. */
export function needsLanguage(all: readonly Passage[], policy: ExclusionPolicy): string | null {
  return (
    all.find(
      (p) =>
        firm(p) &&
        COMMAND.test(p.words) &&
        !forHiring(p) &&
        // They would rather have somebody who reads many languages than one who commands this one.
        !/\bmany languages\b|\bin any one\b/i.test(p.words) &&
        // "Primarily in Go or a comparable language" still says what the work is written in.
        (/\b(?:primarily|mainly)\b/i.test(p.words) || !ANY_OTHER.test(p.words)) &&
        names(p.words, policy.other_languages).length > 0 &&
        !names(p.words, policy.by_hand).length,
    )?.words ?? null
  );
}
const experience = ({ said, all, policy }: Case): Verdict => {
  const known = policy.experience;
  if (agentsCode(all))
    return no('agents write code there, and the policy accepts a gap in years for that');
  return oneOf(said, (p) => {
    const found = [...p.words.matchAll(YEARS)];
    if (!found.length) return 'the quoted words state no length of experience';
    if (p.wished || SOFT.test(p.words) || NEGATED.test(p.words) || OPTIONAL.test(p.words))
      return 'the length is wished for, typical or not required';
    if (ANOTHER_WAY.test(p.line)) return 'the posting offers another way to qualify';
    let why = 'the length is within the tolerance';
    for (const m of found) {
      const asked = (NUMBER[m[1]!.toLowerCase()] ?? Number(m[1])) * 12;
      const after = p.words.slice(m.index + m[0].length).replace(/^['’]?\s*/, '');
      const bare = after.replace(FILLER, '');
      const field = known.fields.find((f) =>
        f.names.some((n) => new RegExp(`^${escape(n)}(?![\\w#+])`, 'i').test(bare)),
      );
      const whole = /^\W*$/.test(bare) || ENGINEERING.test(bare);
      const have = field ? field.months : whole ? known.engineering_months : null;
      if (have === null) {
        why = 'how much experience the applicant has in that field is not documented';
        continue;
      }
      if (asked - have >= known.tolerance_months) {
        // A lower minimum elsewhere, for the same thing, is another way in.
        const lower = all.some(
          (o) => o !== p && !o.wished && ANOTHER_WAY.test(o.line) && o.words.search(YEARS) >= 0,
        );
        if (!lower) return null;
        why = 'the posting offers another way to qualify';
      }
    }
    return why;
  });
};

/**
 * The longest experience the posting demands, in whatever field, and by how many years it is more
 * than all of the applicant's. For a field that the background does not record this excludes
 * nothing, but nobody is chosen for "10+ years" of anything with half of that in all.
 */
export function yearsShort(
  all: readonly Passage[],
  { experience: { engineering_months: have } }: ExclusionPolicy,
): { years: number; words: string } | null {
  if (have === null) return null;
  let most: { years: number; words: string } | null = null;
  for (const p of all) {
    if (p.wished || SOFT.test(p.words) || OPTIONAL.test(p.words) || NEGATED.test(p.words)) continue;
    if (!/\bexperienc\w*|\brequire\w*|\bbackground\b/i.test(`${p.heading} ${p.words}`)) continue;
    if (
      /\b(?:years? of age|years? old|guidelines?|our \w+ (?:years|team)|we (?:have|bring)|founded|in business|combined|leaders having|staffing|(?:company|firm) (?:with|has))\b/i.test(
        p.words,
      )
    )
      continue;
    for (const m of p.words.matchAll(YEARS)) {
      const years = (NUMBER[m[1]!.toLowerCase()] ?? Number(m[1])) - have / 12;
      if (years > 0 && years < 20 && years > (most?.years ?? 0)) most = { years, words: p.words };
    }
  }
  return most;
}

const AI = String.raw`(?:AI|A\.I\.|artificial intelligence|LLMs?|Copilot|ChatGPT|Claude|Cursor|coding (?:agents?|assistants?)|generative (?:AI|tools)|AI-(?:generated|assisted|written))`;
const FORBIDS = new RegExp(
  [
    String.raw`\b${AI}\b[^.;]{0,80}\b(?:(?:is|are|be) (?:strictly |expressly |completely )?(?:prohibited|forbidden|banned|disallowed|not (?:allowed|permitted|used|accepted|tolerated))|(?:may|must|can|should) ?not be used|cannot be used)`,
    String.raw`\b(?:prohibits?|forbids?|bans?|disallows?|do(?:es)? not (?:allow|permit|use|accept)|don['’]t (?:allow|permit|use|accept)|(?:must|may|can) ?not use|never use)\b[^.;]{0,50}\b${AI}\b`,
    String.raw`\bwithout (?:the )?(?:any )?(?:use|help|aid|assistance|support)? ?(?:of |from )?(?:any )?${AI}\b`,
    String.raw`\bno ${AI}(?:[- ](?:tools?|assistance|assistants?|generated code|use|usage|agents?))?\b(?! (?:experience|background|knowledge|expertise|skills?|degree|hype))`,
  ].join('|'),
  'i',
);
/** A ban that is itself denied. */
const UNBANNED =
  /\b(?:no|not|never|isn['’]t|aren['’]t|don['’]t|doesn['’]t|without|nor)\b[^.;]{0,30}\b(?:ban\w*|prohibit\w*|forbid\w*|disallow\w*|restrict\w*)\b/i;
const EXPERIENCE_OF_AI =
  /\b(?:experience|background|knowledge|expertise|degree)\b[^.;]{0,30}\b(?:necessary|required|needed)\b/i;
const forHiring = (p: Passage) => HIRING.test(p.words) || HIRING.test(p.heading);
const aiBan = (p: Passage): string | null =>
  !FORBIDS.test(p.words)
    ? 'the quoted words do not forbid AI'
    : UNBANNED.test(p.words) || EXPERIENCE_OF_AI.test(p.words)
      ? 'the quoted words do not forbid AI'
      : forHiring(p)
        ? 'the quoted words are about the hiring process'
        : /\bcustomers?|competitors?|unlike\b/i.test(p.words)
          ? 'the quoted words are about somebody else'
          : null;

const WRITES = String.raw`(?:writ\w+|author\w*|implement\w*|program(?:s|ming|med)?|produc\w+)`;
const HAND = String.raw`(?:by hand|manually|by yourself|yourself|personally|line by line)`;
const BY_HAND = new RegExp(
  String.raw`\bhand[- ]?(?:writ\w+|cod\w+)\b|\b${WRITES}\b[^.;]{0,60}\b${HAND}\b|\b${HAND}\b[^.;]{0,20}\b(?:write|written|writing|author\w*|implement\w*)\b`,
  'i',
);
const handCoding = (c: Case): Verdict => {
  const { policy, all } = c;
  const said = oneOf(c.said, (p) => {
    const alone = new RegExp(String.raw`\b${WRITES}\b`, 'i').test(p.words) && aiBan(p) === null;
    if (!BY_HAND.test(p.words) && !alone)
      return 'the quoted words do not say that code has to be written by hand';
    if (!alone && NEGATED.test(p.words)) return 'the quoted words may deny it';
    if (p.wished || OPTIONAL.test(p.words)) return 'the quoted words do not require it';
    if (forHiring(p)) return 'the quoted words are about the hiring process';
    if (
      !alone &&
      !/\b(?:code|software|programs?|implementations?|logic|applications?)\b/i.test(p.words) &&
      !names(p.words, [...policy.other_languages, ...policy.by_hand]).length
    )
      return 'the quoted words are not about code';
    return null;
  });
  if (!said.holds) return said;
  const whole = all.map((p) => p.words).join('\n');
  if (names(whole, policy.by_hand).length)
    return no('it may be a language that the policy accepts');
  return names(whole, policy.other_languages).length
    ? yes
    : no('the posting names no language that the policy refuses');
};
const LEARNS = String.raw`(?:[Ll]earn(?:ing)?|(?:[Ee]nthusia\w+|[Pp]assion\w*|[Ee]xcite\w*) (?:about|for|by)|[Ll]ove (?:for|of)|[Kk]een on)`;
/**
 * Having to learn a technology, or to like it. The obligation is read in its own part of the
 * sentence: that earlier experience may be in one language or another is no choice about this.
 */
const learning =
  (refused: readonly string[]) =>
  (p: Passage): string | null => {
    const nothing = 'the quoted words do not ask for learning or liking a refused technology';
    if (!names(p.words, refused).length) return nothing;
    if (NEGATED.test(p.words) || p.wished || OPTIONAL.test(p.words) || MAYBE.test(p.words))
      return 'the quoted words do not require it';
    if (HIRING.test(p.words)) return 'the quoted words are about the hiring process';
    let why = nothing;
    for (const name of refused) {
      const m = new RegExp(
        `\\b${LEARNS}\\s+(?:(?:about|learning|working with|the|new languages like|languages like)\\s+)*${escape(name)}(?![\\w#+]|-\\w)`,
      ).exec(p.words);
      if (!m) continue;
      const before = p.words.slice(0, m.index);
      const after = p.words.slice(m.index + m[0].length);
      // "React to feedback" is a verb, and teaching others is not learning.
      if (/^\s+(?:to|beyond|quickly|fast|ahead|the extra)\b/i.test(after)) continue;
      if (
        /\b(?:help\w*|teach\w*|support\w*|enabl\w*|train\w*|let\w*)\b[^,;.]{0,40}$/i.test(before) ||
        /\b(?:customers?|users?|clients?|students?|others|people|developers|engineers|juniors?|team)\b[^,;.]{0,20}$/i.test(
          before,
        )
      ) {
        why = 'the quoted words are about somebody else who learns';
        continue;
      }
      // A choice about the learning itself: "learn Go or Rust", "know X or be willing to learn Go".
      const another =
        /^\s*(?:,\s*[\w#+. ]{1,20})*,?\s*\(?(?:or|and\/or|\/)\s*(?!more\b)/i.test(after) ||
        /\binstead of\b|\brather than\b/i.test(after) ||
        /\bor\s+(?:(?:a|an|be|the|strong|have)\s+)*(?:(?:willing\w*|eager\w*|able|ability|desire|interest\w*|ready|readiness|open\w*)\s+(?:to|in)\s+)?$/i.test(
          before,
        );
      if (another) {
        why = 'the quoted words offer an alternative';
        continue;
      }
      return null;
    }
    return why;
  };

/** Work for governments abroad, as a relationship of this job and not as a circumstance. */
const GOVERNMENT = String.raw`(?:governments?|ministr(?:y|ies)|public (?:authorities|administrations))`;
const WORKS_WITH = new RegExp(
  String.raw`\b(?:work(?:s|ing)?|partner(?:s|ing)?|collaborat(?:es?|ing)|embed(?:s|ded|ding)?|deploy(?:s|ing)?|deliver(?:s|ing)?|advis(?:e|es|ing)|contracts?|serv(?:e|es|ing)|help(?:s|ing)?|support(?:s|ing)?|build(?:s|ing)?)\b[^.;]{0,50}\b(?:with|for|to|into|inside|in|of) (?:(?:the|our|its|several|national|foreign|local|[A-Z][\w.]*|directly) ){0,4}${GOVERNMENT}\b|\b(?:work|partner|collaborate|embed|deploy|help|advise|serve|support)(?:s|ing)? (?:directly )?(?:(?:the|national|foreign|[A-Z][\w.]*) ){0,3}${GOVERNMENT}\b|\b(?:client|customer) is (?:the |a )?(?:[\w.]+ ){0,2}${GOVERNMENT}\b`,
  'i',
);
const FOREIGN =
  /\b(?:foreign|overseas|(?:several|multiple|many|various|different|other|\d+) (?:countries|nations)|across (?:countries|nations|continents)|(?:low|middle|lower)[- ](?:and middle-)?income countries|AUS|Australian|British|Canadian|Japanese|German|French|Israeli|Indian|Saudi|Emirati)\b/i;
const NOT_THE_JOB =
  /\b(?:(?:customers?|clients?|users?) (?:include|like|range|are|such as)|such as|compl(?:y|ying|iance|ies)|regulations?|laws?|previous\w*|former\w*|experience|background|worked|staff|employees|used by|trusted by|fil(?:e|ing|ings)|customs|paperwork|backed by|state and local|US government|U\.S\. government)\b/i;
export function foreignGovernment(
  p: Passage,
  all: readonly Passage[],
  policy: ExclusionPolicy,
): boolean {
  if (!policy.conduct.some((x) => x.terms.includes('foreign government'))) return false;
  const s = p.words;
  if (!new RegExp(String.raw`\b${GOVERNMENT}\b`, 'i').test(s)) return false;
  if (!FOREIGN.test(s) && !ABROAD.test(s)) return false;
  if (NOT_THE_JOB.test(s) || NEGATED.test(s) || OPTIONAL.test(s) || MAYBE.test(s) || p.wished)
    return false;
  // The owner accepts the American side of a joint project.
  if (all.some((q) => /\b(?:US|U\.S\.|American) (?:side|contractor)\b/i.test(q.words)))
    return false;
  const title = p === all[0] && /[-–,(:]\s*[\w. ]+\bgovernment\b/i.test(s);
  return title || WORKS_WITH.test(s);
}

/** Whether the quoted words, in their posting, establish the ground. */
export function establishes(ground: Ground, c: Case): Verdict {
  const { said, policy } = c;
  if (!said.length) return no('the quoted words are not in the posting');
  switch (ground) {
    case 'office_elsewhere':
      return office(c);
    case 'residence_excluded':
      return residence(c);
    case 'base_pay_too_low':
      return pay(c);
    case 'on_call_required':
      return policy.refuses_on_call ? oneOf(said, callDuty) : no('the policy has no such rule');
    case 'too_many_hours':
      return oneOf(said, hoursOver(policy.most_hours));
    case 'unrelated_labor':
      if (!policy.refuses_unrelated_labor) return no('the policy has no such rule');
      return oneOf(said, (p) =>
        LABOR.test(p.words) &&
        !NEGATED.test(p.words) &&
        !OPTIONAL.test(p.words) &&
        !p.wished &&
        !/\b(?:customers?|software for|industry|clients?)\b/i.test(p.words)
          ? null
          : 'the quoted words require no such labor',
      );
    case 'experience_shortfall':
      return experience(c);
    case 'veterans_only':
      if (policy.is_veteran) return no('the applicant is a veteran');
      return oneOf(said, (p) =>
        /\bveterans?\b/i.test(p.words) &&
        /\b(?:only|must be|exclusively|restricted to|limited to|required to be)\b/i.test(p.words) &&
        !NEGATED.test(p.words) &&
        !/\b(?:status|preference|encourag\w+|spouses?|equal)\b/i.test(p.words)
          ? null
          : 'the quoted words do not keep the job for veterans',
      );
    case 'hand_coding_required':
      return handCoding(c);
    case 'must_learn_refused':
      return oneOf(said, learning(policy.refuses_to_learn));
    case 'ai_forbidden_in_work': {
      if (!policy.refuses_ai_ban) return no('the policy has no such rule');
      const v = oneOf(said, aiBan);
      if (!v.holds) return v;
      return c.all.some((p) => names(p.words, policy.ai_ban_accepted_in).length)
        ? no('the work may be done in a language for which the policy accepts it')
        : yes;
    }
    case 'employer_not_named':
      if (!policy.refuses_unnamed_employer) return no('the policy has no such rule');
      return oneOf(said, (p) =>
        // The line that WoMA's own reader writes when a posting names nobody.
        /^The posting does not name the employer\.?$/.test(p.words) ||
        (/\b(?:our|a|my) (?:[\w-]+ ){0,3}client\b|\bon behalf of (?:a|an|our)\b|\b(?:confidential|undisclosed|unnamed) (?:client|company|employer)\b/i.test(
          p.words,
        ) &&
          !/\b(?:for|with|to) our clients?\b/i.test(p.words))
          ? null
          : 'the quoted words do not say that somebody else is the employer',
      );
    case 'excluded_employer':
      return oneOf(said, (p) =>
        policy.employers.some((e) =>
          new RegExp(
            `^(?:company|employer)\\s*:\\s*${escape(e)}\\b|\\b(?:join|at|about) ${escape(e)}\\b|^${escape(e)} (?:is|has|seeks)\\b`,
            'i',
          ).test(p.words),
        ) && !/\b(?:like|such as|customers?|clients?|formerly|previously|worked)\b/i.test(p.words)
          ? null
          : 'the quoted words do not name an excluded employer as this one',
      );
    case 'conduct': {
      if (said.some((p) => foreignGovernment(p, c.all, policy))) return yes;
      // Governments need the relationship above. For the rest the subject itself is excluded.
      const subjects = policy.conduct.filter((x) => !x.terms.includes('foreign government'));
      return oneOf(said, (p) =>
        subjects.some((x) =>
          x.terms.some((t) => new RegExp(`\\b${escape(t)}`, 'i').test(p.words)),
        ) &&
        !NEGATED.test(p.words) &&
        !/\b(?:such as|customers? (?:include|like)|equal opportunity|regardless|without regard|discriminat\w+|previously worked|experience (?:with|in|at)|encouraged to apply|employee (?:resource )?groups?|people are|attended|graduated|epidemiolog\w+|disease)\b/i.test(
          p.words,
        )
          ? null
          : 'the quoted words do not show what the policy excludes',
      );
    }
  }
}

/** What the words of the posting establish by themselves, whether or not somebody proposed it. */
export const overlooked = (
  all: readonly Passage[],
  policy: ExclusionPolicy,
): { ground: Ground; words: string }[] =>
  (
    [
      'base_pay_too_low',
      'on_call_required',
      'too_many_hours',
      'experience_shortfall',
      'office_elsewhere',
      'residence_excluded',
    ] as const
  ).flatMap((ground) => {
    const p = all.find((x) => establishes(ground, { said: [x], all, policy }).holds);
    return p ? [{ ground, words: p.words }] : [];
  });
