/** Who runs the page behind an address. A shared board host says nothing by itself. */

const parse = (url: string): URL | null => {
  try {
    return new URL(url);
  } catch {
    return null;
  }
};
const bare = (host: string) => host.toLowerCase().replace(/^www\./, '');

/**
 * The tenant that controls a page: `greenhouse:acme` on a shared board, else the host. European
 * boards are separate tenants. Null when a shared board address names no tenant.
 */
export function tenantOf(url: string): string | null {
  const u = parse(url);
  if (!u) return null;
  const host = bare(u.hostname);
  const shared =
    /^(?:(?:job-)?boards(\.eu)?\.(greenhouse)\.io|jobs(\.eu)?\.(lever)\.co|jobs\.(ashby)hq\.com)$/.exec(
      host,
    );
  if (!shared) return host;
  const slug = u.searchParams.get('for') ?? u.pathname.split('/')[1];
  if (!slug || slug === 'embed') return null;
  const eu = shared[1] || shared[3] ? '-eu' : '';
  return `${shared[2] ?? shared[4] ?? shared[5]}${eu}:${slug.toLowerCase()}`;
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

const SECRET_PARAM =
  /^(utm_\w+|gclid|fbclid|.*(auth|session|secret|password|passwd|signature|api_?key).*|\w*_?token|sig|key|sid|code|state|email)$/i;

/** The address without sign-in details, tracking or fragment. Null unless it is http(s). */
export function cleanUrl(raw: string): string | null {
  const u = parse(raw.trim());
  if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return null;
  u.username = '';
  u.password = '';
  u.hash = '';
  // An embedded board form is named by a numeric token. Any other token is a credential.
  const posting = /^\d+$/.test(u.searchParams.get('token') ?? '') && u.pathname.includes('job_app');
  for (const k of [...u.searchParams.keys()]) {
    if (SECRET_PARAM.test(k) && !(posting && k === 'token')) u.searchParams.delete(k);
  }
  return u.toString();
}

const GONE = '[removed]';
/**
 * Pasted text without credentials. Runs before anything is stored, so digests and quotes refer to
 * the text that was kept. Everything else stays exactly as it was.
 */
export function redact(text: string): { text: string; removed: number } {
  let removed = 0;
  const cut = (keep: string) => {
    removed += 1;
    return `${keep}${GONE}`;
  };
  const out = text
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+(?=@)/gi, (_m, a: string) => cut(a))
    .replace(
      /([?&](?:[\w-]*(?:auth|session|secret|password|passwd|signature|api_?key)[\w-]*|(?:\w+_)?token|sig|sid)=)(?!\[removed\])([^\s&#"'<>)]+)/gi,
      (m, a: string, v: string) => (/token=$/i.test(a) && /^\d+$/.test(v) ? m : cut(a)),
    )
    .replace(/\b(bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, (_m, a: string) => cut(a))
    .replace(
      /\b((?:password|passcode|passwd|api[ _-]?key|secret[ _-]?key|access[ _-]?token)\s*[:=]\s*)(?!\[removed\])\S+/gi,
      (_m, a: string) => cut(a),
    );
  return { text: out, removed };
}
