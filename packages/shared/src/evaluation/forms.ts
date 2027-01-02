import type { z } from 'zod';
import { UsState } from '../ledger';
import { compactKey } from './json';
import {
  boardPay,
  type Attends,
  attends,
  fromFields,
  listedPay,
  headingTurns,
  mayBeRemote,
  mayTakeUs,
  onlyPay,
  readStatement,
  sentences,
  type Field,
  type Statement,
} from './statements';
import {
  EXTRACTION_SCHEMA,
  looksCut,
  uncoveredPassages,
  type Annotation,
  type Extraction,
  type Range,
} from './extraction';

/**
 * Reads the lines of a posting that say one thing in a fixed form, and nothing else. A line counts
 * only as a whole: a word inside a sentence proves nothing. Everything else stays unread, and an
 * unread passage keeps a lead from being cleared. A heading nobody knows closes what is under it.
 *
 * Saved readings are trusted only while this gives them again, so a change needs a new version. The
 * first one took any title for understood. The third also reads whole sentences and the fields of a
 * board (`statements.ts`). Earlier ones are kept to compute what rested on them, and only that.
 */
export type FormsReader = 'posting-forms/1' | 'posting-forms/2' | 'posting-forms/3';
export const FORMS_READER = 'posting-forms/3' satisfies FormsReader;
/** Whether some version of these rules made a reading. */
export const readByForms = (producer: string | null): boolean =>
  /^posting-forms\/\d+$/.test(producer ?? '');

type Fact = Annotation extends infer A
  ? A extends Annotation
    ? Omit<A, 'id' | 'evidence'>
    : never
  : never;
type Place = Extract<Annotation, { kind: 'location' }>;
type Section = 'plain' | 'required' | 'preferred' | 'unknown';

const NAMES: Record<string, string> = {
  AL: 'alabama',
  AK: 'alaska',
  AZ: 'arizona',
  AR: 'arkansas',
  CA: 'california',
  CO: 'colorado',
  CT: 'connecticut',
  DE: 'delaware',
  DC: 'district of columbia',
  FL: 'florida',
  GA: 'georgia',
  HI: 'hawaii',
  ID: 'idaho',
  IL: 'illinois',
  IN: 'indiana',
  IA: 'iowa',
  KS: 'kansas',
  KY: 'kentucky',
  LA: 'louisiana',
  ME: 'maine',
  MD: 'maryland',
  MA: 'massachusetts',
  MI: 'michigan',
  MN: 'minnesota',
  MS: 'mississippi',
  MO: 'missouri',
  MT: 'montana',
  NE: 'nebraska',
  NV: 'nevada',
  NH: 'new hampshire',
  NJ: 'new jersey',
  NM: 'new mexico',
  NY: 'new york',
  NC: 'north carolina',
  ND: 'north dakota',
  OH: 'ohio',
  OK: 'oklahoma',
  OR: 'oregon',
  PA: 'pennsylvania',
  RI: 'rhode island',
  SC: 'south carolina',
  SD: 'south dakota',
  TN: 'tennessee',
  TX: 'texas',
  UT: 'utah',
  VT: 'vermont',
  VA: 'virginia',
  WA: 'washington',
  WV: 'west virginia',
  WI: 'wisconsin',
  WY: 'wyoming',
};
const STATES = new Map(Object.entries(NAMES).map(([code, name]) => [name, code]));

/** State names or capital codes. Null as soon as one word is anything else. */
function states(list: string): z.infer<typeof UsState>[] | null {
  const out = list.split(/,\s*(?:and |or )?| and | or /).map((s) => {
    const word = s.trim();
    return UsState.safeParse(/^[A-Z]{2}$/.test(word) ? word : STATES.get(word.toLowerCase()));
  });
  return out.every((s) => s.success) ? [...new Set(out.map((s) => s.data!))] : null;
}

const HEADINGS: Record<string, Section> = {
  requirements: 'required',
  'minimum requirements': 'required',
  'minimum qualifications': 'required',
  'what you need': 'required',
  'nice to have': 'preferred',
  'preferred qualifications': 'preferred',
  'about the role': 'plain',
  'about us': 'plain',
  'about the job': 'plain',
  compensation: 'plain',
  location: 'plain',
  terms: 'plain',
  schedule: 'plain',
  'how we work': 'plain',
};
/** Says nothing about the job. */
const ASIDE =
  /^we are an equal opportunity employer(?: and value diversity)?$|^equal opportunity employer$/i;

const COUNT = [
  'zero',
  'one',
  'two',
  'three',
  'four',
  'five',
  'six',
  'seven',
  'eight',
  'nine',
  'ten',
];
const number = (s: string) => (/^\d+$/.test(s) ? Number(s) : COUNT.indexOf(s.toLowerCase()));
const amount = (s: string) => s.replace(/[$,]/g, '');
/** One thing by name. A list, a condition or a comparison is not one. */
const single = (s: string) =>
  /^[A-Za-z][\w+#.-]*(?: [\w+#.-]+){0,2}$/.test(s) &&
  !/\b(?:and|or|with|in|of|the|a|an|to|for|experience|using|similar|equivalent|other|any|etc|related|professional|relevant)\b/i.test(
    s,
  );
const SENIORITY: [RegExp, Extract<Annotation, { kind: 'title' }>['seniority']][] = [
  [/\bintern\b/i, 'intern'],
  [/\b(?:junior|jr)\b/i, 'junior'],
  [/\bmid(?:-level| level)\b/i, 'mid'],
  [/\b(?:senior|sr)\b/i, 'senior'],
  [/\bstaff\b/i, 'staff'],
  [/\bprincipal\b/i, 'principal'],
  [/\blead\b/i, 'lead'],
  [/\bmanager\b/i, 'manager'],
  [/\bdirector\b/i, 'director'],
];

/** Words that only name a role. Any other word in a title may be a condition, and stays unread. */
const ROLE_WORDS = new Set(
  (
    'engineer engineers engineering developer programmer architect analyst scientist administrator ' +
    'intern junior jr mid mid-level level senior sr staff principal lead manager director head of and & ' +
    'i ii iii iv v software systems system platform tools tooling infrastructure backend back-end ' +
    'frontend front-end fullstack full-stack full stack web mobile android ios data database machine ' +
    'learning ml ai research security network networking cloud devops reliability site sre build ' +
    'release test qa quality automation embedded firmware hardware compiler compilers relay ' +
    'distributed storage search api product application applications performance graphics kernel ' +
    'haskell rust go golang python java kotlin scala typescript javascript react node ruby elixir ' +
    'erlang ocaml clojure swift php sql postgres postgresql linux'
  ).split(' '),
);
const LEVEL_WORDS = /^(?:remote|hybrid|on-?site|in[- ]office)(?: only)?$/i;

const LOAD: Record<string, 'on_call' | 'weekend_work' | 'overtime'> = {
  'on-call': 'on_call',
  'on call': 'on_call',
  'on-call rotation': 'on_call',
  'weekend work': 'weekend_work',
  overtime: 'overtime',
};
const load = (what: string, value: number | null): Fact => ({
  kind: 'workload',
  what: LOAD[what.toLowerCase()]!,
  value,
  obligation: 'required',
});
const said = (
  fact: 'assistance_offered' | 'agent_implementation' | 'delegation_permitted' | 'ai_product',
): Fact => ({
  kind: 'workflow',
  fact,
  value: 'yes',
});
const badge = (mode: 'remote' | 'hybrid' | 'onsite'): Fact => ({ kind: 'location_badge', mode });
const pay = (
  min: string | null,
  max: string | null,
  currency: string,
  top: 'maximum' | 'target',
): Fact => ({
  kind: 'pay',
  min: min && amount(min),
  max: max && amount(max),
  currency,
  basis: 'base',
  period: 'year',
  top,
  location: null,
  scope: { applies: 'general' },
});
const WHAT = '(on-call|on call|on-call rotation|weekend work|overtime)';
const USD = '(\\$\\d{2,3}(?:,\\d{3})+)';

/** Every form: the whole line, and what it states. Null where a part of it is not understood. */
const FORMS: [RegExp, (m: string[], section: Section) => Fact[] | null][] = [
  [
    /^(?:company|employer): ([^:;|]{2,80})$/i,
    (m) => [{ kind: 'party', role: 'employer', name: m[1]!.trim() }],
  ],
  [
    /^location: remote(?:(?:,| -| \() ?(?:us|usa|u\.s\.|united states)\)?)?$/i,
    () => [badge('remote')],
  ],
  [/^remote: yes$/i, () => [badge('remote')]],
  [
    /^workplace type: (remote|hybrid|on-?site)$/i,
    (m) => [badge(m[1]!.toLowerCase().replace('-', '') as 'remote')],
  ],
  [
    new RegExp(`^(?:required ${WHAT}|${WHAT}:? (?:is )?required|${WHAT}: yes)$`, 'i'),
    (m) => [load(m[1] ?? m[2] ?? m[3]!, null)],
  ],
  [
    new RegExp(`^(?:no ${WHAT}|there is no ${WHAT}|${WHAT}: (?:none|no))$`, 'i'),
    (m) => [load(m[1] ?? m[2] ?? m[3]!, 0)],
  ],
  [
    /^(?:hours: )?(\d{1,2}) hours (?:per|a) week$/i,
    (m) => [
      { kind: 'workload', what: 'typical_hours', value: Number(m[1]), obligation: 'required' },
    ],
  ],
  // As a board gives it in fields, and as people write it. Only a yearly base salary is certain.
  [/^[Pp]ay: (\d+) to (\d+) (USD) per-year-salary$/, (m) => [pay(m[1]!, m[2]!, m[3]!, 'target')]],
  [
    new RegExp(
      `^(?:base salary|base salary range|annual base salary): ${USD} ?(?:-|–|to) ?${USD}(?: usd)?(?: per year| a year| annually)$`,
      'i',
    ),
    (m) => [pay(m[1]!, m[2]!, 'USD', 'target')],
  ],
  [
    new RegExp(`^base salary up to ${USD} (?:per|a) year$`, 'i'),
    (m) => [pay(null, m[1]!, 'USD', 'maximum')],
  ],
  [
    /^(?:at least |a? ?minimum (?:of )?)?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)(\+)? years? (?:of|with) (.+?)(?: experience)?$/i,
    (m, section) => {
      const n = number(m[1]!);
      // "Five years of X" alone may be a wish. A floor has to be said.
      if ((!m[2] && !/^(?:at least|a? ?minimum)/i.test(m[0]!)) || n < 1 || !single(m[3]!))
        return null;
      return [
        {
          kind: 'requirement',
          strength: section === 'preferred' ? 'preferred' : 'required',
          needs: { test: 'experience', competency: m[3]!, months: n * 12, wording: 'at_least' },
        },
      ];
    },
  ],
  [
    /^(?:stack|tech stack|our stack): (.+)$/i,
    (m) => {
      const names = m[1]!.split(/, /).map((s) => s.trim());
      return names.every(single)
        ? names.map((name): Fact => ({
            kind: 'technology',
            name,
            demand: 'in_use',
            strength: 'required',
          }))
        : null;
    },
  ],
  [/^our product uses ai$|^we build ai products$/i, () => [said('ai_product')]],
  [/^(?:ai )?coding assistants are (?:provided|available)$/i, () => [said('assistance_offered')]],
  [/^coding agents do the implementation$/i, () => [said('agent_implementation')]],
  [/^you may delegate implementation to coding agents$/i, () => [said('delegation_permitted')]],
];

const ROLE = '(?:this (?:role|position|job) is )?';
const PEOPLE = '(?:residents|candidates|applicants)';
const MODES: [RegExp, Place['mode'], boolean][] = [
  [new RegExp(`^${ROLE}(?:fully|100%|entirely) remote$`, 'i'), 'remote', false],
  [
    new RegExp(
      `^${ROLE}(?:fully|100%|entirely) remote,? (?:from )?anywhere in the (?:united states|us|usa)$`,
      'i',
    ),
    'remote',
    true,
  ],
  [new RegExp(`^${ROLE}(?:fully )?hybrid$`, 'i'), 'hybrid', false],
  [new RegExp(`^${ROLE}(?:fully |100% )?(?:on-?site|in[- ]office)$`, 'i'), 'onsite', false],
];
function residence(s: string): Place['residence'] | null {
  if (
    new RegExp(
      `^open to ${PEOPLE} (?:(?:of|in|from) (?:any|all) (?:us )?states?|anywhere in the (?:united states|us|usa))$`,
      'i',
    ).test(s)
  )
    return { rule: 'anywhere_us' };
  const rules: [RegExp, 'only' | 'except' | 'including'][] = [
    [new RegExp(`^(?:only open|open only) to ${PEOPLE} (?:of|in|from) (.+)$`, 'i'), 'only'],
    [new RegExp(`^not open to ${PEOPLE} (?:of|in|from) (.+)$`, 'i'), 'except'],
    [new RegExp(`^open to ${PEOPLE} (?:of|in|from) (.+)$`, 'i'), 'including'],
    [/^(.+) residents are eligible$/i, 'including'],
  ];
  for (const [form, rule] of rules) {
    const list = form.exec(s)?.[1];
    const found = list && states(list);
    if (found && found.length) return { rule, states: found };
  }
  return null;
}
/** Where and how the work is done, when every sentence of the line is about that. */
function place(line: string): { modes: Place['mode'][]; homes: Place['residence'][] } | null {
  const modes: Place['mode'][] = [];
  const homes: Place['residence'][] = [];
  for (const s of line.split(/(?<=\.)\s+/).map((x) => x.replace(/\.$/, '').trim())) {
    const mode = MODES.find(([form]) => form.test(s));
    const home = mode ? null : residence(s);
    if (mode) {
      modes.push(mode[1]);
      if (mode[2]) homes.push({ rule: 'anywhere_us' });
    } else if (home) homes.push(home);
    else return null;
  }
  return { modes, homes };
}

type Line = { at: Range; modes: Place['mode'][]; homes: Place['residence'][] };
/**
 * A title in its parts: what names the role, and what is a condition in a fixed form. It is read by
 * the same forms as a line of its own. The rest of it is left unread.
 */
function readTitle(words: string, start: number) {
  const role: Range[] = [];
  const facts: { fact: Fact; at: Range[] }[] = [];
  const places: Line[] = [];
  for (const m of words.matchAll(/(?:(?!\s[-–—|/]+\s|[,;()[\]–—|]).)+/g)) {
    const part = m[0].trim();
    if (!part) continue;
    const from = start + m.index + m[0].indexOf(part);
    const at = { start: from, end: from + part.length };
    const mode = LEVEL_WORDS.test(part) && part.replace(/ only$/i, '').toLowerCase();
    if (mode === 'remote') facts.push({ fact: badge('remote'), at: [at] });
    else if (mode) places.push({ at, modes: [mode === 'hybrid' ? 'hybrid' : 'onsite'], homes: [] });
    else {
      const where = place(part);
      const found = FORMS.flatMap(([form, read]) => {
        const hit = form.exec(part);
        return (hit && read([...hit], 'plain')) ?? [];
      });
      if (where) places.push({ at, ...where });
      else if (found.length && found.every((f) => f.kind === 'workload'))
        for (const fact of found) facts.push({ fact, at: [at] });
      else {
        // Each run of words that name a role. What stands between them is left out.
        let run: Range | null = null;
        for (const w of part.matchAll(/\S+/g)) {
          const word = { start: from + w.index, end: from + w.index + w[0].length };
          if (!ROLE_WORDS.has(w[0].toLowerCase().replace(/\.$/, ''))) run = null;
          else if (run) run.end = word.end;
          else role.push((run = word));
        }
      }
    }
  }
  return { role, facts, places };
}

/** A state by its name or its capital code. */
const stateOf = (s: string): z.infer<typeof UsState> | null => {
  const code = /^[A-Z]{2}$/.test(s) ? UsState.safeParse(s) : null;
  return code?.success ? code.data : ((STATES.get(s.toLowerCase()) as 'OH' | undefined) ?? null);
};
const FIELD = /^(Location|Other locations|Available locations?|Workplace type|Pay): (.+)$/i;
/** The new part of the third version: what the forms above left unread, sentence by sentence. */
function readMore(
  text: string,
  lines: { words: string; bullet: boolean; at: Range }[],
  taken: readonly Range[],
  /** Whether the fixed lines already name an office. */
  attended: boolean,
) {
  const facts: { fact: Fact; at: Range[] }[] = [];
  const fields: Field[] = [];
  const all: Statement[] = [];
  const told: (Attends & { at: Range })[] = [];
  let under: Statement['under'] = 'plain';
  const free = (r: Range) => !taken.some((t) => t.start < r.end && t.end > r.start);
  lines.forEach(({ words, bullet, at }, i) => {
    if (i === 0) return;
    const field = FIELD.exec(words);
    if (field?.[1] === 'Pay') {
      const found = i < 8 && free(at) ? boardPay(field[2]!) : null;
      if (found) facts.push({ fact: found, at: [at] });
      return;
    }
    if (field) {
      fields.push({ name: field[1]!, value: field[2]!.trim(), at });
      return;
    }
    const short = words.length <= 90 && !/[.!]$/.test(words);
    if (
      !bullet &&
      short &&
      (words.endsWith(':') || lines[i + 1]?.bullet || !/\s\S+\s\S+\s\S+\s\S+\s/.test(words))
    )
      under = headingTurns(words);
    for (const s of sentences(words, at.start)) all.push({ ...s, under });
  });
  for (const s of all) {
    if (!free(s.at)) continue;
    const found = readStatement(s, stateOf);
    for (const fact of found) facts.push({ fact, at: [s.at] });
    const comes = found.length ? null : attends(s, stateOf);
    if (comes) told.push({ ...comes, at: s.at });
  }
  const placed = facts.some((f) => f.fact.kind === 'location' && f.fact.mode === 'remote');
  const those = (test: (s: string) => boolean) => all.filter((s) => test(s.words)).map((s) => s.at);
  const may = { remote: placed ? [] : those(mayBeRemote), us: those(mayTakeUs) };
  // An office the text names is its own statement. One it leaves open is the one on the board.
  for (const t of told)
    if (t.offices) {
      const { mode, offices } = t;
      const fact: Fact = { kind: 'location', mode, residence: { rule: 'unspecified' }, offices };
      facts.push({ fact, at: [t.at] });
    }
  const open = told.find((t) => !t.offices) ?? null;
  facts.push(...fromFields(fields, may, told.some((t) => t.offices) ? null : open, stateOf));
  const comes = () =>
    facts.some((f) => f.fact.kind === 'location' && /hybrid|onsite/.test(f.fact.mode));
  if (open && !comes()) {
    const fact: Fact = { kind: 'location', mode: open.mode, residence: { rule: 'unspecified' } };
    facts.push({ fact, at: [open.at] });
  }
  // Remote work the text may offer after all stands beside an office, whoever named that one.
  const doubt = may.remote.filter((a) => !told.some((t) => t.at.start === a.start) && free(a));
  const remote = facts.some((f) => f.fact.kind === 'location' && f.fact.mode === 'remote');
  if (doubt.length && !remote && (comes() || attended)) {
    const fact: Fact = { kind: 'location', mode: 'remote', residence: { rule: 'unspecified' } };
    facts.push({ fact, at: doubt.slice(0, 10) });
  }
  const paid = taken.length && onlyPay(text, all);
  if (paid && free(paid.at[0]!)) facts.push(paid);
  else if (!facts.some((f) => f.fact.kind === 'pay' && f.fact.top === 'maximum'))
    facts.push(...listedPay(lines).filter((p) => p.at.every(free)));
  return facts;
}

/** `text` starts with the title: the API adapters write it so. Never use it on pasted text. */
export function readForms(text: string, reader: FormsReader = FORMS_READER): Extraction {
  const facts: { fact: Fact; at: Range[] }[] = [];
  const ignored: Range[] = [];
  const places: Line[] = [];
  let section: Section = 'plain';
  let titled = false;
  const lines = [...text.matchAll(/[^\r\n]+/g)].flatMap((m) => {
    const words = m[0].trim().replace(/^[-•*]\s+/, '');
    if (!/[\p{L}\p{N}]/u.test(words)) return [];
    const start = m.index + m[0].indexOf(words);
    return [{ words, bullet: /^\s*[-•*]\s/.test(m[0]), at: { start, end: start + words.length } }];
  });
  lines.forEach(({ words, bullet, at }, i) => {
    if (!titled) {
      titled = true;
      const levels = SENIORITY.filter(([form]) => form.test(words));
      const seniority = levels.length === 1 ? levels[0]![1] : 'unstated';
      const title: Fact = { kind: 'title', where: 'role', seniority };
      if (reader === 'posting-forms/1') {
        facts.push({ fact: title, at: [at] });
        return;
      }
      const parts = readTitle(words, at.start);
      if (parts.role.length) facts.push({ fact: title, at: parts.role.slice(0, 10) });
      facts.push(...parts.facts);
      places.push(...parts.places);
      return;
    }
    const plain = words.replace(/[.:]$/, '').trim();
    const heading = HEADINGS[plain.toLowerCase()];
    if (!bullet && heading) {
      section = heading;
      ignored.push(at);
      return;
    }
    // A heading in other words may change what follows: "What you will not need", for one.
    if (!bullet && (words.endsWith(':') || (lines[i + 1]?.bullet && !words.endsWith('.')))) {
      section = 'unknown';
      return;
    }
    if (section === 'unknown') return;
    if (ASIDE.test(plain)) {
      ignored.push(at);
      return;
    }
    const where = section === 'preferred' ? null : place(words);
    if (where) {
      places.push({ at, ...where });
      return;
    }
    for (const [form, read] of FORMS) {
      const m = form.exec(plain);
      const found = m && read([...m], section);
      if (!found) continue;
      // A wish says nothing about duties, pay or place.
      if (section === 'preferred' && found.some((f) => f.kind !== 'requirement')) return;
      for (const fact of found) facts.push({ fact, at: [at] });
      return;
    }
  });
  if (reader === 'posting-forms/3') {
    const more = readMore(
      text,
      lines,
      [
        ...facts.flatMap((f) => (f.fact.kind === 'location_badge' ? [] : f.at)),
        ...places.map((p) => p.at),
      ],
      places.some((p) => p.modes.some((m) => m === 'hybrid' || m === 'onsite')),
    );
    // The top of a range a board publishes is the most that is offered, not a wish.
    for (const f of facts) if (f.fact.kind === 'pay') f.fact = { ...f.fact, top: 'maximum' };
    facts.push(...more);
  }
  // One way of working and at most one rule about homes are one statement. Anything more is kept
  // apart, so that a contradiction shows.
  const modes = new Set(places.flatMap((p) => p.modes));
  const homes = new Map(places.flatMap((p) => p.homes).map((h) => [compactKey(h), h]));
  const none: Place['residence'] = { rule: 'unspecified' };
  if (modes.size === 1 && homes.size <= 1) {
    const fact: Fact = {
      kind: 'location',
      mode: [...modes][0]!,
      residence: [...homes.values()][0] ?? none,
    };
    facts.push({ fact, at: places.map((p) => p.at).slice(0, 10) });
  } else {
    for (const p of places) {
      for (const mode of p.modes)
        facts.push({ fact: { kind: 'location', mode, residence: none }, at: [p.at] });
      for (const h of p.homes)
        facts.push({ fact: { kind: 'location', mode: 'unspecified', residence: h }, at: [p.at] });
    }
  }
  const annotations = facts
    .slice(0, 400)
    .map(({ fact, at }, i) => ({ ...fact, id: `f${i + 1}`, evidence: at }) as Annotation);
  const read = { annotations, ignored: ignored.slice(0, 400) };
  const whole = uncoveredPassages(text, read).length === 0 && !looksCut(text);
  return {
    schema: EXTRACTION_SCHEMA,
    method: 'parser',
    producer: reader,
    // Nobody checked it. That it counts at all is because `machineValidated` can show it again.
    reviewed: false,
    form: 'listing',
    completeness: whole ? 'complete' : 'partial',
    ...read,
    groups: [],
  };
}

/** What a reading is worth. Only the owner checks; a rule can only be shown to give it again. */
export type Provenance = 'owner_reviewed' | 'machine_validated' | 'draft';
export function provenanceOf(
  text: string,
  x: Extraction,
  reader: FormsReader = FORMS_READER,
): Provenance {
  if (x.reviewed) return 'owner_reviewed';
  const again = x.producer === reader && compactKey(readForms(text, reader)) === compactKey(x);
  return again ? 'machine_validated' : 'draft';
}
