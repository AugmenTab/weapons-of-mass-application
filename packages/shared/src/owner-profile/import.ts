import type { FactItem } from './contract';
import { dayAfter, PartialDate, type Period } from './dates';
import { nameKey } from './rules';

/**
 * Reads pasted résumé text into suggested facts. Plain rules, no model, and the text is only ever
 * data. Everything it suggests is unverified and private until the owner says otherwise, and every
 * line it could not place is returned so nothing disappears silently. Where the text does not show
 * what belongs together, the lines are returned instead of a guess.
 */

export interface ImportSuggestion {
  item: FactItem;
  /** 1-based line the suggestion was read from. */
  line: number;
  /** The fields the text itself gives. Every other field of `item` is only a blank. */
  says: string[];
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
      .replace(/^[\s,|·•–—-]+|[\s,|·•–—-]+$/g, '')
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
const isBullet = (s: string) => /^\s*[*•·▪‣◦-]\s/.test(s);
const indent = (s: string) => s.length - s.trimStart().length;
const headingOf = (line: string): Heading | null => {
  const t = clean(line).replace(/:$/, '').toLowerCase();
  return HEADINGS.find(([re]) => re.test(t))?.[1] ?? null;
};

const short = (s: string) => s.slice(0, 200).trim();

/** Words a job title ends in or is built on. They tell a title from the name of a company. */
const ROLE =
  /\b(engineer|developer|programmer|architect|fellow|intern|apprentice|analyst|scientist|researcher|manager|director|lead|consultant|administrator|designer|technician|specialist|clerk|assistant|associate|teacher|instructor|tutor|writer|editor|officer|coordinator|cashier|driver|nurse|founder|owner|contractor|freelancer|president|chief|c[et]o)\b/i;
/** Cuts a line at its strongest separator only: a dash first, then a bar, "at", and a comma. */
function twoParts(text: string): [string, string] | null {
  for (const cut of [/\s+[–—]\s+|\s+-\s+/, /\s*\|\s*/, /\s+at\s+/i]) {
    const [a, b, ...more] = text.split(cut);
    if (a && b) return more.length ? null : [a.trim(), b.trim()];
  }
  // "Inc." and the like belong to the name before them.
  const parts = text
    .split(/\s*,\s*(?!(?:inc|llc|ltd|corp|co|gmbh|plc)\b)/i)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length === 2 ? [parts[0]!, parts[1]!] : null;
}
/**
 * Which part is the title. The words decide when exactly one part has a role in it. `usual` is the
 * order to fall back on: title first when they stand on one line. Null: it cannot be told.
 */
function jobOf(text: string, usual: boolean): { title: string; organization: string } | null {
  const parts = twoParts(text);
  if (!parts) return null;
  const [a, b] = parts;
  const [ra, rb] = [ROLE.test(a), ROLE.test(b)];
  if (ra === rb && !usual) return null;
  return rb && !ra ? { title: b, organization: a } : { title: a, organization: b };
}

/** What a label in a list of skills says about who did the work. Null: nothing that is certain. */
function authorOf(label: string): 'agent_assisted' | 'agent_written' | null {
  if (/\b(?:not|non|no|never|without|part(?:ly|ially)|some|mostly|half)\b/i.test(label))
    return null;
  const m = /\b(?:ai|agent|llm)[- ](?:(assisted|aided|supported)|written|generated|built)\b/i.exec(
    label,
  );
  return m ? (m[1] ? 'agent_assisted' : 'agent_written') : null;
}
/** Words that seem to say that AI had a part in the work, in whatever order. */
const TOOL = String.raw`(?:ai|a\.i\.|agents?|llms?|copilot|claude|codex|chatgpt|cursor)`;
const DID = String.raw`(?:assist\w*|aided|help\w*|support\w*|augmented|written|generated|produced|built|coded|authored|made|paired|pairing)`;
const NOTE = new RegExp(
  String.raw`\b${TOOL}\b[- \w]{0,20}\b${DID}\b|\b${DID}\b[- \w]{0,20}\b${TOOL}\b|\b(?:with|using|via|through|by|without) ${TOOL}\b`,
  'i',
);
/** Labels that take something back from the skills after them. Those are left to the owner. */
const HEDGE =
  /\b(learning|basic|beginner|familiar(?:ity)?|exposure|some|limited|reading|interested)\b/i;

interface Skill {
  name: string;
  authorship: 'unknown' | 'agent_assisted' | 'agent_written';
}
/**
 * A list of skills. A label such as "AI-assisted:" holds for what follows it, until a semicolon or
 * the next label, and labels can stand behind each other. One in brackets holds for its own skill.
 * `outer` is a label above the list. `left` is what was not taken, and null means nothing was: there
 * is a note about AI in it, and what it covers cannot be told.
 */
function skillsIn(
  body: string,
  outer: Skill['authorship'] = 'unknown',
): { skills: Skill[]; left: string[] } | null {
  const skills: Skill[] = [];
  const left: string[] = [];
  const cut = (s: string, on: RegExp) => {
    // Separators inside brackets belong to the skill in front of them.
    const out = [''];
    let depth = 0;
    for (const c of s) {
      if (c === '(') depth++;
      if (c === ')') depth = Math.max(0, depth - 1);
      if (!depth && on.test(c)) out.push('');
      else out[out.length - 1] += c;
    }
    return out.map((x) => x.trim()).filter(Boolean);
  };
  for (const segment of cut(body.replace(/\s{3,}/g, ', '), /[;|]/)) {
    let author = outer;
    let hedge = false;
    const parts = cut(segment, /[,•]/);
    for (const [i, part] of parts.entries()) {
      let name = part;
      for (let first = true; ; first = false) {
        const label = /^([^:]{1,40}):(?:\s+|$)/.exec(name);
        if (!label) break;
        const said = authorOf(label[1]!);
        if (!said && NOTE.test(label[1]!)) return null;
        if (first) [author, hedge] = [outer, false];
        author = said ?? author;
        hedge ||= HEDGE.test(label[1]!);
        name = name.slice(label[0].length).trim();
      }
      if (!name) continue;
      const own = /\s*\((?:with )?((?:ai|agent|llm)[- ][a-z]+)\)$/i.exec(name);
      const said = own && authorOf(own[1]!);
      if (said) name = name.slice(0, own.index).trim();
      if (NOTE.test(name)) return null;
      // Behind the last skill of a list it may be meant for all of them, so the words stay in view.
      if (said && i > 0 && i === parts.length - 1) left.push(segment);
      if (hedge || name.length > 60) left.push(author === 'unknown' ? part : segment);
      else skills.push({ name, authorship: said || author });
    }
  }
  return { skills, left };
}

/** Lines of one list. One that was cut short goes on in the next, and any other ends its skill. */
const joined = (rows: string[]) =>
  rows.reduce((a, b) =>
    /\w-$/.test(a) ? a + b : /[,;&/-]$/.test(a) || /^[a-z]/.test(b) ? `${a} ${b}` : `${a}, ${b}`,
  );

const LINK = /^(?:https?:\/\/)?(?:www\.)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/\S*)?$/i;
/** "Built Larch, a tool that …": a thing with a name of its own, inside a line about a job. */
const MADE =
  /^(?:[Aa]rchitected|[Bb]uilt|[Cc]reated|[Dd]esigned|[Dd]eveloped|[Ll]aunched|[Ww]rote) ([A-Z][\w-]*(?: [A-Z][\w-]*){0,3}), (?:an? |the )?([^:.;]{3,200})/;

export function previewImport(text: string, sourceId: string): ImportPreview {
  const found: ImportSuggestion[] = [];
  const unmapped: ImportPreview['unmapped'] = [];
  const count = new Map<number, number>();
  const lines: { raw: string; line: number; start: number }[] = [];
  let offset = 0;
  text.split('\n').forEach((raw, i) => {
    lines.push({ raw, line: i + 1, start: offset });
    offset += raw.length + 1;
  });
  type Line = (typeof lines)[number];
  const push = (from: Line, to: Line, body: Record<string, unknown>, says: string[]) => {
    const n = (count.get(from.line) ?? 0) + 1;
    count.set(from.line, n);
    found.push({
      line: from.line,
      says,
      item: {
        id: `import-${from.line}-${n}`,
        state: 'stated',
        confidence: 'unverified',
        sources: [{ source_id: sourceId, start: from.start, end: to.start + to.raw.length }],
        last_reviewed: null,
        private_note: null,
        approved_wording: null,
        disclosure: 'private',
        ...body,
      } as FactItem,
    });
  };
  const skill = (from: Line, to: Line, s: Skill) =>
    push(
      from,
      to,
      {
        kind: 'experience',
        competency: s.name,
        basis: 'unknown',
        authorship: s.authorship,
        periods: [],
      },
      s.authorship === 'unknown' ? [] : ['authorship'],
    );
  const leave = (l: Line, words = l.raw.trim()) => unmapped.push({ line: l.line, text: words });
  /** The line right below, unless there is an empty one or a heading between. */
  const below = (i: number) => {
    const next = lines[i + 1];
    return next && clean(next.raw) && !headingOf(next.raw) ? next : undefined;
  };
  const onlyDates = (l: Line | undefined) => {
    const r = l && !isBullet(l.raw) ? readRange(clean(l.raw)) : null;
    return r && !r.rest ? r.period : null;
  };

  let section: Heading = 'other';
  let started = false;
  /** The job the lines below belong to, for what was made there. */
  let fellowship = false;
  /** Where the text of the last bullet began, to tell its next line from a new entry. */
  let hanging: number | null = null;

  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const body = clean(l.raw);
    if (!body) {
      hanging = null;
      continue;
    }
    const heading = headingOf(l.raw);
    if (heading) {
      [section, started, fellowship, hanging] = [heading, true, false, null];
      continue;
    }
    const bullet = isBullet(l.raw);
    const goesOn: boolean =
      !bullet && hanging !== null && (indent(l.raw) >= hanging || /^[a-z]/.test(body));

    if (!started || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body)) {
      // Contact details at the top, several to a line. A name or a slogan is left to the owner.
      const parts = body.split(/\s*[|•·]\s*|\s{2,}/).filter(Boolean);
      const rest: string[] = [];
      for (const part of parts) {
        if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(part))
          push(l, l, { kind: 'identity', field: 'email', value: short(part) }, ['value']);
        else if (LINK.test(part) && (parts.length > 1 || /\//.test(part)))
          push(
            l,
            l,
            {
              kind: 'identity',
              field: 'link',
              value: short(/^https?:/i.test(part) ? part : `https://${part}`),
            },
            ['value'],
          );
        else rest.push(part);
      }
      if (rest.length) leave(l, rest.join(' | '));
      continue;
    }

    if (section === 'skills') {
      // A label about AI on a line of its own holds for the list right below it.
      const alone = /^([^:,;]{1,40}):?$/.exec(body);
      const above = alone && (authorOf(alone[1]!) ?? (NOTE.test(alone[1]!) ? 'unclear' : null));
      if (alone && above) {
        const rows: Line[] = [];
        const points = isBullet(lines[i + 1]?.raw ?? '');
        for (let next = below(i + rows.length); next; next = below(i + rows.length)) {
          // A list in running lines ends at the next label, and one in points with the points.
          const label = /^[^:,;]{1,40}:/.test(clean(next.raw));
          if (isBullet(next.raw) !== points && !(points && indent(next.raw) > indent(l.raw))) break;
          if (label && !points && rows.length && !/^[^:,;]{1,40}:/.test(clean(rows[0]!.raw))) break;
          rows.push(next);
        }
        const first = rows[0];
        // Lists with labels of their own, points beside it or a gap: what it covers cannot be told.
        const whose =
          above === 'unclear' ||
          !first ||
          (/^[^:,;]{1,40}:/.test(clean(first.raw)) && !points) ||
          (bullet && points && indent(first.raw) <= indent(l.raw));
        const lists = points
          ? rows.map((x) => ({ x, to: x, words: clean(x.raw) }))
          : first
            ? [{ x: first, to: rows.at(-1)!, words: joined(rows.map((x) => clean(x.raw))) }]
            : [];
        const read = whose || lists.map((o) => ({ ...o, got: skillsIn(o.words, above) }));
        if (read !== true && read.every((o) => o.got)) {
          for (const { x, to, got } of read) {
            for (const k of got!.skills) skill(x, to, k);
            for (const w of got!.left) leave(x, w);
          }
        } else {
          leave(l, body);
          rows.forEach((x) => leave(x, clean(x.raw)));
          // A list behind a gap may be meant as well.
          if (!first) {
            let n = i + 1;
            while (n < lines.length && !clean(lines[n]!.raw)) n++;
            if (lines[n] && n > i + 1 && !headingOf(lines[n]!.raw)) {
              leave(lines[n]!, clean(lines[n]!.raw));
              i = n;
            }
          }
        }
        i += rows.length;
        continue;
      }
      // A line that is cut short by the page goes on below. Its label holds there too.
      let last = l;
      let words = body;
      const all = [l];
      for (let next = below(i); next && !isBullet(next.raw); next = below(i)) {
        const more = clean(next.raw);
        if (/^[^:,;]{1,40}:/.test(more) || !(/[,;&/-]$/.test(words) || /^[a-z]/.test(more))) break;
        words = /\w-$/.test(words) ? words + more : `${words} ${more}`;
        last = next;
        all.push(next);
        i++;
      }
      // A list of words says nothing about where or how long.
      const got = skillsIn(words);
      if (!got) for (const x of all) leave(x, clean(x.raw));
      for (const s of got?.skills ?? []) skill(l, last, s);
      for (const x of got?.left ?? []) leave(l, x);
      continue;
    }

    const range: ReturnType<typeof readRange> = goesOn ? null : readRange(body);
    if (section === 'work' && !goesOn) {
      const dates: Period | null = range?.period ?? (bullet ? null : onlyDates(below(i)));
      const job: ReturnType<typeof jobOf> = dates && jobOf(range ? range.rest : body, !!range);
      if (job) {
        const said: string | null = /\bfellow\b/i.test(job.title)
          ? 'fellowship'
          : /\bintern\b/i.test(job.title)
            ? 'internship'
            : null;
        push(
          l,
          range ? l : lines[i + 1]!,
          {
            kind: 'employment',
            title: short(job.title),
            organization: short(job.organization),
            arrangement: said ?? 'unknown',
            engineering: false,
            employed: dates,
            active: null,
            away: [],
          },
          said ? ['employed', 'arrangement'] : ['employed'],
        );
        if (!range) i++;
        [fellowship, hanging] = [said === 'fellowship', null];
        continue;
      }
      // Another entry begins that could not be read. Nothing below belongs to the one before.
      if (dates) fellowship = false;
    }

    if ((section === 'projects' || section === 'training') && !goesOn) {
      const next = below(i);
      const dates: Period | null = range?.period ?? (bullet ? null : onlyDates(next));
      const title = range ? range.rest : body;
      const parts = title.split(/\s+[–—]\s+|\s+-\s+/);
      // Without a date, it takes a line of its own with something said about it below.
      const stands = !bullet && !!next && isBullet(next.raw) && !/[.;:]$/.test(body);
      if (title && (dates || stands) && parts.length <= 2) {
        const about = parts.length === 2 ? parts[1]!.trim() : null;
        push(
          l,
          !range && dates ? next! : l,
          {
            kind: 'project',
            name: short(parts[0]!),
            description: about,
            technologies: [],
            basis: section === 'training' ? 'training' : 'personal_project',
            authorship: 'unknown',
            period: dates,
          },
          [...(about ? ['description'] : []), ...(dates ? ['period'] : [])],
        );
        if (!range && dates) i++;
        hanging = null;
        continue;
      }
    }

    if (bullet) hanging = l.raw.search(/[*•·▪‣◦-]\s/) + 2;
    if (section === 'work' && bullet) {
      // Lines of a job can name something that was made there. The rest of the line stays shown.
      const next = lines[i + 1];
      const whole =
        next && clean(next.raw) && !isBullet(next.raw) && indent(next.raw) >= hanging!
          ? `${body} ${clean(next.raw)}`
          : body;
      const made = MADE.exec(whole);
      if (made) {
        push(
          l,
          l,
          {
            kind: 'project',
            name: short(made[1]!),
            description: made[2]!.trim(),
            technologies: [],
            basis: fellowship ? 'training' : 'unknown',
            authorship: 'unknown',
            period: null,
          },
          ['description'],
        );
      }
    }
    // Education and credentials are never guessed at: the owner enters those.
    leave(l);
  }
  return { suggestions: once(found), unmapped };
}

/** The same fact named twice in one text is one fact with two places. What says more is kept. */
function once(all: ImportSuggestion[]): ImportSuggestion[] {
  const out: ImportSuggestion[] = [];
  for (const s of all) {
    const i = out.findIndex(
      (o) =>
        s.item.kind === 'experience' && o.item.kind === 'experience' && sameFact(s.item, o.item),
    );
    const o = out[i];
    if (!o || compareImport(s.item, [o.item], s.says, o.says).status === 'conflict') {
      out.push(s);
      continue;
    }
    const more = s.says.length > o.says.length ? s : o;
    out[i] = {
      ...more,
      line: o.line,
      item: { ...more.item, id: o.item.id, sources: [...o.item.sources, ...s.item.sources] },
    };
  }
  return out;
}

const linkKey = (v: string) =>
  v
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, '')
    .replace(/\/+$/, '');

/** What makes two facts the same fact, whatever their details. Null: never matched. */
export function factKey(f: FactItem): string | null {
  switch (f.kind) {
    case 'identity':
      return `identity:${f.field}${f.field === 'link' ? `:${linkKey(f.value)}` : ''}`;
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
/** A skill in a list names no basis, so it is the one already there, whatever its basis. */
function sameFact(found: FactItem, there: FactItem): boolean {
  if (found.kind === 'experience' && there.kind === 'experience' && found.basis === 'unknown')
    return nameKey(found.competency) === nameKey(there.competency);
  const key = factKey(found);
  return key !== null && key === factKey(there);
}

export interface FieldChange {
  field: string;
  /** `add` fills a blank, `conflict` needs a decision, `retain` is only in the draft. */
  outcome: 'add' | 'conflict' | 'retain';
  current: unknown;
  found: unknown;
}
export interface ImportComparison {
  /** `amend`: it is there, and the text only fills blanks. */
  status: 'new' | 'duplicate' | 'amend' | 'conflict';
  existing_id: string | null;
  /** Fields that differ, for a conflict. */
  fields: string[];
  changes: FieldChange[];
}

const COMPARED: Partial<Record<FactItem['kind'], readonly string[]>> = {
  identity: ['value'],
  employment: ['employed', 'arrangement'],
  experience: ['authorship'],
  project: ['period', 'description'],
};
/** What the text gives when nobody wrote it down: every compared field that is not a blank. */
const given = (item: FactItem) =>
  (COMPARED[item.kind] ?? []).filter((f) => !blank((item as Record<string, unknown>)[f]));
const blank = (v: unknown) =>
  v === null || v === undefined || v === 'unknown' || (Array.isArray(v) && !v.length);

/** Stored items come back with their keys in another order, so order must not matter. */
const byValue = (v: unknown): string =>
  v !== null && typeof v === 'object'
    ? JSON.stringify(Object.entries(v).sort())
    : JSON.stringify(v);

/**
 * Compares a suggestion with what is already in the draft, field by field. What the draft has and
 * the text does not mention is kept. Conflicts are for the owner to settle.
 */
export function compareImport(
  item: FactItem,
  draft: readonly FactItem[],
  says: readonly string[] = given(item),
  known?: readonly string[],
): ImportComparison {
  const same = draft.filter((d) => sameFact(item, d));
  if (!same.length) return { status: 'new', existing_id: null, fields: [], changes: [] };
  const against = (d: FactItem) => {
    const changes = (COMPARED[item.kind] ?? []).flatMap((field): FieldChange[] => {
      const current = (d as Record<string, unknown>)[field];
      const found = (item as Record<string, unknown>)[field];
      const has = known ? known.includes(field) : !blank(current);
      if (!says.includes(field))
        return has ? [{ field, outcome: 'retain', current, found: null }] : [];
      const equal =
        item.kind === 'identity' && item.field === 'link'
          ? linkKey(String(found)) === linkKey(String(current))
          : byValue(found) === byValue(current);
      return equal ? [] : [{ field, outcome: has ? 'conflict' : 'add', current, found }];
    });
    const status = changes.some((c) => c.outcome === 'conflict')
      ? ('conflict' as const)
      : changes.some((c) => c.outcome === 'add')
        ? ('amend' as const)
        : ('duplicate' as const);
    return { d, changes, status };
  };
  const all = same.map(against);
  const best =
    all.find((x) => x.status === 'duplicate') ?? all.find((x) => x.status === 'amend') ?? all[0]!;
  return {
    status: best.status,
    existing_id: best.d.id,
    fields: best.changes.filter((c) => c.outcome === 'conflict').map((c) => c.field),
    changes: best.changes,
  };
}
