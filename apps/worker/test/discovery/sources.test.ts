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
  it.each<[AtsId, (row: object) => unknown, object]>([
    ['greenhouse', (r) => ({ jobs: [{ id: 1, title: 'E', ...r }] }), { content: '' }],
    ['ashby', (r) => ({ jobs: [{ id: ID, title: 'E', ...r }] }), { descriptionPlain: '' }],
    ['lever', (r) => [{ id: ID, text: 'E', ...r }], { descriptionPlain: '' }],
  ])('%s: no description is not an empty one', async (ats, body, empty) => {
    expect((await read(ats, body({}))).candidates[0]!.description).toBeNull();
    expect((await read(ats, body(empty))).candidates[0]!.description).toBe('');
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
