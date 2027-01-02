import type { AtsId } from '@wma/shared';
import { HttpError, type Http } from '@wma/discovery';
import { describe, expect, it } from 'vitest';
import { ashbyAdapter } from '../../src/discovery/adapters/ashby';
import { greenhouseAdapter } from '../../src/discovery/adapters/greenhouse';
import { readJobStories } from '../../src/discovery/adapters/hn-jobs';
import { leverAdapter } from '../../src/discovery/adapters/lever';
import type { SourceContext } from '../../src/discovery/types';
import { NOW, profile } from './support';

/** Answers from a script, so nothing can reach the network. */
const scripted = (answer: (url: string) => unknown) => {
  const urls: string[] = [];
  const json = async (url: string) => {
    urls.push(url);
    const r = answer(url);
    if (r instanceof Error) throw r;
    return r;
  };
  return { urls, http: { json } as unknown as Http };
};
const read = (ats: AtsId, body: unknown, slugs = ['example']) => {
  const adapter = { lever: leverAdapter, ashby: ashbyAdapter, greenhouse: greenhouseAdapter }[
    ats as 'lever'
  ];
  const { http } = scripted((url) => {
    const slug = slugs.find((s) => url.includes(s))!;
    return slugs.length > 1 ? (body as Record<string, unknown>)[slug] : body;
  });
  return adapter.fetch({
    http,
    boards: slugs.map((boardSlug) => ({
      ats,
      boardSlug,
      companyId: boardSlug,
      companyName: 'Example',
      region: '',
    })),
    profile,
    now: NOW,
  } as SourceContext);
};
const ID = '00000000-0000-4000-8000-00000000000a';
const down = () => Object.assign(Object.create(HttpError.prototype) as Error, { status: 503 });

describe('board text', () => {
  it('keeps Lever sections and pay wording, where on-call and requirements are stated', async () => {
    const r = await read('lever', [
      {
        id: ID,
        text: 'Senior Platform Engineer',
        descriptionPlain: 'Remote',
        lists: [
          { text: 'Terms', content: '<li>Required on-call</li><li>One week in four</li>' },
          { text: 'Empty' },
        ],
        additional: '<p>Benefits</p>',
        salaryDescription: '<div>USD 150,000 &amp; bonus</div>',
      },
    ]);
    expect(r.status).toBe('ok');
    expect(r.candidates[0]!.description).toBe(
      'Remote\n\nTerms\n- Required on-call\n\n- One week in four\n\nEmpty\n\nBenefits\n\nUSD 150,000 & bonus',
    );
  });
  it('reads a Lever posting that is written in its sections and has no introduction', async () => {
    const two = [
      { text: 'What you will do', content: '<li>Build relays</li>' },
      { text: 'Who we look for', content: '<li>Patience</li>' },
    ];
    const none = { descriptionPlain: '', description: '' };
    const text = async (over: object) =>
      (await read('lever', [{ id: ID, text: 'E', ...none, lists: two, ...over }])).candidates[0]!
        .description;
    expect(await text({})).toBe('What you will do\n- Build relays\n\nWho we look for\n- Patience');
    // Lever has to say that there is none, in both fields, and there has to be more than a footer.
    for (const over of [
      { descriptionPlain: undefined },
      { description: undefined },
      { description: null },
      { descriptionPlain: ' ' },
      { description: '<p></p>' },
      { lists: two.slice(1) },
      { lists: [two[0], { text: 'Empty', content: '<li> </li>' }] },
      { lists: [two[0], { content: '<li>No name</li>' }] },
      { lists: [], additionalPlain: 'Footer' },
    ])
      expect([over, await text(over)]).toEqual([over, null]);
  });
  it('does not take the remote flag of Ashby, which is on for hybrid work too, for remote', async () => {
    const raw = async (over: object) =>
      (await read('ashby', { jobs: [{ id: ID, title: 'E', descriptionPlain: 'T', ...over }] }))
        .candidates[0]!.raw as { isRemote: unknown };
    for (const [isRemote, workplaceType, says] of [
      [true, 'Hybrid', false],
      [true, 'Remote', true],
      [false, 'OnSite', false],
      [false, null, false],
      [true, null, null],
      [true, undefined, null],
      [null, null, null],
    ])
      expect([workplaceType, (await raw({ isRemote, workplaceType })).isRemote]).toEqual([
        workplaceType,
        says,
      ]);
    expect(
      await raw({ secondaryLocations: [{ location: 'Oslo' }, { location: ' ' }, {}] }),
    ).toMatchObject({ otherLocations: ['Oslo'] });
  });
  it('never offers a listing Ashby does not list', async () => {
    const r = await read('ashby', {
      jobs: [{ id: ID, title: 'Engineer', isListed: false, descriptionPlain: 'Hidden' }],
    });
    expect(r).toEqual({ status: 'ok', candidates: [] });
  });
});

describe('an empty board and a broken one are different', () => {
  it.each<[AtsId, unknown]>([
    ['greenhouse', { jobs: [] }],
    ['ashby', { jobs: [] }],
    ['lever', []],
  ])('%s with no jobs is a real zero', async (ats, body) => {
    expect(await read(ats, body)).toEqual({ status: 'ok', candidates: [] });
  });
  it.each<[AtsId, unknown]>([
    ['greenhouse', {}],
    ['greenhouse', null],
    ['greenhouse', { jobs: { a: 1 } }],
    ['ashby', { error: 'x' }],
    ['ashby', null],
    ['lever', { ok: false }],
    ['lever', null],
  ])('%s answering %j is unavailable', async (ats, body) => {
    expect(await read(ats, body)).toMatchObject({
      status: 'unavailable',
      candidates: [],
      failedBoards: ['example'],
    });
  });
  it.each<[AtsId, (rows: unknown[]) => unknown, object]>([
    ['greenhouse', (jobs) => ({ jobs }), { id: 1, title: 'Engineer' }],
    ['ashby', (jobs) => ({ jobs }), { id: ID, title: 'Engineer' }],
    ['lever', (rows) => rows, { id: ID, text: 'Engineer' }],
  ])('%s keeps the good listing beside a malformed one, and says so', async (ats, wrap, good) => {
    const r = await read(ats, wrap([null, good, { id: 'x' }]));
    expect(r).toMatchObject({
      status: 'partial',
      detail: '2 listings could not be read',
      incompleteBoards: ['example'],
    });
    expect(r.failedBoards).toBeUndefined();
    expect(r.candidates).toHaveLength(1);
    expect(await read(ats, wrap([null]))).toMatchObject({ status: 'unavailable' });
  });
  it.each<[AtsId, (rows: unknown[]) => unknown, object]>([
    ['greenhouse', (jobs) => ({ jobs }), { id: 'abc', title: 'Engineer' }],
    ['greenhouse', (jobs) => ({ jobs }), { id: 0, title: 'Engineer' }],
    [
      'greenhouse',
      (jobs) => ({ jobs }),
      { id: 7, title: 'Engineer', absolute_url: 'https://boards.greenhouse.io/example/jobs/8' },
    ],
    ['ashby', (jobs) => ({ jobs }), { id: 'a', title: 'Engineer' }],
    ['lever', (rows) => rows, { id: 'a', text: 'Engineer' }],
  ])('%s: a number the provider does not give is no listing', async (ats, wrap, row) => {
    expect(await read(ats, wrap([row]))).toMatchObject({ status: 'unavailable', candidates: [] });
  });
  it('one number for two different listings names neither, and the same row twice is one', async () => {
    const job = (title: string) => ({ id: 1, title });
    const twice = await read('greenhouse', { jobs: [job('A'), job('A'), { id: 2, title: 'C' }] });
    expect([twice.status, twice.candidates.length]).toEqual(['ok', 2]);
    const r = await read('greenhouse', { jobs: [job('A'), job('B'), { id: 2, title: 'C' }] });
    expect([r.status, r.candidates.map((c) => c.atsJobId)]).toEqual(['partial', ['2']]);
  });
  const one: Record<AtsId, (row: object) => unknown> = {
    greenhouse: (r) => ({ jobs: [{ id: 42, title: 'E', content: 'Text.', ...r }] }),
    ashby: (r) => ({ jobs: [{ id: ID, title: 'E', descriptionPlain: 'Text.', ...r }] }),
    lever: (r) => [{ id: ID, text: 'E', descriptionPlain: 'Text.', ...r }],
  };
  it.each<[AtsId, string, unknown]>([
    ['greenhouse', 'content', undefined],
    ['greenhouse', 'content', ''],
    ['greenhouse', 'content', '&lt;p&gt;&lt;/p&gt;'],
    ['greenhouse', 'content', '&lt;p&gt;&amp;nbsp;\u200b&lt;/p&gt;'],
    ['ashby', 'descriptionPlain', undefined],
    ['ashby', 'descriptionPlain', ' \n '],
    ['lever', 'descriptionPlain', undefined],
    ['lever', 'descriptionPlain', ' '],
  ])('%s: a blank %s (%j) is no description', async (ats, field, value) => {
    expect((await read(ats, one[ats]({}))).candidates[0]!.description).toBe('Text.');
    expect((await read(ats, one[ats]({ [field]: value }))).candidates[0]!.description).toBeNull();
  });
  it.each<[AtsId, object, string | null]>([
    // Whatever stands around it, the description itself has to be there.
    ['lever', { descriptionPlain: undefined }, null],
    ['lever', { descriptionPlain: '' }, null],
    ['lever', { descriptionPlain: ' \u200b', description: '<p>&#8203;</p>' }, null],
    // A blank plain text gives way to a usable HTML one.
    [
      'lever',
      { descriptionPlain: ' ', description: '<p>Body</p>' },
      'Body\n\nTerms\n- On-call\n\nFooter',
    ],
    ['ashby', { descriptionPlain: '', descriptionHtml: '<p>Body</p>' }, 'Body'],
    ['ashby', { descriptionPlain: ' ', descriptionHtml: '<p></p>' }, null],
  ])('%s with %j reads as %j', async (ats, over, text) => {
    const around = {
      lists: [{ text: 'Terms', content: '<li>On-call</li>' }],
      additionalPlain: 'Footer',
    };
    const r = await read(ats, one[ats]({ ...(ats === 'lever' ? around : {}), ...over }));
    expect(r.candidates[0]!.description).toBe(text);
  });
  it.each<[AtsId, object]>([
    ['greenhouse', { id: [42] }],
    ['greenhouse', { id: Number.MAX_SAFE_INTEGER + 2 }],
    ['greenhouse', { id: 42.5 }],
    ['greenhouse', { id: -42 }],
    ['greenhouse', { id: '042' }],
    ['greenhouse', { id: true }],
    ['greenhouse', { content: ['Text.'] }],
    ['greenhouse', { title: ['E'] }],
    ['greenhouse', { title: '   ' }],
    ['greenhouse', { title: '&nbsp;' }],
    ['ashby', { title: ' \u200b' }],
    ['ashby', { title: '--' }],
    ['lever', { text: ' \n ' }],
    ['lever', { text: '<b></b>' }],
    ['lever', { id: [ID] }],
    ['lever', { descriptionPlain: ['Text.'] }],
    ['lever', { additionalPlain: ['Footer'] }],
    ['lever', { lists: [{ text: 'Terms', content: ['On-call'] }] }],
    ['lever', { salaryRange: { min: ['1'] } }],
    ['ashby', { id: [ID] }],
    ['ashby', { descriptionPlain: ['Text.'] }],
    ['ashby', { isListed: 'false' }],
  ])('%s: a row with %j is not read, and its sibling is', async (ats, over) => {
    const rows = (b: unknown) =>
      (Array.isArray(b) ? b : (b as { jobs: object[] }).jobs) as object[];
    const next = ats === 'greenhouse' ? 7 : ID.replace(/a$/, 'c');
    const both = [...rows(one[ats](over)), ...rows(one[ats]({ id: next }))];
    const r = await read(ats, ats === 'lever' ? both : { jobs: both });
    expect([r.status, r.detail, r.candidates.map((c) => c.atsJobId)]).toEqual([
      'partial',
      '1 listing could not be read',
      [String(next)],
    ]);
  });
  it.each([
    [1764547200000, '2025-12-01T00:00:00.000Z'],
    ['2026-12-01', '2026-12-01T00:00:00.000Z'],
    [['2026-12-01'], null],
    [{ at: 1 }, null],
    [true, null],
    ['soon', null],
    [1e20, null],
    [undefined, null],
  ])('lever: a date of %j reads as %s, and the listing is kept', async (createdAt, date) => {
    const r = await read('lever', one.lever({ createdAt }));
    expect([r.status, r.candidates.map((c) => c.postedAt)]).toEqual(['ok', [date]]);
  });
  it('takes a Greenhouse number as a number or as its digits', async () => {
    for (const id of [42, '42', Number.MAX_SAFE_INTEGER])
      expect((await read('greenhouse', one.greenhouse({ id }))).candidates[0]!.atsJobId).toBe(
        String(id),
      );
  });
  const OTHER = ID.replace(/a$/, 'b');
  const GH = 'https://boards.greenhouse.io';
  it.each<[AtsId, string, unknown, boolean]>([
    ['greenhouse', 'absolute_url', `${GH}/example/jobs/42?gh_src=x`, true],
    ['greenhouse', 'absolute_url', `${GH}/%65xample/jobs/42`, true],
    ['greenhouse', 'absolute_url', 'https://careers.example.org/job?gh_jid=42', true],
    ['greenhouse', 'absolute_url', 'https://careers.example.org/tools', true],
    ['greenhouse', 'absolute_url', `${GH}/example/jobs/42/jobs/43`, false],
    ['greenhouse', 'absolute_url', `${GH}/other/jobs/42`, false],
    ['greenhouse', 'absolute_url', `${GH}/example/jobs/43`, false],
    ['greenhouse', 'absolute_url', `${GH}/example`, false],
    ['greenhouse', 'absolute_url', 'https://boards.eu.greenhouse.io/example/jobs/42', false],
    ['greenhouse', 'absolute_url', `https://jobs.lever.co/example/${ID}`, false],
    ['greenhouse', 'absolute_url', 'https://careers.example.org/job?gh_jid=43', false],
    ['greenhouse', 'absolute_url', 'nowhere', false],
    ['greenhouse', 'absolute_url', 42, false],
    ['lever', 'hostedUrl', `https://jobs.lever.co/example/${ID}`, true],
    ['lever', 'hostedUrl', 'https://careers.example.org/tools', true],
    ['lever', 'hostedUrl', `https://jobs.lever.co/example/${OTHER}`, false],
    ['lever', 'hostedUrl', `https://jobs.lever.co/other/${ID}`, false],
    ['ashby', 'jobUrl', `https://jobs.ashbyhq.com/example/${ID}`, true],
    ['ashby', 'jobUrl', 'https://careers.example.org/tools', true],
    ['ashby', 'jobUrl', `https://jobs.ashbyhq.com/example/${OTHER}`, false],
  ])('%s: a listing whose %s is %s: %s', async (ats, field, url, fits) => {
    const r = await read(ats, one[ats]({ [field]: url }));
    expect([r.status, r.candidates.length]).toEqual(fits ? ['ok', 1] : ['unavailable', 0]);
  });
  it('one board down does not stop another', async () => {
    const r = await read('lever', { one: down(), two: [{ id: ID, text: 'Engineer' }] }, [
      'one',
      'two',
    ]);
    expect(r).toMatchObject({ status: 'partial', failedBoards: ['one'] });
    expect(r.candidates).toHaveLength(1);
  });
});

describe('Hacker News job stories', () => {
  const job = (id: number, over = {}) => ({ id, type: 'job', title: `Job ${id}`, ...over });
  const run = (ids: unknown, items: Record<number, unknown> = {}) => {
    const s = scripted((url) => {
      const id = /item\/(\d+)/.exec(url)?.[1];
      return id ? items[Number(id)] : ids;
    });
    return readJobStories(s.http).then((r) => ({ r, urls: s.urls }));
  };
  it('needs no employer list, reads each story once and never follows its link', async () => {
    const { r, urls } = await run([1, 1, 2, 3], {
      1: job(1, { url: 'https://example.org/jobs?ref=hn' }),
      2: job(2, { url: 'https://user:pass@example.org/' }),
      3: job(3, { url: 'javascript:alert(1)', text: '<p>Remote &amp; paid</p>' }),
    });
    expect(urls).toHaveLength(4);
    expect(urls.every((u) => u.startsWith('https://hacker-news.firebaseio.com/v0/'))).toBe(true);
    expect(r.status).toBe('ok');
    expect(r.leads.map((l) => [l.key, l.claimedUrl])).toEqual([
      ['hn:1', 'https://example.org/jobs?ref=hn'],
      ['hn:2', null],
      ['hn:3', null],
    ]);
    expect(r.leads[2]!.text).toBe('Remote & paid');
  });
  it('drops dead stories, counts unreadable ones and tells an outage from an empty feed', async () => {
    const { r } = await run([1, 2, 3], { 1: job(1, { dead: true }), 2: job(9), 3: job(3) });
    expect(r).toMatchObject({ status: 'partial', detail: '1 of 3 stories failed' });
    expect(r.leads.map((l) => l.key)).toEqual(['hn:3']);
    expect((await run([])).r).toEqual({ status: 'ok', leads: [] });
    expect((await run(down())).r.status).toBe('unavailable');
    expect((await run({ error: 'x' })).r.status).toBe('unavailable');
  });
});
