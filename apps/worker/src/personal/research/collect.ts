import { redact } from '@wma/shared/verification';
import { createHash } from 'node:crypto';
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
}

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
  const named = groups.filter((g) => g.agents.some((a) => a !== '*' && AGENT.includes(a)));
  const rules = (named.length ? named : groups.filter((g) => g.agents.includes('*'))).flatMap(
    (g) => g.rules,
  );
  const fits = (rule: string) => {
    const end = rule.endsWith('$');
    const parts = (end ? rule.slice(0, -1) : rule).split('*');
    const source = parts.map((p) => p.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
    return new RegExp(`^${source}${end ? '$' : ''}`).test(path);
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
        .replace(/\s+/g, ' ')
        // Nobody's address is part of what an employer does.
        .replace(/[\w.+-]+@(?:[\w-]+\.)+[a-z]{2,}/gi, '[address]')
        .trim(),
    )
    .filter(Boolean)
    .join('\n\n');

export function collector(d: CollectDeps, budget: { requests: number; gap_ms: number }) {
  const robots = new Map<string, string | null>();
  const last = new Map<string, number>();
  let left = budget.requests;

  async function get(url: string): Promise<Response | Failure> {
    if (d.stopped()) return 'stopped';
    if (left <= 0) return 'over_budget';
    assertExternalCapability('external_read');
    left--;
    const { host } = new URL(url);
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
      const r = await get(`${u.origin}/robots.txt`);
      if (r === 'stopped' || r === 'over_budget') return r;
      // No such file means no rules. One that cannot be read leaves them unknown, so nothing is read.
      if (typeof r === 'string' || r.status >= 500 || r.status === 429) robots.set(u.origin, null);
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
      final_url: at,
      retrieved_at: d.now().toISOString(),
      failure,
    });
    for (let hop = 0; hop <= HOPS; hop++) {
      const u = new URL(at);
      // Only names that can be looked up in public. Job boards and their forms are not research.
      if (u.protocol !== 'https:' || u.username || u.password || u.port || !isPublic(u.hostname))
        return failed('refused');
      if (onSharedBoard(at)) return failed('refused');
      const may = await allowed(u);
      if (may !== true) return failed(may);
      const res = await get(at);
      if (typeof res === 'string') return failed(res);
      if (res.status >= 300 && res.status < 400) {
        const to = res.headers.get('location');
        if (!to) return failed('unavailable');
        at = new URL(to, at).href;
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
        final_url: at,
        retrieved_at: d.now().toISOString(),
        text,
        sha256: createHash('sha256').update(text).digest('hex'),
      };
    }
    return failed('too_many_redirects');
  };
}
