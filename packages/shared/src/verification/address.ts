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
const SLUG = /^[\p{L}\p{N}][\p{L}\p{N} ._&+'-]*$/u;

export interface BoardAddress {
  /** `greenhouse:acme`, or `greenhouse-eu:acme` for the European region. */
  tenant: string;
  /** The posting the address names. Null for the board itself. */
  posting: string | null;
}

/**
 * Reads region, host, path and embed parameters together. Null unless all of them agree on one
 * tenant: an address that names two is evidence for neither.
 */
export function boardAddress(url: string): BoardAddress | null {
  const u = parse(url);
  if (!u || !/^https?:$/.test(u.protocol) || u.port || u.username || u.password) return null;
  const shared = BOARDS.exec(bare(u.hostname));
  if (!shared) return null;
  const vendor = (shared[2] ?? shared[4] ?? shared[5])!;
  const parts = u.pathname.split('/').filter(Boolean).map(decoded);
  if (parts.some((p) => p === null)) return null;
  const [first, second, third] = parts as string[];
  const named = u.searchParams.getAll('for');
  const token = u.searchParams.getAll('token');
  let slugs: string[];
  let posting: string | null;
  if (vendor === 'greenhouse' && first?.toLowerCase() === 'embed') {
    // Only the two documented embeds name a tenant, and only through `for`.
    if (!/^job_(?:app|board)$/.test(second ?? '') || !named.length || token.length > 1) return null;
    slugs = named;
    posting = second === 'job_app' ? (token[0] ?? null) : null;
  } else {
    if (!first) return null;
    slugs = [first, ...named];
    posting = (vendor === 'greenhouse' ? (second === 'jobs' ? third : null) : second) ?? null;
  }
  const tenants = new Set(slugs.map((s) => s.toLowerCase()));
  const [slug] = tenants;
  if (tenants.size !== 1 || !slug || !SLUG.test(slug)) return null;
  // A number in the query that is not the posting of the path names a second one.
  const numbered = u.searchParams.getAll('gh_jid');
  if (vendor === 'greenhouse' && numbered.some((n) => n !== (posting ?? numbered[0]))) return null;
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
  return `${u.port}${u.pathname.replace(/\/+$/, '')}?${u.searchParams.toString()}`;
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

const JOB_FIELD =
  /^(?:gh_jid|(?:(?:job|req|requisition|posting|opening|vacancy)[_-]?)?id|job|req)$/i;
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

/** Whether quoted words contain a link to this tenant. */
export function namesTenant(quote: string, tenant: string): boolean {
  return [...quote.matchAll(/(?:https?:\/\/)?((?:[\w-]+\.)+[a-z]{2,}(?:\/[^\s<>"')\]]*)?)/gi)].some(
    (m) => tenantOf(`https://${m[1]!.replace(/[.,;:]+$/, '')}`) === tenant,
  );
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
/** A quoted value ends at its quote and not at a space, whatever sign stands before it. */
const QUOTED =
  /\b((?:[\w-]*[_-])?(?:password|passphrase|passcode|passwd|pwd|api[ _-]?key|(?:secret|private)[ _-]?(?:access[ _-]?)?key|access[ _-]?key(?:[ _-]?id)?|client[ _-]?secret|(?:(?:access|refresh|auth|session|id)[ _-]?)?token)["']?\s*[:=]\s*)(?:(["'`])(?!\[removed\])(?:\\.?|(?!\2)[^\r\n\\])+|(“)(?!\[removed\])[^\r\n”]+|(‘)(?!\[removed\])[^\r\n]+)/gi;
const PARAMETER = /(?:[?&#;]|&amp;)([^\s=&#;?"'<>]+)=/gi;
/**
 * A value inside pasted text, up to where the address can only have ended. Brackets and quotes can
 * be part of it, so one ends it only when nothing of a word follows, or a tag begins.
 */
const VALUE =
  /(?:[^\s&"<>]|"(?=\w)|<(?!\/?[a-z][^<>]*>)|>(?=\w)|&(?:#39|#x27|#34|#x22|apos|quot);(?=\w))+/iy;
/** Signs of the sentence around an address, not of the address. */
const PROSE = new Set(`)]}'"’”.,;:!?\`*>`);
const trimmed = (value: string): string => {
  let end = value.length;
  while (end > 0 && PROSE.has(value[end - 1]!)) end -= 1;
  return value.slice(0, end);
};

/** Cuts credentials and tracking from the parameters of every address in a text. */
function cutParameters(text: string, onCut: () => void): string {
  let out = '';
  let done = 0;
  PARAMETER.lastIndex = 0;
  for (let m = PARAMETER.exec(text); m; m = PARAMETER.exec(text)) {
    const at = PARAMETER.lastIndex;
    VALUE.lastIndex = at;
    const value = trimmed(VALUE.exec(text)?.[0] ?? '');
    if (!value || text.startsWith(GONE, at)) continue;
    if (!dropped(m[1]!) && !carriesSecret(value)) {
      // Whatever parameters stand inside it were looked at with it. Never read twice.
      PARAMETER.lastIndex = at + value.length;
      continue;
    }
    const before = /https?:\/\/[^\s"'<>]*$/i.exec(text.slice(Math.max(0, at - 2000), at))?.[0];
    if (before && postingToken(before, m[1]!, value)) continue;
    out += text.slice(done, at) + GONE;
    done = at + value.length;
    PARAMETER.lastIndex = done;
    onCut();
  }
  return out + text.slice(done);
}

/**
 * Text without credentials. Runs before anything is stored, so digests and quotes refer to the
 * text that was kept. Everything else stays exactly as it was.
 */
export function redact(text: string): { text: string; removed: number } {
  let removed = 0;
  const cut = (keep: string) => {
    removed += 1;
    return `${keep}${GONE}`;
  };
  const logins = text.replace(/(https?:\/\/)(?!\[removed\]@)[^\s/?#]+(?=@)/gi, (_m, a: string) =>
    cut(a),
  );
  const out = cutParameters(logins, () => (removed += 1))
    .replace(/\b(bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, (_m, a: string) => cut(a))
    .replace(/^([ \t]*(?:set-)?cookie:[ \t]*)(?!\[removed\])\S.*$/gim, (_m, a: string) => cut(a))
    .replace(
      /\b(authorization["']?\s*[:=]\s*["']?(?:basic|digest|token|apikey)\s+)(?!\[removed\])[^\s"']+(?=["',;]|\s*$)/gim,
      (_m, a: string) => cut(a),
    )
    .replace(NESTED_LOGIN, (_m, a: string, at: string) => cut(a) + at)
    .replace(QUOTED, (_m, a: string, q?: string, r?: string, s?: string) =>
      cut(a + (q ?? r ?? s ?? '')),
    )
    // A password can have spaces: all of the quoted words, or the rest of the line.
    .replace(
      /\b((?:[\w-]*[_-])?(?:password|passphrase|passcode|passwd|pwd)["']?\s*:[ \t]*)(?!["'`“‘]?\[removed\])(?:(["'])(?:(?!\2)[^\r\n])+|[^\s"'][^\r\n]*)/gi,
      (_m, a: string, q?: string) => cut(a + (q ?? '')),
    )
    .replace(
      /\b((?:[\w-]*[_-])?(?:password|passphrase|passcode|passwd|pwd|api[ _-]?key|(?:secret|private)[ _-]?(?:access[ _-]?)?key|access[ _-]?key(?:[ _-]?id)?|client[ _-]?secret|(?:access|refresh|auth|session|id)[ _-]?token)["']?\s*[:=]\s*["']?)(?![`“‘]?\[removed\])(?:[^\s"',;]|["',;](?=\w))+/gi,
      (_m, a: string) => cut(a),
    )
    .replace(
      /((?:^[ \t]*|["'])token["']?\s*[:=]\s*["']?)(?![`“‘]?\[removed\])(?:[^\s"',;]|["',;](?=\w))+/gim,
      (_m, a: string) => cut(a),
    );
  return { text: out, removed };
}
