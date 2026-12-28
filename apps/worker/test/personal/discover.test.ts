import { chmodSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { discovery, leads } from '@wma/db';
import { setStopProbe } from '@wma/shared';
import { publicHttp, runDiscovery, type DiscoverDeps } from '../../src/personal/discover';
import { setupEnv, type TestEnv, type TestTenant } from '../helpers';
import { DAYS, deliver, settings, SLOTS, summary, world } from './world';

let env: TestEnv;
let box: string;
let o: TestTenant;
beforeAll(async () => (env = await setupEnv()));
afterAll(() => env.cleanup());
beforeEach(async () => {
  box = mkdtempSync(join(tmpdir(), 'woma-found-'));
  o = await env.makeTenant();
});
afterEach(() => rmSync(box, { recursive: true, force: true }));

function run(
  day: 0 | 1,
  over: Partial<DiscoverDeps> & { w?: ReturnType<typeof world>; slot?: string | null } = {},
) {
  const { w = world(day), slot = SLOTS[day]!, ...rest } = over;
  return runDiscovery(
    {
      handle: o.handle,
      userId: o.userId,
      http: publicHttp({ fetch: w.fetch, sleep: async () => {} }),
      pages: w.fetch,
      sleep: async () => {},
      settings: settings(box),
      now: () => new Date(DAYS[day]),
      stopped: () => false,
      ...rest,
    },
    slot,
  );
}
const list = async () => {
  const all = await leads.listLeads(o.handle, o.userId, { now: () => new Date(DAYS[1]) });
  return new Map(all.map((l) => [l.label, l.id]));
};
const lead = async (label: string) =>
  leads.getLead(o.handle, o.userId, (await list()).get(label)!, { now: () => new Date(DAYS[1]) });
const looks = async (label: string) =>
  (await lead(label)).sources.flatMap((s) => s.observations.map((x) => x.outcome ?? 'text'));

describe('a mailbox that cannot be read in the stack', () => {
  it('fails by itself, and the other sources are read all the same', async () => {
    deliver(box, 0);
    // The messages lie there, but nobody says how old this copy is.
    const r = await run(0, { copiedAlerts: true });
    const all = summary(r) as Record<string, string>;
    expect(r.status).toBe('partial');
    expect(all.alerts).toBe('missing');
    expect(all['lever:cedar']).toBe('ok, 1 new');
  });
});

describe('two daily runs over every source, starting with no lead', () => {
  it('says what is new, unchanged, changed, missing, unresolved and failed', async () => {
    expect((await list()).size).toBe(0);
    deliver(box, 0);
    const w = world(0);
    const first = await run(0, { w });
    expect([first.status, summary(first)]).toEqual([
      'finished',
      {
        'greenhouse:juniper': 'ok, 3 new, 1 passed_over',
        'lever:cedar': 'ok, 1 new',
        'ashby:willow': 'ok, 1 new',
        'hn-thread': 'ok, 1 unchanged',
        'hn-jobs': 'ok, 1 new, 1 passed_over',
        // Two addresses of one listing are one job, and it is the one the board already gave.
        alerts: 'ok, 1 unchanged, 1 unresolved, 1 messages',
        // Without approved preferences nothing is cleared or ruled out.
        judged:
          'ok, 6 open, 5 needs.passages_not_read, 6 needs.preferences_not_approved, 5 needs.text_incomplete',
      },
    ]);
    const labels = [...(await list()).keys()].sort();
    expect(labels).toEqual([
      'Birch Example (YC S26) is hiring a founding engineer',
      'Compiler Engineer (willow)',
      'Data Engineer (juniper)',
      'Platform Engineer (juniper)',
      'Relay Engineer (cedar)',
      'Tools Engineer (juniper)',
      'linkedin job 1234',
    ]);
    const relay = await lead('Relay Engineer (cedar)');
    expect(relay.sources).toHaveLength(1);
    expect(relay.sources[0]).toMatchObject({
      role: 'unknown',
      url: 'https://jobs.lever.co/cedar/00000000-0000-4000-8000-000000000001',
    });
    const text = relay.sources[0]!.observations[0]!.text!;
    for (const part of ['Pay: 150000 to 170000 USD', 'Terms\n- Fully remote'])
      expect(text).toContain(part);
    // Nobody opened the employer's own address or a link from a message.
    expect(w.asked.filter((u) => /linkedin|birch/.test(u))).toEqual([]);

    deliver(box, 1);
    const second = await run(1);
    expect([second.status, summary(second)]).toEqual([
      'partial',
      {
        'greenhouse:juniper': 'ok, 1 unchanged, 1 changed, 1 missing, 1 passed_over',
        'lever:cedar': 'ok, 1 unchanged',
        'ashby:willow': 'failed',
        'hn-thread': 'ok, 1 unchanged',
        'hn-jobs': 'ok, 1 unchanged, 1 passed_over',
        alerts: 'ok, 1 unresolved, 1 messages, 1 read_before, 1 links_without_a_job',
        judged:
          'ok, 4 open, 1 not_read, 4 needs.passages_not_read, 4 needs.preferences_not_approved, 4 needs.text_incomplete',
      },
    ]);
    expect([...(await list()).keys()].sort()).toEqual(labels);
    expect(await looks('Platform Engineer (juniper)')).toEqual(['text']);
    expect(await looks('Tools Engineer (juniper)')).toEqual(['text', 'text']);
    expect(await looks('Data Engineer (juniper)')).toEqual(['text', 'not_found']);
    // The board that did not answer proves nothing about its jobs.
    expect(await looks('Compiler Engineer (willow)')).toEqual(['text']);

    const [last] = await discovery.latestRuns(o.handle, o.userId);
    const board = last!.sources.find((s) => s.source === 'greenhouse:juniper')!;
    expect(board.items.map((i) => [i.what, i.label])).toEqual([
      ['changed', 'Tools Engineer (juniper)'],
      ['missing', 'Data Engineer (juniper)'],
    ]);
    expect(JSON.stringify([last, relay])).not.toContain('SECRET');
    // The same day again, however often it is asked for, does nothing.
    const idle = world(1);
    expect((await run(1, { w: idle })).status).toBe('done');
    expect(idle.asked).toEqual([]);
  });
});

describe('triggers, crashes and stops', () => {
  it('starts one run for two triggers at once', async () => {
    const w = world(0);
    const both = await Promise.all([run(0, { w }), run(0, { w })]);
    expect(both.map((r) => r.status).filter((s) => s === 'running' || s === 'done')).toHaveLength(
      1,
    );
    expect(w.asked.filter((u) => u.includes('juniper'))).toHaveLength(1);
  });
  it('takes over after a crash without repeating what was saved', async () => {
    const claim = await discovery.claimRun(o.handle, o.userId, SLOTS[0]!, {
      now: () => new Date(DAYS[0]),
    });
    expect(claim.run).not.toBeNull();
    expect((await run(0)).status).toBe('running');
    const later = () => new Date(Date.parse(DAYS[0]) + discovery.RUN_LEASE_MS + 1000);
    expect((await run(0, { now: later })).status).toBe('partial');
    const runs = await discovery.latestRuns(o.handle, o.userId);
    expect(runs.map((r) => r.status)).toEqual(['partial', 'abandoned']);
  });
  it('asks nobody and saves nothing once it is stopped, and does the day afterwards', async () => {
    const none = world(0);
    expect((await run(0, { w: none, stopped: () => true })).status).toBe('stopped');
    expect(none.asked).toEqual([]);

    // Stopped while the first board answers: that answer is not saved and no other is asked for.
    const w = world(0);
    let stop = false;
    const cut = {
      ...w,
      fetch: (async (u: string) => {
        const r = await w.fetch(u);
        if (u.includes('jobstories')) stop = true;
        return r;
      }) as typeof fetch,
    };
    setStopProbe(() => stop);
    try {
      expect((await run(0, { w: cut, stopped: () => stop })).status).toBe('stopped');
    } finally {
      setStopProbe(() => false);
    }
    expect(w.asked.at(-1)).toContain('jobstories');
    expect((await list()).size).toBe(0);
    expect((await run(0)).status).toBe('partial');
    expect((await list()).size).toBeGreaterThan(3);
  });
  it('saves nothing when the stop comes between reading and saving', async () => {
    // This message names no board, so the next question comes just before it is saved.
    deliver(box, 1);
    let asked = 0;
    const r = await run(0, {
      settings: { ...settings(box), boards: [], hacker_news: false },
      // Asked at the start, before the folder is read, and before anything is saved.
      stopped: () => ++asked > 2,
    });
    expect([r.status, r.sources]).toEqual(['stopped', []]);
    expect((await list()).size).toBe(0);
  });
  it('does not retry after a stop that arrives while it waits', async () => {
    let calls = 0;
    let stop = false;
    setStopProbe(() => stop);
    try {
      const http = publicHttp({
        fetch: (async () => (calls++, new Response('', { status: 503 }))) as typeof fetch,
        sleep: async () => void (stop = true),
      });
      await expect(http.json('https://api.lever.co/v0/postings/x')).rejects.toThrow();
    } finally {
      setStopProbe(() => false);
    }
    expect(calls).toBe(1);
  });
});

describe('sources that misbehave', () => {
  it('follows no redirect and talks to no other host', async () => {
    const send = vi.fn(async (_u: unknown, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual');
      return new Response(null, { status: 302, headers: { location: 'https://evil.example/' } });
    });
    const http = publicHttp({ fetch: send as unknown as typeof fetch, retries: 0 });
    await expect(http.json('https://api.lever.co/v0/postings/x')).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
    for (const u of [
      'https://evil.example/',
      'http://api.lever.co/x',
      'https://api.lever.co:444/x',
    ])
      await expect(http.json(u)).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('keeps the rest when one board answers nonsense or text that cannot be stored', async () => {
    const bad = {
      jobs: [
        {
          id: '00000000-0000-4000-8000-0000000000b1',
          title: 'Bad Engineer',
          descriptionPlain: 'nul \0 byte',
        },
      ],
    };
    const r = await run(0, {
      w: world(0, {
        'api.ashbyhq.com/posting-api/job-board/willow': bad,
        'api.lever.co/v0/postings/cedar': { not: 'a list' },
      }),
    });
    expect(summary(r)).toMatchObject({
      'ashby:willow': 'partial',
      'lever:cedar': 'failed',
      'greenhouse:juniper': 'ok, 3 new, 1 passed_over',
      // Named in the thread, but its board could not be read: kept with that gap.
      'hn-thread': 'ok, 1 unresolved',
    });
    expect(await looks('Relay Engineer')).toEqual(['error']);
    // Once the board answers, the same lead gets its text.
    const next = await run(1);
    expect(summary(next)['lever:cedar']).toBe('ok, 1 changed');
    expect(await looks('Relay Engineer')).toEqual(['error', 'text']);
  });
  it('calls nothing missing on a board it could read only in part', async () => {
    await run(0);
    const board = 'boards-api.greenhouse.io/v1/boards/juniper/jobs';
    const r = await run(1, {
      w: world(1, { [board]: { jobs: [{ id: 9 }, { id: 1, title: 'Platform Engineer' }] } }),
    });
    expect(summary(r)['greenhouse:juniper']).toMatch(/^partial/);
    expect(summary(r)['greenhouse:juniper']).not.toContain('missing');
    expect(await looks('Data Engineer (juniper)')).toEqual(['text']);
  });
  it('tells a missing folder from one that nothing arrives in', async () => {
    const at = (folder: string) =>
      run(0, { settings: { ...settings(folder), boards: [], hacker_news: false }, slot: null });
    const say = async (folder: string) => summary(await at(folder)).alerts;
    expect(await say(join(box, 'nowhere'))).toBe('missing');
    expect(await say(box)).toBe('stale');
    deliver(box, 0);
    symlinkSync('/etc/hostname', join(box, 'new', 'link'));
    writeFileSync(join(box, 'new', 'note'), 'no mail at all');
    expect(await say(box)).toMatch(/^(partial|ok), /);
    unlinkSync(join(box, 'new', 'link'));
  });
});

const HN = 'hacker-news.firebaseio.com/v0';
const JUNIPER = 'boards-api.greenhouse.io/v1/boards/juniper/jobs';
const WILLOW = '00000000-0000-4000-8000-0000000000a1';

describe('one source that answers nonsense costs only itself', () => {
  it.each<[string, Record<string, unknown>]>([
    ['the thread user is null', { [`${HN}/user/whoishiring.json`]: null }],
    ['its list is no list', { [`${HN}/user/whoishiring.json`]: { submitted: 'x' } }],
    ['a thread is a word', { [`${HN}/item/10.json`]: 'x' }],
    ['a title is a number', { [`${HN}/item/10.json`]: { id: 10, title: 5 } }],
  ])('%s', async (_n, over) => {
    const r = await run(0, { w: world(0, over) });
    expect(summary(r)).toMatchObject({
      'hn-thread': 'failed',
      'greenhouse:juniper': 'ok, 3 new, 1 passed_over',
      'hn-jobs': 'ok, 1 new, 1 passed_over',
    });
    expect(r.status).toBe('partial');
  });
  it('an error that nobody foresaw', async () => {
    const http = publicHttp({ fetch: world(0).fetch, sleep: async () => {} });
    const json = (async (url: string) => {
      if (url.includes('whoishiring')) throw new TypeError('unforeseen');
      return http.json(url);
    }) as typeof http.json;
    expect(summary(await run(0, { http: { ...http, json } }))).toMatchObject({
      'hn-thread': 'failed',
      'greenhouse:juniper': 'ok, 3 new, 1 passed_over',
    });
  });
  it.skipIf(process.getuid?.() === 0)('the alert folder cannot be opened', async () => {
    chmodSync(box, 0);
    try {
      const r = await run(0);
      expect(summary(r)).toMatchObject({
        alerts: 'failed',
        'greenhouse:juniper': 'ok, 3 new, 1 passed_over',
      });
    } finally {
      chmodSync(box, 0o700);
    }
  });
});

describe('boards that nobody configured', () => {
  const link = `https://jobs.ashbyhq.com/willow/${WILLOW}`;
  const none = () => ({ ...settings(null), boards: [] });
  it('are found through a link, whatever the words around it say', async () => {
    const w = world(0, {
      [`${HN}/item/11.json`]: {
        id: 11,
        text: 'Juniper | Remote | USA<p><a href="https://boards.greenhouse.io/juniper/jobs/1">Backend</a>',
      },
      [`${HN}/item/20.json`]: { id: 20, type: 'job', title: 'Willow is hiring', url: link },
    });
    const r = await run(0, { w, settings: none() });
    expect(summary(r)).toMatchObject({
      'greenhouse:juniper': 'ok, 3 new, 1 passed_over',
      'ashby:willow': 'ok, 1 new',
      'hn-thread': 'ok, 1 unchanged',
    });
    expect([...(await list()).keys()]).toContain('Compiler Engineer (willow)');
  });
  it('are asked for by their name, however a link spells it', async () => {
    const link = (board: string, id: string) => `<a href="https://${board}/${id}">x</a>`;
    const text = `Many | Engineer<p>${[
      link('boards.greenhouse.io/%6Auniper/jobs', '1'),
      link('boards.greenhouse.io/juniper/jobs', '1'),
      link('jobs.ashbyhq.com/Willow%20Co', WILLOW),
    ].join(' ')}`;
    const w = world(0, {
      [`${HN}/item/11.json`]: { id: 11, text },
      'api.ashbyhq.com/posting-api/job-board/willow%20co': {
        jobs: [{ id: WILLOW, title: 'Compiler Engineer', descriptionPlain: 'Compilers.' }],
      },
    });
    const r = await run(0, { w, settings: none() });
    expect(summary(r)).toMatchObject({
      'greenhouse:juniper': 'ok, 3 new, 1 passed_over',
      'ashby:willow co': 'ok, 1 new',
      'hn-thread': 'ok, 2 unchanged',
    });
    expect(w.asked.filter((u) => /greenhouse|ashby/.test(u)).sort()).toEqual([
      'api.ashbyhq.com/posting-api/job-board/willow%20co',
      JUNIPER,
    ]);
  });
  it('read a board that is linked to as a whole, for the titles that are wanted', async () => {
    const text = `Juniper | Many roles<p>${[
      'https://boards.greenhouse.io/juniper?utm_source=hn',
      'https://job-boards.greenhouse.io/juniper',
      'https://jobs.ashbyhq.com/',
      'https://juniper.example/careers',
    ]
      .map((u) => `<a href="${u}">x</a>`)
      .join(' ')}`;
    const w = world(0, { [`${HN}/item/11.json`]: { id: 11, text } });
    const r = await run(0, { w, settings: none() });
    expect(summary(r)).toMatchObject({ 'greenhouse:juniper': 'ok, 3 new, 1 passed_over' });
    expect(w.asked.filter((u) => /greenhouse|ashby|juniper/.test(u))).toEqual([JUNIPER]);
    // Whose board it is, a comment does not show.
    expect((await lead('Data Engineer (juniper)')).sources[0]!.role).toBe('unknown');
  });
  it('say how the work is done as the board does, with every place', async () => {
    const job = { id: WILLOW, title: 'Compiler Engineer', descriptionPlain: 'Compilers.' };
    const w = world(0, {
      [`${HN}/item/11.json`]: {
        id: 11,
        text: 'Willow | Engineer<p><a href="https://jobs.ashbyhq.com/willow">x</a>',
      },
      'api.ashbyhq.com/posting-api/job-board/willow': {
        jobs: [
          {
            ...job,
            location: 'Oslo',
            isRemote: true,
            workplaceType: 'Hybrid',
            secondaryLocations: [{ location: 'Bergen' }, { location: 'Tromsø' }],
          },
        ],
      },
    });
    await run(0, { w, settings: none() });
    const text = (await lead('Compiler Engineer (willow)')).sources[0]!.observations[0]!.text!;
    expect(text).toContain(
      'Location: Oslo\nOther locations: Bergen; Tromsø\nWorkplace type: Hybrid\n',
    );
    expect(text).not.toMatch(/remote/i);
  });
  it('are not guessed from a link that names two postings', async () => {
    const two = 'https://boards.greenhouse.io/juniper/jobs/1/jobs/2';
    const w = world(0, {
      [`${HN}/item/11.json`]: { id: 11, text: `Juniper | Engineer<p><a href="${two}">x</a>` },
      [`${HN}/item/20.json`]: { id: 20, type: 'job', title: 'Birch engineer', url: two },
    });
    const r = await run(0, { w, settings: none() });
    expect(summary(r)).toEqual({
      'hn-thread': 'ok, 1 links_without_a_job',
      'hn-jobs': 'ok, 1 new, 1 passed_over, 1 links_without_a_job',
      judged: expect.stringMatching(/^ok, 1 open/) as string,
    });
    expect(w.asked.filter((u) => u.includes('greenhouse'))).toEqual([]);
  });
  it('get their turn when there are more than one run reads', async () => {
    const slugs = ['a1', 'b2', 'c3', 'd4', 'e5'];
    const board = (s: string) => `boards-api.greenhouse.io/v1/boards/${s}/jobs`;
    const links = slugs.map((s) => `<a href="https://boards.greenhouse.io/${s}/jobs/1">x</a>`);
    const over = {
      [`${HN}/item/11.json`]: { id: 11, text: `Many | Engineer<p>${links.join(' ')}` },
      ...Object.fromEntries(
        // One of them never answers. It still waits no longer than the others.
        slugs.slice(1).map((s) => [board(s), { jobs: [{ id: 1, title: 'Engineer', content: s }] }]),
      ),
    };
    const own = { ...none(), boards: settings(null).boards.slice(0, 1) };
    const turns: string[][] = [];
    for (let i = 0; i < 5; i++) {
      const w = world(0, over);
      const now = () => new Date(Date.parse(DAYS[0]) + i * 3600_000);
      const r = await run(0, { w, settings: own, slot: null, maxBoards: 3, now });
      expect(summary(r).boards).toBe('partial');
      const read = w.asked.filter((u) => u.startsWith('boards-api')).map((u) => u.split('/')[3]!);
      // The configured one is read every time.
      expect(read).toContain('juniper');
      turns.push([...new Set(read)].filter((s) => s !== 'juniper').sort());
    }
    expect(turns).toEqual([
      ['a1', 'b2'],
      ['c3', 'd4'],
      ['a1', 'e5'],
      ['b2', 'c3'],
      ['a1', 'd4'],
    ]);
  });
});

describe('a board that is read only in part', () => {
  it('takes a Lever footer for no description', async () => {
    const LEVER = 'api.lever.co/v0/postings/cedar';
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const row = (n: number, descriptionPlain?: string) => ({
      id: id(n),
      text: `Engineer ${n}`,
      descriptionPlain,
      additionalPlain: 'Equal opportunity employer',
    });
    const s = {
      ...settings(null),
      boards: [{ ats: 'lever' as const, slug: 'cedar', region: '' as const }],
    };
    const at = (rows: unknown[]) =>
      run(0, { w: world(0, { [LEVER]: rows }), settings: s, slot: null });
    await at([row(1, 'We fix relays.'), row(2, 'We fix more.')]);
    for (const blank of ['', undefined]) {
      expect(summary(await at([row(1, blank)]))['lever:cedar']).toBe('partial, 1 held');
      for (const n of [1, 2]) expect(await looks(`Engineer ${n} (cedar)`)).toEqual(['text']);
    }
  });
  it('gives a new posting without its description no text, until it has one', async () => {
    const at = (content?: string) =>
      world(0, { [JUNIPER]: { jobs: [{ id: 7, title: 'New Engineer', content }] } });
    const first = summary(await run(0, { w: at(), slot: null }))['greenhouse:juniper'];
    expect(first).toBe('partial, 1 unresolved');
    expect(await looks('New Engineer (juniper)')).toEqual(['error']);
    await run(0, { w: at('We make paper.'), slot: null });
    expect(await looks('New Engineer (juniper)')).toEqual(['error', 'text']);
  });
  const job = (id: unknown, title: string, content?: string) => ({ id, title, content });
  it('keeps the listing beside one with a blank title, and takes nothing for gone', async () => {
    await run(0);
    const all = ['Platform', 'Tools', 'Data'].map((l) => `${l} Engineer (juniper)`);
    const before = await Promise.all(all.map(looks));
    const jobs = [
      job(1, '   ', 'Body'),
      job(2, 'Tools Engineer', 'Another text.'),
      job(8, 'New Engineer', 'We make ink.'),
    ];
    const r = await run(1, { w: world(1, { [JUNIPER]: { jobs } }) });
    // On a board read in part, another text of a known posting waits for a whole read.
    expect(summary(r)['greenhouse:juniper']).toBe('partial, 1 new, 1 held');
    expect(await looks('New Engineer (juniper)')).toEqual(['text']);
    expect(await Promise.all(all.map(looks))).toEqual(before);
  });
  it('names a posting by its number where a source gives no title', async () => {
    const text = 'Many | -- | Remote<p><a href="https://boards.greenhouse.io/juniper/jobs/1">x</a>';
    await run(0, { w: world(0, { [`${HN}/item/11.json`]: { id: 11, text }, [JUNIPER]: {} }) });
    expect(await looks('Posting 1 at juniper')).toEqual(['error']);
  });
  it.each<[string, unknown[]]>([
    ['a malformed row beside a title alone', [{ id: 9 }, job(1, 'Engineer')]],
    ['a title alone', [job(1, 'Engineer')]],
    ['a malformed row beside another text', [{ id: 9 }, job(1, 'Engineer', 'Other.')]],
    ['a number that is none', [job('abc', 'Platform Engineer', 'We make paper.')]],
    ['markup without words', [job(1, 'Engineer', '<p></p>')]],
    [
      'a number in a list',
      [job([1], 'Engineer', 'Other.'), job(2, 'Tools Engineer', 'No on-call.')],
    ],
    ['white space', [job(1, 'Engineer', ' \n&nbsp; ')]],
    [
      'an address of another board',
      [
        {
          ...job(1, 'Engineer', 'Other.'),
          absolute_url: 'https://boards.greenhouse.io/other/jobs/1',
        },
        job(2, 'Tools Engineer', 'No on-call.'),
      ],
    ],
  ])('%s replaces no text and proves nothing gone', async (_n, jobs) => {
    await run(0);
    const before = await looks('Platform Engineer (juniper)');
    const r = await run(1, { w: world(1, { [JUNIPER]: { jobs } }) });
    const said = summary(r)['greenhouse:juniper']!;
    expect(said).toMatch(/^(partial|failed)/);
    expect(said).not.toMatch(/missing|changed/);
    for (const label of ['Platform', 'Tools', 'Data'])
      expect(await looks(`${label} Engineer (juniper)`)).toEqual(before);
  });
});
