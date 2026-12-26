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
/** The posting numbers an address carries in its query, by field. */
const queryIds = (url: string): Map<string, Set<string>> => {
  const out = new Map<string, Set<string>>();
  for (const [k, v] of parse(url)?.searchParams ?? []) {
    if (!v || !JOB_FIELD.test(k)) continue;
    const name = k.toLowerCase();
    out.set(name, (out.get(name) ?? new Set<string>()).add(v.toLowerCase()));
  }
  return out;
};
/** Gives one field two values, so it names no single posting. */
export const ambiguousPosting = (url: string): boolean =>
  [...queryIds(url).values()].some((ids) => ids.size > 1);

/**
 * Whether two addresses name postings of the same numbering that differ: one board, Greenhouse
 * numbers carried on the employer's own site, or numbered pages of one host. A route that names no
 * posting where the listing's board does is a different page too, and so is one that names two.
 */
export function otherPosting(listing: string, route: string): boolean {
  if (ambiguousPosting(listing) || ambiguousPosting(route)) return true;
  const [a, b] = [boardAddress(listing), boardAddress(route)];
  if (a && b && a.tenant === b.tenant) return a.posting !== null && a.posting !== b.posting;
  const greenhouse = (url: string, board: BoardAddress | null) =>
    board
      ? board.tenant.startsWith('greenhouse') && board.posting
      : parse(url)?.searchParams.get('gh_jid');
  const [x, y] = [greenhouse(listing, a), greenhouse(route, b)];
  if (x && y) return x !== y;
  if (a || b || tenantOf(listing) !== tenantOf(route)) return false;
  const theirs = queryIds(route);
  for (const [name, ids] of queryIds(listing)) {
    const other = theirs.get(name);
    if (other && ![...ids].some((id) => other.has(id))) return true;
  }
  const number = (url: string) =>
    parse(url)!
      .pathname.split('/')
      .flatMap((p) => /^(\d+)(?:-|$)|-(\d+)$/.exec(p)?.slice(1).filter(Boolean) ?? [])
      .at(-1);
  const [m, n] = [number(listing), number(route)];
  return !!m && !!n && m !== n;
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
  /(https?(?::|%(?:25)*3A)(?:\/|%(?:25)*2F){1,2})(?!\[removed\])(?:(?!%(?:25)*(?:2F|3F|23|40))[^\s/?#&@"'<>])+(@|%(?:25)*40)/gi;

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
  const out = text
    .replace(/(https?:\/\/)(?!\[removed\]@)[^\s/@?#]+(?=@)/gi, (_m, a: string) => cut(a))
    .replace(
      /((?:[?&#;]|&amp;)([^\s=&#;?"'<>]+)=)(?!\[removed\])([^\s&#"'<>)\]]+)/gi,
      (m, a: string, name: string, value: string, at: number, all: string) => {
        if (!dropped(name) && !carriesSecret(value)) return m;
        const before = /https?:\/\/[^\s"'<>]*$/i.exec(all.slice(Math.max(0, at - 2000), at))?.[0];
        return before && postingToken(before, name, value.replace(/[.,;:!?]+$/, '')) ? m : cut(a);
      },
    )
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
      /\b((?:[\w-]*[_-])?(?:password|passphrase|passcode|passwd|pwd|api[ _-]?key|(?:secret|private)[ _-]?(?:access[ _-]?)?key|access[ _-]?key(?:[ _-]?id)?|client[ _-]?secret|(?:access|refresh|auth|session|id)[ _-]?token)["']?\s*[:=]\s*["']?)(?![`“‘]?\[removed\])[^\s"',;]+/gi,
      (_m, a: string) => cut(a),
    )
    .replace(
      /((?:^[ \t]*|["'])token["']?\s*[:=]\s*["']?)(?![`“‘]?\[removed\])[^\s"',;]+/gim,
      (_m, a: string) => cut(a),
    );
  return { text: out, removed };
}
