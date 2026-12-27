import { createHash } from 'node:crypto';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type Page,
  type Request,
  type Response as Answered,
} from 'playwright';
import { applications, ledger, type TenantHandle } from '@wma/db';
import { assertExternalCapability, parseAtsJobUrl } from '@wma/shared';
import { agreesBySending, buttonAgrees, type FormField } from '@wma/shared/application';
import {
  attachResumeGeneric,
  describe,
  enrichOptions,
  fillPage,
  scanPage,
  settlePage,
  THANKS_SOURCE,
  type PageScan,
  type Question,
} from '../submission/adapters/generic';
import { Exit, type Dial } from './exit';
import { formAddress } from './pages';

/**
 * Opens one application form, and sends it at most once. The page reaches its own host only, and
 * from the moment something about the owner could be typed it reaches nothing at all, except for
 * the one request the packet names. That is why "nothing was sent" can be said with certainty.
 */
const ANSWER_MS = 30_000;
const OPEN_MS = 20_000;

export class FormStop extends Error {
  constructor(readonly why: string) {
    super(why);
    this.name = 'FormStop';
  }
}

export interface ApplyDeps {
  handle: TenantHandle;
  userId: string;
  evidenceRoot: string;
  now: () => Date;
  stopped: () => boolean;
  /** Only tests set this: their own endpoint, and the hash of the one key it may have. */
  endpoint?: { dial: Dial; key: string };
}

function launch(key: string | undefined): Promise<Browser> {
  assertExternalCapability('browser_action');
  return chromium.launch({
    headless: true,
    args: [
      // It finds nothing by itself. Everything goes through the tunnel.
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ...(key ? [`--ignore-certificate-errors-spki-list=${key}`] : []),
    ],
  });
}

/** The address of the form of a verified destination. Only forms that were tried out are opened. */
export function formOf(destination: string): string {
  const job = parseAtsJobUrl(destination);
  const url = job?.ats === 'lever' ? formAddress(job) : null;
  if (!url) throw new FormStop('this kind of form is not supported');
  return url;
}

type Phase = 'reading' | 'closed' | 'sending';
/** Every request of the page goes through here. */
class Gate {
  private phase: Phase = 'reading';
  private tried = false;
  /** Set before the one request goes out, so a second one never does. */
  sent = false;
  /** What the page tried to send was not what was approved, so it was held back. */
  altered = false;
  private readonly host: string;
  private action = '';
  private isIt: (body: Buffer | null, type: string) => Promise<boolean> = async () => false;
  constructor(
    form: string,
    private readonly stopped: () => boolean,
    readonly exit: Exit,
  ) {
    this.host = new URL(form).origin;
  }
  /** Before anything is typed: nothing passes any more. */
  close() {
    this.phase = 'closed';
    this.exit.shut();
  }
  /** `isIt` sees the request as it would leave, byte for byte. */
  allow(action: string, isIt: (body: Buffer | null, type: string) => Promise<boolean>) {
    this.action = action;
    this.isIt = isIt;
    this.phase = 'sending';
    this.exit.once();
  }
  private async passes(r: Request, main: boolean): Promise<boolean> {
    const [method, url] = [r.method(), r.url()];
    if (this.stopped()) return false;
    const u = new URL(url);
    if (u.protocol === 'data:' || u.protocol === 'blob:') return this.phase === 'reading';
    if (!main || u.origin !== this.host) return false;
    if (this.phase === 'reading') return method === 'GET';
    if (this.phase === 'closed') return false;
    if (this.tried || method !== 'POST' || url !== this.action) return false;
    // The first one is the only one, whether it passes or not.
    this.tried = true;
    const ok = await this.isIt(r.postDataBuffer(), r.headers()['content-type'] ?? '').catch(
      () => false,
    );
    if (!ok) this.altered = true;
    // It may have been stopped, or given up on, while the body was read.
    if (!ok || this.stopped() || (this.phase as Phase) !== 'sending') return false;
    this.sent = true;
    return true;
  }
  async guard(context: BrowserContext, page: Page): Promise<void> {
    await context.routeWebSocket(/.*/, (ws) => ws.close());
    await context.route('**/*', async (route) => {
      const r = route.request();
      let main = false;
      try {
        main = r.frame().page() === page;
      } catch {
        // A worker or a page that is still opening: not ours.
      }
      if (await this.passes(r, main)) await route.continue().catch(() => undefined);
      else await route.abort('blockedbyclient').catch(() => undefined);
    });
    // Playwright does not ask again for a redirect, which could carry the form somewhere else.
    const cdp = await context.newCDPSession(page);
    cdp.on('Fetch.requestPaused', (e) => {
      const status = e.responseStatusCode ?? 0;
      const to = e.responseHeaders?.find((h) => h.name.toLowerCase() === 'location')?.value;
      let ok = true;
      if (status >= 300 && status < 400 && to) {
        const next = URL.canParse(to, e.request.url) ? new URL(to, e.request.url) : null;
        const drops = e.request.method === 'GET' || [301, 302, 303].includes(status);
        ok = next?.origin === this.host && drops && (this.phase === 'reading' || this.sent);
      }
      void cdp
        .send(
          ok ? 'Fetch.continueRequest' : 'Fetch.failRequest',
          ok
            ? { requestId: e.requestId }
            : ({ requestId: e.requestId, errorReason: 'BlockedByClient' } as never),
        )
        .catch(() => undefined);
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*', requestStage: 'Response' }] });
  }
}

/** Ways out of a page that no request rule sees. */
const NO_SIDE_DOORS = `for (const n of ['RTCPeerConnection','webkitRTCPeerConnection','WebTransport','Worker','SharedWorker'])
  Object.defineProperty(window, n, { value: undefined, writable: false, configurable: false });`;

/**
 * What the scan does not list: where it goes, everything it would send, and every passage of the
 * page that can be read, since agreement by sending is often written outside the form.
 */
const AROUND = `(() => {
  const button = document.querySelector('[data-wma-nav="submit"]');
  const form = button && (button.form || button.closest('form'));
  if (!form) return null;
  const lines = (v) => String(v).replace(/\\r\\n?/g, '\\n');
  const known = new Set(document.querySelectorAll('[data-wma-c]'));
  const sends = (e) => {
    if (!e.name || e.matches(':disabled') || ['submit','button','reset','image'].includes(e.type)) return [];
    if (e.type === 'checkbox' || e.type === 'radio') return e.checked ? [e.value] : [];
    if (e.type === 'select-one' || e.type === 'select-multiple')
      return [...e.selectedOptions].filter((o) => !o.matches(':disabled')).map((o) => o.value);
    if (e.type === 'file') return e.files.length ? [...e.files].map((f) => f.name) : [''];
    return 'value' in e ? [lines(e.value)] : [];
  };
  let data;
  try { data = new FormData(form, button); } catch { data = new FormData(form); }
  const all = [...data].map(([k, v]) => [k, typeof v === 'string' ? lines(v) : v.name === 'blob' && !v.size ? '' : v.name]);
  const left = all.slice();
  const hidden = [];
  let altered = false;
  for (const e of form.elements) {
    if (!('name' in e) || e.tagName === 'FIELDSET' || e.tagName === 'OUTPUT' || e.tagName === 'OBJECT') continue;
    const mine = sends(e);
    for (const v of mine) {
      const at = left.findIndex((x) => x[0] === e.name && x[1] === v);
      if (at < 0) altered = true;
      else left.splice(at, 1);
      if (!known.has(e)) hidden.push({ name: e.name, value: v });
    }
    // Not set now, and not on the list of questions either.
    if (!mine.length && !known.has(e) && e.name && !['submit','button','reset','image'].includes(e.type))
      hidden.push({ name: e.name, value: null });
  }
  for (const [name, value] of left) hidden.push({ name, value });

  const passages = [];
  let words = '';
  const end = () => { const t = words.replace(/\\s+/g, ' ').trim(); if (t) passages.push(t); words = ''; };
  const walk = (n) => {
    if (n.nodeType === 3) { words += n.data; return; }
    if (n.nodeType !== 1 || n === button) return;
    if (['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','SELECT','TEXTAREA','INPUT'].includes(n.tagName)) return;
    if (n.tagName === 'BR') { words += ' '; return; }
    const css = getComputedStyle(n);
    if (css.display === 'none') return;
    // The words of a question stand alone. Labels are inline, so they would run into each other.
    const apart = !/^(inline|contents)/.test(css.display) || (n.tagName === 'LABEL' && known.has(n.control));
    if (apart) end();
    if (n.tagName === 'IMG') words += ' ' + (n.alt || '') + ' ';
    for (const c of (n.shadowRoot || n).childNodes) walk(c);
    if (apart) end();
  };
  walk(document.body);
  end();
  const named = (button.getAttribute('aria-labelledby') || '') + ' ' + (button.getAttribute('aria-describedby') || '');
  const send = button.getAttribute('formaction') ? button.formAction : form.getAttribute('action') ? form.action : location.href.split('#')[0];
  return {
    action: String(send),
    method: String(button.getAttribute('formmethod') || form.method).toUpperCase(),
    button: [button.innerText, button.value, button.getAttribute('aria-label'), button.title,
      ...[...button.querySelectorAll('img')].map((i) => i.alt),
      ...named.split(/\\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent)]
      .filter(Boolean).join(' ').replace(/\\s+/g, ' ').trim(),
    all, hidden, altered, passages,
    controls: [...form.elements].filter((e) => known.has(e)).map((e) => [
      e.name, e.type, e.required, e.matches(':disabled'),
      e.type === 'checkbox' || e.type === 'radio' ? e.value : null,
      e.options ? [...e.options].map((o) => [o.value, o.text, o.disabled]) : null,
    ]),
  };
})()`;
interface Around {
  action: string;
  method: string;
  button: string;
  /** Every pair the form would send now. A file is given by its name. */
  all: [string, string][];
  hidden: applications.ReadForm['hidden'];
  /** A script of the page takes out or changes what its own fields hold. */
  altered: boolean;
  passages: string[];
  controls: unknown[];
}

const CHALLENGE =
  '[data-sitekey],[class*=captcha i],[id*=captcha i],[name*=captcha i],[name*=turnstile i],iframe[src*=captcha i],iframe[src*=challenge i],script[src*=captcha i],script[src*=turnstile i]';
const AGREES = /consent|agree|terms|gdpr|privacy|signature|certif|arbitrat|waive/i;
/** The page as it is now, without touching it. `asks` is all that may not change once approved. */
interface Look {
  scan: PageScan;
  around: Around;
  notices: string[];
  asks: string;
}
const fieldOf = (q: Question): FormField => {
  const d: FormField & { classification?: unknown } = { ...describe(q) };
  delete d.classification;
  return d;
};
async function look(page: Page, url: string): Promise<Look> {
  // Its frame cannot load here, so any trace of it counts.
  if (await page.locator(CHALLENGE).count())
    throw new FormStop('the form asks to prove a person is there');
  const scan = await scanPage(page);
  if (scan.steps.count > 1) throw new FormStop('the form has several steps');
  const around = (await page.evaluate(AROUND)) as Around | null;
  if (!around || !scan.submit) throw new FormStop('no form with a button to send it was found');
  if (around.method !== 'POST' || new URL(around.action).origin !== new URL(url).origin)
    throw new FormStop('the form does not send to its own site');
  if (around.altered) throw new FormStop('the page changes what its form sends');
  const fields = scan.questions.map(fieldOf);
  const choices = fields
    .filter((f) => f.type === 'checkbox' || f.type === 'radio' || f.type === 'select')
    .flatMap((f) => [f.label, ...(f.options ?? [])]);
  const notices = around.passages.filter((p) => agreesBySending(p, choices));
  if (buttonAgrees(around.button)) notices.push(around.button);
  const { action, method, button, hidden, controls } = around;
  const asks = JSON.stringify({ fields, notices, action, method, button, hidden, controls });
  return { scan, around, notices, asks };
}

/** The form as it asks, without typing anything. */
async function readPage(
  page: Page,
  url: string,
): Promise<{ form: applications.ReadForm; asks: string }> {
  const { scan, around, notices, asks } = await look(page, url);
  const fields = (await enrichOptions(page, scan)).questions.map(fieldOf);
  const agreed = (id: string, label: string): FormField => ({
    id,
    label,
    type: 'checkbox',
    required: true,
    maxLength: null,
    agrees: true,
  });
  // Agreeing by pressing the button, or in a part nobody sees, is agreeing all the same.
  notices.forEach((n, i) => fields.push(agreed(`wma:notice:${i}`, n.slice(0, 1000))));
  for (const { name } of around.hidden)
    if (AGREES.test(name))
      fields.push(
        agreed(`wma:hidden:${name}`, `Consent set by the page without showing it (${name})`),
      );
  return { form: { url, action: around.action, fields, hidden: around.hidden }, asks };
}

async function withForm<T>(
  d: ApplyDeps,
  url: string,
  fn: (page: Page, gate: Gate) => Promise<T>,
): Promise<T> {
  assertExternalCapability('external_read');
  const browser = await launch(d.endpoint?.key);
  const exit = await Exit.open(new URL(url).hostname, d.endpoint?.dial);
  try {
    const context = await browser.newContext({
      proxy: { server: exit.address },
      serviceWorkers: 'block',
      acceptDownloads: false,
      locale: 'en-US',
      viewport: { width: 1280, height: 900 },
    });
    await context.addInitScript(NO_SIDE_DOORS);
    const page = await context.newPage();
    const gate = new Gate(url, d.stopped, exit);
    await gate.guard(context, page);
    const res = await page
      .goto(url, { waitUntil: 'domcontentloaded', timeout: OPEN_MS })
      .catch(() => null);
    if (d.stopped()) throw new FormStop('stopped');
    if (!res || res.status() !== 200 || page.url() !== url)
      throw new FormStop('the form could not be opened');
    await settlePage(page);
    return await fn(page, gate);
  } finally {
    await browser.close().catch(() => undefined);
    await exit.close();
  }
}

/** Reads the form of a verified destination. Nothing is typed. */
export function readForm(d: ApplyDeps, destination: string): Promise<applications.ReadForm> {
  if (d.stopped()) throw new FormStop('stopped');
  const url = formOf(destination);
  return withForm(d, url, async (page) => (await readPage(page, url)).form);
}

const flat = (s: string) => s.replace(/\s+/g, ' ').trim();
const empty = (q: Question) =>
  q.current === false ||
  q.current === '' ||
  (Array.isArray(q.current) && q.current.length === 0) ||
  (q.kind === 'select' && q.currentValue === '');
/** Whether the page holds the packet, all of it and nothing else, right before it is sent. */
async function holds(page: Page, scan: PageScan, b: applications.PacketBody): Promise<boolean> {
  const entries = new Map(b.entries.map((e) => [e.field_id, e]));
  for (const q of scan.questions) {
    const e = entries.get(q.id);
    entries.delete(q.id);
    if (q.kind === 'file') {
      const files = (await page.evaluate(
        `[...(document.querySelector('[data-wma-c="${q.members[0]!.ref}"]').files || [])].map((f) => f.name)`,
      )) as string[];
      if (files.join('\n') !== (e ? b.resume.display_name : '')) return false;
      continue;
    }
    if (!e) {
      if (!empty(q)) return false;
      continue;
    }
    const want = Array.isArray(e.value) ? e.value : [e.value ?? ''];
    const lone = q.kind === 'checkbox' && q.current === true;
    const now = lone ? want : Array.isArray(q.current) ? q.current : [String(q.current)];
    if (now.map(flat).join('\n') !== want.map(flat).join('\n')) return false;
  }
  return entries.size === 0;
}

/** Whether a request carries exactly these pairs, and as its only file the approved resume. */
async function carries(
  body: Buffer | null,
  type: string,
  pairs: [string, string][],
  resumeSha256: string,
): Promise<boolean> {
  if (!body) return false;
  const form = await new Response(new Uint8Array(body), {
    headers: { 'content-type': type },
  }).formData();
  let files = 0;
  const got: string[] = [];
  for (const [k, v] of form) {
    if (typeof v !== 'string' && v.size) {
      files++;
      const bytes = Buffer.from(await v.arrayBuffer());
      if (createHash('sha256').update(bytes).digest('hex') !== resumeSha256) return false;
    }
    const said = typeof v === 'string' ? v.replace(/\r\n?/g, '\n') : v.size ? v.name : '';
    got.push(JSON.stringify([k, said]));
  }
  const want = pairs.map((p) => JSON.stringify(p));
  return files === 1 && got.sort().join('\n') === want.sort().join('\n');
}

const NUMBER =
  /\b(?:application|confirmation|reference|receipt)\s*(?:number|id|code|no\.?|#)\s*[:#]?\s*((?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,39})\b/gi;
/** Words that take a confirmation back, put it off, or bring other jobs into the page. */
const BUT =
  /\b(?:not|cannot|\w+n['’]t|unable|fail(?:s|ed|ure)?|errors?|problems?|wrong|incomplete|invalid|missing|required|reject\w*|expired|closed|already|duplicate|unfortunately|sorry|pending|draft|try again|(?:similar|other|related|recommended|more|open) (?:jobs|roles|positions|openings))\b/i;
const NOT_YET = /\b(?:if|once|when|until|unless|before|after|will|would|should|may|please)\b/i;
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * What the site answered to this one request. A status, a thank-you or a title says little on its
 * own. It counts when the page says that the application was received, names this posting and no
 * other, gives one number, and says nothing that speaks against it. Everything else stays open.
 * `before` is what the page of the form said: words that were there already confirm nothing.
 */
export function readAnswer(
  text: string,
  b: Pick<applications.PacketBody, 'title' | 'employer'>,
  before = '',
): { receipt_id: string; text: string } | null {
  if (BUT.test(text)) return null;
  const lines = text.split(/\n+/).map(flat).filter(Boolean);
  const old = flat(before).toLowerCase();
  const numbers = new Set([...text.matchAll(NUMBER)].map((m) => m[1]!));
  const [receipt_id] = numbers;
  if (numbers.size !== 1 || old.includes(receipt_id!.toLowerCase())) return null;

  // The title as a whole. "Senior Tools Engineer" or "Tools Engineer II" is another job.
  const title = literal(flat(b.title));
  const at = `(?:\\s+(?:at|with)\\s+${literal(flat(b.employer))})?`;
  const whole = new RegExp(
    `(?:^|[.!?:]\\s+|["“]|\\b(?:for|to|as|of)\\s+(?:the\\s+|our\\s+)?["“]?)${title}["”]?(?:\\s+(?:position|role|job|opening))?${at}(?=\\s*$|[.!?](?:\\s|$)|["”]|\\s+(?:has|was|is)\\b)`,
    'gi',
  );
  const count = (s: string, re: RegExp) => [...s.matchAll(re)].length;
  const names = lines.map((l) => count(l, whole));
  if (!names.some(Boolean)) return null;
  if (lines.some((l, i) => count(l, new RegExp(title, 'gi')) !== names[i])) return null;

  const object = new RegExp(
    `^\\s*(?:(?:for|to|as)\\s+(?!(?:the\\s+|our\\s+)?["“]?${title}|(?:this|the|our)\\s+(?:position|role|job|opening)\\b|${literal(flat(b.employer))}))`,
    'i',
  );
  const thanks: number[] = [];
  for (const [i, line] of lines.entries())
    for (const m of line.matchAll(new RegExp(THANKS_SOURCE, 'gi'))) {
      const from = Math.max(
        0,
        ...[...line.slice(0, m.index).matchAll(/[.!?]\s+/g)].map((x) => x.index + x[0].length),
      );
      const rest = line.slice(m.index + m[0].length);
      // Said of another job, or only about what comes later.
      if (object.test(rest)) return null;
      if (NOT_YET.test(line.slice(from, m.index + m[0].length))) return null;
      if (old.includes(flat(line).toLowerCase())) return null;
      thanks.push(i);
    }
  if (!thanks.length) return null;
  // Kept as the site wrote it, with everything between: the confirmation, the title, the number.
  const marks = [
    ...thanks,
    ...names.flatMap((n, i) => (n ? [i] : [])),
    ...lines.flatMap((l, i) => (l.includes(receipt_id!) ? [i] : [])),
  ];
  const kept = lines.slice(Math.min(...marks), Math.max(...marks) + 1);
  const said = kept.join('\n');
  if (kept.length > 12 || said.length > 2000) return null;
  return { receipt_id: receipt_id!, text: said };
}
/** Answers that mean the site did not take it. Anything else leaves it open. */
const NOT_TAKEN = new Set([400, 401, 403, 404, 405, 410, 413, 415, 422]);

export interface Sent {
  attempt: string;
  state: applications.AttemptState;
  detail: string | null;
}
export async function sendApplication(
  d: ApplyDeps,
  input: { authorization_id: string; per_day: number },
): Promise<Sent> {
  if (d.stopped()) throw new FormStop('stopped');
  assertExternalCapability('job_board_write');
  const { handle: h, userId } = d;
  const a = await applications.reserve(h, userId, input, d);
  const b = a.packet.body;
  const settle = async (s: applications.Settlement): Promise<Sent> => {
    const state = await applications.settle(h, userId, a.id, s, d);
    let detail = 'because' in s ? s.because : null;
    if (state === 'acknowledged')
      // It is received either way. The next run files what is missing.
      await applications.fileReceipt(h, userId, d.evidenceRoot, a.id, d).catch(() => {
        detail = 'its receipt could not be filed yet';
      });
    return { attempt: a.id, state, detail };
  };
  const nothingLeft = (why: string) =>
    settle({ state: 'not_sent', because: why, no_request_left: true });
  let gate: Gate | null = null;
  try {
    if (formOf(b.destination) !== b.form.url)
      throw new FormStop('the form is not the one of this posting');
    const resume = await resumeBytes(d, b);
    const answer = await withForm(d, b.form.url, async (page, g) => {
      gate = g;
      const { form, asks } = await readPage(page, b.form.url);
      if (applications.formSha256(form) !== b.form.sha256)
        throw new FormStop('the form is not the one that was approved');
      if (d.stopped()) throw new FormStop('stopped');
      // From here nothing leaves. Only then is it on record, and only then is anything typed.
      g.close();
      await applications.begin(h, userId, a.id, a.token, d);
      const values = Object.fromEntries(
        b.entries.flatMap((e) => (e.value === null ? [] : [[e.field_id, e.value]])),
      );
      if ((await fillPage(page, values)).length)
        throw new FormStop('the form did not take a value');
      await attachResumeGeneric(page, undefined, {
        filename: b.resume.display_name,
        bytes: resume,
      });
      await settlePage(page);
      // The whole form is read again: what it asks, what it says, and what it would send.
      const now = await look(page, b.form.url);
      if (now.asks !== asks) throw new FormStop('the form changed while it was filled in');
      if (now.around.action !== b.form.action || !(await holds(page, now.scan, b)))
        throw new FormStop('the form does not hold what was approved');
      if (d.stopped()) throw new FormStop('stopped');
      const theOne = (r: Request) => r.method() === 'POST' && r.url() === b.form.action;
      const answered = Promise.race([
        page.waitForResponse((r) => theOne(r.request()), { timeout: ANSWER_MS }),
        page
          .waitForEvent('requestfailed', { predicate: theOne, timeout: ANSWER_MS })
          .then(() => null),
      ]).catch(() => null);
      // The answer has to be a new page that came from this request, not one that was here before.
      const start = (r: Request): Request => {
        const from = r.redirectedFrom();
        return from ? start(from) : r;
      };
      let last: Answered | null = null;
      page.on('response', (r) => {
        if (r.request().isNavigationRequest() && theOne(start(r.request()))) last = r;
      });
      const before = await visible(page);
      const old = await page.evaluateHandle('document');
      const fresh = () =>
        page
          .evaluate((o) => o !== (globalThis as unknown as { document: unknown }).document, old)
          .catch(() => true);
      g.allow(b.form.action, (body, type) => carries(body, type, now.around.all, b.resume.sha256));
      // Once. Whatever happens next, it is not pressed again.
      await page
        .locator('[data-wma-nav="submit"]')
        .click({ timeout: 5_000, noWaitAfter: true })
        .catch(() => undefined);
      for (let i = 0; i < 50 && !g.sent && !g.altered; i++)
        await new Promise((r) => setTimeout(r, 100));
      if (!g.sent) {
        // No request can pass any more, and none did.
        g.close();
        throw new FormStop(
          g.altered
            ? 'the page tried to send something else than was approved'
            : 'the form did not send anything',
        );
      }
      const res = await answered;
      if (res) g.exit.answered();
      if (!res) return null;
      const status = res.status();
      const nothing = { status, text: '', before };
      if (NOT_TAKEN.has(status) || !res.request().isNavigationRequest()) return nothing;
      for (let i = 0; i < 100 && !(await fresh()); i++)
        await new Promise((r) => setTimeout(r, 100));
      if (!(await fresh())) return nothing;
      await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined);
      await page.waitForLoadState('load', { timeout: 5_000 }).catch(() => undefined);
      const shown = last as Answered | null;
      if (!shown?.ok() || page.url().split('#')[0] !== shown.url().split('#')[0]) return nothing;
      return { status, text: await visible(page), before };
    });
    if (!answer) return settle({ state: 'unknown', because: 'sent, but no answer came' });
    if (NOT_TAKEN.has(answer.status))
      return settle({ state: 'refused', because: `the site answered ${answer.status}` });
    const said = answer.status < 400 ? readAnswer(answer.text, b, answer.before) : null;
    if (!said)
      return settle({ state: 'unknown', because: 'sent, but the answer does not prove receipt' });
    return settle({
      state: 'acknowledged',
      receipt: {
        attempt_id: a.id,
        posting_key: b.posting_key,
        destination: b.destination,
        via: 'response',
        at: d.now().toISOString(),
        ...said,
      },
    });
  } catch (e) {
    const sent = (gate as Gate | null)?.sent === true;
    // A name only: a message could carry something that was typed.
    const why =
      e instanceof FormStop
        ? e.why
        : e instanceof applications.ApplicationRefusedError
          ? e.code
          : `failed (${(e as Error).name})`;
    if (sent) return settle({ state: 'unknown', because: `sent, then ${why}` });
    return nothingLeft(why);
  }
}

const visible = async (page: Page) =>
  (await page.evaluate('document.body.innerText').catch(() => '')) as string;

async function resumeBytes(d: ApplyDeps, b: applications.PacketBody): Promise<Buffer> {
  const f = await ledger.openEvidence(d.handle, d.userId, d.evidenceRoot, b.resume.evidence_id, d);
  const parts: Uint8Array[] = [];
  for await (const p of f.stream) parts.push(p as Uint8Array);
  const bytes = Buffer.concat(parts);
  if (createHash('sha256').update(bytes).digest('hex') !== b.resume.sha256)
    throw new FormStop('the resume is not the one that was approved');
  return bytes;
}
