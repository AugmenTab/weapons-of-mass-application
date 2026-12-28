import { boardApiUrl, boardPublicUrl } from '@wma/discovery';
import type { verification } from '@wma/db';
import { assertExternalCapability, type AtsJobRef } from '@wma/shared';
import { boardAddress, postingOf } from '@wma/shared/verification';
import { z } from 'zod';
import { counted } from '../discovery/text';
import {
  allText,
  attr,
  type Block,
  blocksText,
  type El,
  elements,
  flat,
  ownText,
  parentOf,
  parseHtml,
  readings,
  shownBlocks,
  SPOKEN,
  spoken,
} from './html';

/** Reading single pages: the ones the owner named, and what a public application form asks for. */

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const AGENT = 'woma-personal-reader';

export const boardLine = (url: string) => `Board link: <${url}>`;
const LINKS = 'Careers links to job boards that this page shows';
/** What a careers link says, as a whole. Any other words may mean something else. */
const CAREERS =
  /^(?:(?:see|view|browse|explore|find|search) )?(?:(?:all|our|the|current|open) )*(?:jobs|careers|positions|roles|openings|job openings|job board|opportunities|vacancies)(?: page| board)?$|^apply(?: now| here| online)?$|^(?:join (?:us|our team|the team)|work (?:with|at) us|we(?:'|’)re hiring)$/i;
const BEFORE =
  /^(?:please )?(?:see|view|browse|find|explore|visit|check out)(?: (?:all|our|the|current|open))*:?$/i;
const AFTER = /^(?:page|board|here)$/i;
/** Where a page warns or disowns anything of the kind, its links are left to the owner. */
const WARNS =
  /\b(?:(?:do not|don['’]?t|never|please avoid) (?:apply|use|trust|respond|click)|not (?:our|ours|us|affiliated|associated|connected|authorized|an? official|run by)|no longer|stopped using|scams?|scammers?|fraud\w*|fake|imperson\w+|unauthori[sz]ed|unaffiliated|beware)\b/i;
const bareWords = (s: string) => s.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');

const MARK = /\uE000(\d+)\uE001/;
/** The board an address leads to, as its public address. Empty for a posting, or anything else. */
function boardOf(href: string | null): string {
  const at = boardAddress(href ?? '');
  const m = at && at.posting === null && /^(\w+?)(-eu)?:(.+)$/.exec(at.tenant);
  return m ? boardPublicUrl(m[1] as 'lever', m[3]!, m[2] ? 'eu' : '') : '';
}
/** The one posting on a board an address leads to, as its public address. Empty for anything else. */
function jobOf(href: string | null): string {
  const at = boardAddress(href ?? '');
  const m = at?.posting && /^(\w+?)(-eu)?:(.+)$/.exec(at.tenant);
  if (!m) return '';
  const board = boardPublicUrl(m[1] as 'lever', m[3]!, m[2] ? 'eu' : '');
  return `${board}/${m[1] === 'greenhouse' ? 'jobs/' : ''}${at.posting}`;
}
export const jobLine = (url: string, label: string) => `Job link: <${url}> “${label}”`;
/** A link that says it is for applying, or for reading the posting. */
const APPLY =
  /^(?:apply(?: now| here| online| today| for this (?:job|role|position))?|(?:view|see|read|learn|show)(?: more| details| job| role| position| posting| the)*(?: about this (?:job|role))?|details|more info(?:rmation)?|open)$/i;
/** What stands on or around a link to a posting that is kept for the record only. */
const OVER =
  /\b(?:closed|filled|expired|archived?|past|inactive|on hold|sample|example|test posting)\b/i;
const titleKey = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .trim();
const flatBlock = (b: Block | undefined) => (b?.text ?? '').replace(/\n/g, ' ');

/**
 * What a page shows, after the job boards that its own links send applicants to. The count comes
 * first and is always there, so nothing in the words of the page can be taken for a link. A link
 * counts when it can be seen, leads to a board, says so in a fixed form, and nothing else stands
 * around it. Null for a page that cannot be read as one.
 */
export function pageText(html: string): string | null {
  const doc = parseHtml(html.replace(/[\uE000\uE001]/g, ''));
  if (!doc) return null;
  const boards = new Set<string>();
  const jobs = new Set<string>();
  // A warning counts wherever it stands, whether it is shown or not, and whatever hides in it.
  const said = elements(doc).flatMap((el) => SPOKEN.map((a) => spoken(el, a)));
  const read = (['', ' '] as const).flatMap((between) => [
    ...readings(doc, between),
    ...readings(doc, between, 'pictures'),
    ...readings(doc, between, 'all'),
  ]);
  if (![...new Set(read), flat(said.join(' '))].some((t) => WARNS.test(t))) {
    const links: { url: string; job: string; label: string }[] = [];
    const blocks = shownBlocks(doc, (a) => {
      const label = shownBlocks(a).map(flatBlock).join(' ');
      links.push({ url: boardOf(attr(a, 'href')), job: jobOf(attr(a, 'href')), label });
      return `\uE000${links.length - 1}\uE001`;
    });
    let section = '';
    blocks.forEach((b, n) => {
      const words = flatBlock(b)
        .split(MARK)
        .filter((_, i) => i % 2 === 0)
        .join(' ');
      if (b.heading) section = words;
      for (const m of flatBlock(b).matchAll(new RegExp(MARK, 'g'))) {
        const { job, label } = links[Number(m[1])]!;
        const said = flat(label.replace(/[“”<>]/g, ' ')).slice(0, 200);
        if (job && said && ![said, words, section].some((t) => OVER.test(t)))
          jobs.add(jobLine(job, said));
      }
      const leadIn = flatBlock(blocks[n - 1]);
      if (/[:,]$/.test(leadIn) && !BEFORE.test(bareWords(leadIn))) return;
      const parts = flatBlock(b).split(MARK);
      for (let i = 1; i < parts.length; i += 2) {
        const { url, label } = links[Number(parts[i])]!;
        const [before, after] = [bareWords(parts[i - 1]!), bareWords(parts[i + 1]!)];
        const alone = (!before || BEFORE.test(before)) && (!after || AFTER.test(after));
        if (url && alone && CAREERS.test(bareWords(label))) boards.add(boardLine(url));
      }
    });
  }
  return withLinks([...boards, ...[...jobs].slice(0, MOST_JOBS)], blocksText(shownBlocks(doc)));
}
const MOST_JOBS = 2000;
const withLinks = (boards: string[], words: string) =>
  [`${LINKS}: ${boards.length}`, ...boards, '', words].join('\n').trimEnd();
/** The words of a page as `pageText` wrote it. Null for any other text. */
export function pageWords(text: string): string | null {
  const [head, ...rest] = text.split('\n');
  const n = new RegExp(`^${LINKS}: (\\d+)$`).exec(head ?? '');
  return n && rest.slice(Number(n[1]) + 1).join('\n');
}
/** Whether a page as `pageText` wrote it links to this board, and says so only once. */
export function linksTo(text: string, line: string): boolean {
  const [head, ...rest] = text.split('\n');
  const n = new RegExp(`^${LINKS}: (\\d+)$`).exec(head ?? '');
  return (
    n !== null &&
    rest.slice(0, Number(n[1])).includes(line) &&
    text.indexOf(line) === text.lastIndexOf(line)
  );
}

/**
 * The line in which a page as `pageText` wrote it links to exactly this posting: same provider,
 * region, board and number. What the link says has to be the title of the posting, or that it is
 * for applying. Null where there is none.
 */
export function jobLinkOn(text: string, posting: string, title: string): string | null {
  const [head, ...rest] = text.split('\n');
  const n = new RegExp(`^${LINKS}: (\\d+)$`).exec(head ?? '');
  const want = titleKey(title);
  if (!n || !want) return null;
  const line = rest.slice(0, Number(n[1])).find((l) => {
    const m = /^Job link: <([^>]+)> “(.*)”$/.exec(l);
    if (!m || postingOf(m[1]!) !== posting) return false;
    return ` ${titleKey(m[2]!)} `.includes(` ${want} `) || APPLY.test(bareWords(m[2]!));
  });
  return line && text.indexOf(line) === text.lastIndexOf(line) ? line : null;
}

interface Field {
  name: string;
  type: string;
  /** Null: the form does not say. */
  required: boolean | null;
}
const FORM = 'Application form, its fields read without filling them in';
/** What a form asks for, by the kind of its fields. Questions are not interpreted. */
function formText(fields: Field[]): string {
  const needed = fields.filter((f) => f.required);
  const unsaid = fields.filter((f) => f.required === null).length;
  return [
    `${FORM}: ${counted(fields.length, 'field')}, ${needed.length} required${unsaid ? `, ${unsaid} not stated` : ''}.`,
    ...fields.map(
      (f) =>
        `- ${f.name} (${f.type}${f.required ? ', required' : f.required === null ? ', not stated' : ''})`,
    ),
  ].join('\n');
}
const USUAL =
  /^(?:name|first_name|last_name|email|phone|org|location|resume|cover_letter|urls\[[^\]]*\])$/i;
const CHOICE = /^(?:choice|select|radio|checkbox)$/;
const SHORT = /^(?:text|email|tel|url)$/;
/**
 * The required parts of a form as `formText` wrote them. Null for any other text. A question that
 * takes free text or a file may ask for a line or for a day's work, so it stays unclear, and so does
 * a field of a kind nobody described, and one that the form does not say is required or not.
 */
export function readFormText(text: string) {
  const [head, ...rest] = text.split('\n');
  if (!head?.startsWith(FORM)) return null;
  const items = rest.flatMap((l) => {
    const m = /^- (.*) \(([\w-]+), (required|not stated)\)$/.exec(l);
    if (!m) return [];
    const [name, type, says] = [m[1]!, m[2]!, m[3]!];
    const usual = USUAL.test(name) && (type === 'file' || SHORT.test(type) || CHOICE.test(type));
    if (usual && type !== 'file') return [];
    const what = type === 'file' ? 'attachment' : type === 'textarea' ? 'essay' : 'other';
    const settled = says === 'required' && (usual || CHOICE.test(type));
    const obligation = settled ? 'required' : 'unclear';
    return [{ what, obligation, minutes: null, paid: 'not_stated' }];
  });
  const kinds = new Map(items.map((i) => [`${i.what} ${i.obligation}`, i]));
  return { quote: head, items: [...kinds.values()] };
}
const clean = (s: string) => flat(s).slice(0, 200);
const kindOf = (type: string) => (/^[\w-]+$/.test(type) ? type : 'other');
/** Every form of this kind has to have this one. Without it, what is required cannot be told. */
const asksForEmail = (fields: Field[]) => fields.some((f) => f.name === 'email' && f.required);

const ENTERED =
  /^(?:textbox|combobox|listbox|checkbox|radio|radiogroup|switch|slider|spinbutton|searchbox)$/;
/** What a control is. Null for anything else, and for one that asks for nothing. */
function controlType(el: El): string | null {
  if (el.tagName === 'textarea' || el.tagName === 'select') return el.tagName;
  if (el.tagName === 'input') {
    const type = (attr(el, 'type') ?? 'text').trim().toLowerCase() || 'text';
    return /^(?:hidden|submit|button|reset|image)$/.test(type) ? null : kindOf(type);
  }
  const editable = attr(el, 'contenteditable');
  const other =
    /^(?:iframe|object|embed)$/.test(el.tagName) ||
    (editable !== null && editable.toLowerCase() !== 'false') ||
    ENTERED.test(attr(el, 'role') ?? '');
  // Something is entered there, and only a browser knows what.
  return other ? 'unknown' : null;
}
/** A sign that something is required, whatever it belongs to. */
const ASKED = /[*\u2217\u204E\u2731\uFF0A]|\b(?:required|mandatory)\b/i;
const asked = (s: string) =>
  ASKED.test(s.replace(/\b(?:not|isn['\u2019]t) (?:required|mandatory)\b/gi, ''));
const MARK_ONLY = /^(?:[*\u2731]|required|mandatory)$/i;
/** What only explains the sign. */
const LEGEND =
  /^(?:(?:all )?(?:fields|questions) (?:marked )?with (?:an? )?(?:[*\u2731]|asterisk(?: \([*\u2731]\))?) are (?:required|mandatory)|[*\u2731] ?(?:indicates|denotes|marks|means) (?:an? )?(?:required|mandatory)(?: (?:field|question)s?)?)\.?$/i;
/** More than any form a person would fill in. */
const MOST = 500;

/**
 * The fields of the one application form on a page. Null where that is not certain: no form or two
 * that ask for a name and an address, another form that asks for work, or a field outside of every
 * form.
 */
function htmlFields(html: string): Field[] | null {
  const doc = parseHtml(html);
  if (!doc) return null;
  const all = elements(doc);
  // Each part is read once. Asked for by every part in it, a long page would be read without end.
  const once = (test: (el: El) => boolean) => {
    const known = new Map<El, boolean>();
    return (el: El) => {
      const answer = known.get(el) ?? test(el);
      known.set(el, answer);
      return answer;
    };
  };
  const signIn = once((el) => [...readings(el), ...readings(el, '', 'pictures')].some(asked));
  const explains = once((el) => {
    const read = readings(el).filter(Boolean);
    return read.length > 0 && read.every((t) => LEGEND.test(t));
  });
  const formOf = (el: El): El | null => {
    let at = parentOf(el);
    while (at && at.tagName !== 'form') at = parentOf(at);
    return at;
  };
  const controls = all.flatMap((el) => {
    const type = controlType(el);
    if (!type) return [];
    const form = formOf(el);
    const to = attr(el, 'form');
    // One that belongs to another form by its number is not where it seems to be.
    const placed = to === null || (form !== null && attr(form, 'id') === to);
    const says =
      attr(el, 'required') !== null || attr(el, 'aria-required')?.toLowerCase() === 'true';
    const name = clean(attr(el, 'name') ?? '') || 'without a name';
    return [
      {
        el,
        form,
        name,
        type: placed ? type : 'misplaced',
        required: says || !placed || type === 'unknown',
      },
    ];
  });
  if (controls.length > MOST) return null;
  const forms = all.filter((el) => el.tagName === 'form');
  const inForm = (f: El) => controls.filter((c) => c.form === f);
  const about = forms.filter((f) => {
    const names = new Set(inForm(f).map((c) => c.name));
    return names.has('email') && names.has('name');
  });
  const [form] = about;
  if (about.length !== 1 || !form) return null;
  // A search beside it is nothing to answer. Anything more may be a part of the application.
  const more = controls.some(
    (c) => c.form !== form && (!c.form || c.required || !/^(?:text|search|select)$/.test(c.type)),
  );
  if (more) return null;

  const mine = inForm(form);
  // Buttons that belong together are one question.
  const keyOf = (c: (typeof mine)[number]) =>
    /^(?:radio|checkbox)$/.test(c.type) && c.name !== 'without a name'
      ? `${c.type} ${c.name}`
      : `${mine.indexOf(c)}`;
  const within = new Map<El, Set<string>>();
  for (const c of mine)
    for (let at: El | null = c.el; at && at !== form; at = parentOf(at))
      within.set(at, (within.get(at) ?? new Set()).add(keyOf(c)));

  const place = new Map(all.map((el, n) => [el, n]));
  /** What else names a field, wherever it stands on the page: its label, or a part it refers to. */
  const named = new Map<string, Set<string>>();
  const name = (how: 'for' | 'id', id: string, key: string) =>
    named.set(`${how} ${id}`, (named.get(`${how} ${id}`) ?? new Set()).add(key));
  for (const c of mine) {
    const id = attr(c.el, 'id');
    if (id) name('for', id, keyOf(c));
    for (const a of ['aria-labelledby', 'aria-describedby'])
      for (const to of (attr(c.el, a) ?? '').split(/\s+/)) if (to) name('id', to, keyOf(c));
  }
  const ids = new Set(all.map((el) => attr(el, 'id')));
  /** The questions that an element names outright. Empty: one that cannot be told. Null: none. */
  const namedBy = (el: El): Set<string> | null => {
    const byId = named.get(`id ${attr(el, 'id')}`);
    if (el.tagName !== 'label') return byId ?? null;
    const to = attr(el, 'for');
    if (to === null) return byId ?? null;
    return new Set([...(byId ?? []), ...(named.get(`for ${to}`) ?? [])]);
  };
  /** Whether a sign outside of the form may be about it. */
  const concerns = (sign: El): boolean => {
    for (let at: El | null = sign; at; at = parentOf(at)) {
      if (namedBy(at)?.size) return true;
      if (at.tagName !== 'label') continue;
      // A label of something else is about that. One of nothing on the page may be about anything.
      const to = attr(at, 'for');
      return to === null ? !elements(at).some((el) => controlType(el)) : !ids.has(to);
    }
    return false;
  };
  /** Whether a sign in the words of an element stands behind a field that is in it as well. */
  const signBehind = (el: El) => {
    const at = el.childNodes.findIndex((n) => within.has(n as El));
    return at >= 0 && signIn({ ...el, childNodes: el.childNodes.slice(at) });
  };
  /** The question a sign belongs to. Null where it could be more than one, or none. */
  const questionOf = (sign: El): string | null => {
    for (let at: El | null = sign; at && at !== form; at = parentOf(at)) {
      const el = at;
      const keys = namedBy(el);
      if (keys) return keys.size === 1 ? [...keys][0]! : null;
      const inside = within.get(el);
      if (!inside) continue;
      if (inside.size !== 1) return null;
      const [key] = inside;
      const first = mine.find((c) => keyOf(c) === key)!;
      // Behind a field, a sign may belong to what comes next.
      const before =
        el.tagName === 'label' || (place.get(sign)! <= place.get(first.el)! && !signBehind(sign));
      return before ? key! : null;
    }
    return null;
  };
  /** Whether the words of an element are a sign, and not only those of one element in it. */
  const says = (el: El) =>
    asked(ownText(el)) ||
    (signIn(el) && !elements(el).some((c) => parentOf(c) === el && signIn(c)));
  /** Whether an element is a part of words that only explain the sign. */
  const inLegend = (el: El): boolean => {
    for (let at: El | null = el; at && at !== form; at = parentOf(at))
      if (explains(at)) return true;
    return false;
  };
  const signs = all.filter((el) => {
    if (el === form || /^(?:option|optgroup|button)$/.test(el.tagName)) return false;
    if (formOf(el) !== form && !concerns(el)) return false;
    // A legend takes back its own words, and the mark that it shows. A field beside it, or anything
    // around one, still says for itself what it asks.
    const showsMark = !within.has(el) && allText(el) !== '' && inLegend(el);
    if (says(el) && !inLegend(el)) return true;
    const attributes = SPOKEN.filter((a) => a !== 'value').map((a) => spoken(el, a));
    if (attributes.some((t) => asked(t) && !(showsMark && MARK_ONLY.test(t)))) return true;
    if (showsMark) return false;
    return (
      (attr(el, 'class') ?? '').split(/\s+/).some((c) => /^(?:is-|field-)?required$/i.test(c)) ||
      !/^(?:false)?$/i.test(attr(el, 'data-required') ?? '')
    );
  });
  if (signs.length > MOST) return null;
  const isSign = new Set(signs);
  const needed = new Set(mine.filter((c) => c.required).map(keyOf));
  // The words of the form itself belong to no question.
  let unread = says(form) ? 1 : 0;
  const signed = new Set<string>();
  for (const sign of signs) {
    const key = questionOf(sign);
    if (key === null) {
      unread++;
      continue;
    }
    needed.add(key);
    // A sign in another one, or on the field, says the same again. A second one beside it does not.
    let up = parentOf(sign);
    while (up && up !== form && !isSign.has(up)) up = parentOf(up);
    if ((up && up !== form) || mine.some((c) => c.el === sign)) continue;
    if (signed.has(key)) unread++;
    signed.add(key);
  }
  const one = new Map<string, Field>();
  for (const c of mine)
    one.set(keyOf(c), { name: c.name, type: c.type, required: needed.has(keyOf(c)) });
  const fields = [...one.values()];
  if (!asksForEmail(fields)) return null;
  // Something is asked for in a way that was not read.
  if (unread)
    fields.push({ name: 'marked as required, not read', type: 'unknown', required: true });
  return fields;
}

const Question = z.object({
  required: z.boolean().nullish(),
  fields: z.array(z.object({ name: z.string().min(1), type: z.string().min(1) })).min(1),
});
const Questions = z.array(Question).nullish();
/** Every part of the answer that may ask for something. */
const GreenhouseForm = z.object({
  id: z.union([z.number(), z.string()]).nullish(),
  questions: z.array(Question).min(1),
  location_questions: Questions,
  compliance: z.array(z.object({ questions: Questions })).nullish(),
  demographic_questions: z
    .object({
      questions: z
        .array(z.object({ required: z.boolean().nullish(), type: z.string().nullish() }))
        .nullish(),
    })
    .nullish(),
  data_compliance: z.array(z.record(z.string(), z.unknown())).nullish(),
});
const TYPES: Record<string, string> = {
  input_file: 'file',
  textarea: 'textarea',
  input_text: 'text',
  input_hidden: 'hidden',
  multi_value_single_select: 'choice',
  multi_value_multi_select: 'choice',
};
/** The two questions that are documented to take a file or text, whichever one likes. */
const EITHER: Record<string, string> = {
  'resume input_file, resume_text textarea': 'resume',
  'cover_letter input_file, cover_letter_text textarea': 'cover_letter',
};
function greenhouseFields(json: unknown, posting: string): Field[] | null {
  const r = GreenhouseForm.safeParse(json);
  if (!r.success) return null;
  const f = r.data;
  // The form of another posting says nothing about this one.
  if (f.id != null && String(f.id) !== posting) return null;
  const known = (type: string) => TYPES[type] ?? 'unknown';
  const fields = [
    ...f.questions,
    ...(f.location_questions ?? []),
    ...(f.compliance ?? []).flatMap((c) => c.questions ?? []),
  ].flatMap((q): Field[] => {
    const required = q.required ?? null;
    const either = q.fields.map((x) => `${x.name} ${x.type}`).sort();
    const name = EITHER[either.join(', ')];
    if (name) return [{ name, type: 'file', required }];
    return q.fields.flatMap((x) => {
      const type = known(x.type);
      // The place that belongs to the location is filled in by the page.
      if (type === 'hidden' && (required === false || /^(?:latitude|longitude)$/.test(x.name)))
        return [];
      return [{ name: clean(x.name), type: type === 'hidden' ? 'unknown' : type, required }];
    });
  });
  for (const q of f.demographic_questions?.questions ?? [])
    fields.push({ name: 'about you', type: known(q.type ?? ''), required: q.required ?? null });
  const consent = (f.data_compliance ?? []).some((c) => {
    const asks = Object.entries(c).filter(([k]) => k.startsWith('requires_'));
    return !asks.length || asks.some(([, v]) => v !== false);
  });
  if (consent) fields.push({ name: 'consent to keep data', type: 'unknown', required: true });
  return asksForEmail(fields) ? fields : null;
}

/** The page of the application form of a posting. Null where no public one can be read. */
export function formAddress(r: AtsJobRef): string | null {
  const board = boardPublicUrl(r.ats, r.boardSlug, r.region);
  if (r.ats === 'lever') return `${board}/${r.atsJobId}/apply`;
  if (r.ats !== 'greenhouse') return null;
  const u = new URL(`${new URL(board).origin}/embed/job_app`);
  u.search = new URLSearchParams({ for: r.boardSlug, token: r.atsJobId }).toString();
  return u.href;
}

export interface ReaderDeps {
  fetch: typeof fetch;
  now: () => Date;
  stopped: () => boolean;
  /** Hosts the owner named. The two form hosts are always there. */
  hosts: ReadonlySet<string>;
}
const FORM_HOSTS: Record<string, 'lever' | 'greenhouse'> = {
  'jobs.lever.co': 'lever',
  'jobs.eu.lever.co': 'lever',
  'boards.greenhouse.io': 'greenhouse',
  'boards.eu.greenhouse.io': 'greenhouse',
};

/** One GET without a cookie, an account or a referrer. Redirects are not followed. */
export function pageReader(d: ReaderDeps): verification.SourceReader {
  return {
    async read(url, spend) {
      const u = new URL(url);
      const form = FORM_HOSTS[u.host];
      const known = u.protocol === 'https:' && !u.username && !u.password;
      if (!known || (!form && !d.hosts.has(u.host))) return { ok: false, outcome: 'blocked' };
      let ask = url;
      if (form) {
        const at = boardAddress(url);
        const m = at?.posting && /^\w+?(-eu)?:(.+)$/.exec(at.tenant);
        if (!m) return { ok: false, outcome: 'blocked' };
        if (form === 'greenhouse') {
          const jobs = boardApiUrl('greenhouse', m[2]!, { region: m[1] ? 'eu' : '' });
          ask = `${jobs}/${encodeURIComponent(at.posting!)}?questions=true`;
        }
      }
      if (d.stopped() || !(await spend())) return { ok: false, outcome: 'unavailable' };
      assertExternalCapability('external_read');
      const res = await d.fetch(ask, {
        redirect: 'manual',
        headers: { accept: 'text/html, application/json;q=0.9', 'user-agent': AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      if (res.status === 404 || res.status === 410) return { ok: false, outcome: 'not_found' };
      if (res.status === 429 || res.status >= 500) return { ok: false, outcome: 'unavailable' };
      const type = res.headers.get('content-type') ?? '';
      const json = form === 'greenhouse';
      // A refusal, a redirect or a file is an answer, and is not worked around.
      if (res.status !== 200 || !(json ? /json/ : /^text\/(?:html|plain)\b/).test(type))
        return { ok: false, outcome: 'blocked' };
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
        size += part.length;
        if (size > MAX_BYTES) return { ok: false, outcome: 'blocked' };
        chunks.push(part);
      }
      const body = Buffer.concat(chunks).toString('utf8');
      let text: string | null;
      if (form) {
        const posting = boardAddress(url)!.posting!;
        const fields = json ? greenhouseFields(JSON.parse(body), posting) : htmlFields(body);
        // A form that cannot be told for certain is not read, and what it takes stays open.
        if (!fields) return { ok: false, outcome: 'blocked' };
        text = formText(fields);
      } else
        text = type.startsWith('text/plain')
          ? withLinks([], body.replace(/\r\n?/g, '\n').trim())
          : pageText(body);
      if (text === null) return { ok: false, outcome: 'blocked' };
      return { ok: true, text, url, fetched_at: d.now().toISOString() };
    },
  };
}
