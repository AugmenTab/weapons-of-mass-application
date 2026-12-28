import { createServer } from 'node:http';
import { json } from 'node:stream/consumers';
import { MOVE, openEndpoint, parts, type Answer } from '../personal/endpoint';
import { LICENCE, MIXED, NEW_QUESTION, NOT_ALLOWED, PERSON_ONLY } from '../personal/mixed';
import { form, GOOD, post } from '../personal/opening';

/**
 * Every outside party of the Compose checks in one container: the public sources and the job board.
 * It counts what it is asked, and `/_set` changes how it answers. All of it is made up.
 */
const end = await openEndpoint('/tmp', { host: '0.0.0.0', port: 8443 });
const ID = '00000000-0000-4000-8000-0000000000a';
const LEVER = 'api.lever.co/v0/postings/alder';
/** `more` are openings beside the usual ones, with `extra` lines. `slow` takes seconds to type into. */
const now = { more: [] as number[], extra: [] as string[], slow: false };
const SLOW = `document.addEventListener('input', () => { const t = Date.now(); while (Date.now() - t < 2500); }, true);`;
const asking = (question: string, name: string) =>
  MOVE.replace('Are you open to relocation?', question).replaceAll('"move"', `"${name}"`);
end.page = (path) => ({
  fields: path.endsWith(NEW_QUESTION)
    ? MOVE + asking('Do you hold a clearance?', 'clearance')
    : path.endsWith(NOT_ALLOWED)
      ? MOVE + asking(LICENCE, 'licence')
      : path.endsWith(PERSON_ONLY)
        ? `${MOVE}<div class="captcha"></div>`
        : MOVE,
  script: now.slow ? SLOW : '',
  after: '',
});
const TITLES: Record<number, string> = {
  6: 'Backend Engineer',
  7: 'Search Engineer',
  8: 'Platform Engineer',
};
/** What public pages say about that employer, for `discovery research`. */
const MORE = 'They are sold in shops and by mail to anybody who wants one of them. '.repeat(8);
const ABOUT: Record<string, string> = {
  'alder.example/about': `<p>Alder Example makes tools for people who keep a garden.</p><p>${MORE}</p>`,
  'news.example.org/alder': `<p>Alder Example is a maker of garden tools.</p><p>Since 1990. ${MORE}</p><a href="https://alder.example/">Site</a>`,
};
let sources = 0;
createServer((req, res) => {
  const say = (status: number, body: unknown) =>
    res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  void (async () => {
    const path = decodeURIComponent(req.url!.slice(1));
    if (path === '_key') return void res.end(end.way.key);
    if (path === '_set') {
      const to = (await json(req)) as { answer?: Answer } & Partial<typeof now>;
      if (to.answer) end.answer = to.answer;
      const { more = now.more, extra = now.extra, slow = now.slow } = to;
      return say(200, Object.assign(now, { more, extra, slow }));
    }
    if (path === '_got')
      return say(200, {
        sources,
        forms: end.got.filter((g) => g.method === 'GET' && g.path.endsWith('/apply')).length,
        posts: await Promise.all(
          end.posts().map(async (g) => ({
            to: g.path,
            fields: [...(await parts(g))].map(([k, v]) => [k, typeof v === 'string' ? v : v.name]),
          })),
        ),
      });
    sources++;
    const world = MIXED();
    const lines = [GOOD[0]!.replace('Hazel', 'Alder'), GOOD[1]!, ...now.extra];
    for (const n of now.more) {
      const terms = now.extra.length ? ['Paid leave'] : undefined;
      (world[LEVER] as object[]).push({ ...post(n, TITLES[n]!, lines, terms), id: `${ID}${n}` });
      world[`jobs.lever.co/alder/${ID}${n}/apply`] = form(
        '<input type="radio" name="move" value="Yes" required><input type="radio" name="move" value="No">',
      );
    }
    if (ABOUT[path]) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return void res.end(`<html><body>${ABOUT[path]}</body></html>`);
    }
    // No rules for readers: such a file is not there.
    if (path.endsWith('/robots.txt')) return say(404, 'none');
    const body = world[path.split('?')[0]!];
    if (body instanceof Response) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return void res.end(await body.text());
    }
    return say(body === undefined ? 503 : 200, body ?? 'down');
  })().catch(() => res.destroy());
}).listen(8080, '0.0.0.0', () => process.stdout.write('board ready\n'));
