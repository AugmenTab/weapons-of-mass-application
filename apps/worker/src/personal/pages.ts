import { boardApiUrl, boardPublicUrl } from '@wma/discovery';
import type { verification } from '@wma/db';
import { assertExternalCapability, type AtsJobRef } from '@wma/shared';
import { boardAddress } from '@wma/shared/verification';
import { decodeEntities, htmlToText } from '../discovery/text';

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

export const boardLine = (url: string) => `Board link: <${url}>`;
/** The words of a page, and which job boards it links to. Other addresses are left out. */
export function pageText(html: string): string {
  const body = visible(html);
  const boards = [...body.matchAll(/<a\s[^>]*>/gi)].flatMap(([tag]) => {
    const at = boardAddress(attribute(tag, 'href') ?? '');
    const m = at && /^(\w+?)(-eu)?:(.+)$/.exec(at.tenant);
    return m ? [boardLine(boardPublicUrl(m[1] as 'lever', m[3]!, m[2] ? 'eu' : ''))] : [];
  });
  return [htmlToText(body), ...new Set(boards)].filter(Boolean).join('\n\n');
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
    `${FORM}: ${fields.length} fields, ${needed.length} required.`,
    ...fields.map((f) => `- ${f.name} (${f.type}${f.required ? ', required' : ''})`),
  ].join('\n');
}
const USUAL =
  /^(?:name|first_name|last_name|email|phone|org|location|resume|cover_letter|urls\[[^\]]*\])$/i;
const CHOICE = /^(?:choice|select|radio|checkbox)$/;
/**
 * The required parts of a form as `formText` wrote them. Null for any other text. A question that
 * takes free text or a file may ask for a line or for a day's work, so it stays unclear.
 */
export function readFormText(text: string) {
  const [head, ...rest] = text.split('\n');
  if (!head?.startsWith(FORM)) return null;
  const items = rest.flatMap((l) => {
    const m = /^- (.*) \(([\w-]+), required\)$/.exec(l);
    if (!m) return [];
    const [name, type] = [m[1]!, m[2]!];
    const usual = USUAL.test(name);
    if (usual && type !== 'file') return [];
    const what = type === 'file' ? 'attachment' : type === 'textarea' ? 'essay' : 'other';
    const obligation = usual || CHOICE.test(type) ? 'required' : 'unclear';
    return [{ what, obligation, minutes: null, paid: 'not_stated' }];
  });
  const kinds = new Map(items.map((i) => [`${i.what} ${i.obligation}`, i]));
  return { quote: head, items: [...kinds.values()] };
}
const clean = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 200);
function htmlFields(html: string): Field[] {
  const form = /<form\b[^>]*>([\s\S]*?)<\/form\s*>/i.exec(visible(html))?.[1] ?? '';
  return [...form.matchAll(/<(input|textarea|select)\b[^>]*>/gi)].flatMap(([tag, el]) => {
    const type =
      el!.toLowerCase() === 'input'
        ? (attribute(tag, 'type') ?? 'text').toLowerCase()
        : el!.toLowerCase();
    const name = clean(attribute(tag, 'name') ?? '');
    if (!name || ['hidden', 'submit', 'button'].includes(type)) return [];
    return [
      {
        name,
        type: /^[\w-]+$/.test(type) ? type : 'other',
        required: /\srequired(?=[\s=/>])/i.test(tag),
      },
    ];
  });
}
function greenhouseFields(json: unknown): Field[] {
  const list = (json as { questions?: unknown })?.questions;
  if (!Array.isArray(list)) return [];
  const TYPES: Record<string, string> = {
    input_file: 'file',
    textarea: 'textarea',
    input_text: 'text',
  };
  return list.flatMap((q: { required?: unknown; fields?: { name?: string; type?: string }[] }) => {
    // A resume may be a file or text. The first way in is the one that counts.
    const f = q.fields?.[0];
    return f?.name
      ? [
          {
            name: clean(f.name),
            type: TYPES[f.type ?? ''] ?? 'choice',
            required: q.required === true,
          },
        ]
      : [];
  });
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
        const fields = json ? greenhouseFields(JSON.parse(body)) : htmlFields(body);
        text = fields.length ? formText(fields) : '';
      } else text = type.startsWith('text/plain') ? body : pageText(body);
      return { ok: true, text, url, fetched_at: d.now().toISOString() };
    },
  };
}
