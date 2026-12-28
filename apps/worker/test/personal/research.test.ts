import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { collector, robotsAllow, tidy } from '../../src/personal/research/collect';
import { researchText } from '../../src/personal/research/words';
import { pageText } from '../../src/personal/pages';

const LONG = 'Hazel makes tools for people who mend things. '.repeat(12);
const html = (body = `<p>${LONG}</p>`, over: ResponseInit = {}) =>
  new Response(`<html><body>${body}</body></html>`, {
    headers: { 'content-type': 'text/html' },
    ...over,
  });
const to = (location: string) => new Response(null, { status: 302, headers: { location } });
beforeEach(() => {
  vi.stubEnv('WMA_MODE', 'discover');
  vi.stubEnv('WMA_HOME', '/nowhere');
});
afterEach(() => vi.unstubAllEnvs());

function reader(
  pages: Record<string, () => Response>,
  over: { stopped?: boolean; requests?: number } = {},
) {
  const sent: string[] = [];
  const waits: number[] = [];
  let clock = 0;
  const read = collector(
    {
      fetch: (async (url: string) => {
        sent.push(url);
        const p = pages[url];
        if (p) return p();
        return new Response('', { status: 404 });
      }) as unknown as typeof fetch,
      now: () => new Date(clock),
      sleep: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
      stopped: () => over.stopped ?? false,
    },
    { requests: over.requests ?? 20, gap_ms: 1000 },
  );
  return { read, sent, waits };
}
const PAGE = 'https://hazel.example/about';
const ROBOTS = 'https://hazel.example/robots.txt';

describe('robots.txt', () => {
  const FILE = `User-agent: *\nDisallow: /search\nAllow: /search/about\nDisallow: /*.pdf$\n\nUser-agent: other\nDisallow: /`;
  it.each([
    ['/about', true],
    ['/search?q=x', false],
    ['/search/about', true],
    ['/a/b.pdf', false],
    ['/a/b.pdf?x', true],
  ])('%s: %s', (path, may) => expect(robotsAllow(FILE, path)).toBe(may));
  it('puts rules for this reader before those for everybody', () => {
    const named = 'User-agent: *\nDisallow:\n\nUser-agent: woma-personal-reader\nDisallow: /';
    expect(robotsAllow(named, '/about')).toBe(false);
    expect(robotsAllow('', '/about')).toBe(true);
  });
});

describe('collecting a page', () => {
  it('keeps its words with their digest, and asks for the rules first', async () => {
    const r = reader({ [PAGE]: html });
    const got = await r.read(PAGE);
    expect(got).toMatchObject({ ok: true, url: PAGE, final_url: PAGE, text: LONG.trim() });
    expect(r.sent).toEqual([ROBOTS, PAGE]);
    expect(r.waits).toEqual([1000]);
    await r.read(PAGE);
    expect(r.sent.filter((u) => u === ROBOTS)).toHaveLength(1);
  });
  it('masks what looks like a key, as every text that is kept', async () => {
    const key = 'Zm9vYmFyYmF6cXV4MTIzNDU2';
    const r = reader({
      [PAGE]: () => html(`<p>${LONG}</p><p>Authorization: Bearer ${key} is made up.</p>`),
    });
    const got = await r.read(PAGE);
    expect(got.ok && got.text).toContain('is made up.');
    expect(JSON.stringify(got)).not.toContain(key);
  });
  it('follows a redirect, by the rules of where it leads', async () => {
    const far = 'https://hazel-group.example/about';
    const r = reader({ [PAGE]: () => to(far), [far]: html });
    expect(await r.read(PAGE)).toMatchObject({ ok: true, final_url: far });
    const shut = reader({
      [PAGE]: () => to(far),
      [far]: html,
      'https://hazel-group.example/robots.txt': () => new Response('User-agent: *\nDisallow: /'),
    });
    expect(await shut.read(PAGE)).toMatchObject({ ok: false, failure: 'robots' });
    expect(shut.sent).not.toContain(far);
  });
  it.each([
    'http://hazel.example/about',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://postgres/',
    'https://db.internal/',
    'https://hazel.example:8443/',
    'https://me:pw@hazel.example/',
    'https://jobs.lever.co/hazel/1',
  ])('asks nobody for %s, nor when a page leads there', async (url) => {
    const r = reader({ [PAGE]: () => to(url) });
    expect(await r.read(url)).toMatchObject({ ok: false, failure: 'refused' });
    expect(r.sent).toEqual([]);
    expect(await r.read(PAGE)).toMatchObject({ ok: false, failure: 'refused' });
    expect(r.sent).toEqual([ROBOTS, PAGE]);
  });
  it.each<[string, () => Response, string]>([
    ['a refusal', () => html('', { status: 403 }), 'refused'],
    ['a sign-in', () => html('', { status: 401 }), 'refused'],
    ['too many requests', () => html('', { status: 429 }), 'unavailable'],
    [
      'a file',
      () => new Response('%PDF', { headers: { 'content-type': 'application/pdf' } }),
      'not_a_page',
    ],
    ['a page without words', () => html('<div id="root"></div>'), 'needs_script'],
    ['too much', () => html('x'.repeat(8 * 1024 * 1024 + 1)), 'too_large'],
    ['a circle', () => to(PAGE), 'too_many_redirects'],
  ])('takes %s for an answer', async (_n, answer, failure) => {
    const r = reader({ [PAGE]: answer });
    expect(await r.read(PAGE)).toMatchObject({ ok: false, failure });
  });
  it('reads nothing when the rules cannot be read, when stopped, or out of requests', async () => {
    const broken = reader({ [PAGE]: html, [ROBOTS]: () => new Response('', { status: 503 }) });
    expect(await broken.read(PAGE)).toMatchObject({ failure: 'robots' });
    const stopped = reader({ [PAGE]: html }, { stopped: true });
    expect(await stopped.read(PAGE)).toMatchObject({ failure: 'stopped' });
    expect(stopped.sent).toEqual([]);
    const spent = reader({ [PAGE]: html }, { requests: 1 });
    expect(await spent.read(PAGE)).toMatchObject({ failure: 'over_budget' });
  });
  it('is no part of Record mode', async () => {
    vi.stubEnv('WMA_MODE', 'record');
    const r = reader({ [PAGE]: html });
    await expect(r.read(PAGE)).rejects.toThrow('capability denied');
    expect(r.sent).toEqual([]);
  });
});

describe('the words of a page', () => {
  const words = (body: string) => researchText(`<html><body>${body}</body></html>`)!.split('\n\n');
  it('are those of its main part, without menus and footnote marks', () => {
    expect(
      words(
        '<nav>Menu</nav><main><h1>About</h1><p>We mend<sup class="reference">[4]</sup> things.</p></main><footer>Links</footer>',
      ),
    ).toEqual(['# About', 'We mend things.']);
  });
  it('count where they fade in, unfold or are sent later', () => {
    expect(
      words(
        '<main><div class="opacity-0 hidden" aria-hidden="true"><p>Fades in.</p></div><details><summary>Q</summary>Yes.</details></main><div hidden id="S:0"><p>Sent later.</p></div>',
      ),
    ).toEqual(['Fades in.', 'Q', 'Yes.', 'Sent later.']);
    expect(words('<p>Seen.</p><p hidden>Gone.</p><p style="display: none">Gone.</p>')).toEqual([
      'Seen.',
    ]);
  });
  it('end with where the links lead, which is how an article names an employer', () => {
    expect(
      words(
        '<p>See <a href="https://www.Hazel.example/x?y">them</a>, <a href="/in">us</a>, <a href="mailto:a@b.example">mail</a>.</p><nav><a href="https://menu.example">m</a></nav>',
      ),
    ).toEqual(['See them, us, mail.', '[Links to: hazel.example]']);
  });
  it('keep the cells of a row together', () => {
    expect(
      words(
        '<table><tr><th>Status</th><td><p>Active</p></td></tr><tr><td>A</td><td>B</td></tr></table>',
      ),
    ).toEqual(['Status | Active', 'A | B']);
  });
  it('are no answer to whether a link is shown: that reader stays strict', () => {
    const hidden = '<div class="hidden"><p>Open jobs</p></div><p>Seen words.</p>';
    expect(pageText(`<html><body>${hidden}</body></html>`)).not.toContain('Open jobs');
  });
});

it('keeps a paragraph on one line and nobody’s address', () => {
  expect(tidy('One\n line\n\n\n Ask jo.b@hazel.example now ')).toBe(
    'One line\n\nAsk [address] now',
  );
});
