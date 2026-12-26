import { createHash } from 'node:crypto';
import { chromium, type Browser, type BrowserContext, type Page, type Request } from 'playwright';
import { applications, ledger, type TenantHandle } from '@wma/db';
import { assertExternalCapability, parseAtsJobUrl } from '@wma/shared';
import { asksConsent, type FormField } from '@wma/shared/application';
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
  /** Set before the one request goes out, so a second one never does. */
  sent = false;
  private readonly host: string;
  private action = '';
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
  allow(action: string) {
    this.action = action;
    this.phase = 'sending';
    this.exit.once();
  }
  private passes(method: string, url: string, main: boolean): boolean {
    if (this.stopped()) return false;
    const u = new URL(url);
    if (u.protocol === 'data:' || u.protocol === 'blob:') return this.phase === 'reading';
    if (!main || u.origin !== this.host) return false;
    if (this.phase === 'reading') return method === 'GET';
    if (this.phase === 'closed') return false;
    if (!this.sent && method === 'POST' && url === this.action) {
      this.sent = true;
      return true;
    }
    return false;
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
      if (this.passes(r.method(), r.url(), main)) await route.continue().catch(() => undefined);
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

/** What the scan does not list: where it goes, hidden parts, and agreement by sending. */
const AROUND = `(() => {
  const button = document.querySelector('[data-wma-nav="submit"]');
  const form = button && (button.form || button.closest('form'));
  if (!form) return null;
  const shown = (e) => e.getClientRects().length > 0;
  const set = (e) => e.name && !e.disabled && !['submit','button','reset','image','file'].includes(e.type);
  const known = new Set([...document.querySelectorAll('[data-wma-c]')]);
  const hidden = [...form.elements].filter((e) => set(e) && !known.has(e) && (e.type === 'hidden' || !shown(e)));
  const text = (form.innerText || '').replace(/\\s+/g, ' ');
  const send = button.getAttribute('formaction') ? button.formAction : form.getAttribute('action') ? form.action : location.href.split('#')[0];
  return {
    action: String(send),
    method: String(button.getAttribute('formmethod') || form.method).toUpperCase(),
    hidden: hidden.map((e) => e.name),
    notices: text.match(/\\bby (?:checking|clicking|submitting|signing|applying|sending|continuing|pressing)\\b[^.!?]*/gi) || [],
  };
})()`;
interface Around {
  action: string;
  method: string;
  hidden: string[];
  notices: string[];
}

const CHALLENGE =
  '[data-sitekey],[class*=captcha i],[id*=captcha i],[name*=captcha i],[name*=turnstile i],iframe[src*=captcha i],iframe[src*=challenge i],script[src*=captcha i],script[src*=turnstile i]';
const AGREES = /consent|agree|terms|gdpr|privacy|signature|certif|arbitrat|waive/i;
/** The form as it asks, without typing anything. */
async function readPage(page: Page, url: string): Promise<applications.ReadForm> {
  // Its frame cannot load here, so any trace of it counts.
  if (await page.locator(CHALLENGE).count())
    throw new FormStop('the form asks to prove a person is there');
  let scan = await scanPage(page);
  if (scan.steps.count > 1) throw new FormStop('the form has several steps');
  scan = await enrichOptions(page, scan);
  const around = (await page.evaluate(AROUND)) as Around | null;
  if (!around || !scan.submit) throw new FormStop('no form with a button to send it was found');
  if (around.method !== 'POST' || new URL(around.action).origin !== new URL(url).origin)
    throw new FormStop('the form does not send to its own site');
  const fields = scan.questions.map((q): FormField => {
    const d: FormField & { classification?: unknown } = { ...describe(q) };
    delete d.classification;
    return d;
  });
  const agreed = (id: string, label: string): FormField => ({
    id,
    label,
    type: 'checkbox',
    required: true,
    maxLength: null,
  });
  // Agreeing by pressing the button, or in a part nobody sees, is agreeing all the same.
  for (const n of around.notices)
    if (asksConsent({ label: n })) fields.push(agreed('wma:notice', n.trim().slice(0, 300)));
  for (const n of around.hidden)
    fields.push(
      AGREES.test(n)
        ? agreed(`wma:hidden:${n}`, `Consent set by the page without showing it (${n})`)
        : {
            id: `wma:hidden:${n}`,
            label: `Hidden: ${n}`,
            type: 'text',
            required: false,
            maxLength: null,
          },
    );
  return { url, action: around.action, fields };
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
  return withForm(d, url, (page) => readPage(page, url));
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

const NUMBER =
  /\b(?:application|confirmation|reference|receipt)\s*(?:number|id|code|no\.?|#)\s*[:#]?\s*((?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]{3,39})\b/i;
/**
 * What the site answered to this one request. A status, a thank-you or a title says little on its
 * own. It counts when the answer says it was received, names the posting and gives it a number.
 */
export function readAnswer(
  text: string,
  b: Pick<applications.PacketBody, 'title' | 'entries'>,
): { receipt_id: string; text: string } | null {
  const t = flat(text);
  const thanks = new RegExp(THANKS_SOURCE, 'i').exec(t);
  const number = NUMBER.exec(t);
  if (!thanks || !number || !t.toLowerCase().includes(flat(b.title).toLowerCase())) return null;
  return { receipt_id: number[1]!, text: `${thanks[0]}. ${number[0]}. ${flat(b.title)}` };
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
    if (state === 'acknowledged')
      await applications.fileReceipt(h, userId, d.evidenceRoot, a.id, d);
    return { attempt: a.id, state, detail: 'because' in s ? s.because : null };
  };
  const nothingLeft = (why: string) =>
    settle({ state: 'not_sent', because: why, no_request_left: true });
  let gate: Gate | null = null;
  try {
    const resume = await resumeBytes(d, b);
    const answer = await withForm(d, b.form.url, async (page, g) => {
      gate = g;
      const form = await readPage(page, b.form.url);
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
      const now = await scanPage(page);
      const around = (await page.evaluate(AROUND)) as Around | null;
      if (around?.action !== b.form.action || !(await holds(page, now, b)))
        throw new FormStop('the form does not hold what was approved');
      if (d.stopped()) throw new FormStop('stopped');
      const theOne = (r: Request) => r.method() === 'POST' && r.url() === b.form.action;
      const answered = Promise.race([
        page.waitForResponse((r) => theOne(r.request()), { timeout: ANSWER_MS }),
        page
          .waitForEvent('requestfailed', { predicate: theOne, timeout: ANSWER_MS })
          .then(() => null),
      ]).catch(() => null);
      g.allow(b.form.action);
      // Once. Whatever happens next, it is not pressed again.
      await page
        .locator('[data-wma-nav="submit"]')
        .click({ timeout: 5_000, noWaitAfter: true })
        .catch(() => undefined);
      for (let i = 0; i < 50 && !g.sent; i++) await new Promise((r) => setTimeout(r, 100));
      if (!g.sent) {
        // No request can pass any more, and none did.
        g.close();
        throw new FormStop('the form did not send anything');
      }
      const res = await answered;
      if (res) g.exit.answered();
      if (!res) return null;
      const status = res.status();
      if (NOT_TAKEN.has(status)) return { status, text: '' };
      await page.waitForLoadState('domcontentloaded', { timeout: 10_000 }).catch(() => undefined);
      await page.waitForLoadState('load', { timeout: 5_000 }).catch(() => undefined);
      const text = (await page.evaluate('document.body.innerText').catch(() => '')) as string;
      return { status, text };
    });
    if (!answer) return settle({ state: 'unknown', because: 'sent, but no answer came' });
    if (NOT_TAKEN.has(answer.status))
      return settle({ state: 'refused', because: `the site answered ${answer.status}` });
    const said = answer.status < 400 ? readAnswer(answer.text, b) : null;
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

async function resumeBytes(d: ApplyDeps, b: applications.PacketBody): Promise<Buffer> {
  const f = await ledger.openEvidence(d.handle, d.userId, d.evidenceRoot, b.resume.evidence_id, d);
  const parts: Uint8Array[] = [];
  for await (const p of f.stream) parts.push(p as Uint8Array);
  const bytes = Buffer.concat(parts);
  if (createHash('sha256').update(bytes).digest('hex') !== b.resume.sha256)
    throw new FormStop('the resume is not the one that was approved');
  return bytes;
}
