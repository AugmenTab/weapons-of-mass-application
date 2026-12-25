import { z } from 'zod';
import { compactKey, repeatedKey } from './json';
import {
  Annotation,
  checkExtraction,
  EXTRACTION_SCHEMA,
  Extraction,
  Strength,
  type Range,
  type RequirementGroup,
} from './extraction';

/**
 * A draft: claims about a posting, each with the exact words it rests on. The owner can paste one,
 * or a model can return one. Both go through here. A draft that passes is well formed and quotes
 * the text; whether the claims are true is for the owner to check, so nothing here marks a fact as
 * checked, a text as complete or a passage as irrelevant.
 */
export const LeadDraft = z.strictObject({
  facts: z
    .array(
      z.strictObject({
        quote: z.string().min(1).max(2000),
        fact: z.record(z.string(), z.unknown()),
      }),
    )
    .max(400),
  /** Requirements joined by "or", as positions in `facts`. */
  alternatives: z
    .array(
      z.strictObject({
        strength: Strength,
        facts: z.array(z.number().int().min(0)).min(2).max(20),
      }),
    )
    .max(50),
});
export type LeadDraft = z.infer<typeof LeadDraft>;

/** What a pasted draft may say about where it belongs. Checked against the server's own values. */
export const DraftEnvelope = LeadDraft.extend({
  observation_id: z.string().max(100).optional(),
  sha256: z.string().max(100).optional(),
  revision: z.number().int().min(0).optional(),
});

/** Facts recorded from a pasted draft. Never the name of a model. */
export const OWNER_DRAFT = 'owner-draft/1';
export const MAX_DRAFT = 500_000;

/** A fact as a draft states it: the shared shapes without what only the server may set. */
const SHAPES = Annotation.options.map((o) =>
  (o as z.ZodObject).omit({ id: true, evidence: true }).strict(),
);
export const FactPayload = z.discriminatedUnion(
  'kind',
  SHAPES as unknown as [z.ZodObject<{ kind: z.ZodLiteral<string> }>],
);

export interface DraftIssue {
  /** Where in the draft, such as `facts.3.fact.needs.months`. */
  path: string;
  code: string;
  message: string;
}
export type DraftReading =
  { ok: true; extraction: Extraction } | { ok: false; issues: DraftIssue[] };

const nth = (path: string) => {
  const m = /^(facts|alternatives)\.(\d+)/.exec(path);
  return m ? `${m[1] === 'facts' ? 'Fact' : 'Alternative'} ${Number(m[2]) + 1}` : 'The draft';
};
const issue = (path: string, code: string, what: string): DraftIssue => ({
  path,
  code,
  message: `${nth(path)}: ${what}`,
});
const shapeIssues = (e: z.ZodError, at: string): DraftIssue[] =>
  e.issues.slice(0, 20).map((i) => {
    const path = [at, ...i.path.map(String)].filter(Boolean).join('.');
    const field = i.path.length ? `"${i.path.join('.')}" ` : '';
    // Names of unknown fields come from the draft, so they are counted and not repeated.
    return i.code === 'unrecognized_keys'
      ? issue(path, 'unknown_field', `has ${i.keys.length} field(s) that are not allowed here.`)
      : issue(path, 'invalid_field', `${field}does not have an allowed value.`);
  });

/** Where the quote stands, if it appears exactly once. */
function locate(text: string, quote: string): Range | 'absent' | 'repeated' {
  const start = text.indexOf(quote);
  if (start < 0) return 'absent';
  return text.indexOf(quote, start + 1) >= 0 ? 'repeated' : { start, end: start + quote.length };
}

const MISFIT: Record<string, string> = {
  no_amount: 'gives no amount.',
  reversed_range: 'has a lower figure above its upper one.',
  two_places: 'gives a place in "location" and in "scope". Keep "scope".',
  invalid_span: 'quotes half of a character.',
  blank_span: 'quotes only spaces.',
  member_of_two_groups: 'is listed twice.',
  unknown_member: 'may only join requirements.',
};

/** All of a draft or none of it: one invented quotation puts the whole reading in doubt. */
export function resolveDraft(
  text: string,
  draft: unknown,
  by: Pick<Extraction, 'method' | 'producer'> & { prefix: string },
): DraftReading {
  const parsed = LeadDraft.safeParse(draft);
  if (!parsed.success) return { ok: false, issues: shapeIssues(parsed.error, '') };
  const { facts, alternatives } = parsed.data;
  const issues: DraftIssue[] = [];
  const annotations: Annotation[] = [];
  const seen = new Map<string, number>();
  for (const [i, f] of facts.entries()) {
    const payload = FactPayload.safeParse(f.fact);
    if (!payload.success) {
      issues.push(...shapeIssues(payload.error, `facts.${i}.fact`));
      continue;
    }
    const at = locate(text, f.quote);
    if (at === 'absent') {
      issues.push(
        issue(`facts.${i}.quote`, 'quote_absent', 'the quoted words are not in this text.'),
      );
      continue;
    }
    if (at === 'repeated') {
      issues.push(
        issue(
          `facts.${i}.quote`,
          'quote_repeated',
          'the quoted words appear more than once. Quote more of the sentence, or record it by selecting the words.',
        ),
      );
      continue;
    }
    const key = `${at.start}-${at.end} ${compactKey(payload.data)}`;
    if (seen.has(key)) {
      issues.push(issue(`facts.${i}`, 'repeated_fact', `repeats fact ${seen.get(key)! + 1}.`));
    }
    seen.set(key, i);
    annotations.push({ ...payload.data, id: `${by.prefix}${i}`, evidence: [at] } as Annotation);
  }
  alternatives.forEach((g, i) =>
    g.facts.forEach((n, j) => {
      if (n >= facts.length) {
        const path = `alternatives.${i}.facts.${j}`;
        issues.push(issue(path, 'unknown_member', `there is no fact at position ${n}.`));
      }
    }),
  );
  if (issues.length) return { ok: false, issues: issues.slice(0, 50) };

  const extraction = Extraction.safeParse({
    ...{ schema: EXTRACTION_SCHEMA, method: by.method, producer: by.producer },
    reviewed: false,
    form: 'listing',
    completeness: 'partial',
    annotations,
    groups: alternatives.map((g, i) => ({
      id: `${by.prefix}g${i}`,
      op: 'any',
      strength: g.strength,
      members: g.facts.map((n) => `${by.prefix}${n}`),
    })),
    ignored: [],
  });
  if (!extraction.success) return { ok: false, issues: shapeIssues(extraction.error, '') };
  const misfits = checkExtraction(text, extraction.data).map((m) => {
    const path = m.path
      .replace(/^annotations\.(\d+)/, 'facts.$1')
      .replace(/^groups\.(\d+)\.members/, 'alternatives.$1.facts');
    return issue(path, m.code, MISFIT[m.code] ?? 'does not fit the text.');
  });
  return misfits.length
    ? { ok: false, issues: misfits.slice(0, 50) }
    : { ok: true, extraction: extraction.data };
}

/** Reads a pasted draft. A key given twice is refused, since readers disagree on which one counts. */
export function parseDraft(
  raw: string,
):
  | { ok: true; draft: LeadDraft; claims: Omit<z.infer<typeof DraftEnvelope>, keyof LeadDraft> }
  | { ok: false; issues: DraftIssue[] } {
  const no = (code: string, what: string) => ({
    ok: false as const,
    issues: [issue('', code, what)],
  });
  if (raw.length > MAX_DRAFT) return no('too_large', 'is too long.');
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return no(
      'not_json',
      'is not valid JSON. Paste the whole draft, from the first { to the last }.',
    );
  }
  if (repeatedKey(raw)) return no('repeated_key', 'gives the same field twice in one place.');
  const parsed = DraftEnvelope.safeParse(value);
  if (!parsed.success) return { ok: false, issues: shapeIssues(parsed.error, '') };
  const { facts, alternatives, ...claims } = parsed.data;
  return { ok: true, draft: { facts, alternatives }, claims };
}

export interface MergeRow {
  fact: Annotation;
  /** `differs`: the same kind of fact is already recorded on some of the same words. */
  status: 'new' | 'recorded' | 'differs';
  /** The recorded fact it repeats or differs from. */
  other: Annotation | null;
  /** The unit it belongs to. Units are taken or left whole. */
  unit: string;
}
/** One "or" of a draft with all its requirements, or one fact that stands by itself. */
export interface MergeUnit {
  /** The draft's group, or the fact. */
  id: string;
  group: RequirementGroup | null;
  rows: MergeRow[];
  /**
   * `regroups`: recorded requirements would be joined or separated in another way than now, which
   * changes what the job asks for even though every fact in it is already recorded.
   */
  status: 'new' | 'recorded' | 'differs' | 'regroups';
}

const said = (a: Annotation) => {
  const { id, evidence, ...rest } = a;
  void id;
  void evidence;
  return compactKey(rest);
};
const overlap = (a: Annotation, b: Annotation) =>
  a.evidence.some((r) => b.evidence.some((q) => r.start < q.end && q.start < r.end));
const groupOf = (x: Extraction, id: string) => x.groups.find((g) => g.members.includes(id));

/** Compares a draft with what is recorded, for the owner to choose from. Changes nothing. */
export function compareDraft(current: Extraction, draft: Extraction): MergeUnit[] {
  const used = new Set<string>();
  const rows = draft.annotations.map((fact): MergeRow => {
    const near = current.annotations.filter((a) => a.kind === fact.kind && overlap(a, fact));
    // A recorded fact stands for one fact of the draft at most.
    const same = near.find((a) => !used.has(a.id) && said(a) === said(fact));
    if (same) used.add(same.id);
    return {
      fact,
      status: same ? 'recorded' : near.length ? 'differs' : 'new',
      other: same ?? near[0] ?? null,
      unit: groupOf(draft, fact.id)?.id ?? fact.id,
    };
  });
  return [...new Set(rows.map((r) => r.unit))].map((id): MergeUnit => {
    const mine = rows.filter((r) => r.unit === id);
    const group = draft.groups.find((g) => g.id === id) ?? null;
    const has = (s: MergeRow['status']) => mine.some((r) => r.status === s);
    const status = (): MergeUnit['status'] => {
      const recorded = mine.flatMap((r) => (r.status === 'recorded' ? [r.other!.id] : []));
      const now = recorded.map((m) => groupOf(current, m));
      if (!group) return recorded.length ? (now[0] ? 'regroups' : 'recorded') : mine[0]!.status;
      const as = now[0];
      const same =
        recorded.length === mine.length &&
        as !== undefined &&
        now.every((g) => g === as) &&
        as.members.length === recorded.length &&
        as.op === group.op &&
        as.strength === group.strength &&
        groupOf(current, as.id) === undefined;
      if (same) return 'recorded';
      return recorded.length ? 'regroups' : has('differs') ? 'differs' : 'new';
    };
    return { id, group, rows: mine, status: status() };
  });
}

/** The units chosen before the owner looked: only what adds to the recorded facts. */
export const plainAdditions = (units: readonly MergeUnit[]): Set<string> =>
  new Set(units.flatMap((u) => (u.status === 'new' ? [u.id] : [])));

/** The groups without these members, and without groups that have none left. */
export function detach(
  groups: readonly RequirementGroup[],
  ids: ReadonlySet<string>,
): RequirementGroup[] {
  const left = groups.map((g) => ({ ...g, members: g.members.filter((m) => !ids.has(m)) }));
  const empty = new Set(left.flatMap((g) => (g.members.length ? [] : [g.id])));
  return empty.size
    ? detach(
        left.filter((g) => !empty.has(g.id)),
        empty,
      )
    : left;
}

/**
 * Adds the chosen units to what is recorded. No recorded fact is changed or removed, and the result
 * has to be checked again. Choosing a unit that regroups moves the recorded facts it names out of
 * the group they are in.
 */
export function mergeDraft(
  current: Extraction,
  draft: Extraction,
  chosen: ReadonlySet<string>,
): Extraction {
  const units = compareDraft(current, draft).filter(
    (u) => chosen.has(u.id) && u.status !== 'recorded',
  );
  if (!units.length) return current;
  const taken = new Set([...current.annotations, ...current.groups].map((a) => a.id));
  const free = (id: string) => {
    let out = id;
    for (let n = 2; taken.has(out); n++) out = `${id}-${n}`;
    taken.add(out);
    return out;
  };
  const moved = new Set<string>();
  const added: Annotation[] = [];
  const groups: RequirementGroup[] = [];
  for (const u of units) {
    const members = u.rows.map(({ fact, status, other }) => {
      if (status === 'recorded') {
        moved.add(other!.id);
        return other!.id;
      }
      const id = free(fact.id);
      added.push({ ...fact, id });
      return id;
    });
    if (u.group) groups.push({ ...u.group, id: free(u.group.id), members });
  }
  return {
    ...current,
    method: 'manual',
    producer: draft.producer,
    reviewed: false,
    annotations: [...current.annotations, ...added],
    groups: [...detach(current.groups, moved), ...groups],
    // Words a new fact cites are no longer irrelevant.
    ignored: current.ignored.filter(
      (r) => !added.some((a) => a.evidence.some((e) => e.start < r.end && r.start < e.end)),
    ),
  };
}
