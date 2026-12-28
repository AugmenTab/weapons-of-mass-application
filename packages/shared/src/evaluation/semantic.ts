import { z } from 'zod';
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
 * state which fact, and which passages state none. Everything here is checked against the stored
 * text: a claim counts only while it stands in the words it cites. What does not pass is left
 * unread, and an unread passage keeps a lead from being cleared.
 *
 * Saved readings count only while these checks pass them again, so a change needs a new version.
 */
export const SEMANTIC_READER = 'posting-model/1';
const TOO_MANY = 400;

/** The passages of a text, numbered from one. One sentence or one line each. */
export function passagesOf(text: string): { words: string; at: Range }[] {
  const out: { words: string; at: Range }[] = [];
  for (const m of text.matchAll(/[^\r\n]+/g)) {
    for (const s of sentences(m[0], m.index)) if (/[\p{L}\p{N}]/u.test(s.words)) out.push(s);
  }
  return out;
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
export const PostingReply = z.strictObject({
  passages: z
    .array(
      z.strictObject({
        n: z.number().int().min(1).max(5000),
        /** `fact` holds one JSON object as text: the strict output format has no open objects. */
        facts: z
          .array(z.strictObject({ quote: z.string().max(2000), fact: z.string().max(4000) }))
          .max(20),
        rest: RestKind,
      }),
    )
    .max(1000),
  /** Requirements joined by "or": passage and position in its facts, both from one. */
  alternatives: z
    .array(
      z.strictObject({
        strength: Strength,
        members: z
          .array(z.strictObject({ n: z.number().int(), fact: z.number().int() }))
          .min(2)
          .max(20),
      }),
    )
    .max(50),
});
export type PostingReply = z.infer<typeof PostingReply>;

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
  /** Position in `annotations`, or in `asides`. */
  of: 'fact' | 'aside';
  i: number;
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
  /** What did not pass, by reason. */
  refused: Record<string, number>;
}

/** Turns a reply into facts with their places. Null when it is no reply of the agreed shape. */
export function readReply(text: string, reply: unknown): SemanticReading | null {
  const parsed = PostingReply.safeParse(reply);
  if (!parsed.success) return null;
  const passages = passagesOf(text);
  const out: SemanticReading = { annotations: [], groups: [], asides: [], refused: {} };
  const refuse = (why: string) => (out.refused[why] = (out.refused[why] ?? 0) + 1);
  const ids = new Map<string, string>();
  const seen = new Set<number>();
  for (const p of parsed.data.passages) {
    const passage = passages[p.n - 1];
    if (!passage || seen.has(p.n)) {
      refuse(passage ? 'passage_repeated' : 'no_such_passage');
      continue;
    }
    seen.add(p.n);
    const cited: Range[] = [];
    let sound = true;
    p.facts.forEach((f, i) => {
      const no = (why: string) => {
        sound = false;
        refuse(why);
      };
      const at = passage.words.indexOf(f.quote);
      if (!f.quote.trim() || at < 0) return no('unsupported_claim');
      // Twice in one sentence: which one is meant cannot be told.
      if (passage.words.indexOf(f.quote, at + 1) >= 0) return no('quote_repeated');
      let value: unknown;
      try {
        value = JSON.parse(f.fact);
      } catch {
        return no('invalid_fact');
      }
      const fact = FactPayload.safeParse(value);
      if (!fact.success || repeatedKey(f.fact)) return no('invalid_fact');
      const start = passage.at.start + at;
      const range = { start, end: start + f.quote.length };
      const id = `m${out.annotations.length}`;
      const a = { ...fact.data, id, evidence: [range] } as unknown as Annotation;
      if (!bears(f.quote, a)) return no('words_do_not_say_it');
      if (out.annotations.length >= TOO_MANY) return no('too_many');
      ids.set(`${p.n}.${i + 1}`, id);
      out.annotations.push(a);
      cited.push(range);
    });
    // One bad claim about a passage, and the rest of it is not taken as understood either.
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
  const grouped = new Set<string>();
  for (const g of parsed.data.alternatives) {
    const members = g.members.map((m) => ids.get(`${m.n}.${m.fact}`));
    const ok = members.every((id): id is string => {
      const a = out.annotations.find((q) => q.id === id);
      return a?.kind === 'requirement' && !grouped.has(a.id);
    });
    if (!ok || new Set(members).size !== members.length) {
      // Read one by one these would each be demanded, which the text does not say.
      const lost = new Set(members);
      out.annotations = out.annotations.filter((a) => !lost.has(a.id));
      refuse('alternatives_unclear');
      continue;
    }
    members.forEach((id) => grouped.add(id!));
    out.groups.push({
      id: `mg${out.groups.length}`,
      op: 'any',
      strength: g.strength,
      members: members as string[],
    });
  }
  return out;
}

/** What to ask again: every fact, and every passage set aside that has a weighty word. */
export function claimsOf(text: string, r: SemanticReading): SemanticClaim[] {
  const passages = passagesOf(text);
  const around = (at: Range) =>
    passages.find((p) => p.at.start <= at.start && at.end <= p.at.end)?.words ??
    text.slice(at.start, at.end);
  return [
    ...r.annotations.map((a, i): SemanticClaim => {
      const { id, evidence, ...fact } = a;
      void id;
      const at = evidence[0]!;
      return {
        of: 'fact',
        i,
        words: text.slice(at.start, at.end),
        passage: around(at),
        says: compactKey(fact),
      };
    }),
    ...r.asides.flatMap((s, i): SemanticClaim[] =>
      s.ask
        ? [
            {
              of: 'aside',
              i,
              words: text.slice(s.at.start, s.at.end),
              passage: around(s.at),
              says: 'states no condition',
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
  const lost = { fact: new Set<number>(), aside: new Set<number>() };
  claims.forEach((c, n) => held[n] !== true && lost[c.of].add(c.i));
  const gone = new Set(r.annotations.filter((_, i) => lost.fact.has(i)).map((a) => a.id));
  // Of "A or B", B alone would be a demand that nobody made.
  const broken = r.groups.filter((g) => g.members.some((m) => gone.has(m)));
  broken.forEach((g) => g.members.forEach((m) => gone.add(m)));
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
  });
}

/** Whether a saved reading still passes every check that can be made without the model. */
export function semanticHolds(text: string, x: Extraction): boolean {
  return (
    x.method === 'model' &&
    x.producer === SEMANTIC_READER &&
    !x.reviewed &&
    x.form === 'listing' &&
    x.completeness === 'partial' &&
    checkExtraction(text, x).length === 0 &&
    x.annotations.every(
      (a) =>
        a.evidence.length === 1 && bears(text.slice(a.evidence[0]!.start, a.evidence[0]!.end), a),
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
