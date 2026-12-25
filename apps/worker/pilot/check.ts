import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium, type Browser } from 'playwright';
import { alerts } from './alerts';
import { apply, packetHash } from './application';
import { scan, watch, stories } from './discovery';

const config = watch.parse({
  boards: ['greenhouse', 'ashby', 'lever'].map((ats) => ({
    ats,
    slug: 'sample',
    employer: 'Example',
  })),
  titles: ['engineer'],
  flag: ['on-call'],
});
const fake: typeof fetch = async (input) => {
  const host = new URL(String(input)).hostname;
  if (host === 'api.lever.co') {
    const j = {
      text: 'Backend Engineer',
      id: 'one',
      descriptionPlain: 'Remote',
      lists: [{ content: '<li>Haskell</li>' }],
    };
    return Response.json([j, j]);
  }
  if (host === 'api.ashbyhq.com')
    return Response.json({ jobs: [{ id: 'abc', title: 'Engineer', descriptionPlain: 'on-call' }] });
  if (host === 'boards-api.greenhouse.io')
    return Response.json({
      jobs: [
        { id: 1, title: 'Writer', content: '&lt;p&gt;Remote&lt;/p&gt;', location: { name: 'US' } },
      ],
    });
  throw Error('unexpected');
};
test('read guards run before networking', async () => {
  let calls = 0;
  for (const mode of ['record', 'missing', 'legacy']) {
    process.env.WMA_MODE = mode;
    process.env.WMA_STOP = mode === 'legacy' ? '1' : '0';
    await assert.rejects(
      scan(config, async () => {
        calls++;
        return Response.json([]);
      }),
    );
  }
  assert.equal(calls, 0);
  process.env.WMA_STOP = '0';
});
test('job discovery without seed employers never follows external links', async () => {
  const urls: string[] = [];
  const result = await stories(async (input) => {
    urls.push(String(input));
    return Response.json(
      String(input).endsWith('jobstories.json')
        ? [1, 1, 2]
        : { id: 1, title: 'Engineer', type: 'job', url: 'https://example.org' },
    );
  });
  assert.equal(urls.length, 3);
  assert.ok(urls.every((u) => u.startsWith('https://hacker-news.firebaseio.com/')));
  assert.equal(result.jobs.length, 1);
  assert.equal(result.failures.length, 1);
});
test('three public feeds, repeats, flags and partial outages', async () => {
  const r = await scan(config, fake);
  assert.equal(r.leads.length, 3);
  assert.equal(r.leads[0]?.description, 'Remote\n Haskell');
  assert.deepEqual(r.leads[1]?.flags, ['on-call']);
  assert.equal(r.leads[2]?.description, 'Remote');
  assert.equal(
    (await scan(config, async () => new Response('', { status: 429 }))).failures.length,
    3,
  );
});
test('alerts strip tracking, reject lookalikes, decode quoted printable and base64', () => {
  const raw =
    'https://www.linkedin.com/comm/jobs/view/1234/?tracking=abc https://www.indeed.com/viewjob?jk=3Da204bb4aacc24d63&amp;x=1 https://www.linkedin.com.evil.example/jobs/view/432';
  const expected = ['linkedin:1234', 'indeed:a204bb4aacc24d63'];
  assert.deepEqual([...alerts(raw).keys()], expected);
  assert.deepEqual(
    [
      ...alerts(
        'Content-Transfer-Encoding: base64\r\n\r\n' + Buffer.from(raw).toString('base64'),
      ).keys(),
    ],
    expected,
  );
});
test('offline Chromium: inspect, changed inputs, unknown fields, duplicate prevention and ambiguous send', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pilot-'));
  const real = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM });
  try {
    const job = (await scan(config, fake)).leads[0]!;
    const html =
      '<h1>Backend Engineer</h1><form action="/sample/one/apply" method="POST" enctype="multipart/form-data"><input name=name><input name=email type=email><input name=phone type=tel><input name=resume type=file><button type=submit>Apply</button></form>';
    let body = html,
      posts = 0,
      success = true,
      timeout = false,
      payload = '';
    const browser = {
      newContext: async (options: Parameters<Browser['newContext']>[0]) => {
        const ctx = await real.newContext({ ...options, offline: true });
        await ctx.route('**/*', (route) => {
          const r = route.request();
          if (r.method() === 'GET') return route.fulfill({ contentType: 'text/html', body });
          posts++;
          payload = r.postDataBuffer()?.toString() ?? '';
          if (timeout) return route.abort('timedout');
          return route.fulfill({
            status: success ? 200 : 503,
            contentType: 'text/html',
            body: 'Application submitted!',
          });
        });
        return ctx;
      },
    } as Browser;
    const preview = await apply(browser, dir, job);
    assert.equal(typeof preview, 'object', JSON.stringify(preview));
    if (typeof preview === 'string') throw Error('no preview');
    const data = { name: 'Test User', phone: '5550100', email: 'user@example.org' },
      pdf = Buffer.from('%PDF-synthetic');
    const grant = {
      formHash: preview.formHash,
      revision: job.revision,
      packetHash: packetHash(data, pdf),
      until: new Date(Date.now() + 60000).toISOString(),
    };
    const auth = { grant, data, pdf };
    assert.equal(
      await apply(browser, dir, job, { ...auth, pdf: Buffer.from('different') }),
      'changed or expired',
    );
    body = html.replace('</form>', '<input name=other></form>');
    assert.equal(await apply(browser, dir, job, auth), 'review');
    body = html + ' ';
    assert.equal(await apply(browser, dir, job, auth), 'changed or expired');
    body = html;
    assert.equal(posts, 0);
    assert.equal(await apply(browser, dir, job, auth), 'acknowledged');
    assert.match(payload, /user@example.org/);
    assert.match(payload, /%PDF-synthetic/);
    assert.equal(await apply(browser, dir, job, auth), 'already attempted');
    success = false;
    const other = mkdtempSync(join(dir, 'other'));
    assert.equal(await apply(browser, other, job, auth), 'uncertain');
    assert.equal(await apply(browser, other, job, auth), 'already attempted');
    assert.equal(readdirSync(other).length, 1);
    timeout = true;
    const lost = mkdtempSync(join(dir, 'lost'));
    assert.equal(await apply(browser, lost, job, auth), 'uncertain');
    assert.equal(await apply(browser, lost, job, auth), 'already attempted');
    assert.equal(posts, 3);
  } finally {
    await real.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
