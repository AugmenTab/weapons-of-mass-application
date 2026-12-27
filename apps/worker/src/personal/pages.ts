import { boardApiUrl, boardPublicUrl } from '@wma/discovery';
import type { verification } from '@wma/db';
import { assertExternalCapability, type AtsJobRef } from '@wma/shared';
import { boardAddress } from '@wma/shared/verification';
import { z } from 'zod';
import { counted, decodeEntities, htmlToText } from '../discovery/text';

/** Reading single pages: the ones the owner named, and what a public application form asks for. */

const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 10_000;
const AGENT = 'woma-personal-reader';

const attribute = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'i').exec(tag);
  return m ? decodeEntities(m[1] ?? m[2] ?? m[3] ?? '') : null;
};
const visible = (html: string) =>
  html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|head|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, '');

const CONTROL = /<(input|textarea|select)\b[^>]*>/gi;

export const boardLine = (url: string) => `Board link: <${url}>`;
const LINKS = 'Careers links to job boards in the code of this page';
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

/**
 * The words of a page, after the job boards that its own links send applicants to. The count comes
 * first and is always there, so nothing in the words of the page can be taken for a link. A link
 * counts when it leads to a board, says so in a fixed form, and nothing else stands around it.
 */
export function pageText(html: string): string {
  const body = visible(html).replace(/[\uE000\uE001]/g, '');
  const links: { url: string; label: string }[] = [];
  const marked = body.replace(
    /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi,
    (all: string, _attrs: string, inner: string) => {
      const tag = /^<a\b[^>]*>/i.exec(all)![0];
      const label = htmlToText(inner).replace(/\s+/g, ' ');
      const at = boardAddress(attribute(tag, 'href') ?? '');
      const m = at && at.posting === null && /^(\w+?)(-eu)?:(.+)$/.exec(at.tenant);
      const hidden = /\shidden\b|display\s*:\s*none|aria-hidden\s*=\s*["']?true/i.test(tag);
      const url = m && !hidden ? boardPublicUrl(m[1] as 'lever', m[3]!, m[2] ? 'eu' : '') : '';
      links.push({ url, label });
      return `\uE000${links.length - 1}\uE001`;
    },
  );
  const words = htmlToText(body);
  const boards = new Set<string>();
  if (!WARNS.test(words.replace(/\s+/g, ' ')))
    for (const line of htmlToText(marked).split('\n')) {
      const parts = line.split(/\uE000(\d+)\uE001/);
      for (let i = 1; i < parts.length; i += 2) {
        const { url, label } = links[Number(parts[i])]!;
        const [before, after] = [bareWords(parts[i - 1]!), bareWords(parts[i + 1]!)];
        const alone = (!before || BEFORE.test(before)) && (!after || AFTER.test(after));
        if (url && alone && CAREERS.test(bareWords(label))) boards.add(boardLine(url));
      }
    }
  return [`${LINKS}: ${boards.size}`, ...boards, '', words].join('\n').trimEnd();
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

interface Field {
  name: string;
  type: string;
  required: boolean;
}
const FORM = 'Application form, read without filling it in';
/** What a form asks for, by the kind of its fields. Questions are not interpreted. */
function formText(fields: Field[]): string {
  const needed = fields.filter((f) => f.required);
  return [
    `${FORM}: ${counted(fields.length, 'field')}, ${needed.length} required.`,
    ...fields.map((f) => `- ${f.name} (${f.type}${f.required ? ', required' : ''})`),
  ].join('\n');
}
const USUAL =
  /^(?:name|first_name|last_name|email|phone|org|location|resume|cover_letter|urls\[[^\]]*\])$/i;
const CHOICE = /^(?:choice|select|radio|checkbox)$/;
const SHORT = /^(?:text|email|tel|url)$/;
/**
 * The required parts of a form as `formText` wrote them. Null for any other text. A question that
 * takes free text or a file may ask for a line or for a day's work, so it stays unclear, and so does
 * a field of a kind nobody described.
 */
export function readFormText(text: string) {
  const [head, ...rest] = text.split('\n');
  if (!head?.startsWith(FORM)) return null;
  const items = rest.flatMap((l) => {
    const m = /^- (.*) \(([\w-]+), required\)$/.exec(l);
    if (!m) return [];
    const [name, type] = [m[1]!, m[2]!];
    const usual = USUAL.test(name) && (type === 'file' || SHORT.test(type) || CHOICE.test(type));
    if (usual && type !== 'file') return [];
    const what = type === 'file' ? 'attachment' : type === 'textarea' ? 'essay' : 'other';
    const obligation = usual || CHOICE.test(type) ? 'required' : 'unclear';
    return [{ what, obligation, minutes: null, paid: 'not_stated' }];
  });
  const kinds = new Map(items.map((i) => [`${i.what} ${i.obligation}`, i]));
  return { quote: head, items: [...kinds.values()] };
}
const clean = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 200);
const kindOf = (type: string) => (/^[\w-]+$/.test(type) ? type : 'other');
/** Every form of this kind has to have this one. Without it, what is required cannot be told. */
const asksForEmail = (fields: Field[]) => fields.some((f) => f.name === 'email' && f.required);

/**
 * The fields of the one application form on a page. Null where that is not certain: no form or two
 * that ask for a name and an address, a form that is not closed, or a field outside of every form.
 */
function htmlFields(html: string): Field[] | null {
  const page = visible(html);
  const forms = [...page.matchAll(/<form\b[^>]*>([\s\S]*?)<\/form\s*>/gi)].map((m) => m[1]!);
  // What follows a form that is not closed is outside of every form, and is found there.
  if (forms.some((f) => /<form\b/i.test(f))) return null;
  const read = (part: string): Field[] =>
    [...part.matchAll(CONTROL)].flatMap(([tag, el]) => {
      const type =
        el!.toLowerCase() === 'input'
          ? (attribute(tag, 'type') ?? 'text').toLowerCase()
          : el!.toLowerCase();
      if (['hidden', 'submit', 'button', 'reset', 'image'].includes(type)) return [];
      // One that belongs to another form by its number is not where it seems to be.
      const placed = attribute(tag, 'form') === null;
      const required =
        /\srequired(?=[\s=/>])/i.test(tag) || attribute(tag, 'aria-required') === 'true';
      const name = clean(attribute(tag, 'name') ?? '') || 'without a name';
      return [{ name, type: placed ? kindOf(type) : 'misplaced', required: required || !placed }];
    });
  const outside = read(page.replace(/<form\b[^>]*>[\s\S]*?<\/form\s*>/gi, ''));
  const about = forms
    .map((f) => ({ html: f, fields: read(f) }))
    .filter(({ fields }) => {
      const names = new Set(fields.map((f) => f.name));
      return names.has('email') && names.has('name');
    });
  const [form] = about;
  if (outside.length || about.length !== 1 || !form || !asksForEmail(form.fields)) return null;
  // Buttons that belong together are one question.
  const one = new Map<string, Field>();
  for (const f of form.fields) {
    const key = /^(?:radio|checkbox)$/.test(f.type) ? `${f.type} ${f.name}` : `${one.size}`;
    one.set(key, { ...f, required: f.required || (one.get(key)?.required ?? false) });
  }
  const fields = [...one.values()];
  // More marks than required fields: something is asked for in a way that was not read.
  const marks = form.html.match(/>\s*(?:[*✱]|\(required\))\s*</gi)?.length ?? 0;
  if (marks > fields.filter((f) => f.required).length)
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
  data_compliance: z.array(z.object({ requires_consent: z.boolean().nullish() })).nullish(),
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
const EITHER = /^(resume|cover_letter)(_text)?$/;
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
    const required = q.required === true;
    const names = q.fields.map((x) => EITHER.exec(x.name)?.[1]);
    const file = q.fields.find((x) => x.type === 'input_file');
    if (q.fields.length === 2 && names[0] && names[0] === names[1] && file)
      return [{ name: names[0], type: 'file', required }];
    return q.fields.flatMap((x) => {
      const type = known(x.type);
      return type === 'hidden' ? [] : [{ name: clean(x.name), type, required }];
    });
  });
  for (const q of f.demographic_questions?.questions ?? [])
    fields.push({ name: 'about you', type: known(q.type ?? ''), required: q.required === true });
  if (f.data_compliance?.some((c) => c.requires_consent))
    fields.push({ name: 'consent to keep data', type: 'unknown', required: true });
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
      let text: string;
      if (form) {
        const posting = boardAddress(url)!.posting!;
        const fields = json ? greenhouseFields(JSON.parse(body), posting) : htmlFields(body);
        // A form that cannot be told for certain is not read, and what it takes stays open.
        if (!fields) return { ok: false, outcome: 'blocked' };
        text = formText(fields);
      } else text = type.startsWith('text/plain') ? `${LINKS}: 0\n\n${body}` : pageText(body);
      return { ok: true, text, url, fetched_at: d.now().toISOString() };
    },
  };
}
