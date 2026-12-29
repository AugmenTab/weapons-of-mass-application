import { redact } from '@wma/shared/verification';
import { createHash } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { assertExternalCapability } from '@wma/shared';
import { onSharedBoard } from '@wma/shared/verification';
import { researchText } from './words';

/**
 * Reads public pages about an employer, one request at a time and in a fixed number. It says who it
 * is, keeps to robots.txt, signs in nowhere, and takes a refusal for an answer. What cannot be read
 * is kept as a failure with its reason: a page nobody could read is no sign that all is well.
 */

const MAX_BYTES = 8 * 1024 * 1024;
const TIMEOUT_MS = 15_000;
const AGENT = 'woma-personal-reader';
const HOPS = 4;
/** Less than this is a page that needs a script to show its words, or one that shows none. */
const LEAST_WORDS = 60;

export type Failure =
  | 'refused'
  | 'robots'
  | 'not_found'
  | 'unavailable'
  | 'not_a_page'
  | 'too_large'
  | 'needs_script'
  | 'too_many_redirects'
  | 'over_budget'
  | 'stopped';
export type Read =
  | { ok: true; url: string; final_url: string; retrieved_at: string; text: string; sha256: string }
  | { ok: false; url: string; final_url: string; retrieved_at: string; failure: Failure };

export interface CollectDeps {
  fetch: typeof fetch;
  now: () => Date;
  sleep: (ms: number) => Promise<void>;
  stopped: () => boolean;
  /** Every address a name leads to. */
  lookup: (host: string) => Promise<string[]>;
}

const INSIDE = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['224.0.0.0', 3],
] as const)
  INSIDE.addSubnet(net, bits, 'ipv4');
const OUTSIDE = new BlockList();
OUTSIDE.addSubnet('2000::', 3, 'ipv6');
/** Only addresses of the public internet. IPv6 forms that carry an IPv4 address are left out. */
const outside = (ip: string) =>
  isIP(ip) === 4
    ? !INSIDE.check(ip, 'ipv4')
    : isIP(ip) === 6 && OUTSIDE.check(ip, 'ipv6') && !/^2002:|^2001:0{0,4}:/i.test(ip);

/** Refuses a name that leads to this machine or its network, wherever the name came from. */
export const onlyOutside = (
  send: typeof fetch,
  lookup: (host: string) => Promise<string[]>,
): typeof fetch => {
  return async (input, init) => {
    const found = await lookup(new URL(String(input)).hostname);
    if (!found.length || !found.every(outside)) throw new Error('not a public address');
    return send(input, init);
  };
};

const isPublic = (host: string) =>
  /^(?=.*[a-z])(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/i.test(host) &&
  !/\.(?:local|localhost|internal|lan|home|arpa|test|invalid)$/i.test(host);

/** Whether robots.txt lets this reader have a path. The longest rule that fits decides. */
export function robotsAllow(robots: string, path: string): boolean {
  const groups: { agents: string[]; rules: { allow: boolean; path: string }[] }[] = [];
  let open = false;
  for (const raw of robots.split(/\r\n?|\n/)) {
    const m = /^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i.exec(raw.replace(/#.*/, ''));
    if (!m) continue;
    const [key, value] = [m[1]!.toLowerCase(), m[2]!];
    if (key === 'user-agent') {
      if (!open) groups.push({ agents: [], rules: [] });
      groups.at(-1)!.agents.push(value.toLowerCase());
      open = true;
    } else if (key === 'allow' || key === 'disallow') {
      open = false;
      if (value) groups.at(-1)?.rules.push({ allow: key === 'allow', path: value });
    }
  }
  const named = groups.filter((g) => g.agents.some((a) => a === AGENT));
  const rules = (named.length ? named : groups.filter((g) => g.agents.includes('*'))).flatMap(
    (g) => g.rules,
  );
  const fits = (rule: string) => {
    const end = rule.endsWith('$');
    const parts = (end ? rule.slice(0, -1) : rule).split('*');
    if (!path.startsWith(parts[0]!)) return false;
    // Piece by piece from the left: a pattern made to be slow stays quick.
    let at = parts[0]!.length;
    if (parts.length === 1) return !end || at === path.length;
    for (const p of parts.slice(1, -1)) {
      const next = path.indexOf(p, at);
      if (next < 0) return false;
      at = next + p.length;
    }
    const tail = parts.at(-1)!;
    return end ? path.length - tail.length >= at && path.endsWith(tail) : path.includes(tail, at);
  };
  const best = rules
    .filter((r) => fits(r.path))
    .sort((a, b) => b.path.length - a.path.length || Number(b.allow) - Number(a.allow))[0];
  return best?.allow ?? true;
}

/** The words of a page, each paragraph on one line, so that a quotation is easy to find again. */
export const tidy = (words: string) =>
  words
    .split(/\n{2,}/)
    .map((p) =>
      p
        .replaceAll('\0', '')
        .replace(/\s+/g, ' ')
        // Nobody's address is part of what an employer does.
        .replace(/[\w.+-]+@(?:[\w-]+\.)+[a-z]{2,}/gi, '[address]')
        .trim(),
    )
    .filter(Boolean)
    .join('\n\n');

const moved = (r: Response) => r.status >= 300 && r.status < 400;
const next = (r: Response, at: string): string | null => {
  const to = r.headers.get('location');
  return to && URL.canParse(to, at) ? new URL(to, at).href : null;
};
/** Only names that can be looked up in public. Job boards and their forms are not research. */
const fine = (url: string) => {
  const u = new URL(url);
  const plain = u.protocol === 'https:' && !u.username && !u.password && !u.port;
  return plain && isPublic(u.hostname) && !onSharedBoard(url);
};
/** An address to keep. One that carries a key is kept without what follows the path. */
const kept = (url: string) => {
  const u = new URL(url);
  const bare = `https://${u.host}${u.pathname}`;
  const clean = (x: string) => redact(x).text === x;
  return clean(url) ? url : clean(bare) ? bare : `https://${u.host}/`;
};

export function collector(d: CollectDeps, budget: { requests: number; gap_ms: number }) {
  const robots = new Map<string, string | null>();
  const last = new Map<string, number>();
  const inside = new Map<string, boolean>();
  let left = budget.requests;

  async function get(url: string): Promise<Response | Failure> {
    if (d.stopped()) return 'stopped';
    if (left <= 0) return 'over_budget';
    assertExternalCapability('external_read');
    left--;
    const { host, hostname } = new URL(url);
    if (!inside.has(hostname)) {
      const found = await d.lookup(hostname).catch(() => null);
      if (!found?.length) return 'unavailable';
      inside.set(hostname, !found.every(outside));
    }
    if (inside.get(hostname)) return 'refused';
    const wait = (last.get(host) ?? -Infinity) + budget.gap_ms - d.now().getTime();
    if (wait > 0) await d.sleep(wait);
    last.set(host, d.now().getTime());
    try {
      return await d.fetch(url, {
        redirect: 'manual',
        headers: { accept: 'text/html, text/plain;q=0.9', 'user-agent': AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      return 'unavailable';
    }
  }
  async function words(res: Response): Promise<string | null> {
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const part of res.body as unknown as AsyncIterable<Uint8Array>) {
      size += part.length;
      if (size > MAX_BYTES) return null;
      chunks.push(part);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
  async function allowed(u: URL): Promise<true | Failure> {
    if (!robots.has(u.origin)) {
      let at = `${u.origin}/robots.txt`;
      let r = await get(at);
      // The rules may have moved, most often to the same name with `www.`
      for (let hop = 0; hop <= HOPS && typeof r !== 'string' && moved(r); hop++) {
        const to = next(r, at);
        if (!to || !fine(to)) break;
        r = await get((at = to));
      }
      if (r === 'stopped' || r === 'over_budget' || r === 'refused') return r;
      // No such file means no rules. One that cannot be read leaves them unknown, so nothing is read.
      if (typeof r === 'string' || r.status >= 500 || r.status === 429 || moved(r))
        robots.set(u.origin, null);
      else if (r.status !== 200) robots.set(u.origin, '');
      else robots.set(u.origin, await words(r).catch(() => null));
    }
    const rules = robots.get(u.origin)!;
    return rules !== null && robotsAllow(rules, u.pathname + u.search) ? true : 'robots';
  }

  return async function read(url: string): Promise<Read> {
    let at = url;
    const failed = (failure: Failure): Read => ({
      ok: false,
      url,
      final_url: kept(at),
      retrieved_at: d.now().toISOString(),
      failure,
    });
    for (let hop = 0; hop <= HOPS; hop++) {
      const u = new URL(at);
      if (!fine(at)) return failed('refused');
      const may = await allowed(u);
      if (may !== true) return failed(may);
      const res = await get(at);
      if (typeof res === 'string') return failed(res);
      if (moved(res)) {
        const to = next(res, at);
        if (!to) return failed('unavailable');
        at = to;
        continue;
      }
      if (res.status === 404 || res.status === 410) return failed('not_found');
      if (res.status === 429 || res.status >= 500) return failed('unavailable');
      if (res.status !== 200) return failed('refused');
      const type = res.headers.get('content-type') ?? '';
      if (!/^text\/(?:html|plain)\b/i.test(type)) return failed('not_a_page');
      let body: string | null;
      try {
        body = await words(res);
      } catch {
        return failed('unavailable');
      }
      if (body === null) return failed('too_large');
      const shown = /^text\/plain/i.test(type) ? body : researchText(body);
      if (shown === null) return failed('not_a_page');
      // A page may show an example key. It is masked, as in every text that is kept.
      const text = redact(tidy(shown)).text;
      if (text.split(/\s+/).length < LEAST_WORDS) return failed('needs_script');
      return {
        ok: true,
        url,
        final_url: kept(at),
        retrieved_at: d.now().toISOString(),
        text,
        sha256: createHash('sha256').update(text).digest('hex'),
      };
    }
    return failed('too_many_redirects');
  };
}
