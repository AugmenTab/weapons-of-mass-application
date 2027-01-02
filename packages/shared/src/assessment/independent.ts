import { isCityAbroad } from '../evaluation/statements';
import {
  ABROAD,
  ANOTHER_WAY,
  core,
  dollarsOf,
  ENGINEERING,
  establishes,
  FIELD,
  foreignGovernment,
  limitsHome,
  NEGATED,
  overlooked,
  STATES,
} from './grounds';
import type { Passage } from './passages';
import type { ExclusionPolicy } from './policy';
import type { Ground } from './shape';

export interface Evidence {
  ground: Ground;
  words: string;
}

/**
 * What rules an opening out without anybody having proposed it. `establishes` asks whether a quoted
 * sentence can carry an exclusion that a reader saw in it. Here there is no such reader, so only a
 * few plain ways of saying it count: "you will", "this role requires", a bare duty in a list, a
 * labelled field. A sentence with another subject, a condition or an "or" is not one of them.
 * Everything else that may exclude is still found by `toLookInto`, and is looked into. So a wording
 * that is unknown here costs a look, and never a good opening.
 */
const CONDITIONAL =
  /\b(?:if|unless|except|depending|depends|waive[ds]?|waiver|optional(?:ly)?|voluntar\w+|might|could|conditional|negotiable|flexible|guidelines?|declin\w+|opt(?:ing)?[- ]?(?:in|out)|only (?:during|when)|prefer\w*|ideally|bonus points|choose|chosen|encouraged|welcome|opportunity|up to you|exempt\w*|waived)\b|(?<!you |and |, )\bmay\b/i;
const ELSEWHERE =
  /\b(?:example|sample|formerly|previously|historical\w*|past roles?|used to|other (?:open )?(?:roles|positions|teams)|some (?:teams|engineers|roles|people))\b/i;
/** Headings under which nothing is demanded of the applicant. */
const NO_DEMAND =
  /\b(?:plus(?:es)?|bonus|even better|great if|may also|might also|not required|nice|stand out|extra|optional|desir\w+|preferred|gain|grow|benefits?|perks|you will learn|you['’]ll learn|you will build|you['’]ll build|about (?!you\b|the (?:role|job|position))|who we are|founders?|leadership|meet (?:your|the|our)|your manager|interview\w*|hiring process|how to apply)\b/i;

type Check = (p: Passage, all: readonly Passage[], policy: ExclusionPolicy) => boolean;

/** What stands right before the verb when the duty is the applicant's own. */
const OWN =
  /(?:^|[:,;]\s*|\band\s+|\bbuild and\s+|\byou(?:['’]ll| will| must| should expect to|['’]re expected to| are expected to| will be expected to| are required to| will need to| need to)?\s+|\b(?:this (?:role|position|job)|every (?:engineer|one|developer|member)(?: on [\w ]+?)?)\s+|\bwe\s+|\b(?:required|expected|need|have|able|ability|comfortable) to\s+|\bcomfortable\s+)(?:also |actively |regularly |fully |all )*$/i;
const OTHERS =
  /\b(?:who|whom|that|SREs?|engineers|developers|employees|staff|colleagues|customers?|clients?|users?|teams? (?:that|who|covering)|hospitals?|doctors?|nurses?|physicians?|they|their)\b/i;
const onCall: Check = ({ words }, all) => {
  if (
    /^\W*(?:[\w-]+ ){0,2}(?:experienced?|exposure|familiar\w*|history|background|knowledge|understanding|years?)\b/i.test(
      words,
    )
  )
    return false;
  const m =
    /\b(?:participat(?:e|es|ing|ion)|join(?:s|ing)?|tak(?:e|es|ing) (?:part|turns|shifts)|shar(?:e|es|ing)|cover(?:s|ing)?|carry(?:ing)?|serv(?:e|es|ing)|provid(?:e|es|ing)|be|include[sd]?|including|requires?|involves?)\b(?<between>[^.;:()]{0,60}?)\bon[- ]?call\b(?=\W*$|[,;:.)]|\s+(?:rotations?|dut(?:y|ies)|shifts?|schedules?|coverage|support|responsibilit\w+|roster|rota|and|with|for|to|as|once|in|by)\b)/i.exec(
      words,
    );
  const before = m ? words.slice(0, m.index) : '';
  const own =
    !!m &&
    !/\b(?:improv|design|develop|creat|refin|defin|automat|product|software|tool)\w*/i.test(
      m.groups!.between!,
    ) &&
    !OTHERS.test(m.groups!.between!) &&
    !OTHERS.test(before) &&
    (/^includ/i.test(m[0])
      ? // "This role includes on-call", or a duty of one's own "including on-call".
        /\bthis (?:role|position|job)\s+$|,\s*$/i.test(before)
      : /^(?:requires?|involves?)/i.test(m[0])
        ? /\b(?:this|the) (?:role|position|job)\s+$/i.test(before)
        : /^participation/i.test(m[0])
          ? /^$|\b(?:including|requires?|includes?)\s+$/i.test(before)
          : OWN.test(before));
  const demanded =
    /^\W*(?:(?:some|occasional|regular|rotating) )?(?:participation in )?(?:an? |the )?on[- ]?call\b(?: \w+){0,2} (?:is |are )(?:required|mandatory|expected)\b/i.test(
      words,
    );
  return (
    (own || demanded) &&
    !all.some(
      (q) =>
        /\bon[- ]?call\b/i.test(q.words) &&
        /\b(?:optional|voluntary|volunteers?|exempt|up to you|not (?:required|expected|part|include\w*)|opt[- ]?(?:in|out)|(?:no|without|nobody|never)\b[^.;]{0,30}\bon[- ]?call)\b/i.test(
          q.words,
        ),
    )
  );
};

/** Work that agents do, however it is said. The owner accepts a gap in years there. */
const AGENTS_WRITE =
  /\b(?:AI|agents?|Claude(?: Code)?|Codex|Copilot|Cursor|LLMs?)\b[^.;]{0,45}\b(?:implement|generate|author|write|produce)s?\b[^.;]{0,30}\bcode\b|\bcode\b[^.;]{0,40}\b(?:written|generated|produced|authored) (?:entirely |mostly |largely )?by (?:\w+ )?(?:AI|agents?|Claude|Codex|LLMs?)\b|\bagent[- ]led development\b|\b(?:orchestrat|direct|supervis|manag)\w* (?:\w+ ){0,2}agents\b[^.;]{0,30}\b(?:rather than|instead of)\b/i;
const LENGTH =
  /^(?:[A-Z][\w ]{2,30}:\s*)?(?:(?:you (?:have|bring|must have)|have|has|with|requires?|required:?|a bachelor['’]?s? degree\b[^.;]{0,60}? and)\s+)?(?:(?:at least|a minimum of|minimum(?: of)?|over|more than)\s+)?\d{1,2}\s*(?:\+|or more)?\s*years?\b['’]?(?<rest>.*)$/i;
const years: Check = ({ words }, all) => {
  const rest = LENGTH.exec(words)?.groups?.rest;
  if (rest === undefined) return false;
  if (
    !/\b(?:software|engineer\w*|programm\w*|develop(?:er|ment|ing)|back-?end|full[- ]?stack|web|production (?:systems|services))\b/i.test(
      rest,
    ) ||
    /\b(?:relevant experience|coding experience|sales|consulting|implementation|recruiting|support|less|fewer|not (?:strict|a hard)|considered|rather than (?:tenure|years)|including (?:software|data|IT))\b/i.test(
      rest,
    ) ||
    // An "or" opens another way in, but not between two kinds of the same work.
    /\bor (?!(?:more|equivalent (?:role|position|title|job|function)|similar|related|full|back|front|web|mobile|platforms?|infrastructure|distributed|services?|systems?|applications?|software|a related field|third-party|[A-Z][\w+#]*)\b)/.test(
      rest,
    ) ||
    /\d/.test(rest.replace(/\([^)]*\)/g, '').match(/\b\d{1,2}\+? ?(?:years?|yrs?)\b/i)?.[0] ?? '')
  )
    return false;
  return !all.some(
    (q) =>
      AGENTS_WRITE.test(q.words) ||
      (q.words !== words &&
        (/\b(?:years?|experience|requirements?)\b[^.;]{0,60}\b(?:guides?|guidelines?|flexible|negotiable)\b|\bguidelines, not\b|\bseveral levels\b|\bat (?:multiple|various|different) levels\b|\bfewer years\b|\bmore than years\b|\bhave less\b/i.test(
          q.words,
        ) ||
          (/\b\d{1,2}\+?\s*(?:or more )?years?\b/i.test(q.words) &&
            (ANOTHER_WAY.test(q.words) ||
              /^alternatively\b|\b(?:in lieu|instead of a|degree|bachelor|master|ph\.?d)\b/i.test(
                q.words,
              ) ||
              // The same thing with another number: another level.
              ENGINEERING.test(
                (
                  /\byears?\b['’]?\s*(?:of\s+)?(?:professional\s+)?(?<of>.*)$/i.exec(q.words)
                    ?.groups?.of ?? ''
                ).trim(),
              ))))),
  );
};

/** Names of whole regions and of nothing at all, where a city should be. */
const NO_CITY =
  /^(?:the )?(?:us|usa|u\.s\.a?\.?|united states(?: of america)?|north america|americas|global|worldwide|distributed|various|multiple(?: locations)?|flexible|tbd|anywhere|any|in[- ]person\b.*|nationwide|(?:central|north|south|east|west)\b.*|.*\b(?:multiple|any|all|several|various)\b.*)$/i;
const FULL_STATE = new RegExp(`^(?!New York$|Washington$)${STATES.source}$`);
const places = (p: Passage) =>
  p.words
    .replace(FIELD, '')
    .split(/[;/|&]|\b(?:or|and)\b/)
    .map((x) =>
      x
        .replace(/\(.*?\)/g, '')
        .replace(/\b(?:hybrid|on-?site|in[- ]office|full[- ]time|HQ|office)\b/gi, '')
        .replace(/^[\s,–—-]+|[\s,.–—-]+$/g, ''),
    )
    .filter(Boolean);
/** A country or region abroad, or a city there that no US state follows. */
const abroad = (x: string) => {
  const [city = '', ...after] = x.split(',').map((y) => y.trim());
  if (after.some((y) => /^(?:US|USA|United States)$/.test(y))) return false;
  const state = after.some((y) => FULL_STATE.test(y) || /^(?:New York|Washington)$/.test(y));
  return !state && (ABROAD.test(x) || isCityAbroad(city));
};
const FROM_HOME =
  /\b(?:remote(?:ly)?|fully distributed|(?:hire|hiring) (?:\w+ ){0,3}US|tele(?:commut\w+|work\w*)|work(?:s|ing)? (?:from (?:home|anywhere)|virtually|where)|from (?:their|your) (?:own )?homes?|(?:your|a) home office|(?:are|is|in) (?:a |all )?distributed(?= (?:team|company|workforce)|\W*$)|where you work|anywhere in|wherever you|US time zones)\b/i;
/** Remote teams, days and allowances are no way to do this job from home. */
const NOT_THIS =
  /\ba few roles\b|\bexceptional basis\b|\b(?:remote|distributed)(?:,? (?:and |or )?[\w-]+)? (?:teams?|teammates|colleagues|members|systems?|tracing|databases?|computing|data|training|storage|architectures?|infrastructure|services?|applications?|environments?|query|workloads?|processing|transactions?|consensus|caches?|file ?systems?|attestation|execution)\b|\bhome allowance\b|\bhighly distributed\b|\bdays? (?:\w+ ){0,3}remote|\bremote(?:ly)? (?:\w+ ){0,3}days?\b|\b\d remote\b/i;
/** The employer has people who work from home, also in the US. */
const REMOTE_STAFF =
  /\bfully distributed team\b|\bremote (?:team members|teammates|employees|colleagues) (?:throughout|across|in|all over) the (?:US|U\.S\.|United States)\b/i;
/** Said where the others do not come to an office: who lives near it, or that one meets at times. */
const MOSTLY_AWAY =
  /\bwithin (?:\w+ ){0,2}\d+ ?(?:miles?|mi|km|minutes)\b|\b(?:live|living|based|located|people|those|employees) near(?:by)?\b|\bmeet (?:up )?in person (?:once|twice|\w+ times|a few)\b|\b(?:annual|yearly|quarterly) (?:\w+ )?(?:off-?sites?|retreats?|gatherings?|meet-?ups?)\b/i;
const office: Check = (p, all, policy) => {
  const field = /^(?:available )?locations?\s*:/i.test(p.words);
  const own =
    /^(?:this|the) (?:role|position|job) is (?:an? )?(?:hybrid|on-?site|in[- ]office|in[- ]person|based)\b/i.test(
      p.words,
    );
  if ((!field && !own) || /\bremote\b/i.test(p.words)) return false;
  // An accepted city anywhere in the posting may be a place for this job too.
  if (
    all.some((q) =>
      policy.offices.some((o) =>
        new RegExp(`\\b${o.split(',')[0]!.trim()}\\b|\\bATX\\b`, 'i').test(q.words),
      ),
    ) ||
    all.some(
      (q) =>
        !NEGATED.test(q.words) &&
        (!NOT_THIS.test(q.words) || REMOTE_STAFF.test(q.words)) &&
        FROM_HOME.test(q.words),
    )
  )
    return false;
  if (own) return true;
  if (all.some((q) => MOSTLY_AWAY.test(q.words))) return false;
  // A posting that could be done from home says so. One that names only cities, and none of them an
  // accepted one, is done there, whether or not it calls itself on-site.
  const named = all
    .filter((q) => FIELD.test(q.line) && !/^(?:workplace|office)/i.test(q.line))
    .flatMap(places);
  return named.length > 0 && !named.some((x) => NO_CITY.test(x) || FULL_STATE.test(x));
};

const residence: Check = (p, all, policy) => {
  // Somebody may be taken from home after all.
  if (
    all.some(
      (q) =>
        !FIELD.test(q.line) &&
        !NEGATED.test(q.words) &&
        (/\b(?:worldwide|globally|global remote|from any(?:where(?! in\b)| time zone)|any country)\b/i.test(
          q.words,
        ) ||
          /\b(?:employ|hire|hiring|staff|people|teammates)\b[^.;]{0,40}\b(?:US|USA|United States)\b/.test(
            q.words,
          )),
    )
  )
    return false;
  if (!FIELD.test(p.line)) return limitsHome(p, { policy });
  const parts = p.words.replace(FIELD, '').split(/[;/|]|\bor\b/);
  // A country or a region beside "remote". A bare city may only be where the employer is.
  return (
    (limitsHome(p, { policy }) || parts.every((x) => ABROAD.test(x))) &&
    !parts.some((x) => /^\W*(?:fully )?remote\W*$/i.test(x)) &&
    all.some((q) => FIELD.test(q.line) && /\bremote\b/i.test(q.words))
  );
};

const PAY_FIELD =
  /^(?:the )?(?:(?:annual|yearly|expected|target|current|estimated|US) )*(?:(?:base )?(?:salary|pay)|compensation)(?: (?:range|band))?(?: (?:for|of) (?:this|the) (?:role|position|job))?(?: (?:is|will be))?\s*:?\s*(?:between )?(?:USD ?)?\$/i;
const pay: Check = ({ words }, all) =>
  PAY_FIELD.test(words) &&
  !/\$[\d,.]+K?\s*\+|\b(?:from|starting|at least|minimum|half[- ]year|quarter|part[- ]time|entry|sign[- ]?on|signing|RSUs?|relocation|stipend|budget|tier|zone|level|months?|weeks?|\d-day)\b|\dx|%/i.test(
    words,
  ) &&
  // Several bands belong to several levels or places, and the best of them counts.
  Math.max(
    ...all.flatMap((q) => (/\bOTE\b|on[- ]target/i.test(q.words) ? [] : dollarsOf(q.words))),
  ) <= Math.max(...dollarsOf(words)) &&
  !all.some(
    (q) =>
      /(?<![\d,$])1\d\d,\d{3}\b(?!,)/.test(q.words) ||
      /\b(?:CAD|AUD|NZD|SGD|HKD|MXN|(?:Canadian|Australian|Singapore) dollars)\b/.test(q.words) ||
      (FIELD.test(q.line) && places(q).some(abroad)),
  );

const hours: Check = ({ words }) =>
  /^(?:(?:you (?:must|will|should expect to)|expect to|this (?:role|position|job) (?:requires|involves)|we expect(?: you to)?)\b[^.;]{0,25}?)\b\d{2,3}\+?(?:\s*(?:-|–|to)\s*\d{2,3})?\+?(?: or more)?[- ]hours?(?: of work)? (?:a|per|each|every) week\b(?!s)/i.test(
    words,
  ) &&
  !/\b(?:up to|maximum|occasional\w*|from|save[sd]?|bi-?weekly|servers?|machines?|systems?)\b/i.test(
    words,
  );

const learns: Check = ({ words, heading, line }) => {
  const m =
    /\b(?:willing\w*|eager\w*|ready|desire|must|need(?:s|ed)?|required|expected|have) to (?:be )?|\b(?:learn|enthusias|passion|excite|keen|love)\w*/i.exec(
      words,
    );
  if (
    !m ||
    OTHERS.test(words) ||
    /\bReact Native\b/.test(words) ||
    /\bneeds? no\b/i.test(line) ||
    /\b(?:juniors?|mentees?|mentor|coach|teach|guild|course|gain|and\/or|one of|like)\b/i.test(
      words,
    )
  )
    return false;
  return (
    /^(?:you|this (?:role|position|job)|must|required)\b[^.;]{0,20}\b(?:must|required|requires|expected|need|have to)\b|\bmust (?:learn|be (?:willing|eager|enthusiastic|passionate|excited|keen))\b/i.test(
      words,
    ) ||
    /\b(?:must|requir\w+|qualifications?|what you['’]?(?: wi)?ll need|you (?:have|bring|are|need)|you['’]ll (?:have|bring|need)|looking for|ideal candidate|who you are|about you)\b/i.test(
      heading,
    )
  );
};

/** A ban on AI in writing the code of this job, without a "with", "for" or "that" to narrow it. */
const ban: Check = ({ words }) =>
  /\b(?:cod(?:e|ing)|engineers?|engineering|programming|develop\w*)\b/i.test(words) &&
  /\b(?:prohibited|forbidden|banned|not (?:allowed|permitted)|must not|may not|cannot|prohibits?|forbids?|bans?|do(?:es)? not (?:allow|permit)|without)\b/i.test(
    words,
  ) &&
  !/\b(?:questions?|assessments?|exercises?|interview\w*|sessions?|hiring|candidates?|applica\w+|decisions?|train\w*|un\w*approved|unvetted|merge|deploy|customers?|banks?|clients?|where|that|outside|with (?:\w+ ){0,3}data|on (?:\w+ ){0,3}data|review\w*|oversight|some|our product)\b/i.test(
    words,
  );
const byHand: Check = ({ words }) =>
  /^(?:you (?:will|must)|you['’]ll|all|every|we)\b[^.;]{0,40}\bcode\b[^.;]{0,30}\b(?:by hand|manually)\b|^(?:all|every)\b[^.;]{0,30}\bcode\b[^.;]{0,20}\bhand[- ]?written\b/i.test(
    words,
  ) && !/\b(?:replac\w*|now|agents?|automat\w*|specs?|tests?|generated)\b/i.test(words);

/**
 * Work for foreign governments needs both: that the employer does it, and that this job deals with
 * governments itself. One of the two alone is only looked into.
 */
const WITH_GOVERNMENT =
  /^(?:you(?:['’]ll| will)? |this (?:role|position|job) (?:will )?)?(?:also )?(?:work|partner|collaborate|embed|engage|deploy)s? (?:directly|closely|hand in hand|day to day) (?:with|in|inside) (?:(?:the|our|partner|national|senior|foreign|client) ){0,2}(?:governments?|ministr(?:y|ies)|public (?:authorities|administrations))\b/i;
const governments: Check = (p, all, policy) =>
  foreignGovernment(p, all, policy) &&
  all.some(
    (q) => q !== p && !q.wished && !NEGATED.test(q.words) && WITH_GOVERNMENT.test(q.words),
  ) &&
  !all.some((q) =>
    /\b(?:(?:US|U\.S\.|American|federal|state|local|city|county|municipal) (?:and \w+ )?governments?|optional|other (?:teams?|roles?))\b/i.test(
      q.words,
    ),
  );

const CHECKS: Partial<Record<Ground, Check>> = {
  residence_excluded: residence,
  office_elsewhere: office,
  experience_shortfall: years,
  on_call_required: onCall,
  base_pay_too_low: pay,
  too_many_hours: hours,
  must_learn_refused: learns,
  ai_forbidden_in_work: ban,
  hand_coding_required: byHand,
  employer_not_named: ({ words }) => /^The posting does not name the employer\.?$/.test(words),
  conduct: governments,
  veterans_only: ({ words }, all) =>
    /^(?:only (?:US |U\.S\. |military )?veterans (?:may|can)\b|(?:this|the) (?:role|position|job) is (?:only )?(?:open|restricted|limited) (?:only |exclusively )?to (?:US |U\.S\. |military )?veterans\b)/i.test(
      words,
    ) && !all.some((q) => /\bcivilians?\b/i.test(q.words)),
  excluded_employer: ({ words }, _, policy) =>
    policy.employers.some(
      (e) => words.replace(/^(?:company|employer)\s*:\s*/i, '').trim() === e && words !== e,
    ),
};

/** Words by which the work may be done from the applicant's home after all. */
const OPEN_TO_HOME =
  /\b(?:worldwide|globally|from any(?:where(?! (?:with)?in\b)| time zone)|any country)\b|\b(?:open to|or|also|fully) remote(?:ly)?\b(?! (?:from|in|within|across)\b)|\bremote\b[^.;]{0,40}\b(?:US|USA|U\.S\.|United States|North America|Americas)(?!\w)|\b(?:US|USA|U\.S\.|United States|North America|Americas)(?!\w)[^.;]{0,40}\bremote(?:ly)?\b/;
/**
 * The places of a posting when every one it lists is a city, a state or a country away from the
 * applicant's home and from the accepted offices, and no word of it opens another way. It settles
 * what a reader has said of the place, who may be wrong, and says nothing by itself: a remote job
 * may be listed under the city of its employer.
 */
export function allElsewhere(
  all: readonly Passage[],
  { home, offices }: ExclusionPolicy,
): { words: string; abroad: boolean } | null {
  const listed = all.filter((q) => FIELD.test(q.line) && !/^(?:workplace|office)/i.test(q.line));
  const own = [...offices.map((o) => o.split(',')[0]!.trim()), ...(home ? [home.state] : [])];
  if (all.some((q) => own.some((o) => q.words.includes(o)) || MOSTLY_AWAY.test(q.words)))
    return null;
  if (all.some((q) => !listed.includes(q) && OPEN_TO_HOME.test(q.words))) return null;
  // "Remote, Canada" and "Remote - APAC" name a place. "Remote" alone leaves it open.
  const named = listed.flatMap((q) =>
    places(q).map((x) => x.replace(/\bremote\b/gi, '').replace(/^[\s,(–—-]+|[\s,.)–—-]+$/g, '')),
  );
  if (!named.length || named.some((x) => !x || NO_CITY.test(x))) return null;
  return { words: listed[0]!.words, abroad: named.every(abroad) };
}

export function independentEvidence(all: readonly Passage[], policy: ExclusionPolicy): Evidence[] {
  return (Object.entries(CHECKS) as [Ground, Check][]).flatMap(([ground, check]) => {
    const p = all.find(
      (x) =>
        !x.wished &&
        !NO_DEMAND.test(x.heading) &&
        !CONDITIONAL.test(core(x.words)) &&
        !ELSEWHERE.test(`${x.heading} ${x.words}`) &&
        check(x, all, policy) &&
        establishes(ground, { said: [x], all, policy }).holds,
    );
    return p ? [{ ground, words: p.words }] : [];
  });
}

/** What may rule it out and has to be looked into first: found, but not certain. */
export function toLookInto(all: readonly Passage[], policy: ExclusionPolicy): Evidence[] {
  const p = all.find((x) => foreignGovernment(x, all, policy));
  return [
    ...overlooked(all, policy),
    ...(p ? [{ ground: 'conduct' as const, words: p.words }] : []),
  ];
}
