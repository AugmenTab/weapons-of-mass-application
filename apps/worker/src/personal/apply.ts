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
import {
  agreesBySending,
  asksConsent,
  buttonAgrees,
  type FormField,
} from '@wma/shared/application';
import {
  attachResumeGeneric,
  describe,
  enrichOptions,
  fillPage,
  scanPage,
  settlePage,
  type PageScan,
  type Question,
} from '../submission/adapters/generic';
import { SHOWN_OPTION } from '../submission/adapters/scan-script';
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
    // Being asked to end is handled in signals.ts. Otherwise the browser would go first, in the
    // middle of a request that is already on its way.
    handleSIGTERM: false,
    handleSIGINT: false,
    handleSIGHUP: false,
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
  /** Settled once the first request was let go or held back. */
  private decided: Promise<unknown> = Promise.resolve();
  /** Set before the one request goes out, so a second one never does. */
  sent = false;
  /** What the page tried to send was not what was approved, so it was held back. */
  altered = false;
  /** Why the last question before it leaves was answered with no. */
  withheld: Error | null = null;
  private readonly host: string;
  private action = '';
  private isIt: (body: Buffer | null, type: string) => Promise<boolean> = async () => false;
  private mayLeave: () => Promise<void> = async () => undefined;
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
  /**
   * `isIt` sees the request as it would leave, byte for byte. `mayLeave` is asked after that, as the
   * last thing, and throws when the owner took it back or its time is over.
   */
  allow(
    action: string,
    isIt: (body: Buffer | null, type: string) => Promise<boolean>,
    mayLeave: () => Promise<void>,
  ) {
    this.mayLeave = mayLeave;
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
    if (this.tried) {
      // Refusing a second one can end the page, and with it the first while that is looked at.
      await this.decided;
      return false;
    }
    if (method !== 'POST' || url !== this.action) return false;
    // The first one is the only one, whether it passes or not.
    this.tried = true;
    const first = this.first(r);
    this.decided = first;
    return first;
  }
  private async first(r: Request): Promise<boolean> {
    const ok = await this.isIt(r.postDataBuffer(), r.headers()['content-type'] ?? '').catch(
      () => false,
    );
    if (!ok) this.altered = true;
    else await this.mayLeave().catch((e: Error) => (this.withheld = e));
    // It may have been stopped, or given up on, while the body was read.
    if (!ok || this.withheld || this.stopped() || this.phase !== 'sending') return false;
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
 * The text of a page by passage. `own` are elements whose words belong to a control. `strict` is for
 * an answer: there, what a reader does not see or this cannot read is named, so it is not overlooked.
 */
const PASSAGES = `(skip, own, strict) => {
  const out = [];
  let all = '', rest = '', depth = 0;
  const flat = (t) => t.replace(/\\s+/g, ' ').trim();
  const say = (t) => { all += t; rest += depth ? ' ' : t; };
  const end = () => { if (flat(all)) out.push({ all: flat(all), rest: flat(rest) }); all = rest = ''; };
  const alone = (t) => { end(); say(t); end(); };
  const drawn = (n, at) => {
    const c = getComputedStyle(n, at).content;
    if (/^".*[a-z].*"$/i.test(c)) say(' ' + c.slice(1, -1) + ' ');
  };
  const walk = (n) => {
    if (n.nodeType === 3) {
      if (strict && n.data.trim() && n.parentElement &&
        !n.parentElement.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true }))
        return alone('(not shown) ' + n.data);
      return say(n.data);
    }
    if (n.nodeType !== 1 || n === skip) return;
    const tag = n.tagName.toUpperCase();
    if (['SCRIPT','STYLE','NOSCRIPT','TEMPLATE'].includes(tag)) return;
    const css = getComputedStyle(n);
    if (css.display === 'none') return;
    if (['SELECT','TEXTAREA','INPUT'].includes(tag)) { if (strict) alone('(a field)'); return; }
    if (['IFRAME','OBJECT','EMBED','CANVAS'].includes(tag)) { if (strict) alone('(a frame)'); return; }
    if (tag === 'BR') return strict ? end() : say(' ');
    // The words of a question stand alone. Labels are inline, so they would run into each other.
    const apart = !/^(inline|contents)/.test(css.display) || (tag === 'LABEL' && n.control);
    const mine = own.has(n);
    if (apart) end();
    if (mine) depth++;
    drawn(n, '::before');
    if (tag === 'IMG') say(' ' + (n.alt || '') + ' ');
    for (const c of (n.shadowRoot || n).childNodes) walk(c);
    drawn(n, '::after');
    if (mine) depth--;
    if (apart) end();
  };
  walk(document.body);
  end();
  return out;
}`;

/**
 * What the scan does not list: where it goes, everything it would send, and every passage of the
 * page that can be read, since agreement by sending is often written outside the form. `ticks` are choices that say by
 * themselves whether they are an agreement, and are left empty or stop the application.
 */
const AROUND = `((ticks) => {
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

  const chosen = new Set(ticks.map((n) => document.querySelector('[data-wma-c="' + n + '"]')).filter(Boolean));
  const own = new Set();
  const named = (e) => (e.getAttribute('aria-labelledby') || '').split(/\\s+/).filter(Boolean)
    .map((id) => document.getElementById(id)).filter(Boolean);
  for (const c of chosen) {
    for (const l of c.labels || []) own.add(l);
    const group = c.closest('[role=group],[role=radiogroup]');
    for (const e of [c, group]) if (e) for (const l of named(e)) own.add(l);
    // The heading of a group is theirs when nothing else is asked in it.
    const set = c.closest('fieldset');
    if (set && [...known].every((k) => !set.contains(k) || chosen.has(k)))
      for (const l of set.children) if (l.tagName === 'LEGEND') own.add(l);
  }
  const passages = (${PASSAGES})(button, own, false);
  const about = (button.getAttribute('aria-labelledby') || '') + ' ' + (button.getAttribute('aria-describedby') || '');
  const send = button.getAttribute('formaction') ? button.formAction : form.getAttribute('action') ? form.action : location.href.split('#')[0];
  return {
    action: String(send),
    method: String(button.getAttribute('formmethod') || form.method).toUpperCase(),
    button: [button.innerText, button.value, button.getAttribute('aria-label'), button.title,
      ...[...button.querySelectorAll('img')].map((i) => i.alt),
      ...about.split(/\\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent)]
      .filter(Boolean).join(' ').replace(/\\s+/g, ' ').trim(),
    all, hidden, altered, passages,
    controls: [...form.elements].filter((e) => known.has(e)).map((e) => ({
      ref: Number(e.getAttribute('data-wma-c')),
      required: !!e.required,
      blank: sends(e),
      // In the words of the page. A ticked box is set whatever it sends, and two options may send
      // the same, so neither can be told from the value.
      set: e.type === 'checkbox' || e.type === 'radio' ? (e.checked ? [''] : [])
        : e.selectedOptions ? [...e.selectedOptions].filter((o) => !o.matches(':disabled') && o.value).map((o) => ${SHOWN_OPTION}(o) || 'an option without words')
        : sends(e).filter(Boolean),
      name: e.name || '', type: e.type || '', on: !e.matches(':disabled'),
      value: e.type === 'checkbox' || e.type === 'radio' ? e.value : null,
      options: e.options ? [...e.options].map((o) => ({ label: ${SHOWN_OPTION}(o), value: o.value, on: !o.matches(':disabled') })) : null,
    })),
  };
})`;
interface Around {
  action: string;
  method: string;
  button: string;
  /** Every pair the form would send now. A file is given by its name. */
  all: [string, string][];
  hidden: applications.ReadForm['hidden'];
  /** A script of the page takes out or changes what its own fields hold. */
  altered: boolean;
  passages: { all: string; rest: string }[];
  controls: (Omit<applications.WireControl, 'field_id' | 'label'> & {
    ref: number;
    required: boolean;
    /** What the page has set here: the words of each option, the text, or one entry for a tick. */
    set: string[];
  })[];
}

const CHALLENGE =
  '[data-sitekey],[class*=captcha i],[id*=captcha i],[name*=captcha i],[name*=turnstile i],iframe[src*=captcha i],iframe[src*=challenge i],script[src*=captcha i],script[src*=turnstile i]';
const AGREES = /consent|agree|terms|gdpr|privacy|signature|certif|arbitrat|waive/i;
/** The page as it is now, without touching it. `asks` is all that may not change once approved. */
interface Look {
  scan: PageScan;
  around: Around;
  notices: string[];
  wire: applications.WireControl[];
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
  // Nobody ticks an optional one, and one that asks for consent stops the application itself.
  const ticks = scan.questions.filter((q) => {
    const f = fieldOf(q);
    return ['checkbox', 'radio', 'select'].includes(f.type) && (!f.required || asksConsent(f));
  });
  const refs = JSON.stringify(ticks.flatMap((q) => q.members.map((m) => m.ref)));
  const around = (await page.evaluate(`${AROUND}(${refs})`)) as Around | null;
  if (!around || !scan.submit) throw new FormStop('no form with a button to send it was found');
  // Its own address and no other one, which could be another posting on the same site.
  if (around.method !== 'POST' || around.action !== url)
    throw new FormStop('the form does not send to its own address');
  if (around.altered) throw new FormStop('the page changes what its form sends');
  const fields = scan.questions.map(fieldOf);
  const notices = around.passages.filter((p) => agreesBySending(p.all, p.rest)).map((p) => p.all);
  if (buttonAgrees(around.button)) notices.push(around.button);
  const { action, method, button, hidden } = around;
  const wire = around.controls.map(({ ref, name, type, on, value, options, blank }) => {
    const q = scan.questions.find((x) => x.members.some((m) => m.ref === ref));
    const label = value === null ? null : (q?.members.find((m) => m.ref === ref)?.label ?? '');
    return { field_id: q?.id ?? '', name, type, on, label, value, options, blank };
  });
  if (sharesName({ wire, hidden })) throw new FormStop('two parts of the form send under one name');
  // What was filled in shows in `blank`, and is looked at on its own.
  const controls = wire.map((w, i) => [{ ...w, blank: null }, around.controls[i]!.required]);
  const asks = JSON.stringify({ fields, notices, action, method, button, hidden, controls });
  return { scan, around, notices, wire, asks };
}

/** The form as it asks, without typing anything. */
async function readPage(
  page: Page,
  url: string,
): Promise<{ form: applications.ReadForm; asks: string }> {
  const { scan, around, notices, wire, asks } = await look(page, url);
  const fields = (await enrichOptions(page, scan)).questions.map((q): FormField => {
    const sent = wire.filter((w) => w.field_id === q.id && w.on && w.name);
    if (!sent.length) return { ...fieldOf(q), hint: 'not-sent' };
    // Every value of it, since a list can have several set and show only the first.
    const preset = around.controls
      .filter((c) => c.on && c.name && q.members.some((m) => m.ref === c.ref))
      .flatMap((c) => {
        const label = flat(q.members.find((m) => m.ref === c.ref)!.label);
        return c.set.map((v) => (c.value === null ? flat(v) || 'only spaces' : label || 'ticked'));
      });
    return preset.length ? { ...fieldOf(q), preset } : fieldOf(q);
  });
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
  return { form: { url, action: around.action, fields, hidden: around.hidden, wire }, asks };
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

type Pairs = [string, string][];
/** The same pairs, and those of one name in the same order: a receiver may take the first or last. */
const samePairs = (a: Pairs, b: Pairs) => {
  const byName = (x: Pairs) =>
    JSON.stringify([...x].sort(([p], [q]) => (p < q ? -1 : p > q ? 1 : 0)));
  return byName(a) === byName(b);
};
/**
 * Whether two questions, or a question and a hidden part, send under one name. Which of them the
 * receiver takes is not known, so neither is what would be answered.
 */
const sharesName = (f: Pick<applications.ReadForm, 'wire' | 'hidden'>): boolean => {
  // One that sends nothing now cannot start to unseen: that would be another form.
  const owner = new Map(f.hidden.flatMap((x) => (x.value === null ? [] : [[x.name, 'hidden']])));
  return f.wire.some((w, i) => {
    if (!w.name) return false;
    const mine = w.field_id ? `question ${w.field_id}` : `control ${i}`;
    const other = owner.get(w.name);
    owner.set(w.name, mine);
    return other !== undefined && other !== mine;
  });
};
/**
 * What the approved version puts into the request, from what was approved alone: its answers, and
 * what each control of the form stood for then. Null when an answer has no one place to go, or when
 * something would be sent that nobody approved.
 */
export function approvedPairs(
  b: Pick<applications.PacketBody, 'entries'> & {
    resume: Pick<applications.ApprovedResume, 'display_name'>;
    form: Pick<applications.ReadForm, 'wire' | 'hidden'>;
  },
): Pairs | null {
  if (sharesName(b.form)) return null;
  const pairs: Pairs = b.form.hidden.flatMap((x): Pairs =>
    x.value === null ? [] : [[x.name, x.value]],
  );
  const answers = new Map(b.entries.map((e) => [e.field_id, e.value]));
  const placed = new Map<string, number>();
  for (const w of b.form.wire) {
    if (!w.on || !w.name) continue;
    const add = (v: string) => pairs.push([w.name, v]);
    if (!answers.has(w.field_id)) {
      // A tick that sends an empty value is a tick all the same.
      if (w.value === null ? w.blank.some(Boolean) : w.blank.length) return null;
      w.blank.forEach(add);
      continue;
    }
    const answer = answers.get(w.field_id)!;
    const values = answer === null ? [] : [answer].flat().map(flat);
    const place = (n = 1) => placed.set(w.field_id, (placed.get(w.field_id) ?? 0) + n);
    if (w.type === 'file') {
      add(b.resume.display_name);
      place();
    } else if (w.value !== null) {
      if (!values.includes(flat(w.label ?? ''))) continue;
      add(w.value);
      place();
    } else if (w.options) {
      const picked = w.options.filter((o) => o.on && o.label && values.includes(flat(o.label)));
      picked.forEach((o) => add(o.value));
      place(picked.length);
    } else {
      add([answer].flat().join('').replace(/\r\n?/g, '\n'));
      place();
    }
  }
  for (const [id, answer] of answers)
    if (placed.get(id) !== (Array.isArray(answer) ? answer.length : 1)) return null;
  return pairs;
}

/** Whether a request carries exactly these pairs, and as its only file the approved resume. */
async function carries(
  body: Buffer | null,
  type: string,
  pairs: Pairs,
  resumeSha256: string,
): Promise<boolean> {
  if (!body) return false;
  const form = await new Response(new Uint8Array(body), {
    headers: { 'content-type': type },
  }).formData();
  let files = 0;
  const got: Pairs = [];
  for (const [k, v] of form) {
    if (typeof v !== 'string' && v.size) {
      files++;
      const bytes = Buffer.from(await v.arrayBuffer());
      if (createHash('sha256').update(bytes).digest('hex') !== resumeSha256) return false;
    }
    const said = typeof v === 'string' ? v.replace(/\r\n?/g, '\n') : v.size ? v.name : '';
    got.push([k, said]);
  }
  return files === 1 && samePairs(got, pairs);
}

const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Every sentence an answer may consist of. T is this title, E this employer, as a whole. */
const SAYS = (() => {
  const role =
    '(?:the |our )?(?:(?:position|role|job) (?:of )?)?T(?: (?:position|role|job|opening))?(?: (?:at|with) E)?';
  const of = `(?: (?:for|to) (?:${role}|E|(?:this|the|our) (?:position|role|job|opening)))*`;
  const got = '(?:successfully )?(?:submitted|received)(?: successfully)?';
  const only = (...any: string[]) => new RegExp(`^(?:${any.join('|')})$`, 'i');
  return {
    received: only(
      `(?:thank you|thanks) for (?:applying|your application)${of}`,
      `(?:your )?application (?:(?:has been|was) )?${got}${of}`,
      `your application${of} (?:has been|was) ${got}`,
      `we(?:['’]ve| have)? (?:successfully )?received your application${of}`,
    ),
    title: only(`(?:(?:position|role|job|title|job title) ?: ?)?${role}`),
    number:
      /^(?:your )?(?:application|confirmation|reference|receipt) ?(?:number|id|code|no\.?|#)(?: is)? ?[:#]? ?((?=[a-z0-9-]*\d)[a-z0-9][a-z0-9-]{3,39})$/i,
    nothing: only(
      'E(?: (?:logo|careers|jobs|home ?page))?',
      'thank you|thanks',
      "we(?:['’]ll| will) be in touch(?: soon| shortly)?",
      "we(?:['’]ll| will) (?:review|read) (?:your application|it)(?: soon| shortly| carefully)?(?: and (?:be in touch|contact you|get back to you)(?: soon| shortly)?)?",
      '(?:back to|see|view) (?:all |our )*(?:open )?(?:jobs|roles|positions|openings)',
      'home|imprint|privacy|(?:privacy|cookie) policy',
      '(?:jobs )?powered by lever(?: logo)?',
      '(?:©|copyright)(?: \\d{4})? E',
    ),
  };
})();
/** Sentences that state something. A question, or one that trails off, is kept as not understood. */
const sentences = (line: string) =>
  [...line.matchAll(/(.*?)(?:(?<!\bno)([.!?]+)(?=\s|$)|$)/gi)]
    .map(([, said, end]) => (/^(?:\.|!+)?$/.test(end ?? '') ? said!.trim() : `${said}${end}`))
    .filter(Boolean);
/**
 * What the site answered to this one request. It counts when the page says that the application was
 * received, names this posting, gives one number, and says nothing else that is not known here to
 * mean nothing. A failure can be worded in any way and another role can stand anywhere, so one
 * sentence that is not understood leaves it open. Its own words are kept, all of them.
 * `before` is what the page of the form said: words that were there already confirm nothing.
 */
export function readAnswer(
  text: string,
  b: Pick<applications.PacketBody, 'title' | 'employer'>,
  before = '',
): { receipt_id: string; text: string } | null {
  const lines = text.split(/\n+/).map(flat).filter(Boolean);
  const said = lines.join('\n');
  // Placeholders of its own, which no page may bring along.
  if (['\uE000', '\uE001'].some((x) => text.includes(x)) || said.length > 2000) return null;
  const names = [b.title, b.employer].map(flat);
  const known = names.map((n) => (n ? `(${literal(n)})` : '(?!)()')).join('|');
  const whole = new RegExp(`["“]?(?<![\\p{L}\\p{N}_])(?:${known})(?![\\p{L}\\p{N}_])["”]?`, 'giu');
  /** Each sentence as it stands, and with the two names replaced to compare it. */
  const read = (line: string) => {
    const taken: string[] = [];
    const marked = line.replace(whole, (all: string, title?: string) => {
      taken.push(all);
      return title === undefined ? '\uE001' : '\uE000';
    });
    return sentences(marked).map((x) => ({
      said: x.replace(/[\uE000\uE001]/g, () => taken.shift()!),
      // A capital letter alone would not be told apart from the placeholder.
      seen: x
        .replace(/\b[TE]\b/gi, '?')
        .replaceAll('\uE000', 'T')
        .replaceAll('\uE001', 'E'),
    }));
  };
  const old = new Set(
    before
      .split(/\n+/)
      .map(flat)
      .flatMap(read)
      .map((x) => x.seen.toLowerCase()),
  );
  const numbers = new Set<string>();
  let [received, named] = [false, false];
  for (const { said: own, seen: x } of lines.flatMap(read)) {
    // From its own words: a name inside a number is part of the number.
    const number = SAYS.number.exec(own)?.[1];
    if (number) numbers.add(number);
    else if (SAYS.received.test(x)) {
      if (old.has(x.toLowerCase())) return null;
      received = true;
      named ||= /\bT\b/.test(x);
    } else if (SAYS.title.test(x)) named = true;
    else if (!SAYS.nothing.test(x)) return null;
  }
  const [receipt_id] = numbers;
  if (!received || !named || numbers.size !== 1) return null;
  if (before.toLowerCase().includes(receipt_id!.toLowerCase())) return null;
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
      // Not what the page says it would send, but what the approved version stands for.
      const pairs = approvedPairs(b);
      if (!pairs || !samePairs(pairs, now.around.all) || !(await holds(page, now.scan, b)))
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
      g.allow(
        b.form.action,
        (body, type) => carries(body, type, pairs, b.resume.sha256),
        () => applications.mayLeave(h, userId, a.id, a.token, d),
      );
      // Once. Whatever happens next, it is not pressed again.
      await page
        .locator('[data-wma-nav="submit"]')
        .click({ timeout: 5_000, noWaitAfter: true })
        .catch(() => undefined);
      for (let i = 0; i < 50 && !g.sent && !g.altered && !g.withheld; i++)
        await new Promise((r) => setTimeout(r, 100));
      if (!g.sent) {
        // No request can pass any more, and none did.
        g.close();
        if (g.withheld) throw g.withheld;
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
          ? (e.detail ?? e.code)
          : `failed (${(e as Error).name})`;
    if (sent) return settle({ state: 'unknown', because: `sent, then ${why}` });
    return nothingLeft(why);
  }
}

const visible = async (page: Page) =>
  (
    (await page.evaluate(`(${PASSAGES})(null, new Set(), true)`).catch(() => [])) as {
      all: string;
    }[]
  )
    .map((p) => p.all)
    .join('\n');

async function resumeBytes(d: ApplyDeps, b: applications.PacketBody): Promise<Buffer> {
  const f = await ledger.openEvidence(d.handle, d.userId, d.evidenceRoot, b.resume.evidence_id, d);
  const parts: Uint8Array[] = [];
  for await (const p of f.stream) parts.push(p as Uint8Array);
  const bytes = Buffer.concat(parts);
  if (createHash('sha256').update(bytes).digest('hex') !== b.resume.sha256)
    throw new FormStop('the resume is not the one that was approved');
  return bytes;
}
