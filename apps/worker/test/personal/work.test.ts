import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { discovery, inference, leads, ledger, work } from '@wma/db';
import type { CodexPort, Listing, SeenPage } from '@wma/llm';
import { RecordActivityInput, setStopProbe } from '@wma/shared';
import { ASSESSMENT_PROMPT } from '@wma/shared/assessment';
import { titleKey } from '@wma/shared/same-posting';
import { liveClient } from '../../src/personal/semantic';
import { FoundFile, importFound } from '../../src/personal/found-import';
import { Settings } from '../../src/personal/settings';
import {
  ageOf,
  basisOf,
  boardFits,
  identify,
  factsOf,
  runWork,
  type WorkDeps,
} from '../../src/personal/work';
import { batchTimes, WorkSettings, worthReading } from '../../src/personal/work-settings';
import { setupEnv, type TestEnv, type TestTenant } from '../helpers';

/** Made up from end to end: the sites, the postings, the owner and every reply of the model. */
let env: TestEnv;
let o: TestTenant;
let clock = new Date();
const now = () => clock;
beforeAll(async () => (env = await setupEnv()));
afterAll(() => env.cleanup());
beforeEach(async () => {
  clock = new Date();
  vi.stubEnv('WMA_MODE', 'read');
  vi.stubEnv('WMA_HOME', '/nowhere');
  o = await env.makeTenant();
  await inference.confirmAccount(o.handle, o.userId, now());
  await inference.givePermission(
    o.handle,
    o.userId,
    { model: 'm-1', max_calls: inference.MOST_CALLS, max_per_day: 5000, days: 200 },
    now(),
  );
});
afterEach(() => {
  setStopProbe(null);
  vi.unstubAllEnvs();
});

/** The batch began an hour ago, so that a test decides when the next one does. */
const search_at = new Date(Date.now() - 3_600_000).toISOString().slice(11, 16);
const settings = WorkSettings.parse({
  search_at,
  schema: 'woma.work/1',
  background: `Engineer in Oregon. ${'Five years of Haskell and PostgreSQL. '.repeat(5)}`,
  policy: `[pay] At least 90,000. ${'Remote work comes first. '.repeat(6)}`,
  exclusions: {
    home: { state: 'Oregon', code: 'OR' },
    minimum_base: 90_000,
    most_hours: null,
    refuses_on_call: true,
    refuses_unrelated_labor: false,
    is_veteran: false,
    refuses_ai_ban: false,
    refuses_unnamed_employer: false,
    conduct: [],
    experience: { tolerance_months: 12, engineering_months: null, fields: [] },
  },
  searches: [{ name: 'functional', words: ['haskell remote'] }],
  titles: ['engineer'],
  other_titles: ['sales engineer'],
});

const listing = (over: Partial<Listing> = {}): Listing => ({
  apply: 'not_stated',
  state: 'open',
  title: 'Tools Engineer',
  employer: 'Hazel Example',
  posted_by: null,
  location: 'United States',
  workplace: 'remote',
  pay: '$120,000 - $150,000',
  posted: null,
  about: null,
  duties: [
    'Write Haskell services that other teams of the company build on, from the first sketch to the day they run.',
    'Look after the tools that check, build and release them, and make them easier to use.',
  ],
  required: [
    'Two years of Haskell in production, or of another language with types like it.',
    'Clear writing, and care for the people who read and use what you make every day.',
  ],
  preferred: [],
  terms: ['Open to residents of any state.'],
  employer_site: null,
  same_opening: [],
  ...over,
});
const LI = 'https://www.linkedin.com/jobs/view/tools-engineer-at-hazel-7001';
const IN = 'https://www.indeed.com/viewjob?jk=00000000000000aa';
const page = (url: string, title = ''): SeenPage => ({ url, title, snippet: 's' });
interface World {
  linkedin?: SeenPage[] | 'timeout' | 'quota_exhausted';
  indeed?: SeenPage[];
  read?: (stdin: string) => { listing: Listing; pages: SeenPage[] } | 'timeout';
  recommend?: string;
  percent?: number;
  contact?: { reply: object; pages: SeenPage[] } | 'timeout';
}
function codex(w: World) {
  const asked: string[] = [];
  const sent: string[] = [];
  const port: CodexPort = {
    account: async () => ({
      account: { account: { type: 'chatgpt', planType: 'plus' }, requiresOpenaiAuth: true },
      limits: {
        rateLimits: {
          credits: { hasCredits: false, unlimited: false, balance: '0' },
          primary: { usedPercent: w.percent ?? 1, windowDurationMins: 300 },
        },
        rateLimitsByLimitId: null,
      },
      taken_at: now(),
      cli: 'cli-1',
    }),
    run: async ({ stdin, search }) => {
      const bad = (reason: 'timeout' | 'quota_exhausted') => ({ ok: false as const, reason });
      if (search) sent.push(stdin);
      if (search?.domains.length) {
        const site = search.domains[0] === 'linkedin.com' ? 'linkedin' : 'indeed';
        asked.push(`search ${site}`);
        const pages = w[site] ?? [];
        return typeof pages === 'string'
          ? bad(pages)
          : { ok: true, reply: { searches: 2 }, usage: null, pages };
      }
      if (stdin.includes('Company: ') && stdin.includes('Asked on: ')) {
        asked.push('contact');
        const r = w.contact!;
        return r === 'timeout'
          ? { ok: false as const, reason: r }
          : { ok: true, reply: r.reply, usage: null, pages: r.pages };
      }
      if (stdin.includes('Organization:')) {
        asked.push('employer');
        return {
          ok: true,
          reply: {
            domain: 'hazel.example',
            board: null,
            careers: null,
            pages: [
              { url: 'https://hazel.example/about', publisher: 'press', kind: 'about' },
              { url: 'https://made-up.example/x', publisher: 'press', kind: 'other' },
            ],
          },
          usage: null,
          pages: [page('https://hazel.example/about')],
        };
      }
      if (search) {
        asked.push('read');
        const r = w.read?.(stdin) ?? { listing: listing(), pages: [page(LI), page(IN)] };
        return r === 'timeout'
          ? bad(r)
          : { ok: true, reply: r.listing, usage: null, pages: r.pages };
      }
      asked.push('assess');
      return {
        ok: true,
        reply: {
          rules: [
            { rule: 'place', standing: 'fits', posting_quote: 'Workplace type: remote', note: '' },
          ],
          central: [
            {
              need: 'Tools',
              posting_quote: 'Workplace type: remote',
              standing: 'shown',
              background_quote: settings.background.slice(0, 12),
            },
          ],
          match: 'strong_match',
          strengths: [],
          gaps: [],
          preferences: [],
          exclusions: [],
          uncertainties: [],
          research: [],
          owner_questions: [],
          ai_assistance: null,
          recommendation: w.recommend ?? 'pursue',
          explanation: 'It fits.',
        },
        usage: null,
      };
    },
  };
  return { port, asked, sent };
}
const go = (c: { port: CodexPort }, scheduled = false, over: Partial<WorkDeps> = {}) =>
  runWork({
    handle: o.handle,
    userId: o.userId,
    port: c.port,
    client: (about) => liveClient(o.handle, o.userId, c.port, 'm-1', about, now, 'build-1'),
    settings,
    timezone: 'UTC',
    discovery: Settings.parse({}),
    now,
    until: new Date(clock.getTime() + 3_600_000),
    stopped: () => false,
    signal: new AbortController().signal,
    scheduled,
    ...over,
  });
const seen = () => work.openings(o.handle, o.userId);
/** What the button "I applied" sends. */
const apply = (title: string, url: string | null, employer = 'Hazel Example') =>
  ledger.recordActivity(
    o.handle,
    o.userId,
    RecordActivityInput.parse({
      idempotency_key: `ui-applied-${title}-${url}`.replace(/[^\w-]+/g, '-').slice(0, 100),
      status: 'recorded',
      classification: { type: 'employment', variant: 'primary' },
      kind: 'application',
      new_organization: { display_name: employer },
      new_opportunity: { role_title: title, url },
      duplicate_decision: { confirm_new: true },
      facts: {
        occurred: { precision: 'date', date: now().toISOString().slice(0, 10), zone: 'UTC' },
        result: 'submitted',
        method: 'online',
        mode: 'personal',
        authorization_ref: null,
        role_title: title,
        posting_url: url,
        contact: { organization_name: employer },
        terms: null,
        acceptance_description: null,
        private_note: null,
      },
    }),
  );
const takeBack = (r: { activity_id: string; revision: number }) =>
  ledger.voidActivity(o.handle, o.userId, r.activity_id, {
    idempotency_key: `ui-void-${r.activity_id}`,
    expected_revision: r.revision,
    reason: 'a mistake',
  });
const later = (hours: number) => (clock = new Date(clock.getTime() + hours * 3_600_000));

describe('a pass', () => {
  it('takes a posting from a search to a ranked opening, and does not ask twice', async () => {
    const c = codex({ linkedin: [page(LI, 'Hazel hiring Tools Engineer | LinkedIn')] });
    const r = await go(c);
    expect(r.status).toBe('partial'); // Indeed gave nothing at all, and that is said.
    expect(await seen()).toMatchObject([
      {
        label: 'Tools Engineer (Hazel Example)',
        url: 'https://www.linkedin.com/jobs/view/7001',
        source: 'linkedin',
        state: 'ranked',
        recommendation: 'pursue',
        read_through_search: true,
        gone: false,
      },
    ]);
    // The employer was looked up once, and a page nobody saw is not among its sources.
    const [e] = await work.employers(o.handle, o.userId);
    expect(e).toMatchObject({ name: 'Hazel Example', state: 'found', domain: 'hazel.example' });
    expect((e!.body as { pages: unknown[] }).pages).toEqual([
      { url: 'https://hazel.example/about', publisher: 'employer', kind: 'about' },
    ]);
    // Nothing about the owner is in anything that searches the web.
    expect(c.sent.join()).not.toMatch(/Oregon|90,000|Five years/);

    later(1);
    const again = codex({ linkedin: [page(LI)], indeed: [] });
    await go(again);
    expect(again.asked).toEqual([]); // both answered, and one had nothing
    later(24);
    await go(again);
    expect(again.asked.slice(0, 2)).toEqual(['search linkedin', 'search indeed']);
  });

  it('leaves alone what the owner rejected, until that is taken back', async () => {
    await go(codex({ linkedin: [page(LI)], indeed: [] }));
    const { lead_id } = (await seen())[0]!;
    const reject = (reason: Parameters<typeof work.rejectOpening>[3], who = o) =>
      work.rejectOpening(who.handle, who.userId, lead_id, reason, now());
    await reject('Pay');
    await reject('Pays less outside the city.');
    expect(await seen()).toMatchObject([
      { state: 'rejected', rejected: { reason: 'Pays less outside the city.' } },
    ]);
    // Neither read nor assessed again, also when what it is held against has changed.
    later(24 * 6);
    const changed = { settings: { ...settings, policy: `${settings.policy} More.` } };
    const c = codex({ linkedin: [page(LI)], indeed: [] });
    await go(c, false, changed);
    expect(c.asked.filter((x) => x === 'read' || x === 'assess')).toEqual([]);
    // Nothing further is done with it: this is what reading, verifying and applying go by.
    const day = now().toISOString().slice(0, 10);
    const e = await leads.evaluate(o.handle, o.userId, lead_id, day, { now }).catch(() => null);
    if (e) expect(e.effective.action).toBe('skipped');
    expect(await leads.openLeads(o.handle, o.userId, { now })).toEqual([]);
    await expect(reject('Pay', await env.makeTenant())).rejects.toThrow('not found');
    await reject(null);
    expect(await seen()).toMatchObject([{ state: 'ranked', rejected: null }]);
    await go(c, false, changed);
    expect(c.asked).toContain('assess');
  });

  it('does one batch a night by the clock, and then rests until the next', async () => {
    const c = codex({ linkedin: [page(LI)], indeed: [page(IN)] });
    const cut = await go(c, true, { until: clock });
    expect(cut.steps.find((s) => s.step === 'batch')).toBeUndefined();
    const r = await go(c, true);
    const { start, next } = batchTimes(clock, search_at, 'UTC');
    expect(r.steps.find((s) => s.step === 'batch')).toMatchObject({
      status: 'ok',
      detail: start.toISOString(),
    });
    expect(r.steps.at(-1)!.detail).toBe(next.toISOString());
    // The employer comes after every posting was read and assessed.
    expect(c.asked.lastIndexOf('assess')).toBeLessThan(c.asked.indexOf('employer'));
    const asked = c.asked.length;
    later(22);
    expect(await go(c, true)).toMatchObject({ pass: null, status: 'resting' });
    expect(c.asked).toHaveLength(asked);
    later(1);
    expect((await go(c, true)).pass).toBeTruthy();
    expect(c.asked.slice(asked)).toContain('search linkedin');
  });

  it('rests for the whole week when it is weekly', async () => {
    const day = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' });
    const began = batchTimes(clock, search_at, 'UTC').start;
    const search_on = day.format(began).toLowerCase() as typeof settings.search_on;
    const over = { settings: { ...settings, search_on } };
    const c = codex({ linkedin: [page(LI)], indeed: [page(IN)] });
    await go(c, true, over);
    for (let days = 1; days < 7; days++) {
      later(24);
      expect((await go(c, true, over)).status).toBe('resting');
    }
    later(24);
    expect((await go(c, true, over)).pass).toBeTruthy();
    expect(c.asked.filter((x) => x === 'search linkedin')).toHaveLength(2);
  });

  it('says when the next batch is as soon as the day was changed', async () => {
    await go(codex({ linkedin: [page(LI)], indeed: [page(IN)] }), true);
    const day = new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: 'UTC' });
    const search_on = day
      .format(batchTimes(clock, search_at, 'UTC').start)
      .toLowerCase() as typeof settings.search_on;
    await go(codex({}), true, { settings: { ...settings, search_on } });
    const [last] = await work.latestPasses(o.handle, o.userId, 1);
    expect(last!.steps.find((s) => s.step === 'next search')?.detail).toBe(
      batchTimes(clock, search_at, 'UTC', search_on).next.toISOString(),
    );
  });

  it('goes on with a batch that was cut off, without searching again', async () => {
    let calls = 0;
    const c = codex({ linkedin: [page(LI)], indeed: [page(IN)] });
    const run = c.port.run;
    c.port.run = async (r) => (calls++, run(r));
    await go(c, true, { stopped: () => calls >= 2 });
    expect(c.asked).toEqual(['search linkedin', 'search indeed']);
    later(1 / 6);
    const r = await go(c, true);
    expect(c.asked.filter((x) => x.startsWith('search'))).toHaveLength(2);
    expect(r.steps.find((s) => s.step === 'batch')?.status).toBe('ok');
    expect(await seen()).toMatchObject([{ state: 'ranked' }]);
  });

  it('ends a batch that a site keeps failing after three tries', async () => {
    const c = codex({ linkedin: 'timeout', indeed: [] });
    const ends = [];
    for (let i = 0; i < 4; i++) {
      ends.push((await go(c, true)).status);
      later(1 / 6);
    }
    expect(ends).toEqual(['partial', 'partial', 'partial', 'resting']);
  });

  it('shows one link once when a later reading finds it on the employer’s board', async () => {
    await go(codex({ linkedin: [page(LI)], indeed: [] }));
    const first = (await seen())[0]!;
    const key = 'greenhouse:hazelexample/42';
    const url = 'https://job-boards.greenhouse.io/hazelexample/jobs/42';
    const [had] = await work.readListings(o.handle, o.userId);
    const again = new Date(now().getTime() + 5 * 24 * 3_600_000);
    await work.settleListing(
      o.handle,
      o.userId,
      had!.key,
      { state: 'read', listing: had!.listing, same_as: key, again },
      now(),
    );
    // Until there is a text of it, the first one is all there is.
    expect(await seen()).toMatchObject([{ lead_id: first.lead_id, state: 'ranked' }]);
    const reject = (id: string, reason: string | null) =>
      work.rejectOpening(o.handle, o.userId, id, reason, now());
    await reject(first.lead_id, 'No.');
    const { run } = await discovery.claimRun(o.handle, o.userId, null, { now });
    await discovery.saveReport(
      o.handle,
      o.userId,
      run!,
      {
        source: 'x',
        status: 'ok',
        detail: null,
        sightings: [
          {
            key,
            board: 'greenhouse:hazelexample',
            url,
            label: 'Tools Engineer (Hazel Example)',
            role: 'unknown',
            channel: 'direct',
            method: 'api',
            text: `Tools Engineer. ${'Write Haskell services. '.repeat(12)}`,
          },
        ],
      },
      { now },
    );
    await discovery.finishRun(o.handle, o.userId, run!, 'finished', { now });
    const board = async () => (await seen()).find((x) => x.key === key)!;
    const old = async () => (await seen()).find((x) => x.lead_id === first.lead_id)!;
    expect(await old()).toMatchObject({ state: 'repeat' });
    // What the owner said of the first holds for this one, and is taken back here.
    expect(await board()).toMatchObject({ state: 'rejected', rejected: { reason: 'No.' } });
    const { lead_id } = await board();
    const day = now().toISOString().slice(0, 10);
    const e = await leads.evaluate(o.handle, o.userId, lead_id, day, { now });
    expect(e.effective.action).toBe('skipped');
    const by = { prompt: ASSESSMENT_PROMPT, basis: 'another' };
    expect(await work.toAssess(o.handle, o.userId, by)).toEqual([]);
    await reject(lead_id, null);
    expect(await board()).toMatchObject({ state: 'waiting', rejected: null });
    expect((await work.toAssess(o.handle, o.userId, by)).map((x) => x.lead_id)).toEqual([lead_id]);
    const shown = (await seen()).filter((x) => x.state !== 'repeat');
    const links = shown.flatMap((x) => [x.url, ...x.also]);
    expect(new Set(links).size).toBe(links.length);
    // An application by the link of the site counts for it as well.
    await ledger.recordActivity(
      o.handle,
      o.userId,
      RecordActivityInput.parse({
        idempotency_key: 'applied-by-site-1',
        status: 'recorded',
        classification: { type: 'employment', variant: 'primary' },
        kind: 'application',
        new_organization: { display_name: 'Hazel Example' },
        new_opportunity: { role_title: 'Tools Engineer', url: first.url },
        duplicate_decision: null,
        facts: {
          occurred: { precision: 'date', date: day, zone: 'UTC' },
          result: 'submitted',
          method: 'online',
          mode: 'personal',
          authorization_ref: null,
          role_title: 'Tools Engineer',
          posting_url: first.url,
          contact: { organization_name: 'Hazel Example' },
          terms: null,
          acceptance_description: null,
          private_note: null,
        },
      }),
      { now },
    );
    expect(await board()).toMatchObject({ state: 'applied' });
  });

  it('knows the same opening on two sites, and keeps both addresses', async () => {
    await go(codex({ linkedin: [page(LI)], indeed: [page(IN)] }));
    const all = await seen();
    expect(all).toHaveLength(1);
    expect([all[0]!.url, ...all[0]!.also].sort()).toEqual([
      'https://www.indeed.com/viewjob?jk=00000000000000aa',
      'https://www.linkedin.com/jobs/view/7001',
    ]);
  });

  it('goes by the board of the employer when the posting is there', async () => {
    const at = 'https://boards.greenhouse.io/hazelexample/jobs/42';
    await go(
      codex({
        linkedin: [page(LI)],
        read: () => ({ listing: listing({ same_opening: [at] }), pages: [page(LI), page(at)] }),
      }),
    );
    expect(await seen()).toMatchObject([{ key: 'greenhouse:hazelexample/42' }]);
    expect((await discovery.followed(o.handle, o.userId))[0]!.board).toBe(
      'greenhouse:hazelexample',
    );
  });

  it('goes on with one site when the other fails', async () => {
    const r = await go(codex({ linkedin: 'timeout', indeed: [page(IN)] }));
    expect(r.steps.find((s) => s.step === 'search linkedin')?.status).toBe('failed');
    expect(await seen()).toMatchObject([{ source: 'indeed', state: 'ranked' }]);
    // What timed out is tried again by itself, later and not at once.
    later(1);
    const c = codex({ linkedin: [page(LI)] });
    await go(c);
    expect(c.asked).toContain('search linkedin');
  });

  it('rests when the plan is used up, and goes on by itself afterwards', async () => {
    const full = await go(codex({ linkedin: [page(LI)], percent: 95 }));
    expect(full.steps.at(-2)).toMatchObject({ step: 'ended', detail: 'plan nearly used' });
    const out = codex({ linkedin: 'quota_exhausted' });
    expect((await go(out)).status).toBe('partial');
    expect(out.asked).toEqual(['search linkedin']);
    later(2);
    await go(codex({ linkedin: [page(LI)], indeed: [] }));
    expect(await seen()).toHaveLength(1);
  });

  it('takes no word on a posting that was never opened', async () => {
    await go(codex({ linkedin: [page(LI)], read: () => ({ listing: listing(), pages: [] }) }));
    expect(await seen()).toEqual([]);
    expect(await work.webCounts(o.handle, o.userId)).toEqual({ linkedin: { found: 1 } });
  });

  it('keeps what is closed apart, and what a title rules out unread', async () => {
    const c = codex({
      linkedin: [page(LI), page(LI.replace('7001', '7002'), 'Sales Engineer')],
      read: () => ({ listing: listing({ state: 'closed' }), pages: [page(LI)] }),
    });
    await go(c);
    expect(c.asked.filter((x) => x === 'read')).toHaveLength(1);
    expect(await work.webCounts(o.handle, o.userId)).toEqual({
      linkedin: { closed: 1, passed_over: 1 },
    });
  });

  it('asks once more about one that was closed at the first look', async () => {
    const read = (state: 'open' | 'closed') => () => ({
      listing: listing({ state }),
      pages: [page(LI)],
    });
    await go(codex({ linkedin: [page(LI)], read: read('closed') }));
    later(1);
    const soon = codex({ read: read('open') });
    await go(soon);
    expect(soon.asked).not.toContain('read');
    later(48);
    await go(codex({ read: read('open') }));
    expect(await seen()).toMatchObject([{ state: 'ranked', gone: false }]);
  });

  it('goes past what waits, and tries it again by itself', async () => {
    const other = LI.replace('7001', '7002');
    const failing = { linkedin: [page(LI), page(other)], read: () => 'timeout' as const };
    await go(codex(failing));
    // Every ten minutes it is there again. That must not put the second try off.
    for (let i = 0; i < 4; i++) {
      later(1 / 6);
      expect((await go(codex(failing))).status).not.toBe('running');
    }
    later(12);
    await go(codex({ linkedin: [page(LI)] }));
    expect((await seen()).length).toBeGreaterThan(0);
  });

  it('does not count a search as done that broke off', async () => {
    let stop = false;
    const c = codex({ linkedin: [page(LI)] });
    const run = c.port.run;
    c.port.run = async (r) => {
      stop = true;
      return run(r);
    };
    const two = { ...settings, searches: [...settings.searches, { name: 'b', words: ['ocaml'] }] };
    await go(c, false, { settings: two, stopped: () => stop });
    expect(c.asked).toEqual(['search linkedin']);
    const next = codex({ linkedin: [page(LI)] });
    await go(next, false, { settings: two });
    expect(next.asked.filter((x) => x === 'search linkedin')).toHaveLength(1);
  });

  it('reads nothing that LinkedIn numbered long ago, whatever a copy of it says', async () => {
    const at = (n: number) => `https://www.linkedin.com/jobs/view/${n}`;
    const c = codex({
      linkedin: [page(at(4_505_000_000)), page(at(4_446_000_000))],
      read: () => ({
        listing: listing({ posted: '1 day ago' }),
        pages: [page(at(4_505_000_000)), page(at(4_446_000_000))],
      }),
    });
    await go(c);
    expect(c.asked.filter((x) => x === 'read')).toHaveLength(1);
    expect(await seen()).toMatchObject([{ open: 'recent' }]);
  });

  it('judges again what stood under laxer judging, once, and without asking the model', async () => {
    const c = codex({ linkedin: [page(LI, 'Hazel hiring Tools Engineer | LinkedIn')] });
    await go(c);
    const by = { prompt: ASSESSMENT_PROMPT, basis: basisOf(settings) };
    const [had] = await work.standing(o.handle, o.userId);
    const body = had!.a.body as { kept: object };
    const gap = { gap: 'x', demand: 'mandatory', posting_quote: 'y', significance: 'z' };
    await work.saveAssessment(o.handle, o.userId, {
      lead_id: had!.a.leadId,
      observation_id: had!.a.observationId,
      prompt: `${by.prompt}+judging/1`,
      basis: by.basis,
      recommendation: 'pursue',
      score: 1,
      body: { ...body, kept: { ...body.kept, gaps: [gap, gap, gap] } },
    });
    const asked = c.asked.length;
    for (const judged of [1, undefined]) {
      later(1);
      const r = await go(c);
      expect(r.steps.find((s) => s.step === 'assess')?.counts.judged_down).toBe(judged);
      expect((await seen())[0]!.recommendation).toBe('investigate');
    }
    expect(c.asked).toHaveLength(asked);
  });

  it('judges again what is only to be looked into, and never raises it', async () => {
    const c = codex({ linkedin: [page(LI, 'Hazel hiring Tools Engineer | LinkedIn')] });
    await go(c);
    const [had] = await work.standing(o.handle, o.userId);
    const body = had!.a.body as { kept: { rules?: object[] } };
    const save = (judging: number, recommendation: 'deprioritize' | 'investigate', kept: object) =>
      work.saveAssessment(o.handle, o.userId, {
        lead_id: had!.a.leadId,
        observation_id: had!.a.observationId,
        prompt: `${ASSESSMENT_PROMPT}+judging/${judging}`,
        basis: basisOf(settings),
        recommendation,
        score: 1,
        body: { ...body, kept },
      });
    await save(1, 'deprioritize', body.kept);
    later(1);
    await go(c);
    expect((await seen())[0]!.recommendation).toBe('deprioritize');
    await save(2, 'investigate', {
      ...body.kept,
      match: 'poor_match',
      recommendation: 'deprioritize',
    });
    later(1);
    await go(c);
    expect((await seen())[0]!.recommendation).toBe('deprioritize');
  });

  it('has an opening as applied to once the page recorded it, and as new again when taken back', async () => {
    await go(codex({ linkedin: [page(LI, 'Hazel hiring Tools Engineer | LinkedIn')] }));
    const [had] = await work.openings(o.handle, o.userId, now());
    expect(had).toMatchObject({ state: 'ranked' });
    // What the button "I applied" sends.
    const r = await ledger.recordActivity(
      o.handle,
      o.userId,
      RecordActivityInput.parse({
        idempotency_key: 'ui-one-click-0001',
        status: 'recorded',
        classification: { type: 'employment', variant: 'primary' },
        kind: 'application',
        new_organization: { display_name: 'Hazel Example' },
        new_opportunity: { role_title: 'Tools Engineer', url: had!.url },
        duplicate_decision: null,
        facts: {
          occurred: { precision: 'date', date: '2026-12-30', zone: 'America/Chicago' },
          result: 'submitted',
          method: 'online',
          mode: 'personal',
          authorization_ref: null,
          role_title: 'Tools Engineer',
          posting_url: had!.url,
          contact: { organization_name: 'Hazel Example' },
          terms: null,
          acceptance_description: null,
          private_note: null,
        },
      }),
    );
    expect(await seen()).toMatchObject([{ state: 'applied' }]);
    await ledger.voidActivity(o.handle, o.userId, r.activity_id, {
      idempotency_key: 'ui-one-click-0002',
      expected_revision: r.revision,
      reason: 'a mistake',
    });
    expect(await seen()).toMatchObject([{ state: 'ranked' }]);
  });

  describe('postings that go by one name', () => {
    const board = (n: number) => `https://job-boards.greenhouse.io/hazelexample/jobs/${n}`;
    const on = (title: string, url: string, n: number | null) => ({
      linkedin: [page(url)],
      indeed: [],
      read: () => ({
        listing: listing({ title, same_opening: n ? [board(n)] : [] }),
        pages: [page(url), ...(n ? [page(board(n))] : [])],
      }),
    });
    const other = LI.replace('7001', '7002');

    it('are two when the board of the employer gave them two numbers, whatever was applied to', async () => {
      await apply('Software Engineer (Payments)', board(41));
      const c = codex(on('Software Engineer (Infrastructure)', LI, 42));
      await go(c);
      expect(c.asked).toContain('assess');
      expect(await seen()).toMatchObject([
        { key: 'greenhouse:hazelexample/42', state: 'ranked', maybe_same: [] },
      ]);
      // Also when the title is the very same.
      later(24);
      await go(codex(on('Software Engineer (Payments)', other, 43)));
      const same = (await seen()).find((x) => x.key === 'greenhouse:hazelexample/43');
      expect(same).toMatchObject({ state: 'ranked', maybe_same: [] });
    });

    it('stay in view as possible duplicates when no number tells', async () => {
      const a = await apply('Software Engineer (Payments)', other);
      await go(codex(on('Software Engineer', LI, null)));
      expect(await seen()).toMatchObject([{ state: 'ranked', maybe_same: [{ applied: true }] }]);
      await takeBack(a);
      expect(await seen()).toMatchObject([{ state: 'ranked', maybe_same: [] }]);
    });

    it('are two on one site that numbered them twice, and say so of each other', async () => {
      await go(
        codex({
          linkedin: [page(LI), page(other)],
          indeed: [],
          read: () => ({ listing: listing(), pages: [page(LI), page(other)] }),
        }),
      );
      const all = await seen();
      expect(all.map((x) => [x.state, x.maybe_same.length])).toEqual([
        ['ranked', 1],
        ['ranked', 1],
      ]);
    });

    it.each([
      ['LinkedIn first', [LI, IN, other]],
      ['Indeed first', [IN, LI, other]],
    ])('leave a second number of one site in view after a copy elsewhere: %s', async (_, order) => {
      await apply('Tools Engineer', LI);
      const all = (...urls: string[]) =>
        codex({
          linkedin: urls.filter((u) => u !== IN).map((u) => page(u)),
          indeed: urls.includes(IN) ? [page(IN)] : [],
          read: () => ({ listing: listing(), pages: [LI, IN, other].map((u) => page(u)) }),
        });
      for (const url of order) {
        await go(all(url));
        later(24);
      }
      const second = async () => (await seen()).find((x) => x.key === 'linkedin:7002');
      const open = { state: 'ranked', recommendation: 'pursue' };
      expect(await second()).toMatchObject(open);
      expect((await second())!.maybe_same.some((x) => x.applied)).toBe(true);
      // A later look finds that it is open which one the copy is, and shows it by itself.
      later(24 * 6);
      await go(all(LI, IN, other));
      expect(await second()).toMatchObject(open);
      const copy = (await seen()).find((x) => x.key === 'indeed:00000000000000aa');
      expect(copy).toMatchObject({ state: 'ranked' });
      expect(copy!.maybe_same.some((x) => x.applied)).toBe(true);
    });

    it('are one when the number was applied to on either site, until that is taken back', async () => {
      const a = await apply('Tools Engineer', LI);
      const c = codex({ linkedin: [page(LI)], indeed: [page(IN)] });
      await go(c);
      expect(c.asked).not.toContain('assess');
      expect(await seen()).toMatchObject([{ state: 'applied', recommendation: null }]);
      expect((await seen())[0]!.also).toHaveLength(1);
      await takeBack(a);
      expect(await seen()).toMatchObject([{ state: 'waiting' }]);
      later(1);
      await go(c);
      expect(await seen()).toMatchObject([{ state: 'ranked' }]);
    });

    it('are read again when an earlier version had put one away by its title', async () => {
      const c = codex({ linkedin: [page(LI)], indeed: [] });
      await work.keepFound(
        o.handle,
        o.userId,
        [{ key: 'linkedin:7001', site: 'linkedin', url: LI, title: 'Tools Engineer', snippet: '' }],
        () => true,
        now(),
      );
      await work.settleListing(
        o.handle,
        o.userId,
        'linkedin:7001',
        { state: 'read', listing: listing(), same_as: 'applied:linkedin:7001', again: now() },
        now(),
      );
      await go(c);
      expect(await seen()).toMatchObject([{ key: 'linkedin:7001', state: 'ranked' }]);
    });
  });

  describe('a posting that changes', () => {
    const with_ = (over: Partial<Listing>, w: World = {}) =>
      codex({
        linkedin: [page(LI)],
        indeed: [],
        read: () => ({ listing: listing(over), pages: [page(LI), page(IN)] }),
        ...w,
      });
    const ON_CALL = ['Open to residents of any state.', 'You will join the on-call rotation.'];

    it('loses what was said of it, and is assessed again', async () => {
      await go(with_({}));
      expect(await seen()).toMatchObject([{ recommendation: 'pursue', changed: false }]);
      later(24 * 6);
      // Title, pay, workplace and employer are as before. The assessment fails.
      const c = with_({ terms: ON_CALL });
      const run = c.port.run;
      c.port.run = async (r) =>
        r.search ? run(r) : (c.asked.push('assess'), { ok: false, reason: 'timeout' });
      await go(c);
      expect(c.asked).toContain('assess');
      const pending = {
        state: 'waiting',
        changed: true,
        recommendation: null,
        score: null,
        assessed_at: null,
        body: null,
      };
      expect(await seen()).toMatchObject([pending]);
      later(24);
      await go(with_({ terms: ON_CALL }));
      const [after] = await seen();
      expect(after).toMatchObject({ changed: false });
      expect(after!.recommendation).not.toBe('pursue');
    });

    it('is noticed when it is on two sites', async () => {
      await go(with_({}, { indeed: [page(IN)] }));
      expect(await seen()).toHaveLength(1);
      later(24 * 6);
      const c = with_({ terms: ON_CALL }, { indeed: [page(IN)] });
      await go(c);
      expect(c.asked).toContain('assess');
      const all = await seen();
      expect(all).toHaveLength(1);
      expect(all[0]!.recommendation).not.toBe('pursue');
    });

    describe('and has a number on the board of the employer', () => {
      const BOARD = 'greenhouse:hazelexample';
      const at = 'https://job-boards.greenhouse.io/hazelexample/jobs/42';
      const linked = (over: Partial<Listing> = {}) => {
        const c = codex({
          linkedin: [page(LI)],
          indeed: [],
          read: () => ({
            listing: listing({ same_opening: [at], ...over }),
            pages: [page(LI), page(at)],
          }),
        });
        return c;
      };
      const failing = (c: ReturnType<typeof codex>) => {
        const run = c.port.run;
        c.port.run = async (r) =>
          r.search ? run(r) : (c.asked.push('assess'), { ok: false, reason: 'timeout' });
        return c;
      };
      /** What a reading of the board itself leaves. */
      const fetched = async (status: 'ok' | 'failed') => {
        const { run } = await discovery.claimRun(o.handle, o.userId, null, { now });
        await discovery.saveReport(
          o.handle,
          o.userId,
          run!,
          {
            source: BOARD,
            status,
            detail: null,
            sightings:
              status === 'failed'
                ? []
                : [
                    {
                      key: `${BOARD}/42`,
                      board: BOARD,
                      url: at,
                      label: 'Tools Engineer (hazelexample)',
                      role: 'unknown',
                      channel: 'direct',
                      method: 'api',
                      text: `Tools Engineer\nLocation: United States\nWorkplace type: remote\n${'Write Haskell services. '.repeat(12)}`,
                    },
                  ],
          },
          { now },
        );
        await discovery.finishRun(o.handle, o.userId, run!, 'finished', { now });
      };
      const texts = async () => {
        const [x] = await seen();
        const { sources } = await leads.getLead(o.handle, o.userId, x!.lead_id, { now });
        return sources.flatMap((y) => y.observations).length;
      };

      it('is saved and waits when only a search ever saw it', async () => {
        await go(linked());
        expect(await seen()).toMatchObject([{ key: `${BOARD}/42`, recommendation: 'pursue' }]);
        const had = await texts();
        later(24 * 6);
        // The second reading does not find the address again, and still means the same posting.
        for (const same_opening of [[at], []]) {
          const c = failing(linked({ terms: ON_CALL, same_opening }));
          await go(c);
          expect(await seen()).toMatchObject([
            {
              key: `${BOARD}/42`,
              state: 'waiting',
              changed: true,
              recommendation: null,
              score: null,
            },
          ]);
          expect(await texts()).toBe(had + 1);
          later(24 * 6);
        }
      });

      it('is saved at the first reading of a copy when the board no longer answers', async () => {
        await fetched('ok');
        await go(codex({}));
        expect(await seen()).toMatchObject([{ key: `${BOARD}/42`, state: 'ranked' }]);
        later(1);
        await fetched('failed');
        later(24);
        await go(failing(linked({ terms: ON_CALL, same_opening: [] })));
        expect(await texts()).toBe(2);
        expect(await seen()).toMatchObject([
          { key: `${BOARD}/42`, state: 'waiting', recommendation: null, score: null },
        ]);
      });

      it.each([
        ['its last reading failed', 6, () => fetched('failed')],
        ['nobody read it for too long', 9, async () => {}],
      ])('goes by the words of the board until %s', async (_, days, lose) => {
        await go(linked());
        await fetched('ok');
        await go(linked());
        const before = await seen();
        expect(before).toMatchObject([{ state: 'ranked', changed: false }]);
        const had = await texts();
        // While the board is read, its words count, and not what a search makes of a copy.
        later(24 * 6);
        await go(failing(linked({ terms: ON_CALL })));
        expect(await texts()).toBe(had);
        expect(await seen()).toMatchObject([
          { state: 'ranked', recommendation: before[0]!.recommendation, score: before[0]!.score },
        ]);
        // Then the very same reading counts, although it was there before.
        await lose();
        later(24 * days);
        await go(failing(linked({ terms: ON_CALL })));
        expect(await texts()).toBe(had + 1);
        const waits = { state: 'waiting', changed: true, recommendation: null, score: null };
        expect(await seen()).toMatchObject([waits]);
        // Once it is the text that counts, the same again adds nothing.
        later(24 * 6);
        const c = failing(linked({ terms: ON_CALL }));
        await go(c);
        expect(await texts()).toBe(had + 1);
        expect(await seen()).toMatchObject([waits]);
        // The board is believed again as soon as it is read.
        await fetched('ok');
        await go(linked({ terms: ON_CALL }));
        expect(await texts()).toBe(had + 2);
        expect(await seen()).toMatchObject([{ state: 'ranked', score: before[0]!.score }]);
      });
    });

    it('is the same when only case, points and order differ', async () => {
      await go(with_({}));
      later(24 * 6);
      const { duties, required } = listing();
      const c = with_({
        duties: [...duties].reverse(),
        required: required.map((x) => x.toUpperCase().replace(/\.$/, '')),
      });
      await go(c);
      expect(c.asked).toContain('read');
      expect(c.asked).not.toContain('assess');
      for (const over of [
        { duties: [...duties, 'Carry a pager.'] },
        { required: [] },
        { terms: ON_CALL },
        { location: 'Dayton, OH' },
      ])
        expect(factsOf(listing(over))).not.toBe(factsOf(listing()));
    });
  });

  it('knows an application to a posting that no search gave a number, and forgets it when taken back', async () => {
    const url = 'https://careers.hazel.example/jobs/tools-engineer/';
    const { id } = await leads.createLead(
      o.handle,
      o.userId,
      {
        request_key: 'm1',
        label: 'Tools Engineer (Hazel Example)',
        context: {
          type: 'employment',
          variant: 'primary',
          engagement: 'employee',
          channel: 'direct',
        },
        source: { role: 'unknown', url },
      },
      { now },
    );
    const [source] = (await leads.getLead(o.handle, o.userId, id, { now })).sources;
    await leads.observe(
      o.handle,
      o.userId,
      source!.id,
      {
        request_key: 'm2',
        method: 'search',
        text: 'Tools Engineer\nCompany: Hazel Example\nWorkplace type: remote',
        observed_at: now().toISOString(),
      },
      { now },
    );
    const c = codex({});
    await go(c);
    const [before] = await seen();
    expect(before).toMatchObject({ key: null, state: 'ranked' });
    const asked = c.asked.length;
    const a = await apply('Tools Engineer', before!.url);
    expect(await seen()).toMatchObject([{ state: 'applied' }]);
    // An evaluation from in between says "submitted", and that is over when it is taken back.
    const day = now().toISOString().slice(0, 10);
    await leads.evaluate(o.handle, o.userId, id, day, { now });
    await takeBack(a);
    expect(await seen()).toEqual([before]);
    expect(c.asked).toHaveLength(asked);
  });

  describe('how an employer can be reached', () => {
    const nothing = { value: null, pages: [] };
    const own = 'https://hazel.example/contact';
    const applied = async (
      employer: string,
      title: string,
      contact: object = {},
      site = 'hazel.example',
    ) => {
      // As the page does it: an employer that is on record is taken from there.
      const [org] = await ledger.listOrganizations(o.handle, o.userId, employer);
      return ledger.recordActivity(o.handle, o.userId, {
        idempotency_key: `ui-${title}`.replaceAll(' ', '-'),
        classification: { type: 'employment', variant: 'primary' },
        kind: 'application',
        ...(org ? { organization_id: org.id } : { new_organization: { display_name: employer } }),
        new_opportunity: { role_title: title, url: `https://${site}/jobs/${title.length}` },
        duplicate_decision: { confirm_new: true },
        facts: {
          occurred: { precision: 'date', date: now().toISOString().slice(0, 10), zone: 'UTC' },
          result: 'submitted',
          method: 'online',
          mode: 'personal',
          role_title: title,
          contact,
        },
      });
    };
    const facts = async (id: string) =>
      (await ledger.getActivityDetail(o.handle, o.userId, id)).revisions;
    const hazel = {
      reply: {
        domain: 'hazel.example',
        phone: { value: '1-555-201-3000', pages: [own] },
        address: {
          value: { street: '1 Main St', city: 'Dayton', state: 'OH', postal_code: '45402' },
          pages: [own],
        },
        email: nothing,
      },
      pages: [page(own)],
    };

    it('is looked up between two batches, once, and what the owner wrote stays', async () => {
      const c = codex({ linkedin: [page(LI)], indeed: [page(IN)], contact: hazel });
      await go(c, true);
      expect(c.asked).not.toContain('contact');
      const a = await applied('Hazel Example', 'Tools Engineer');
      const b = await applied('Hazel Example', 'Backend Engineer', { phone: '555-000-1111' });
      const before = c.asked.length;
      expect(await go(c, true)).toMatchObject({ status: 'finished' });
      // Nothing else is searched, read or assessed until the next batch.
      expect(c.asked.slice(before)).toEqual(['contact']);
      const [first, last] = [await facts(a.activity_id), await facts(b.activity_id)];
      const newest = first.sort((x, y) => x.revision - y.revision).at(-1)!;
      expect(newest).toMatchObject({ revision: 2, actor: 'agent' });
      // The number that the owner had goes before the one from the web.
      expect(newest.facts.contact).toMatchObject({ phone: '555-000-1111', city: 'Dayton' });
      expect(last.sort((x, y) => x.revision - y.revision).at(-1)!.facts.contact).toMatchObject({
        phone: '555-000-1111',
        city: 'Dayton',
      });
      expect(await go(c, true)).toMatchObject({ pass: null, status: 'resting' });
      const [p] = await work.latestPasses(o.handle, o.userId, 1);
      expect(p!.steps.find((s) => s.step === 'batch')?.status).toBe('ok');
      // One more application there needs no search.
      const third = await applied('Hazel Example', 'Senior Engineer');
      await go(c, true);
      expect(c.asked).toHaveLength(before + 1);
      expect((await facts(third.activity_id)).length).toBe(2);
      expect(await go(c, true)).toMatchObject({ pass: null, status: 'resting' });
    });

    it('stays on the record of the employer, with the owner’s own word before any other', async () => {
      const c = codex({ linkedin: [page(LI)], indeed: [page(IN)], contact: hazel });
      await go(c, true);
      const a = await applied('Hazel Example', 'Tools Engineer');
      await go(c, true);
      const change = async (id: string, contact: object) => {
        const all = (await facts(id)).sort((x, y) => x.revision - y.revision);
        const { revision, facts: f } = all.at(-1)!;
        await ledger.correctActivity(o.handle, o.userId, id, {
          idempotency_key: `own-${id}-${revision}`,
          expected_revision: revision,
          reason: 'my own look',
          changes: { contact: { ...f.contact, ...contact } },
        });
      };
      await change(a.activity_id, { phone: '555-777-8888' });
      expect(await go(c, true)).toMatchObject({ pass: null, status: 'resting' });
      // Months later the search has nothing more to say.
      const asked = c.asked.filter((x) => x === 'contact').length;
      later(24 * 60);
      const b = await applied('Hazel Example', 'Backend Engineer');
      await go(c, true);
      await go(c, true);
      const newest = async (id: string) =>
        (await facts(id)).sort((x, y) => x.revision - y.revision).at(-1)!.facts.contact;
      expect(await newest(b.activity_id)).toMatchObject({ phone: '555-777-8888', city: 'Dayton' });
      expect(c.asked.filter((x) => x === 'contact')).toHaveLength(asked);
      // What the owner takes out is not put back.
      await change(b.activity_id, { phone: null });
      await go(c, true);
      expect((await newest(b.activity_id)).phone).toBeNull();
    });

    it('is on the entry of an interview too, whose own person and number stay there', async () => {
      const c = codex({ linkedin: [page(LI)], indeed: [page(IN)], contact: hazel });
      await go(c, true);
      const a = await applied('Hazel Example', 'Tools Engineer');
      await go(c, true);
      const asked = c.asked.length;
      const { subject } = await ledger.getActivityDetail(o.handle, o.userId, a.activity_id);
      const talk = (n: number, contact: object, result = 'completed') =>
        ledger.recordActivity(o.handle, o.userId, {
          idempotency_key: `ui-interview-${n}`,
          classification: { type: 'employment', variant: 'primary' },
          kind: 'interview',
          subject_id: subject!.id,
          facts: {
            occurred: { precision: 'date', date: now().toISOString().slice(0, 10), zone: 'UTC' },
            result,
            method: 'video',
            mode: 'personal',
            contact,
          },
        });
      const one = await talk(1, { person: 'Robin Sample' });
      const two = await talk(2, { person: 'Kim Sample', phone: '555-222-3333' });
      const planned = await talk(3, {}, 'scheduled');
      await go(c, true);
      expect(c.asked).toHaveLength(asked);
      const newest = async (id: string) =>
        (await facts(id)).sort((x, y) => x.revision - y.revision).at(-1)!.facts.contact;
      expect(await newest(one.activity_id)).toMatchObject({
        person: 'Robin Sample',
        phone: '(555) 201-3000',
        city: 'Dayton',
      });
      expect(await newest(two.activity_id)).toMatchObject({
        phone: '555-222-3333',
        city: 'Dayton',
      });
      expect(await facts(planned.activity_id)).toHaveLength(1);
      // The next application gets the number of the employer, and not of the interviewer.
      const b = await applied('Hazel Example', 'Backend Engineer');
      await go(c, true);
      expect(await newest(b.activity_id)).toMatchObject({ phone: '(555) 201-3000' });
    });

    it('is never written down for another employer of the same name', async () => {
      const c = codex({ linkedin: [page(LI)], indeed: [page(IN)], contact: hazel });
      await go(c, true);
      const a = await applied('Hazel Inc.', 'Tools Engineer');
      await go(c, true);
      // The second one is at another domain, and nobody can say how it is reached.
      c.port.run = async () => ({
        ok: true,
        reply: { ...hazel.reply, domain: null, phone: nothing, address: nothing },
        usage: null,
        pages: [],
      });
      const b = await applied('Hazel LLC', 'Data Engineer', {}, 'hazel-tools.example');
      await go(c, true);
      await go(c, true);
      const contactOf = async (id: string) =>
        (await facts(id)).sort((x, y) => x.revision - y.revision).at(-1)!.facts.contact;
      expect(await contactOf(a.activity_id)).toMatchObject({ city: 'Dayton' });
      expect(await facts(b.activity_id)).toHaveLength(1);
      expect((await contactOf(b.activity_id)).city ?? null).toBeNull();
      const orgs = await ledger.listOrganizations(o.handle, o.userId, 'Hazel');
      expect(orgs).toHaveLength(2);
      const log = await work.applicationsSince(o.handle, o.userId, '2000-01-01');
      expect(log.map((x) => [x.employer, x.known.phone, x.known.city]).sort()).toEqual([
        ['Hazel Inc.', '(555) 201-3000', 'Dayton'],
        ['Hazel LLC', null, null],
      ]);
    });

    it('is left blank when nobody says it, and is not asked about without end', async () => {
      const w: World = {
        linkedin: [page(LI)],
        indeed: [page(IN)],
        contact: { reply: { ...hazel.reply, phone: nothing, address: nothing }, pages: [] },
      };
      const c = codex(w);
      await go(c, true);
      const a = await applied('Hazel Example', 'Tools Engineer');
      await go(c, true);
      expect(await go(c, true)).toMatchObject({ pass: null, status: 'resting' });
      expect(await facts(a.activity_id)).toHaveLength(1);
      w.contact = 'timeout';
      await applied('Oak Example', 'Data Engineer');
      for (let i = 0; i < 6; i++) await go(c, true);
      expect(await go(c, true)).toMatchObject({ pass: null, status: 'resting' });
    });
  });

  it('takes in what the owner collected: boards directly, and nothing they ruled out', async () => {
    const at = (n: number) => `https://www.linkedin.com/jobs/view/${n}`;
    const own = 'https://hazel.wd5.myworkdayjobs.com/careers/job/Tools-Engineer_R1';
    const file = FoundFile.parse([
      { url: at(4_505_000_001), title: 'Tools Engineer', direct: own },
      {
        url: at(4_505_000_002),
        title: 'AI Engineer',
        direct: 'https://job-boards.greenhouse.io/oakexample/jobs/42',
      },
      { url: at(4_505_000_003), title: 'Software Engineer', ruled_out: true },
      { url: null, title: 'Somewhere', direct: 'https://oak.example/jobs/1' },
      {
        url: null,
        title: 'Backend Engineer (Elm)',
        direct: 'https://elm.example/careers/backend',
        text: `Backend Engineer. ${'Write Haskell services with a small team. '.repeat(8)}`,
      },
    ]);
    expect(await importFound(o.handle, o.userId, file, now())).toMatchObject({
      boards: 2,
      to_read: 1,
      ruled_out: 1,
      no_address: 1,
    });
    // A search that finds them again changes nothing.
    const c = codex({
      linkedin: [2, 3].map((n) => page(at(4_505_000_000 + n), 'Software Engineer')),
      read: () => ({ listing: listing(), pages: [page(own)] }),
    });
    await go(c);
    expect(c.asked.filter((x) => x === 'read')).toHaveLength(1);
    expect(c.sent.join()).toContain(own);
    expect((await seen()).map((x) => [x.url, x.open, x.gone, x.state]).sort()).toEqual([
      ['https://elm.example/careers/backend', 'recent', false, 'ranked'],
      [own, 'recent', false, 'ranked'],
    ]);
    expect(await discovery.followed(o.handle, o.userId)).toEqual([
      { key: 'greenhouse:oakexample/42', board: 'greenhouse:oakexample' },
    ]);
  });

  it('puts what one applies to on the site itself first, and says so', async () => {
    const at = async (apply: Listing['apply']) => {
      await go(
        codex({
          linkedin: [page(LI)],
          read: () => ({ listing: listing({ apply }), pages: [page(LI)] }),
        }),
      );
      return (await seen())[0]!;
    };
    expect(await at('on_site')).toMatchObject({ apply: 'on_site', recommendation: 'pursue' });
    const { score } = (await seen())[0]!;
    later(24 * 6);
    const other = await at('employer_site');
    expect(other).toMatchObject({ apply: 'employer_site', recommendation: 'pursue' });
    expect(score! - other.score!).toBe(40);
  });

  it('never rejects on the word of the model alone', async () => {
    await go(codex({ linkedin: [page(LI)], recommend: 'reject' }));
    const [doubted] = await seen();
    expect(doubted).toMatchObject({ state: 'ranked', recommendation: 'investigate' });
    // It stays in view, below what nothing speaks against.
    expect(doubted!.score).toBeLessThan(200);
  });

  it('rules out what its own words rule out', async () => {
    await go(
      codex({
        linkedin: [page(LI)],
        recommend: 'investigate',
        read: () => ({
          listing: listing({ terms: ['You will participate in the on-call rotation.'] }),
          pages: [page(LI)],
        }),
      }),
    );
    expect((await seen())[0]!.recommendation).not.toBe('pursue');
  });

  it('assesses what a board gave as well, and an earlier pass of the clock blocks nothing', async () => {
    const { id } = await leads.createLead(
      o.handle,
      o.userId,
      {
        request_key: 'b1',
        label: 'Data Engineer (oak)',
        context: {
          type: 'employment',
          variant: 'primary',
          engagement: 'employee',
          channel: 'direct',
        },
        source: { role: 'unknown', url: 'https://jobs.lever.co/oak/1' },
        text: 'Data Engineer\nCompany: Oak\nReferred by Jane.',
      },
      { now },
    );
    // A text the owner pasted may hold more than the posting, and stays here.
    const pasted = codex({});
    await go(pasted);
    expect(pasted.asked).not.toContain('assess');
    expect((await seen())[0]).toMatchObject({ lead_id: id, state: 'waiting' });
    const [source] = (await leads.getLead(o.handle, o.userId, id, { now })).sources;
    await leads.observe(
      o.handle,
      o.userId,
      source!.id,
      {
        request_key: 'b2',
        method: 'api',
        text: 'Data Engineer\nCompany: Oak\nRemote.',
        observed_at: now().toISOString(),
      },
      { now },
    );
    later(24);
    expect(await work.startPass(o.handle, o.userId, true, now())).toBeTruthy();
    expect((await go(codex({}))).pass).toBeNull(); // by hand, while the clock is at it
    expect((await go(codex({}), true)).pass).toBeTruthy();
    expect((await seen())[0]).toMatchObject({ lead_id: id, state: 'ranked' });
  });
});

describe('the start of a batch', () => {
  const zone = 'America/Chicago';
  const times = (now: string, at = '00:00') => {
    const t = batchTimes(new Date(now), at, zone);
    return [t.start.toISOString(), t.next.toISOString()];
  };
  it('is at that time of the owner, also when the clocks change', () => {
    expect(times('2026-12-29T19:00:00Z')).toEqual([
      '2026-12-29T06:00:00.000Z',
      '2026-12-30T06:00:00.000Z',
    ]);
    expect(times('2026-12-30T06:00:00Z')[0]).toBe('2026-12-30T06:00:00.000Z');
    expect(times('2026-12-30T05:59:59.500Z')[0]).toBe('2026-12-29T06:00:00.000Z');
    expect(times('2027-03-14T18:00:00Z')).toEqual([
      '2027-03-14T06:00:00.000Z',
      '2027-03-15T05:00:00.000Z',
    ]);
    expect(times('2026-11-01T18:00:00Z')).toEqual([
      '2026-11-01T05:00:00.000Z',
      '2026-11-02T06:00:00.000Z',
    ]);
    expect(times('2026-12-29T19:00:00Z', '22:30')[0]).toBe('2026-12-29T04:30:00.000Z');
  });
  it('can be once a week', () => {
    const mondays = (now: string) => {
      const t = batchTimes(new Date(now), '00:00', zone, 'monday');
      return [t.start.toISOString(), t.next.toISOString()];
    };
    const week = ['2026-12-28T06:00:00.000Z', '2027-01-04T06:00:00.000Z'];
    expect(mondays('2026-12-28T06:00:00Z')).toEqual(week);
    expect(mondays('2026-12-30T02:00:00Z')).toEqual(week);
    // Sunday evening here is Monday already in UTC.
    expect(mondays('2027-01-04T05:59:59Z')).toEqual(week);
    expect(mondays('2027-01-04T06:00:00Z')[0]).toBe(week[1]);
    // The clocks change on the Sunday between.
    expect(mondays('2027-03-10T18:00:00Z')).toEqual([
      '2027-03-08T06:00:00.000Z',
      '2027-03-15T05:00:00.000Z',
    ]);
  });
});

describe('telling postings apart', () => {
  it('compares titles without what a site adds, and boards by the name of the employer', () => {
    expect(titleKey('Sr. Backend Engineer (Remote, U.S.)')).toBe('senior backend engineer');
    expect(titleKey('Engineer (Payments)')).not.toBe(titleKey('Engineer (Infrastructure)'));
    expect(boardFits('hazelexample', 'Hazel Example, Inc.')).toBe(true);
    expect(boardFits('thinkhazel', 'Hazel')).toBe(true);
    expect(boardFits('oak', 'Hazel Example')).toBe(false);
    expect(boardFits('oak', null)).toBe(false);
  });
  it('does not guess between two of the same name', () => {
    const boards = ['1', '2'].map((n) => ({
      key: `lever:hazelexample/${n}`,
      board: 'lever:hazelexample',
      label: 'Tools Engineer (hazelexample)',
      text: 'Tools Engineer\nLocation: United States',
    }));
    expect(identify(listing(), 'linkedin:7', { boards, read: [] }).key).toBe('linkedin:7');
    expect(identify(listing(), 'linkedin:7', { boards: boards.slice(1), read: [] })).toMatchObject({
      key: 'lever:hazelexample/2',
      here: true,
    });
  });
  it('takes the place of a board posting into account, and needs one', () => {
    const at = (text: string, location: string | null = 'Austin, TX') =>
      identify(listing({ location }), 'linkedin:7', {
        boards: [
          {
            key: 'lever:hazelexample/1',
            board: 'lever:hazelexample',
            label: 'Tools Engineer (hazelexample)',
            text,
          },
        ],
        read: [],
      });
    const board = { key: 'lever:hazelexample/1', here: true, ref: { atsJobId: '1' } };
    expect(at('Location: Austin, TX')).toMatchObject(board);
    expect(at('Location: Austin, TX, USA')).toMatchObject(board);
    expect(at('Location: Denver, CO\nOther locations: Austin, TX; Reno, NV')).toMatchObject(board);
    for (const [text, place] of [
      ['Location: Denver, CO', 'Austin, TX'],
      ['Write Haskell.', 'Austin, TX'],
      ['Location: Austin, TX', null],
    ] as const)
      expect(at(text, place)).toMatchObject({ key: 'linkedin:7', here: false });
  });
  it('never puts two numbers of one site together, in whatever order they come', () => {
    const [A, B, I] = ['linkedin:7001', 'linkedin:7002', 'indeed:00000000000000aa'] as const;
    const run = (order: string[], over: Record<string, Partial<Listing>> = {}) => {
      const read: { key: string; same_as: string | null; listing: unknown }[] = [];
      // The second round is what a later look at each of them finds.
      for (const key of [...order, ...order]) {
        const l = listing(over[key]);
        const same = identify(l, key, { boards: [], read });
        const had = read.findIndex((r) => r.key === key);
        if (had >= 0) read.splice(had, 1);
        read.push({ key, same_as: same.key, listing: l });
      }
      return Object.fromEntries(read.map((r) => [r.key, r.same_as]));
    };
    for (const order of [
      [A, I, B],
      [B, I, A],
      [I, A, B],
      [I, B, A],
      [A, B, I],
      [B, A, I],
    ])
      expect(run(order)).toEqual({ [A]: A, [B]: B, [I]: I });
    expect(new Set(Object.values(run([A, I]))).size).toBe(1);
    // In another city the second one is no rival.
    expect(run([A, I, B], { [B]: { location: 'Denver, CO' } })).toEqual({ [A]: A, [I]: A, [B]: B });
    // An address on the board of the employer does show that two numbers are one posting.
    const same_opening = ['https://job-boards.greenhouse.io/hazelexample/jobs/42'];
    const both = run([A, B], { [A]: { same_opening }, [B]: { same_opening } });
    expect(new Set(Object.values(both))).toEqual(new Set(['greenhouse:hazelexample/42']));
  });
  it('reads the newest first, as far as a number tells', () => {
    expect(ageOf('linkedin:4000000000', 4_000_000_000)).toBe(0);
    expect(ageOf('linkedin:3940000000', 4_000_000_000)).toBe(50);
    expect(ageOf('indeed:00000000000000aa', 4_000_000_000)).toBe(15);
  });
  it('goes by whole words of a title', () => {
    const w = worthReading(settings);
    expect(w('Senior Engineer')).toBe(true);
    expect(w('Sales Engineer')).toBe(false);
    expect(w('Engineering Manager')).toBe(false);
  });
});
