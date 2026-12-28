import { z } from 'zod';
import { issuesOf, tidyIssues, type ReplyIssue } from '../reply';
import { FactPayload } from './draft';
import {
  checkExtraction,
  EXTRACTION_SCHEMA,
  Extraction,
  looksCut,
  Strength,
  uncoveredPassages,
  type Annotation,
  type Range,
} from './extraction';
import { compactKey, repeatedKey } from './json';
import { sentences } from './statements';

/**
 * What a model read in a posting, and what this program makes of it. The model says which words
 * state which fact, and which passages state none. It points at words by their numbers and never
 * writes them out, so what is cited, and the name of what is asked for, always come from the stored
 * text. A claim counts only while it stands in the words it cites. What does not pass is left
 * unread, and an unread passage keeps a lead from being cleared.
 *
 * Saved readings count only while these checks pass them again, so a change needs a new version.
 */
export const SEMANTIC_READER = 'posting-model/4';
/** Readings that still count when they pass today's checks. The last one quoted the text itself. */
export const SEMANTIC_READERS: readonly string[] = [SEMANTIC_READER, 'posting-model/3'];
export const readByModel = (producer: string | null): boolean =>
  producer !== null && SEMANTIC_READERS.includes(producer);
const TOO_MANY = 400;

/** The passages of a text, numbered from one. One sentence or one line each. */
export function passagesOf(text: string): { words: string; at: Range }[] {
  const out: { words: string; at: Range }[] = [];
  for (const m of text.matchAll(/[^\r\n]+/g)) {
    for (const s of sentences(m[0], m.index)) if (/[\p{L}\p{N}]/u.test(s.words)) out.push(s);
  }
  return out;
}

/** Addresses, numbers and links of people. They are no part of what a posting asks for. */
const PRIVATE: [RegExp, string][] = [
  [/https?:\/\/\S+/gi, '[link]'],
  [/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[address]'],
  [/(?:\+\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b/g, '[phone]'],
];
const hidden = (words: string): (Range & { as: string })[] => {
  const out: (Range & { as: string })[] = [];
  for (const [what, as] of PRIVATE)
    for (const m of words.matchAll(what)) {
      const r = { start: m.index, end: m.index + m[0].length, as };
      if (!out.some((o) => o.start < r.end && r.start < o.end)) out.push(r);
    }
  return out.sort((a, b) => a.start - b.start);
};
/** Nothing in the words may pass for the end of them, or for the number of a word. */
const plain = (s: string) =>
  s.replaceAll('<', '\u2039').replaceAll('>', '\u203a').replaceAll('{', '(').replaceAll('}', ')');
/** The words as they are sent, with `mark` put in front of each place it names. */
function shown(words: string, marks: ReadonlyMap<number, string> = new Map()): string {
  let out = '';
  let at = 0;
  const upTo = (end: number) => {
    for (const [i, mark] of marks)
      if (i >= at && i < end) {
        out += plain(words.slice(at, i)) + mark;
        at = i;
      }
    out += plain(words.slice(at, end));
    at = end;
  };
  for (const h of hidden(words)) {
    upTo(h.start);
    out += h.as;
    at = h.end;
  }
  upTo(words.length);
  return out;
}
export const masked = (words: string): string => shown(words);

const WORD =
  /(?:(?<![^\s(/])\.(?=\p{L}))?[$€£]?[\p{L}\p{N}\p{M}]+(?:['’]\p{L}+|\.[\p{L}\p{N}]+|,\d{3}(?!\d))*[+#%]*/gu;
/** The words of a passage that can be pointed at, numbered from one. Nothing private is among them. */
export function wordsOf(passage: string): Range[] {
  const no = hidden(passage);
  return [...passage.matchAll(WORD)]
    .map((m) => ({ start: m.index, end: m.index + m[0].length }))
    .filter((r) => !no.some((h) => h.start < r.end && r.start < h.end));
}
/** A passage with the number of each word in front of it: `{1}Haskell {2}or {3}Rust.` */
export const numberedWords = (passage: string): string =>
  shown(passage, new Map(wordsOf(passage).map((r, i) => [r.start, `{${i + 1}}`])));

/** The part of a passage from one word to another. Null when there are no such words. */
function spanOf(passage: string, list: readonly Range[], from: unknown, to: unknown): Range | null {
  if (!Number.isInteger(from) || !Number.isInteger(to)) return null;
  const [a, b] = [list[(from as number) - 1], list[(to as number) - 1]];
  return a && b && a.start <= b.start ? { start: a.start, end: b.end } : null;
}

/** Fields that hold a name out of the text. A reply gives the words it stands in, never the name. */
export const NAMES = ['competency', 'name', 'field', 'summary', 'location'] as const;
/** The object in a fact that holds its names. */
const naming = (fact: Record<string, unknown>) => record(fact.needs) ?? fact;

/** Puts the names into a fact, from the words that a reply points at. Null when one is not there. */
function named(
  passage: string,
  list: readonly Range[],
  value: unknown,
): { fact: unknown; at: Range[] } | null {
  const fact = record(value);
  if (!fact) return { fact: value, at: [] };
  const holder = naming(fact);
  const at: Range[] = [];
  const given: Record<string, string> = {};
  for (const k of NAMES) {
    const v = holder[k];
    if (v === undefined || v === null) continue;
    const r = Array.isArray(v) && v.length === 2 ? spanOf(passage, list, v[0], v[1]) : null;
    // A link in the middle of a name is no name.
    if (!r || hidden(passage).some((h) => h.start < r.end && r.start < h.end)) return null;
    at.push(r);
    given[k] = passage.slice(r.start, r.end);
  }
  const filled = { ...holder, ...given };
  return { fact: holder === fact ? filled : { ...fact, needs: filled }, at };
}

/** The other way round: a quote and a fact with its names written out, as a reply points at them. */
export function pointed(
  passage: string,
  said: { quote: string; fact: object },
): { from: number; to: number; fact: string } | null {
  const list = wordsOf(passage);
  const find = (words: string, after = 0): [number, number] | null => {
    const start = passage.indexOf(words, after);
    const end = start + words.length;
    const inside = list.flatMap((r, i) => (r.start < end && start < r.end ? [i + 1] : []));
    return start < 0 || !inside.length ? null : [inside[0]!, inside.at(-1)!];
  };
  const at = find(said.quote);
  if (!at) return null;
  const fact = { ...said.fact } as Record<string, unknown>;
  const holder = { ...naming(fact) };
  for (const k of NAMES) {
    const v = holder[k];
    if (typeof v !== 'string') continue;
    const words = find(v, passage.indexOf(said.quote)) ?? find(v);
    if (!words) return null;
    holder[k] = words;
  }
  return {
    from: at[0],
    to: at[1],
    fact: JSON.stringify(record(fact.needs) ? { ...fact, needs: holder } : holder),
  };
}

/** Why a passage, or the rest of one, states nothing that matters. `unclear` leaves it unread. */
export const RestKind = z.enum([
  'all_cited',
  'heading',
  'about_company',
  'about_product',
  'benefits',
  'tasks',
  'soft_skills',
  'legal_notice',
  'how_to_apply',
  'unclear',
]);
const Place = z.number().int().min(1).max(5000);
/** The words that state a fact, by the number of the first and the last. */
const Said = z.strictObject({ from: Place, to: Place, fact: z.string().max(4000) });
const Member = z.strictObject({ n: z.number().int(), fact: z.number().int() });
const FACTS = 20;
const N = z.number().int().min(1).max(5000);
const PASSAGES = 1000;
const GROUPS = 50;
const Alternatives = z.strictObject({
  strength: Strength,
  members: z.array(Member).min(2).max(20),
});
export const PostingReply = z.strictObject({
  passages: z
    .array(
      z.strictObject({
        n: N,
        /**
         * `fact` holds one JSON object as text: the strict output format has no open objects. A
         * name in it is given as the numbers of its first and last word.
         */
        facts: z.array(Said).max(FACTS),
        rest: RestKind,
      }),
    )
    .max(PASSAGES),
  /** Requirements joined by "or": passage and position in its facts, both from one. */
  alternatives: z.array(Alternatives).max(GROUPS),
});
export type PostingReply = z.infer<typeof PostingReply>;

/**
 * What is left of a reply once everything malformed is taken out. It says where something is
 * missing, so that a hole is never taken for silence.
 */
export const PostingParts = z.strictObject({
  passages: z
    .array(
      z.strictObject({
        n: N,
        /** Null keeps the place of one that could not be used, since alternatives name places. */
        facts: z.array(Said.nullable()).max(FACTS),
        rest: RestKind,
        /** False when anything about this passage was lost. */
        whole: z.boolean(),
      }),
    )
    .max(PASSAGES),
  alternatives: z.array(Alternatives).max(GROUPS),
  /** Facts that a group named which fell apart. No fact: every one of that passage. */
  apart: z.array(z.strictObject({ n: z.number().int(), fact: z.number().int().nullable() })),
  /** A group fell apart that does not say what it joined, so any requirement may be half of it. */
  any_apart: z.boolean(),
});
export type PostingParts = z.infer<typeof PostingParts>;

const record = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const only = (o: Record<string, unknown>, ...keys: string[]) =>
  Object.keys(o).every((k) => keys.includes(k));

/** Takes a reply apart and keeps what is well formed. Null when there is no list of passages. */
export function postingParts(reply: unknown): PostingParts | null {
  const r = record(reply);
  if (!r || !Array.isArray(r.passages)) return null;
  const passages = new Map<number, PostingParts['passages'][number]>();
  const repeated = new Set<number>();
  for (const raw of r.passages as unknown[]) {
    const p = record(raw);
    const n = N.safeParse(p?.n).data;
    // Nobody can say which passage it is about. All that it left out stays unread.
    if (!p || n === undefined) continue;
    const had = passages.get(n);
    if (had) {
      // Two accounts of one passage: what the second adds or denies cannot be told.
      had.whole = false;
      repeated.add(n);
      continue;
    }
    if (passages.size >= PASSAGES) continue;
    const list = Array.isArray(p.facts) ? (p.facts as unknown[]) : null;
    const facts = (list ?? []).slice(0, FACTS).map((f) => Said.safeParse(f).data ?? null);
    const rest = RestKind.safeParse(p.rest);
    passages.set(n, {
      n,
      facts,
      rest: rest.data ?? 'unclear',
      whole:
        list !== null &&
        list.length <= FACTS &&
        !facts.includes(null) &&
        rest.success &&
        only(p, 'n', 'facts', 'rest'),
    });
  }
  const out: PostingParts = {
    passages: [...passages.values()],
    alternatives: [],
    apart: [],
    any_apart: !Array.isArray(r.alternatives),
  };
  for (const raw of Array.isArray(r.alternatives) ? (r.alternatives as unknown[]) : []) {
    const g = Alternatives.safeParse(raw).data;
    if (g && out.alternatives.length < GROUPS && !g.members.some((m) => repeated.has(m.n))) {
      out.alternatives.push(g);
      continue;
    }
    // Read one by one, its members would each be demanded. So all of them go.
    const members = record(raw)?.members;
    if (!Array.isArray(members) || !members.length) out.any_apart = true;
    for (const m of Array.isArray(members) ? (members as unknown[]) : []) {
      const n = z.number().int().safeParse(record(m)?.n).data;
      const fact = z.number().int().safeParse(record(m)?.fact).data;
      if (n === undefined) out.any_apart = true;
      else out.apart.push({ n, fact: fact === undefined || repeated.has(n) ? null : fact });
    }
  }
  return out;
}

const NUMBERS = 'zero one two three four five six seven eight nine ten eleven twelve'.split(' ');
const has = (quote: string, n: number) =>
  new RegExp(`(?<![\\d.])0*${String(n).replace('.', '\\.')}(?![\\d]|\\.\\d)`).test(
    quote.replace(/(\d),(?=\d{3})/g, '$1'),
  ) ||
  (NUMBERS[n] !== undefined && new RegExp(`\\b${NUMBERS[n]}\\b`, 'i').test(quote));
const amount = (quote: string, value: string) => {
  const n = Number(value);
  return has(quote, n) || (n % 1000 === 0 && new RegExp(`\\b${n / 1000}\\s?k\\b`, 'i').test(quote));
};
const words = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFKC')
    .match(/[\p{L}\p{N}+#]+/gu) ?? [];
/** Whether the words name this: every word of the name stands in them. */
const names = (quote: string, name: string) => {
  const said = new Set(words(quote));
  const want = words(name);
  return want.length > 0 && want.every((w) => said.has(w) || said.has(`${w}s`));
};
/** Short forms that stand for one city only. Written in capitals, as nobody means anything else by them. */
const CITY: [RegExp, string][] = [
  [/\bN\.?Y\.?C\b|\bNew York, N\.?Y\b/, 'new york city'],
  [/\bSF\b/, 'san francisco'],
  [/\bPDX\b/, 'portland'],
];
const namesCity = (quote: string, city: string) =>
  names(
    CITY.reduce((q, [short, full]) => (short.test(q) ? `${q} ${full}` : q), quote),
    city,
  );
/** The part of a sentence around some words, up to the next comma, semicolon, colon or dash. */
function clause(passage: string, at: Range): { before: string; whole: string } {
  const EDGE = /[;:()]|,(?!\d)|\s[-–—]\s|—/g;
  const start = Math.max(
    0,
    ...[...passage.slice(0, at.start).matchAll(EDGE)].map((m) => m.index + m[0].length),
  );
  const next = passage.slice(at.end).search(EDGE);
  const end = next < 0 ? passage.length : at.end + next;
  return { before: passage.slice(start, at.end), whole: passage.slice(start, end) };
}
const DENIES =
  /\b(?:no|not|never|without|nor|neither|cannot)\b(?!-)(?!\s+(?:only|just|merely|limited|less than|fewer than)\b)|n['’]t\b/i;
const WAIVES =
  /(?:\bnot|n['’]t)\b[^,;]*\b(?:required|necessary|needed|expected|mandatory)\b|\boptional\b/i;
/**
 * Whether the words beside a demand take it back, as in "no Rust needed" where only "Rust" was
 * pointed at. It can refuse a demand that is there, which leaves the passage unread.
 */
export function takenBack(passage: string, at: Range, a: Annotation): boolean {
  if (
    a.kind === 'requirement' &&
    a.needs.test === 'experience' &&
    AT_MOST.test(clause(passage, at).whole)
  )
    return true;
  const demand =
    a.kind === 'requirement' || a.kind === 'technology'
      ? a.strength === 'required'
      : a.kind === 'workload' && a.value !== 0 && a.obligation === 'required';
  if (!demand) return false;
  const { before, whole } = clause(passage, at);
  return DENIES.test(before) || WAIVES.test(whole);
}
/** "Less than two years of experience" sets an upper limit, and is no demand for two years. */
const AT_MOST =
  /(?<!\b(?:no|not)\s)\b(?:less than|fewer than|under|up to|at most|no more than|not more than|a maximum of)\s+(?:\w+\s+){1,2}?years?\b/i;
const NOT = /\b(?:no|not|never|without|none|cannot|nor|neither|zero|optional)\b|n['’]t\b/i;

const LOAD: Partial<Record<string, RegExp>> = {
  on_call: /on[\s-]?call|pager|after[\s-]hours/i,
  weekend_work: /weekend|saturday|sunday/i,
  overtime: /overtime|extra hours|long hours/i,
  meeting_hours: /meeting/i,
  response_minutes: /minute|respon/i,
  interruptions: /interrupt|context[\s-]switch/i,
  typical_hours: /hour/i,
  peak_hours: /hour/i,
};
const MODES: Record<string, RegExp> = {
  remote: /remote|work(?:ing)? from (?:home|anywhere)|distributed|telecommut|wfh/i,
  hybrid: /hybrid|in[\s-](?:the[\s-])?office|on[\s-]?site|days?\b/i,
  onsite:
    /on[\s-]?site|in[\s-](?:the[\s-]|our[\s-])?office|in[\s-]person|office|based (?:in|at)|co-?located/i,
  unspecified: /./,
};
const TEAM_AI = /\bA\.?I\b|\bLLMs?\b|agent|copilot|assistant|machine learning|claude|codex|cursor/i;

/**
 * Whether the cited words can bear the claim at all: its numbers and names stand there, its subject
 * is spoken of, and a refusal is not taken for a demand. That they do bear it is asked separately.
 */
export function bears(quote: string, a: Annotation): boolean {
  switch (a.kind) {
    case 'workload': {
      const subject = LOAD[a.what];
      if (subject && !subject.test(quote)) return false;
      if (a.value !== null && a.value !== 0 && !has(quote, a.value)) return false;
      if (a.value === 0) return NOT.test(quote);
      return a.obligation !== 'required' || !NOT.test(quote);
    }
    case 'location': {
      if (a.board || !MODES[a.mode]!.test(quote)) return false;
      return (a.offices ?? []).every((o) => namesCity(quote, o.city));
    }
    case 'location_badge':
      return MODES[a.mode]!.test(quote);
    case 'requirement': {
      const t = a.needs;
      if (a.strength === 'required' && /\b(?:not (?:required|necessary)|optional)\b/i.test(quote))
        return false;
      if (t.test === 'experience') {
        const time = t.months % 12 === 0 && has(quote, t.months / 12);
        return (
          (time || has(quote, t.months)) && (t.competency === null || names(quote, t.competency))
        );
      }
      if (t.test === 'skill') return names(quote, t.competency);
      if (t.test === 'interest')
        return (
          names(quote, t.competency) &&
          /\b(?:learn|willing|excite|eager|keen|interest|curio|enthusias|open to|ready to|pick(?:ing)? up|comfortable)/i.test(
            quote,
          )
        );
      if (t.test === 'education')
        return /degree|diploma|bachelor|master|ph\.?d|doctor|\b[BM]\.?(?:S|A|Sc)\b|graduate/i.test(
          quote,
        );
      if (t.test === 'credential')
        return names(quote, t.name) || (t.type === 'clearance' && /clearance/i.test(quote));
      if (t.test === 'authorization') return /authori[sz]|sponsor|visa|citizen|eligib/i.test(quote);
      if (t.test === 'status') return /clearance|veteran|military/i.test(quote);
      if (t.test === 'cohort')
        return /graduat|class of|student/i.test(quote) && /\d{4}/.test(quote);
      return true;
    }
    case 'technology':
      return names(quote, a.name);
    case 'workflow':
      if (a.fact !== 'independent_repair' && !TEAM_AI.test(quote)) return false;
      return a.fact !== 'ai_forbidden' ||
        a.value !== 'yes' ||
        /\b(?:prohibit|forbid|ban)/i.test(quote)
        ? true
        : NOT.test(quote);
    case 'pay':
      return [a.min, a.max].every((v) => v === null || amount(quote, v));
    case 'party':
      return names(quote, a.name);
    case 'deadline':
      return has(quote, Number(a.on.slice(8)));
    // The address of a page, and terms of work for sale, are not a model's to give.
    case 'original_link':
    case 'term':
      return false;
    default:
      return true;
  }
}

/**
 * Words that often carry a condition. A passage that has one is never set aside on the first look:
 * it is asked about again. This only ever adds a question. Their absence proves nothing.
 */
const WEIGHTY =
  /on[\s-]?call|pager|rotation|after[\s-]hours|weekend|overtime|\bhours?\b|night|shift|travel|relocat|remote|hybrid|on[\s-]?site|office|in[\s-]person|\bdays?\b|resid|located|based (?:in|at|out)|time ?zone|visa|sponsor|authori[sz]|citizen|clearance|degree|bachelor|master|ph\.?d|\byears?\b|\bmust\b|requir|need to|minimum|at least|certif|licen[sc]e|by hand|hand[\s-](?:writ|cod)|\bA\.?I\b|agent|contract|client|staffing|agency|experience|proficien|fluen|\bUSD\b|[$€£]/i;

export interface SemanticClaim {
  /** Position in `annotations`, `groups` or `asides`. Facts of a group are asked about as one. */
  of: 'fact' | 'group' | 'aside';
  i: number;
  /** The heading above it, since "Nice to have" often stands there and nowhere else. */
  under: string | null;
  words: string;
  /** The passage around it, so that a condition beside the quote can be seen. */
  passage: string;
  says: string;
}
export interface SemanticReading {
  annotations: Annotation[];
  groups: Extraction['groups'];
  /** Passages it set aside, and whether each has to be asked about again. */
  asides: { at: Range; kind: string; ask: boolean }[];
  /** Passages of which something was lost. */
  unread: Range[];
  /** What did not pass, by reason. */
  refused: Record<string, number>;
  /** The same for the operator, with the field and the limit. */
  issues: ReplyIssue[];
}

/** Turns a reply into facts with their places. Null when it is no reply of the agreed shape. */
export function readReply(text: string, reply: unknown): SemanticReading | null {
  const parts = PostingParts.safeParse(reply).data ?? postingParts(reply);
  if (!parts) return null;
  const passages = passagesOf(text);
  const out: SemanticReading = {
    annotations: [],
    groups: [],
    asides: [],
    unread: [],
    refused: {},
    issues: [],
  };
  const issues: ReplyIssue[] = [];
  const refuse = (why: string, stage: ReplyIssue['stage'], path: string) => {
    out.refused[why] = (out.refused[why] ?? 0) + 1;
    issues.push({ stage, code: why, path, constraint: null, count: 1 });
  };
  const ids = new Map<string, string>();
  const said = new Set<number>();
  const QUOTE = 'passages[].facts[].from';
  const JSON_AT = 'passages[].facts[].fact';
  const FACT = ['passages', 0, 'facts', 0, 'fact'];
  for (const p of parts.passages) {
    const passage = passages[p.n - 1];
    if (!passage) {
      refuse('no_such_passage', 'evidence', 'passages[].n');
      continue;
    }
    said.add(p.n);
    const cited: Range[] = [];
    const list = wordsOf(passage.words);
    let sound = p.whole;
    if (!sound) refuse('passage_malformed', 'shape', 'passages[]');
    p.facts.forEach((f, i) => {
      if (!f) return;
      const no = (why: string, path = QUOTE) => {
        sound = false;
        refuse(why, path === QUOTE ? 'evidence' : 'fact', path);
      };
      const at = spanOf(passage.words, list, f.from, f.to);
      if (!at) return no('no_such_words');
      let value: unknown;
      try {
        value = JSON.parse(f.fact);
      } catch {
        return no('fact_not_json', JSON_AT);
      }
      const whole = named(passage.words, list, value);
      if (!whole) return no('name_not_in_text', JSON_AT);
      const fact = FactPayload.safeParse(whole.fact);
      if (!fact.success || repeatedKey(f.fact)) {
        if (fact.error) issues.push(...issuesOf('fact', fact.error, FACT));
        return no('invalid_fact', JSON_AT);
      }
      // The words it names belong to what it cites, wherever they stand in the passage.
      const cite = [at, ...whole.at];
      let start = Math.min(...cite.map((r) => r.start));
      let end = Math.max(...cite.map((r) => r.end));
      const outside = passage.words.slice(0, start) + passage.words.slice(end);
      // All the words of a passage are the passage, with its bullet and its full stop.
      if (!/[\p{L}\p{N}]/u.test(outside)) [start, end] = [0, passage.words.length];
      const range = { start: passage.at.start + start, end: passage.at.start + end };
      const id = `m${out.annotations.length}`;
      const a = { ...fact.data, id, evidence: [range] } as unknown as Annotation;
      if (!bears(passage.words.slice(start, end), a)) return no('words_do_not_say_it');
      if (takenBack(passage.words, { start, end }, a)) return no('words_take_it_back');
      if (out.annotations.length >= TOO_MANY) return no('too_many');
      ids.set(`${p.n}.${i + 1}`, id);
      out.annotations.push(a);
      cited.push(range);
    });
    // One bad claim about a passage, and the rest of it is not taken as understood either. Nor may
    // a good claim that cites the same words make it look read.
    if (!sound) out.unread.push(passage.at);
    if (!sound || p.rest === 'unclear' || p.rest === 'all_cited') continue;
    for (const at of uncoveredPassages(passage.words, {
      annotations: cited.map((r) => ({
        evidence: [{ start: r.start - passage.at.start, end: r.end - passage.at.start }],
      })) as Annotation[],
      ignored: [],
    })) {
      const range = { start: passage.at.start + at.start, end: passage.at.start + at.end };
      const ask = WEIGHTY.test(text.slice(range.start, range.end));
      out.asides.push({ at: range, kind: p.rest, ask });
    }
  }
  const silent = passages.length - said.size;
  if (silent > 0) {
    issues.push({
      stage: 'evidence',
      code: 'passage_omitted',
      path: 'passages',
      constraint: null,
      count: silent,
    });
  }

  // A fact in two groups, or in one that names something else as well, joins what nobody can tell.
  // Read one by one its members would each be demanded, which the text does not say. So a group
  // goes with all of its members, and with every group that shares one of them.
  const requirement = new Set(
    out.annotations.flatMap((a) => (a.kind === 'requirement' ? [a.id] : [])),
  );
  const groups = parts.alternatives.map((g) => ({
    strength: g.strength,
    places: g.members,
    members: g.members.map((m) => ids.get(`${m.n}.${m.fact}`)),
  }));
  const lost = new Set<string>();
  const places = new Map(parts.passages.map((p) => [p.n, p.facts.length]));
  let anywhere = parts.any_apart;
  const lose = (n: number, fact: number | null) => {
    const size = passages[n - 1] && places.get(n);
    // It names a passage or a place that is not there, so what it meant can be any near it.
    if (!size) anywhere = true;
    const one = fact !== null && fact >= 1 && fact <= (size ?? 0);
    for (const [at, id] of ids)
      // Of any kind: a place to work that was half of an "or" is no demand of its own either.
      if (one ? at === `${n}.${fact}` : at.startsWith(`${n}.`)) lost.add(id);
  };
  parts.apart.forEach((x) => lose(x.n, x.fact));
  // One of several ways to work, and no other way anywhere: it says both that there is a choice and
  // that there is none. Taken as a choice it would hide that the job is tied to an office.
  const choices = out.annotations.filter((a) => a.kind === 'location' && a.option);
  if (choices.length === 1) {
    lost.add(choices[0]!.id);
    refuse('option_alone', 'fact', JSON_AT);
  }
  const fell = new Set<number>();
  const uses = (id: string) => groups.filter((g) => g.members.includes(id)).length;
  for (let before = -1; before !== fell.size;) {
    before = fell.size;
    groups.forEach((g, i) => {
      if (fell.has(i)) return;
      const ok =
        new Set(g.members).size === g.members.length &&
        g.members.every((id) => id && requirement.has(id) && !lost.has(id) && uses(id) === 1);
      if (ok) return;
      fell.add(i);
      g.places.forEach((m) => lose(m.n, m.fact));
    });
  }
  groups.forEach((g, i) => {
    if (fell.has(i)) return refuse('alternatives_unclear', 'group', 'alternatives[]');
    out.groups.push({
      id: `mg${out.groups.length}`,
      op: 'any',
      strength: g.strength,
      members: g.members as string[],
    });
  });
  if (anywhere) {
    const joined = new Set(out.groups.flatMap((g) => g.members));
    requirement.forEach((id) => !joined.has(id) && lost.add(id));
  }
  if (parts.apart.length || parts.any_apart)
    refuse('alternatives_malformed', 'group', 'alternatives[]');
  out.annotations = out.annotations.filter((a) => {
    if (!lost.has(a.id)) return true;
    out.unread.push(...a.evidence);
    return false;
  });
  out.issues = tidyIssues(issues);
  return out;
}

/** What to ask again: every fact, every "A or B" as a whole, and every passage set aside that has a weighty word. */
export function claimsOf(text: string, r: SemanticReading): SemanticClaim[] {
  const passages = passagesOf(text);
  const around = (at: Range) =>
    passages.find((p) => p.at.start <= at.start && at.end <= p.at.end)?.words ??
    text.slice(at.start, at.end);
  // A line that ends in a colon speaks of what follows it, whatever it was taken for.
  const headings = passages
    .map((p) => p.at)
    .filter(
      (at) =>
        /:\s*$/.test(text.slice(at.start, at.end)) ||
        r.asides.some((h) => h.kind === 'heading' && at.start <= h.at.start && h.at.end <= at.end),
    );
  const under = (at: Range) => {
    const above = headings.filter((h) => h.end <= at.start).at(-1);
    return above ? text.slice(above.start, above.end) : null;
  };
  const fact = ({ id, evidence, ...rest }: Annotation) => {
    void id;
    void evidence;
    return compactKey(rest);
  };
  const joined = new Set(r.groups.flatMap((g) => g.members));
  const words = (at: Range) => text.slice(at.start, at.end);
  return [
    ...r.annotations.flatMap((a, i): SemanticClaim[] => {
      const at = a.evidence[0]!;
      return joined.has(a.id)
        ? []
        : [
            {
              of: 'fact',
              i,
              words: words(at),
              passage: around(at),
              under: under(at),
              says: fact(a),
            },
          ];
    }),
    // Each alone would be a demand that the text does not make, and would rightly be denied.
    ...r.groups.map((g, i): SemanticClaim => {
      const members = r.annotations.filter((a) => g.members.includes(a.id));
      const at = members.map((a) => a.evidence[0]!);
      return {
        of: 'group',
        i,
        words: at.map(words).join(' \u2026 '),
        passage: [...new Set(at.map(around))].join('\n'),
        under: under(at[0]!),
        says: `any one of these is enough (${g.strength}): ${members.map(fact).join(' | ')}`,
      };
    }),
    ...r.asides.flatMap((s, i): SemanticClaim[] =>
      s.ask
        ? [
            {
              of: 'aside',
              i,
              words: words(s.at),
              passage: around(s.at),
              under: under(s.at),
              says: 'background only',
            },
          ]
        : [],
    ),
  ];
}

/** Keeps what was confirmed. `held` has one answer for each claim, in order. */
export function confirmed(
  r: SemanticReading,
  claims: readonly SemanticClaim[],
  held: readonly boolean[],
): Extraction {
  const lost = { fact: new Set<number>(), group: new Set<number>(), aside: new Set<number>() };
  claims.forEach((c, n) => held[n] !== true && lost[c.of].add(c.i));
  const gone = new Set(r.annotations.filter((_, i) => lost.fact.has(i)).map((a) => a.id));
  // Of "A or B", B alone would be a demand that nobody made.
  const broken = r.groups.filter((g, i) => lost.group.has(i) || g.members.some((m) => gone.has(m)));
  broken.forEach((g) => g.members.forEach((m) => gone.add(m)));
  // Somebody read a condition here and nobody confirmed it. Another fact from the same words does
  // not settle that.
  const open = [
    ...r.unread,
    ...r.annotations.filter((a) => gone.has(a.id)).flatMap((a) => a.evidence),
    ...r.asides.filter((_, i) => lost.aside.has(i)).map((s) => s.at),
  ].sort((a, b) => a.start - b.start);
  const unread = open.slice(0, TOO_MANY - 1);
  // No room for the rest one by one, so all from there on is unread.
  const more = open.slice(TOO_MANY - 1);
  if (more.length) unread.push({ start: more[0]!.start, end: Math.max(...more.map((q) => q.end)) });
  return Extraction.parse({
    schema: EXTRACTION_SCHEMA,
    method: 'model',
    producer: SEMANTIC_READER,
    reviewed: false,
    form: 'listing',
    completeness: 'partial',
    annotations: r.annotations.filter((a) => !gone.has(a.id)),
    groups: r.groups.filter((g) => !broken.includes(g)),
    ignored: r.asides
      .filter((_, i) => !lost.aside.has(i))
      .map((s) => s.at)
      .slice(0, TOO_MANY),
    ...(unread.length ? { unread } : {}),
  });
}

/** Whether a saved reading still passes every check that can be made without the model. */
export function semanticHolds(text: string, x: Extraction): boolean {
  const passages = passagesOf(text);
  const denied = (a: Annotation, { start, end }: Range) => {
    const p = passages.find((q) => q.at.start <= start && end <= q.at.end);
    if (!p) return true;
    return takenBack(p.words, { start: start - p.at.start, end: end - p.at.start }, a);
  };
  return (
    x.method === 'model' &&
    readByModel(x.producer) &&
    !x.reviewed &&
    x.form === 'listing' &&
    x.completeness === 'partial' &&
    checkExtraction(text, x).length === 0 &&
    x.annotations.every(
      (a) =>
        a.evidence.length === 1 &&
        bears(text.slice(a.evidence[0]!.start, a.evidence[0]!.end), a) &&
        !denied(a, a.evidence[0]!),
    )
  );
}

/**
 * What the rules read and what the model read, as one reading. Neither replaces the other: where
 * they disagree both stand, and the evaluation finds the contradiction. A fact that both found in
 * the same words counts once.
 *
 * One guess of the rules gives way: that a job may be done remotely, where the model read in the
 * same words that it is done in an office. The other way round it stays, since that could clear one.
 */
export function together(text: string, rules: Extraction, model: Extraction): Extraction {
  const say = (a: Annotation) => {
    const { id, evidence, ...fact } = a;
    void id;
    void evidence;
    return compactKey(fact);
  };
  const joined = new Set(model.groups.flatMap((g) => g.members));
  const overlap = (a: Range, b: Range) => a.start < b.end && b.start < a.end;
  const twice = (a: Annotation) =>
    !joined.has(a.id) &&
    rules.annotations.some(
      (r) =>
        (say(r) === say(a) || (a.kind === 'title' && r.kind === 'title')) &&
        r.evidence.some((p) => a.evidence.some((q) => overlap(p, q))),
    );
  const words = (p: Range) => text.slice(p.start, p.end);
  const settled = (r: Annotation) =>
    r.kind === 'location' &&
    r.mode === 'remote' &&
    r.option === true &&
    r.board === true &&
    // What a field of the board says is no guess.
    !r.evidence.some((p) => /^(?:[a-z]+ )?(?:locations?|workplace type)\s*:/i.test(words(p))) &&
    !model.annotations.some((a) => a.kind === 'location' && a.mode === 'remote') &&
    model.annotations.some(
      (a) =>
        a.kind === 'location' &&
        (a.mode === 'onsite' || a.mode === 'hybrid') &&
        !a.option &&
        r.evidence.every((p) =>
          a.evidence.some((q) => overlap(p, q) && MODES.remote!.test(words(q))),
        ),
    );
  const read = {
    annotations: [
      ...rules.annotations.filter((r) => !settled(r)),
      ...model.annotations.filter((a) => !twice(a)),
    ].slice(0, TOO_MANY),
    ignored: [...rules.ignored, ...model.ignored].slice(0, TOO_MANY),
    ...(model.unread ? { unread: model.unread } : {}),
  };
  const ids = new Set(read.annotations.map((a) => a.id));
  const whole = uncoveredPassages(text, read).length === 0 && !looksCut(text);
  return {
    ...rules,
    ...read,
    method: 'model',
    producer: SEMANTIC_READER,
    completeness: whole ? 'complete' : 'partial',
    groups: [...rules.groups, ...model.groups.filter((g) => g.members.every((m) => ids.has(m)))],
  };
}
