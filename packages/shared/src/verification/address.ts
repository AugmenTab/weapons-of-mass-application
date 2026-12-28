/** Who runs the page behind an address. A shared board host says nothing by itself. */

const parse = (url: string): URL | null => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};
const bare = (host: string) =>
  host
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^www\./, '');
const decoded = (s: string): string | null => {
  try {
    return decodeURIComponent(s);
  } catch {
    return null;
  }
};

const VENDOR = /(?:^|\.)(?:greenhouse\.io|lever\.co|ashbyhq\.com)$/;
const BOARDS =
  /^(?:(?:job-)?boards(\.eu)?\.(greenhouse)\.io|jobs(\.eu)?\.(lever)\.co|jobs\.(ashby)hq\.com)$/;
/** Query fields that number a posting. */
export const JOB_FIELD =
  /^(?:gh_jid|(?:(?:job|req|requisition|posting|opening|vacancy)[_-]?)?id|job|req)$/i;
const SLUG = /^[\p{L}\p{N}][\p{L}\p{N} ._&+'-]*$/u;

export interface BoardAddress {
  /** `greenhouse:acme`, or `greenhouse-eu:acme` for the European region. */
  tenant: string;
  /** The posting the address names. Null for the board itself. */
  posting: string | null;
}

/** Whether an address is on a host that Ashby, Greenhouse and Lever share between employers. */
export const onSharedBoard = (url: string): boolean => {
  const u = parse(url);
  return u !== null && BOARDS.test(bare(u.hostname));
};

/** The one step a board may add behind a posting: its own application form. */
const FORM: Record<string, string> = { lever: 'apply', ashby: 'application' };

/**
 * Reads region, host, path and embed parameters together. Null unless all of them agree on one
 * tenant, and at most one posting, and the whole path is one these boards use: an address that
 * names two is evidence for neither, and what stands behind an unknown path is not known.
 */
export function boardAddress(url: string): BoardAddress | null {
  const u = parse(url);
  if (!u || !/^https?:$/.test(u.protocol) || u.port || u.username || u.password) return null;
  const shared = BOARDS.exec(bare(u.hostname));
  if (!shared) return null;
  const vendor = (shared[2] ?? shared[4] ?? shared[5])!;
  // One slash may end the path. An empty step anywhere else makes it another path.
  const parts = u.pathname.replace(/^\//, '').replace(/\/$/, '').split('/').map(decoded);
  if (parts.some((p) => p === null)) return null;
  const [first, ...rest] = parts as string[];
  if (!first) return null;
  const named = u.searchParams.getAll('for');
  let slugs = [first, ...named];
  let posting: string | null = null;
  if (vendor === 'greenhouse' && first.toLowerCase() === 'embed') {
    // Only the two documented embeds name a tenant, and only through `for`.
    const token = u.searchParams.getAll('token');
    if (rest.length !== 1 || !/^job_(?:app|board)$/.test(rest[0]!) || token.length > 1) return null;
    slugs = named;
    if (rest[0] === 'job_app') posting = token[0] ?? null;
  } else if (vendor === 'greenhouse') {
    // `/acme`, `/acme/jobs` and `/acme/jobs/42`.
    if (rest.length > 2 || (rest.length && rest[0] !== 'jobs')) return null;
    posting = rest[1] ?? null;
  } else {
    // `/acme`, `/acme/<posting>` and the form of that posting.
    if (rest.length > 2 || (rest.length === 2 && rest[1] !== FORM[vendor])) return null;
    posting = rest[0] ?? null;
  }
  if (posting !== null && !(vendor === 'greenhouse' ? /^\d+$/ : /^[\w-]+$/).test(posting))
    return null;
  const tenants = new Set(slugs.map((s) => s.toLowerCase()));
  const [slug] = tenants;
  if (tenants.size !== 1 || !slug || !SLUG.test(slug)) return null;
  // A number in the query that is not the posting of the path names a second one.
  const numbers = new Set(posting === null ? [] : [posting.toLowerCase()]);
  for (const [k, v] of u.searchParams) if (v && JOB_FIELD.test(k)) numbers.add(v.toLowerCase());
  if (numbers.size > 1) return null;
  const eu = shared[1] || shared[3] ? '-eu' : '';
  return { tenant: `${vendor}${eu}:${slug}`, posting: posting?.toLowerCase() ?? null };
}

/**
 * The tenant that controls a page: `greenhouse:acme` on a shared board, else the host. Null when a
 * job board's address names no tenant, or more than one.
 */
export function tenantOf(url: string): string | null {
  const u = parse(url);
  if (!u) return null;
  const host = bare(u.hostname);
  return VENDOR.test(host) ? (boardAddress(url)?.tenant ?? null) : host || null;
}

/** Path and query without tracking, in one spelling. Null when the page is named by its fragment. */
const pageKey = (url: string): string | null => {
  const clean = cleanUrl(url);
  if (clean === null || /^#[!/]/.test(parse(url)!.hash)) return null;
  const u = new URL(clean);
  u.searchParams.sort();
  return `${u.port}${u.pathname.replace(/\/$/, '')}?${u.searchParams.toString()}`;
};

/**
 * Whether a page that was asked for and the page that answered are the same one. Scheme, `www`, a
 * final slash, tracking and the order of the query may differ, and a board may show one posting
 * under its several addresses. After any other change it is another page.
 */
export function samePage(asked: string, answered: string): boolean {
  const tenant = tenantOf(asked);
  if (tenant === null || tenant !== tenantOf(answered)) return false;
  const [a, b] = [boardAddress(asked)?.posting ?? null, boardAddress(answered)?.posting ?? null];
  // A board sends a closed posting to its front page, which is not that posting's text.
  if (a !== null || b !== null) return a === b;
  const key = pageKey(asked);
  return key !== null && key === pageKey(answered);
}

/**
 * The posting numbers an address carries, by the numbering they belong to: a board's, Greenhouse's
 * wherever it is carried, or a host's own, in its path or in one field of its query.
 */
const postingIds = (url: string): Map<string, Set<string>> => {
  const out = new Map<string, Set<string>>();
  const add = (numbering: string, id: string) =>
    out.set(numbering, (out.get(numbering) ?? new Set<string>()).add(id.toLowerCase()));
  const u = parse(url);
  const tenant = tenantOf(url);
  if (!u || !tenant) return out;
  for (const [k, v] of u.searchParams) {
    const name = k.toLowerCase();
    if (v && JOB_FIELD.test(k)) add(name === 'gh_jid' ? 'greenhouse' : `${tenant}?${name}`, v);
  }
  const board = boardAddress(url);
  if (board) {
    if (board.posting !== null) {
      add(tenant, board.posting);
      if (tenant.startsWith('greenhouse')) add('greenhouse', board.posting);
    }
    return out;
  }
  const number = u.pathname
    .split('/')
    .flatMap((p) => /^(\d+)(?:-|$)|-(\d+)$/.exec(p)?.slice(1).filter(Boolean) ?? [])
    .at(-1);
  if (number) add(tenant, number);
  return out;
};
/** Gives one numbering two values, so it names no single posting. */
const ambiguous = (url: string): boolean =>
  [...postingIds(url).values()].some((ids) => ids.size > 1);

/**
 * Whether these addresses cannot all be one posting: in some numbering they give different numbers.
 * Each numbering is compared by itself, so agreeing in one excuses nothing in another.
 */
export const postingsConflict = (urls: string[]): boolean => {
  const all = new Map<string, Set<string>>();
  for (const url of urls)
    for (const [numbering, ids] of postingIds(url))
      all.set(numbering, new Set([...(all.get(numbering) ?? []), ...ids]));
  return [...all.values()].some((ids) => ids.size > 1);
};

/**
 * Whether a route leads to another posting than the listing's. One that names no posting where the
 * listing's board does is a different page too, and so is one that names two.
 */
export function otherPosting(listing: string, route: string): boolean {
  if (ambiguous(route) || postingsConflict([listing, route])) return true;
  const [a, b] = [boardAddress(listing), boardAddress(route)];
  return !!a && !!b && a.tenant === b.tenant && a.posting !== null && b.posting === null;
}

/** True on the organization's own domain or a subdomain of it. */
export function onDomain(url: string | null, domain: string | null): boolean {
  const u = url && parse(url);
  if (!u || !domain) return false;
  const [host, own] = [bare(u.hostname), bare(domain)];
  return host === own || host.endsWith(`.${own}`);
}

const linksIn = (quote: string): string[] =>
  [...quote.matchAll(/(?:https?:\/\/)?((?:[\w-]+\.)+[a-z]{2,}(?:\/[^\s<>"')\]]*)?)/gi)].map(
    (m) => `https://${m[1]!.replace(/[.,;:]+$/, '')}`,
  );
/** Whether quoted words contain a link to this tenant. */
export const namesTenant = (quote: string, tenant: string): boolean =>
  linksIn(quote).some((url) => tenantOf(url) === tenant);

/** One posting on one shared board, by provider, region, board and number: `greenhouse:acme/42`. */
export function postingOf(url: string): string | null {
  const at = boardAddress(url);
  return at?.posting ? `${at.tenant}/${at.posting}` : null;
}
/** Whether quoted words link to this posting, and to no other. */
export function namesPosting(quote: string, posting: string): boolean {
  const named = new Set(linksIn(quote).flatMap((url) => postingOf(url) ?? []));
  return named.size === 1 && named.has(posting);
}

// ---------------------------------------------------------------------------------------------
// One policy for what is never kept, in addresses, pasted text, email and pages that were read
// ---------------------------------------------------------------------------------------------

/** Every reading of a value that may be percent-encoded, more than once: as written first. */
const readings = (s: string): string[] => {
  const out = [s];
  for (let i = 0; i < 4; i++) {
    const next = decoded(out.at(-1)!);
    if (next === null || next === out.at(-1)) break;
    out.push(next);
  }
  return out;
};

/** Sign-in details by the name of the field, however it is written: `access-token`, `api+key`. */
const secretName = (name: string): boolean => {
  const n = readings(name)
    .at(-1)!
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  return (
    // An author, an authority and a list of sessions are no credentials.
    /auth(?!or(?!i[sz]))|session(?!s$)|secret|password|passwd|passcode|passphrase/.test(n) ||
    /signature|credential|apikey|privatekey|accesskey/.test(n) ||
    /token$/.test(n) ||
    /^(?:pwd|pass|tok|sig|key|sid|code|state|email|otp|jwt)$/.test(n)
  );
};
const trackingName = (name: string): boolean =>
  /^(?:utm_\w+|gclid|fbclid|msclkid|mc_[ce]id|trk\w*|tracking_?id|ref_?id|lipi)$/i.test(name);
const dropped = (name: string) => secretName(name) || trackingName(name);

/** An embedded posting is named by a numeric token. Everywhere else a token is a credential. */
const postingToken = (url: string, name: string, value: string): boolean => {
  const u = parse(url);
  return (
    name.toLowerCase() === 'token' &&
    /^\d+$/.test(value) &&
    u !== null &&
    /^(?:job-)?boards(?:\.eu)?\.greenhouse\.io$/.test(bare(u.hostname)) &&
    /^\/embed\/job_app\/?$/.test(u.pathname)
  );
};
/** A link carried inside a parameter can hide the same fields, or a sign-in, one level down. */
const carriesSecret = (value: string): boolean =>
  readings(value).some(
    (v) =>
      /\/\/(?!\[removed\]@)[^\s/?#@]+@/.test(v) ||
      [...v.matchAll(/[?&#;]([^\s=&#;?"'<>]+)=/g)].some((m) => secretName(m[1]!)),
  );
/** The sign-in of an address inside another one, whichever of its signs are percent-encoded. */
const NESTED_LOGIN =
  /(https?(?::|%(?:25)*3A)(?:\/|%(?:25)*2F){1,2})(?!\[removed\])(?:(?!%(?:25)*(?:2F|3F|23))[^\s/?#&"<>])+(@|%(?:25)*40)/gi;

/** The address without sign-in details, tracking or fragment. Null unless it is http(s). */
export function cleanUrl(raw: string): string | null {
  const u = parse(raw.trim());
  if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return null;
  u.username = '';
  u.password = '';
  u.hash = '';
  u.pathname = u.pathname
    .replace(/;([^=;/]+)=[^/;]*/g, (m, k: string) => (dropped(k) ? '' : m))
    .replace(NESTED_LOGIN, '$1');
  for (const [k, v] of [...u.searchParams]) {
    if ((dropped(k) && !postingToken(u.href, k, v)) || carriesSecret(v)) u.searchParams.delete(k);
  }
  return u.toString();
}

const GONE = '[removed]';
/** Quotes as HTML writes them, escaped once or more. */
const QUOTE = String.raw`&(?:amp;)*(?:quot|apos|#0*34|#0*39|#x0*22|#x0*27);`;
const EQUALS = String.raw`(?:=|&(?:amp;)*(?:equals|#0*61|#x0*3d);)`;
const FIELD = String.raw`(?:[\w-]*[_-])?(?:password|passphrase|passcode|passwd|pwd|api[ _-]?key|(?:secret|private)[ _-]?(?:access[ _-]?)?key|access[ _-]?key(?:[ _-]?id)?|client[ _-]?secret|(?:access|refresh|auth|session|id)[ _-]?token)`;
const IS = String.raw`(?:["']|${QUOTE})?\s*(?::|${EQUALS})\s*`;
const NOT_GONE = String.raw`(?!(?:["'\u0060“‘]|${QUOTE})?\[removed\])`;
/** A field and the quote its value begins with. */
const QUOTED = new RegExp(
  String.raw`\b(?:${FIELD}|token)${IS}${NOT_GONE}(["'\u0060“‘]|${QUOTE})`,
  'gi',
);
/** What follows a quote that can close: the end of the word, or the signs of markup and lists. */
const WORD_ENDS = new RegExp(`(?:[.,;:!?…)\\]}"'”’\`*]|${QUOTE})*(?:\\s|$)`, 'iy');
const CLOSED = new RegExp(`${WORD_ENDS.source}|[,;:}\\])<&"'”’\`|\\\\]|/?>`, 'iy');
const ANY_QUOTE = new RegExp(`["'\`“‘]|${QUOTE}`, 'iy');
const ASSIGNED = new RegExp(String.raw`[^\s=:"'\u0060<>]["'\u0060]?\s*(?::|${EQUALS})\s*$`, 'i');
const CLOSING: Record<string, string> = { '“': '”', '‘': '’' };
/**
 * What a quote does at `i`, for a value that began at `start` with `quote`: it closes that value,
 * opens another, or neither, as an apostrophe with more of a word behind it does.
 */
function quoteAt(text: string, i: number, start: number, quote: string): 'opens' | 'closes' | null {
  const close = CLOSING[quote] ?? quote;
  if (close !== quote) {
    if (text[i] === quote) return 'opens';
    return text[i] === close && at(WORD_ENDS, text, i + 1) ? 'closes' : null;
  }
  if (!text.startsWith(close, i)) return null;
  const next = i + close.length;
  const opens =
    i > start &&
    /[\s([{=:,;>]/.test(text[i - 1]!) &&
    /[\w$%([{<"'“‘/+.#@~-]|(?![”’…»–—])[\u0080-\uFFFF]/.test(text[next] ?? '');
  if (opens) return 'opens';
  return at(CLOSED, text, next) ? 'closes' : null;
}
/** A sign behind a backslash is part of a value in straight quotes. */
const escapes = (text: string, i: number, quote: string): boolean =>
  text[i] === '\\' && quote.length === 1 && !(quote in CLOSING);

/**
 * Where a quoted value ends: at its quote and not at a space. When another quote closes before a
 * new one opens, the last of them counts: `the dogs' secret'` is one value. Another field with a
 * quoted value ends the search, whatever that value begins with, if it closes by the same rules.
 * Without any quote that closes, it is the rest of the line.
 */
function quotedEnd(text: string, start: number, quote: string): number {
  const rest = /[\r\n]/.exec(text.slice(start));
  const line = rest ? start + rest.index : text.length;
  /** How far each quote was looked for and nothing closed it. Never looked for twice. */
  const open = new Map<string, number>();
  const isClosed = (q: string, from: number): boolean => {
    if (from <= (open.get(q) ?? -1)) return false;
    for (let i = from; i < line; i++) {
      if (escapes(text, i, q)) i += 1;
      else {
        const does = quoteAt(text, i, from, q);
        if (does === 'closes') return true;
        if (does === 'opens') {
          open.set(q, i);
          return false;
        }
      }
    }
    open.set(q, line);
    return false;
  };
  const size = (CLOSING[quote] ?? quote).length;
  let last: number | null = null;
  for (let i = start; i < line; i++) {
    if (escapes(text, i, quote)) {
      i += 1;
      continue;
    }
    if (last !== null) {
      const field = at(ANY_QUOTE, text, i)?.[0];
      if (
        field &&
        ASSIGNED.test(text.slice(Math.max(0, i - 40), i)) &&
        isClosed(field, i + field.length)
      )
        return last;
    }
    const does = quoteAt(text, i, start, quote);
    if (does === 'opens' && last !== null) return last;
    if (does === 'closes') last = i;
    if (does) i += size - 1;
  }
  return last ?? line;
}
/** Without quotes it ends at a space, or at a sign that no more of it follows. */
const BARE = String.raw`(?:&(?:amp;)*(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);|[^\s"',;]|(?!,["'])["',;]+(?=[^\s"',;)\]}>]))+`;
const UNQUOTED = new RegExp(String.raw`\b(${FIELD}${IS}["']?)${NOT_GONE}${BARE}`, 'gi');
const TOKEN = new RegExp(
  String.raw`((?:^[ \t]*|["']|${QUOTE})token${IS}["']?)${NOT_GONE}${BARE}`,
  'gim',
);

const NAME = String.raw`[^\s=&#;?"'<>]+`;
const PARAMETER = new RegExp(`[?&#;](${NAME})${EQUALS}`, 'gi');
const NAMED: Record<string, string> = {
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  lpar: '(',
  rpar: ')',
  lsqb: '[',
  rsqb: ']',
  lbrack: '[',
  rbrack: ']',
  lcub: '{',
  rcub: '}',
  comma: ',',
  period: '.',
  colon: ':',
  semi: ';',
  excl: '!',
  quest: '?',
  sol: '/',
  bsol: '\\',
  num: '#',
  dollar: '$',
  percnt: '%',
  ast: '*',
  plus: '+',
  equals: '=',
  commat: '@',
  lowbar: '_',
  hyphen: '-',
  dash: '-',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  grave: '`',
  nbsp: ' ',
  ensp: ' ',
  emsp: ' ',
  thinsp: ' ',
  tab: ' ',
  newline: ' ',
  shy: '\u00AD',
  zwj: '\u200D',
  zwnj: '\u200C',
  zerowidthspace: '\u200B',
};
const ENTITY = /&(?:amp;)*(?:#(\d+)|#x([\da-f]+)|([a-z][a-z\d]*));/iy;
/** The sign a character reference stands for. One nobody here knows is still a sign. */
const signOf = (dec?: string, hex?: string, name?: string): string => {
  if (name) return NAMED[name.toLowerCase()] ?? '\uFFFD';
  const code = dec ? Number(dec) : parseInt(hex!, 16);
  return code <= 0x10ffff ? String.fromCodePoint(code) : '\uFFFD';
};
/** An `&`, escaped or not, is a separator only where another parameter does begin. */
const SEPARATOR = new RegExp(`&(?:amp;|#0*38;|#x0*26;)*(?=[\\w%$])${NAME}${EQUALS}`, 'iy');
const at = (pattern: RegExp, text: string, i: number): RegExpExecArray | null => {
  pattern.lastIndex = i;
  return pattern.exec(text);
};
/**
 * The sign at `i`, read as HTML would show it. One nobody here knows by name is still a sign, and
 * so is an `&` that separates nothing. Null where another parameter begins.
 */
function signAt(text: string, i: number): { sign: string; next: number } | null {
  if (text[i] !== '&') return { sign: text[i]!, next: i + 1 };
  if (at(SEPARATOR, text, i)) return null;
  const m = at(ENTITY, text, i);
  if (!m) return { sign: '&', next: i + 1 };
  const next = i + m[0].length;
  return { sign: signOf(m[1], m[2], m[3]), next };
}
const ELEMENT =
  '(?:a|abbr|article|aside|b|big|blockquote|body|br|button|center|cite|code|dd|div|dl|dt|em|font|footer|h[1-6]|head|header|hr|html|i|img|input|label|li|main|mark|nav|ol|p|pre|q|s|script|section|small|span|strong|style|sub|sup|svg|table|tbody|td|template|tfoot|th|thead|time|title|tr|u|ul|wbr)';
/** Markup, of an element HTML has. Anything else in angle brackets may be part of a value. */
const TAG = new RegExp(`/?${ELEMENT}(?:[\\s/][^<>]{0,200})?>|!--`, 'iy');
const ESCAPED_TAG = new RegExp(
  `/?${ELEMENT}(?:[\\s/](?:(?!&(?:amp;)*[lg]t;)[^<>]){0,200})?&(?:amp;)*gt;`,
  'iy',
);
const TAG_END = /\/?(?:>|&(?:amp;)*gt;)/iy;
const NEXT_ITEM = new RegExp(`[,:}\\]]{1,6}(?:\\\\?["'{[]|${QUOTE})`, 'iy');
/**
 * How the quote written as `quote` was opened before an address: right around the address, or
 * around a longer text in JSON. Null when that same spelling opened nothing.
 */
function openedBy(quote: string, before: string): 'address' | 'text' | null {
  const i = before.lastIndexOf(quote);
  if (i < 0 || (quote.length === 1 && before[i - 1] === '\\')) return null;
  if (!/[\s"'<>]/.test(before.slice(i + quote.length))) return 'address';
  return /[:,[{]\s{0,9}$/.test(before.slice(Math.max(0, i - 10), i)) ? 'text' : null;
}
/** Signs of the sentence around an address, not of the address. */
const PROSE = new Set(`)]}'"’”.,;:!?\`*>`);

/**
 * Where the value of a parameter ends inside pasted text, and what it reads as. Any sign can be
 * part of it, written out or escaped, so it ends only at a space, the next parameter, a tag, or the
 * quote that closes what was opened before the address. Signs at the very end belong to the
 * sentence, unless the address visibly goes on or was quoted by itself.
 */
function valueAt(text: string, from: number, start: number): { end: number; plain: string } {
  const before = text.slice(Math.max(0, start - 2000), start);
  const opened = new Map<string, ReturnType<typeof openedBy>>();
  let end = from;
  let plain = '';
  for (let i = from; i < text.length;) {
    const s = signAt(text, i);
    // The address goes on, so whatever stood before is part of it and not of the sentence.
    if (!s) return { end: i, plain };
    if (/\s/.test(s.sign)) break;
    const slash = text[i] === '\\' && /["']/.test(text[i + 1] ?? '') ? 1 : 0;
    const next = s.next + slash;
    if (s.sign === '<' && at(next > i + 1 ? ESCAPED_TAG : TAG, text, next)) break;
    if (slash || s.sign === '"' || s.sign === "'") {
      const item = at(NEXT_ITEM, text, next);
      if (item || at(TAG_END, text, next)) {
        const quote = text.slice(i, next);
        if (!opened.has(quote)) opened.set(quote, openedBy(quote, before));
        const by = opened.get(quote);
        if (by === 'address') return { end: i, plain };
        if (by && item) break;
      }
    }
    plain += s.sign;
    i = next;
    if (!PROSE.has(s.sign)) end = i;
  }
  return { end, plain };
}

type Span = readonly [from: number, to: number];
/** A reference may stand for any sign of a name or an address, and HTML reads a number without `;`. */
const REFERENCE = /&(?:amp;)*(?:#(\d+);?|#x([\da-f]+);?|([a-z][a-z\d]*);)/gi;

/**
 * Cuts what `find` names, looking at the text as HTML would show its letters, digits and address
 * signs. Quotes, spaces, tags and separators stay as written, for how they are written says what
 * they end. Offsets lead back to the text itself, so whatever is not cut stays exactly as it was.
 */
function cutFrom(text: string, find: (plain: string) => Iterable<Span>): [string, number] {
  let plain = '';
  /** Where `plain` and the text run apart: offsets in both, after each reference. */
  const steps: Span[] = [[0, 0]];
  let copied = 0;
  for (const m of text.matchAll(REFERENCE)) {
    const sign = signOf(m[1], m[2], m[3]);
    const hidden = /^[\u00AD\u200B-\u200D\u2060\uFEFF]$/.test(sign);
    if (!hidden && !/^[\w.%+~$@:/[\]-]$/.test(sign)) continue;
    plain += text.slice(copied, m.index);
    steps.push([plain.length, m.index]);
    if (!hidden) plain += sign;
    copied = m.index + m[0].length;
    steps.push([plain.length, copied]);
  }
  plain += text.slice(copied);
  let step = 0;
  const original = (i: number): number => {
    while (step + 1 < steps.length && steps[step + 1]![0] <= i) step += 1;
    return steps[step]![1] + i - steps[step]![0];
  };
  let [out, done, count] = ['', 0, 0];
  for (const [from, to] of find(plain)) {
    out += text.slice(done, original(from)) + GONE;
    done = original(to);
    count += 1;
  }
  return [out + text.slice(done), count];
}

/** What a pattern matches behind its first group, and before its second if it has one. */
const behind = (pattern: RegExp) =>
  function* (plain: string): Iterable<Span> {
    for (const m of plain.matchAll(pattern))
      yield [m.index + m[1]!.length, m.index + m[0].length - (m[2]?.length ?? 0)];
  };

/** Credentials and tracking in the parameters of every address in a text. */
function* parameters(text: string): Iterable<Span> {
  PARAMETER.lastIndex = 0;
  for (let m = PARAMETER.exec(text); m; m = PARAMETER.exec(text)) {
    const start = PARAMETER.lastIndex;
    // Something may still stand behind what was cut before.
    const from = text.startsWith(GONE, start) ? start + GONE.length : start;
    const { end, plain } = valueAt(text, from, start);
    if (end === from) continue;
    const value = text.slice(start, end);
    // Whatever parameters stand inside it were looked at with it. Never read twice.
    PARAMETER.lastIndex = end;
    if (!dropped(m[1]!) && !carriesSecret(value) && !carriesSecret(plain)) continue;
    const before = /https?:\/\/[^\s"'<>]*$/i.exec(
      text.slice(Math.max(0, start - 2000), start),
    )?.[0];
    if (before && postingToken(before, m[1]!, value)) continue;
    yield [start, end];
  }
}

function* quoted(text: string): Iterable<Span> {
  QUOTED.lastIndex = 0;
  for (let m = QUOTED.exec(text); m; m = QUOTED.exec(text)) {
    const start = QUOTED.lastIndex;
    const end = quotedEnd(text, start, m[1]!);
    if (end === start) continue;
    QUOTED.lastIndex = end;
    yield [start, end];
  }
}

/** Every kind of credential, in the order they are cut. */
const CREDENTIALS: ((plain: string) => Iterable<Span>)[] = [
  behind(/(https?:\/\/)(?!\[removed\]@)(?:&(?:amp;)*#x?[\da-f]+;|[^\s/?#])+(?=@)/gi),
  parameters,
  behind(/\b(bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi),
  behind(/^([ \t]*(?:set-)?cookie:[ \t]*)(?!\[removed\])\S.*$/gim),
  behind(
    /\b(authorization["']?\s*[:=]\s*["']?(?:basic|digest|token|apikey)\s+)(?!\[removed\])[^\s"']+(?=["',;]|\s*$)/gim,
  ),
  behind(NESTED_LOGIN),
  quoted,
  // Without quotes a password can still have spaces: the rest of the line.
  behind(
    new RegExp(
      String.raw`\b((?:[\w-]*[_-])?(?:password|passphrase|passcode|passwd|pwd)(?:["']|${QUOTE})?\s*:[ \t]*)${NOT_GONE}[^\s"'][^\r\n]*`,
      'gi',
    ),
  ),
  behind(UNQUOTED),
  behind(TOKEN),
];

/**
 * Text without credentials. Runs before anything is stored, so digests and quotes refer to the
 * text that was kept. Everything else stays exactly as it was.
 */
export function redact(text: string): { text: string; removed: number } {
  let removed = 0;
  for (const find of CREDENTIALS) {
    const [kept, count] = cutFrom(text, find);
    text = kept;
    removed += count;
  }
  return { text, removed };
}
