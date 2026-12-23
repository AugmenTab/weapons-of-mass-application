import type { FactItem } from './contract';
import { dayAfter, PartialDate, type Period } from './dates';
import { nameKey } from './rules';

/**
 * Reads pasted résumé text into suggested facts. Plain rules, no model, and the text is only ever
 * data. Everything it suggests is unverified and private until the owner says otherwise, and every
 * line it could not place is returned so nothing disappears silently.
 */

export interface ImportSuggestion {
  item: FactItem;
  /** 1-based line the suggestion was read from. */
  line: number;
}
export interface ImportPreview {
  suggestions: ImportSuggestion[];
  unmapped: { line: number; text: string }[];
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DATE = String.raw`(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? \d{4}|\d{4}-\d{2}(?:-\d{2})?|\d{1,2}/\d{4}|\d{4})`;
const RANGE = new RegExp(
  String.raw`\(?\b(${DATE})\s*(?:-|–|—|to)\s*(${DATE}|present|current|now)\b\)?`,
  'i',
);

function readDate(text: string): string | null {
  const t = text.toLowerCase().replace('.', '');
  const named = /^([a-z]{3})[a-z]* (\d{4})$/.exec(t);
  const slash = /^(\d{1,2})\/(\d{4})$/.exec(t);
  const iso = named
    ? `${named[2]}-${String(MONTHS.indexOf(named[1]!) + 1).padStart(2, '0')}`
    : slash
      ? `${slash[2]}-${slash[1]!.padStart(2, '0')}`
      : t;
  return PartialDate.safeParse(iso).success ? iso : null;
}

/**
 * The end as written is the last day, month or year worked. A stored period ends on the first day
 * after it, so an exact last day moves on by one. A month or year stays as written: it already
 * says only that the end fell somewhere inside it.
 */
function readRange(line: string): { period: Period; rest: string } | null {
  const m = RANGE.exec(line);
  if (!m) return null;
  const start = readDate(m[1]!);
  const open = /^(present|current|now)$/i.test(m[2]!);
  const last = open ? null : readDate(m[2]!);
  if (!start || (!open && !last) || (last && last < start.slice(0, last.length))) return null;
  const end = last?.length === 10 ? dayAfter(last) : last;
  if (!open && !end) return null;
  return {
    period: { start, end },
    rest: line
      .replace(m[0], ' ')
      .replace(/\s+/g, ' ')
      .replace(/[\s,|·•–—-]+$/, '')
      .trim(),
  };
}

type Heading = 'work' | 'education' | 'skills' | 'projects' | 'training' | 'other';
const HEADINGS: [RegExp, Heading][] = [
  [/^(work |professional |relevant )?(experience|employment|work history)( history)?$/, 'work'],
  [/^education$/, 'education'],
  [/^(technical |core )?(skills|technologies)$/, 'skills'],
  [/^(personal |side |selected )?projects$/, 'projects'],
  [/^(training|courses|fellowships?)$/, 'training'],
  [
    /^(summary|profile|objective|certifications?|licenses?|publications|interests|references)$/,
    'other',
  ],
];
const clean = (s: string) => s.replace(/^[#*•·\-\s]+/, '').trim();
const headingOf = (line: string): Heading | null => {
  const t = clean(line).replace(/:$/, '').toLowerCase();
  return HEADINGS.find(([re]) => re.test(t))?.[1] ?? null;
};

const short = (s: string) => s.slice(0, 200).trim();

export function previewImport(text: string, sourceId: string): ImportPreview {
  const suggestions: ImportSuggestion[] = [];
  const unmapped: ImportPreview['unmapped'] = [];
  let section: Heading = 'other';
  let offset = 0;
  const lines = text.split('\n');
  const push = (line: number, start: number, raw: string, body: Record<string, unknown>) =>
    suggestions.push({
      line,
      item: {
        id: `import-${line}-${suggestions.filter((s) => s.line === line).length + 1}`,
        state: 'stated',
        confidence: 'unverified',
        sources: [{ source_id: sourceId, start, end: start + raw.length }],
        last_reviewed: null,
        private_note: null,
        approved_wording: null,
        disclosure: 'private',
        ...body,
      } as FactItem,
    });

  lines.forEach((raw, i) => {
    const line = i + 1;
    const start = offset;
    offset += raw.length + 1;
    const body = clean(raw);
    if (!body) return;
    const heading = headingOf(raw);
    if (heading) {
      section = heading;
      return;
    }
    const at = (b: Record<string, unknown>) => push(line, start, raw, b);
    const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.exec(body);
    if (email) return at({ kind: 'identity', field: 'email', value: short(body) });
    if (section === 'skills') {
      // A list of words says nothing about where, how long, or who did the work.
      const names = body
        .replace(/^[^:]{1,40}:\s*/, '')
        .split(/[,;|•]/)
        .map((s) => s.trim());
      for (const n of names.filter((s) => s && s.length <= 60)) {
        at({
          kind: 'experience',
          competency: n,
          basis: 'unknown',
          authorship: 'unknown',
          periods: [],
        });
      }
      return;
    }
    const range = readRange(body);
    if (section === 'work' && range) {
      const [title, organization] = range.rest.split(/\s*(?:,| at | \| | - | – | — )\s*/, 2);
      if (title && organization) {
        return at({
          kind: 'employment',
          title: short(title),
          organization: short(organization),
          arrangement: 'unknown',
          engineering: false,
          employed: range.period,
          active: null,
          away: [],
        });
      }
    }
    if ((section === 'projects' || section === 'training') && range?.rest) {
      return at({
        kind: 'project',
        name: short(range.rest),
        description: null,
        technologies: [],
        basis: section === 'training' ? 'training' : 'personal_project',
        authorship: 'unknown',
        period: range.period,
      });
    }
    // Education and credentials are never guessed at: the owner enters those.
    unmapped.push({ line, text: raw.trim() });
  });
  return { suggestions, unmapped };
}

/** What makes two facts the same fact, whatever their details. Null: never matched. */
export function factKey(f: FactItem): string | null {
  switch (f.kind) {
    case 'identity':
      return `identity:${f.field}${f.field === 'link' ? `:${f.value}` : ''}`;
    case 'employment':
      return `employment:${nameKey(f.organization)}:${nameKey(f.title)}`;
    case 'experience':
      return `experience:${nameKey(f.competency)}:${f.basis}`;
    case 'project':
      return `project:${nameKey(f.name)}`;
    default:
      return null;
  }
}

export interface ImportComparison {
  status: 'new' | 'duplicate' | 'conflict';
  existing_id: string | null;
  /** Fields that differ, for a conflict. */
  fields: string[];
}

const COMPARED: Partial<Record<FactItem['kind'], readonly string[]>> = {
  identity: ['value'],
  employment: ['employed'],
  project: ['period'],
};

/** Stored items come back with their keys in another order, so order must not matter. */
const byValue = (v: unknown): string =>
  v !== null && typeof v === 'object'
    ? JSON.stringify(Object.entries(v).sort())
    : JSON.stringify(v);

/** Compares a suggestion with what is already in the draft. Conflicts are for the owner to settle. */
export function compareImport(item: FactItem, draft: readonly FactItem[]): ImportComparison {
  const key = factKey(item);
  const same = key === null ? [] : draft.filter((d) => factKey(d) === key);
  if (!same.length) return { status: 'new', existing_id: null, fields: [] };
  const differs = (d: FactItem) =>
    (COMPARED[item.kind] ?? []).filter(
      (f) =>
        byValue((item as Record<string, unknown>)[f]) !==
        byValue((d as Record<string, unknown>)[f]),
    );
  const exact = same.find((d) => !differs(d).length);
  return exact
    ? { status: 'duplicate', existing_id: exact.id, fields: [] }
    : { status: 'conflict', existing_id: same[0]!.id, fields: differs(same[0]!) };
}
