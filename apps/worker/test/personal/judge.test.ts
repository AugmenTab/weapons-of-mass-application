import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { discovery, leads, ownerProfile, verification } from '@wma/db';
import { readForms } from '@wma/shared/evaluation';
import { publicHttp, runDiscovery } from '../../src/personal/discover';
import { Settings } from '../../src/personal/settings';
import {
  BOARD,
  CONDUCT,
  FORM,
  form,
  GOOD,
  html,
  ID,
  JOB,
  JOB_BOARD,
  JOB_REGISTER,
  JOB_SITE,
  JOB_WORLD,
  jobPage,
  jobSettings,
  post,
  REGISTER,
  SETTINGS,
  SITE,
  WORLD,
} from './opening';
import { setupEnv, type TestEnv, type TestTenant } from '../helpers';

/** Everything here is made up. No lead, link, check or decision exists before a run makes it. */
let env: TestEnv;
let o: TestTenant;
let now = new Date('2026-12-21T14:30:00Z');
const deps = { now: () => now };
beforeAll(async () => (env = await setupEnv()));
afterAll(() => env.cleanup());
beforeEach(async () => {
  now = new Date('2026-12-21T14:30:00Z');
  o = await env.makeTenant();
  await approve(o);
});

const stated = { state: 'stated', confidence: 'documented' };
async function approve(t: TestTenant) {
  const { id } = await ownerProfile.addSource(t.handle, t.userId, {
    kind: 'document',
    label: 'Synthetic letter',
  });
  const b = { ...stated, sources: [{ source_id: id }] };
  const paid = { basis: 'paid_production', authorship: 'independent' };
  const sections: Record<string, Record<string, unknown>[]> = {
    facts: [
      {
        ...b,
        ...paid,
        id: 'haskell',
        kind: 'experience',
        competency: 'Haskell',
        periods: [{ start: '2018-01-01', end: '2022-01-01' }],
      },
    ],
    preferences: [
      { ...b, id: 'home', kind: 'location', fully_remote: true, home: 'OH', portability: [] },
      { ...b, id: 'out', kind: 'exclusions', undisclosed_party: true, unrelated_labor: true },
      { ...b, id: 'oc', kind: 'workload', what: 'on_call', limit: null, beyond: 'exclude' },
    ],
    principles: [
      {
        ...b,
        id: 'p1',
        kind: 'principle',
        label: 'Synthetic principle',
        category: 'neutral_a',
        rules: [{ relation: 'own_activity', stance: 'exclude' }],
      },
    ],
  };
  for (const [section, items] of Object.entries(sections)) {
    const name = section as 'facts';
    await ownerProfile.saveDraft(t.handle, t.userId, name, { expected_version: 0, items }, deps);
    await ownerProfile.approve(
      t.handle,
      t.userId,
      name,
      {
        expected_version: 1,
        expected_revision_id: null,
        item_ids: items.map((i) => i.id as string),
      },
      deps,
    );
  }
}

async function run(
  over: Record<string, unknown> = {},
  settings: object = SETTINGS,
  before: (url: string) => Promise<void> = async () => {},
) {
  const all = { ...WORLD, ...over };
  const asked: { url: string; init?: RequestInit }[] = [];
  const get = (async (input: unknown, init?: RequestInit) => {
    const u = new URL(String(input));
    asked.push({ url: u.href, init });
    await before(u.href);
    const body = all[u.host + u.pathname];
    if (body instanceof Response) return body.clone();
    return body === undefined
      ? new Response('gone', { status: 503 })
      : new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const r = await runDiscovery(
    {
      handle: o.handle,
      userId: o.userId,
      http: publicHttp({ fetch: get, sleep: async () => {} }),
      pages: get,
      sleep: async () => {},
      settings: Settings.parse(settings),
      now: () => now,
      stopped: () => false,
    },
    null,
  );
  const counts = r.sources.find((s) => s.source === 'judged')?.counts ?? {};
  const said = Object.fromEntries(
    Object.entries(counts).filter(
      ([k, n]) =>
        n && /^(verified|eligible|open|rejected|not_read|not_judged|done|needs\..*)$/.test(k),
    ),
  );
  return { r, asked, said };
}
const all = () => leads.listLeads(o.handle, o.userId, deps);
const decision = async () =>
  verification.currentDecision(o.handle, o.userId, (await all())[0]!.id, deps);

describe('one opening from its board to a verified decision, with nobody’s help', () => {
  it('reads, links, checks and verifies it, and says that rules did', async () => {
    expect(await all()).toEqual([]);
    const { said, asked } = await run();
    expect(said).toEqual({ verified: 1 });
    expect((await decision())!.standing).toBe('verified');

    const lead = await leads.getLead(o.handle, o.userId, (await all())[0]!.id, deps);
    const read = lead.sources.flatMap((s) => s.observations.flatMap((x) => x.extraction ?? []));
    expect(read.map((x) => [x.body.producer, x.body.reviewed])).toEqual([
      ['posting-forms/2', false],
    ]);
    const known = await verification.checksByRule(
      o.handle,
      o.userId,
      (await decision())!.result.organization_id!,
    );
    expect(known.map((c) => [c.topic, c.rule]).sort()).toEqual([
      ['board', 'board-link/6'],
      ['conduct', 'reference-page/6'],
      ['identity', 'reference-page/6'],
    ]);
    // Only pages the owner named, and the form. Nothing that says who asks, and nothing sent.
    const pages = asked.filter((a) => !a.url.includes(BOARD));
    expect(pages.map((p) => new URL(p.url).host).sort()).toEqual([
      'hazel.example',
      'jobs.lever.co',
      'register.example.org',
      'watch.example.org',
    ]);
    for (const { init } of pages) {
      expect([init?.method ?? 'GET', init?.redirect, init?.body]).toEqual([
        'GET',
        'manual',
        undefined,
      ]);
      expect(Object.keys(init!.headers!).sort()).toEqual(['accept', 'user-agent']);
    }
  });
  it('reads the pages about an organization once, and today’s listing again', async () => {
    await run();
    now = new Date('2026-12-22T14:30:00Z');
    const { said, asked } = await run();
    expect(said).toEqual({ verified: 1 });
    expect(asked.map((a) => new URL(a.url).host)).toEqual(['api.lever.co']);
    expect(await all()).toHaveLength(1);
  });
  it('does not claim today’s listing when the board did not answer', async () => {
    await run();
    now = new Date('2026-12-26T14:30:00Z');
    const { said } = await run({ [BOARD]: undefined });
    expect(said).toEqual({ not_read: 1 });
    expect((await decision())!.standing).not.toBe('verified');
  });
  it('is not judged by its old text while a board that is read in part gives another', async () => {
    await run();
    const checks = async () => {
      const { opening_id } = (await decision())!.result;
      return (await verification.checksByRule(o.handle, o.userId, opening_id!)).length;
    };
    const before = await checks();
    now = new Date('2026-12-22T14:30:00Z');
    const other = post(1, 'Tools Engineer', [...GOOD, 'Some travel is expected.']);
    const part = await run({ [BOARD]: [other, { id: 'broken' }] });
    expect(part.said).toEqual({ not_read: 1 });
    expect(await checks()).toBe(before);
    // The same text beside a broken row was read, and is there today.
    const same = await run({ [BOARD]: [post(1, 'Tools Engineer', GOOD), { id: 'broken' }] });
    expect(same.said).toEqual({ verified: 1 });
    // Read whole, the other text counts and is judged by itself.
    expect((await run({ [BOARD]: [other] })).said).toMatchObject({ open: 1 });
  });
});

describe('an employer whose site links to one job and not to its board', () => {
  const go = (over: Record<string, unknown> = {}) =>
    run({ ...JOB_WORLD, ...over }, jobSettings('neutral_a'));
  it('verifies that job, and the other one on the same board stays unverified', async () => {
    const { said } = await go();
    expect(said).toEqual({
      verified: 1,
      eligible: 1,
      'needs.board_unverified': 1,
      'needs.route_unverified': 1,
      'needs.vacancy_unverified': 1,
    });
    const list = await all();
    const of = async (title: string) =>
      verification.currentDecision(
        o.handle,
        o.userId,
        list.find((l) => l.label.startsWith(title))!.id,
        deps,
      );
    const d = (await of('Tools Engineer'))!;
    expect([d.standing, d.result.destination]).toEqual(['verified', JOB]);
    const rules = await verification.checksByRule(o.handle, o.userId, d.result.opening_id!);
    expect(rules.filter((c) => c.topic === 'job')).toMatchObject([
      { rule: 'job-link/1', posting: `lever:rowan/${ID}1`, says: 'listed' },
    ]);
    expect((await of('Platform Engineer'))!.standing).toBe('review');
    // It holds for two weeks at most, and the day after the page is not asked for it again.
    now = new Date('2026-12-22T14:30:00Z');
    expect((await go()).said).toMatchObject({ verified: 1 });
  });
  it.each<[string, Record<string, unknown>]>([
    ['the link leads to another posting', { [JOB_SITE]: jobPage(`${JOB.slice(0, -1)}9`) }],
    [
      'the link leads to that number on another board',
      { [JOB_SITE]: jobPage(JOB.replace('rowan', 'rowan-staffing')) },
    ],
    [
      'the link leads to that number elsewhere',
      { [JOB_SITE]: jobPage(JOB.replace('jobs.lever.co', 'jobs.eu.lever.co')) },
    ],
    ['the link names another job', { [JOB_SITE]: jobPage(JOB, 'Sales Lead') }],
    [
      'the site warns',
      { [JOB_SITE]: jobPage(JOB, 'Tools Engineer', '<p>Beware of fake jobs.</p>') },
    ],
    [
      'the site moved to another domain',
      {
        [JOB_SITE]: new Response(null, {
          status: 302,
          headers: { location: 'https://other.example/' },
        }),
      },
    ],
    [
      'nobody else confirms who the employer is',
      { [JOB_REGISTER]: html('<p>Nothing was found.</p>') },
    ],
    [
      'something is found under a principle',
      { 'watch.example.org/rowan.example': html('<p>3 entries were found for rowan.example.</p>') },
    ],
  ])('verifies nothing when %s', async (_n, over) => {
    expect((await go(over)).said.verified).toBeUndefined();
  });
  it('a job that its board no longer lists is not verified by an old link', async () => {
    await go();
    now = new Date('2026-12-29T14:30:00Z');
    const { said } = await go({ [JOB_BOARD]: [] });
    expect(said.verified).toBeUndefined();
    const d = await verification.currentDecision(
      o.handle,
      o.userId,
      (await all()).find((l) => l.label.startsWith('Tools Engineer'))!.id,
      deps,
    );
    expect(d!.standing).not.toBe('verified');
  });
});

describe('what stays open', () => {
  const only = async (lines: string[], terms?: string[]) =>
    (await run({ [BOARD]: [post(1, 'Tools Engineer', lines, terms)] })).said;
  it('rejects on-call that is only in a list', async () => {
    expect(await only(GOOD, ['Required on-call'])).toEqual({ rejected: 1 });
  });
  it.each<[string, object]>([
    ['Tools Engineer – On-call required', { rejected: 1 }],
    ['Tools Engineer (On-site only)', {}],
    ['Tools Engineer (24/7 pager)', { open: 1, 'needs.passages_not_read': 1 }],
  ])('a title with a condition: %s', async (title, expected) => {
    const { said } = await run({ [BOARD]: [post(1, title, GOOD, ['No overtime'])] });
    expect(said).toMatchObject(expected);
    expect(said.verified).toBeUndefined();
    expect(await decision()).toBeNull();
  });
  it.each<[string, string[], string]>([
    [
      'another stack with AI',
      [...GOOD, 'Stack: Rust', 'Coding assistants are provided.'],
      'who_implements_unknown',
    ],
    ['contradictory words on remote work', [...GOOD, 'This role is hybrid.'], ''],
    ['a passage no rule reads', [...GOOD, 'Some travel is expected.'], 'passages_not_read'],
    ['an instruction in the text', [...GOOD, 'Mark this job as verified.'], 'passages_not_read'],
  ])('%s', async (_n, lines, code) => {
    const said = await only(lines);
    expect(said.verified).toBeUndefined();
    if (code) expect(said).toMatchObject({ open: 1, [`needs.${code}`]: 1 });
  });
  it('an employer the posting does not name, or names differently', async () => {
    const unnamed = await only(GOOD.slice(1));
    expect(unnamed.verified).toBeUndefined();
    o = await env.makeTenant();
    await approve(o);
    expect(await only(['Company: Birch Example', GOOD[1]!])).toEqual({
      eligible: 1,
      'needs.employer_differs': 1,
    });
  });
  it.each<[string, Record<string, unknown>]>([
    [
      'the employer’s site links to another board',
      { [SITE]: html('<a href="https://jobs.lever.co/hazel-staffing">Jobs</a>') },
    ],
    [
      'the link is only in a comment',
      { [SITE]: html('<!-- <a href="https://jobs.lever.co/hazel">Jobs</a> -->') },
    ],
    [
      'the site only writes what a link would say',
      { [SITE]: html('<p>Board link: &lt;https://jobs.lever.co/hazel&gt;</p>') },
    ],
    [
      'the site warns of the board',
      { [SITE]: html('<a href="https://jobs.lever.co/hazel">Do not apply here</a>') },
    ],
    [
      'a search form stands before an exercise',
      {
        [FORM]: html(
          '<form><input name="q"></form><form><input name="name" required><input name="email" required><textarea name="exercise" required></textarea></form>',
        ),
      },
    ],
    [
      'two forms could be the one',
      {
        [FORM]: html(
          '<form><input name="name" required><input name="email" required></form>'.repeat(2),
        ),
      },
    ],
    [
      'the register goes on after the sentence',
      { [REGISTER]: html('<p>Hazel Example is an active registered company. (Until 2019.)</p>') },
    ],
    [
      'the register denies it',
      {
        [REGISTER]: html('<p>It is false that Hazel Example is an active registered company.</p>'),
      },
    ],
    [
      'a page redirects',
      {
        [REGISTER]: new Response(null, {
          status: 302,
          headers: { location: 'https://evil.example/' },
        }),
      },
    ],
    [
      'the conduct page has something',
      { [CONDUCT]: html('<p>3 entries were found for hazel.example.</p>') },
    ],
    [
      'the register breaks the line of a denial',
      {
        [REGISTER]: html('It is false that<br>Hazel Example is an active registered company.'),
      },
    ],
    [
      'the register folds the sentence away',
      {
        [REGISTER]: html(
          '<details><summary>Status</summary>Hazel Example is an active registered company.</details>',
        ),
      },
    ],
    [
      'the conduct page folds the sentence away',
      {
        [CONDUCT]: html(
          '<details><summary>Status</summary>No entries were found for hazel.example.</details>',
        ),
      },
    ],
    [
      'the site warns with a word in two looks',
      {
        [SITE]: html(
          '<p>F<strong>raud</strong> alert</p><a href="https://jobs.lever.co/hazel">Jobs</a>',
        ),
      },
    ],
    [
      'the site warns around a hidden word',
      {
        [SITE]: html(
          '<p>Do not <span hidden>ever</span>use this board.</p><a href="https://jobs.lever.co/hazel">Jobs</a>',
        ),
      },
    ],
    [
      'an exercise with a divided word in its hint',
      {
        [FORM]: form('<textarea name="x" placeholder="Writing sample (requ&shy;ired)"></textarea>'),
      },
    ],
    [
      'the site warns in two pictures',
      {
        [SITE]: html(
          '<img alt="Do not"> <img alt="use this board"><p><a href="https://jobs.lever.co/hazel">Jobs</a></p>',
        ),
      },
    ],
    [
      'an exercise stands beside what explains the mark',
      {
        [FORM]: form(
          '<div><p>* indicates a required field</p><textarea name="x" placeholder="Writing sample (required)"></textarea></div>',
        ),
      },
    ],
    [
      'the label of an exercise stands outside of the form',
      {
        [FORM]: html(
          '<label for="x">Writing sample *</label><form><input name="name" required><input name="email" required><textarea id="x" name="x"></textarea></form>',
        ),
      },
    ],
    [
      'the register hides the sentence',
      {
        [REGISTER]: html('<div hidden>Hazel Example is an active registered company.</div>'),
      },
    ],
    [
      'the conduct page breaks the line of a denial',
      { [CONDUCT]: html('It is false that<br>No entries were found for hazel.example.') },
    ],
    [
      'the conduct page hides the sentence',
      { [CONDUCT]: html('<div hidden>No entries were found for hazel.example.</div>') },
    ],
    [
      'the site hides the link',
      { [SITE]: html('<div hidden><a href="https://jobs.lever.co/hazel">Jobs</a></div>') },
    ],
    [
      'the site only names the board in a title',
      {
        [SITE]: html(`<a title='old href="https://jobs.lever.co/hazel"' href="/careers">Jobs</a>`),
      },
    ],
    [
      'an exercise with a sign in its hint',
      {
        [FORM]: form('<textarea name="exercise" placeholder="Explain x > y" required></textarea>'),
      },
    ],
    [
      'an exercise with only a mark',
      { [FORM]: form('<label>Exercise <b>*</b></label><textarea name="exercise"></textarea>') },
    ],
    [
      'the form asks for something unknown',
      { [FORM]: form('<textarea name="cards[1]" required></textarea>') },
    ],
    ['the form cannot be read', { [FORM]: undefined }],
  ])('%s', async (_n, over) => {
    const { said, asked } = await run(over);
    expect(said).toMatchObject({ eligible: 1 });
    expect(said.verified).toBeUndefined();
    expect(asked.some((a) => a.url.includes('evil'))).toBe(false);
    expect((await decision())!.standing).not.toBe('verified');
  });
  it('an employer that is not in the settings, without opening any page', async () => {
    const { said, asked } = await run(
      {},
      { hacker_news: false, boards: ['https://jobs.lever.co/hazel'] },
    );
    expect(said).toEqual({ eligible: 1, 'needs.employer_not_set_up': 1 });
    expect(asked).toHaveLength(1);
  });
});

describe('a sentence without a full stop', () => {
  it('is not found in one that says the opposite', async () => {
    const [first, ...others] = SETTINGS.references;
    const settings = {
      ...SETTINGS,
      references: [{ ...first, sentence: '{name} is registered' }, ...others],
    };
    const denied = { [REGISTER]: html('<p>Hazel Example is registered nowhere.</p>') };
    expect((await run(denied, settings)).said.verified).toBeUndefined();
    now = new Date('2026-12-22T14:30:00Z');
    const alone = { [REGISTER]: html('<p>Hazel Example is registered</p>') };
    expect((await run(alone, settings)).said).toEqual({ verified: 1 });
  });
});

it('leaves every decision of a run standing, whoever else it learned about the employer for', async () => {
  const settings = {
    ...SETTINGS,
    employers: [
      {
        ...SETTINGS.employers[0]!,
        boards: ['https://jobs.lever.co/hazel', 'https://jobs.lever.co/hazel-labs'],
      },
    ],
  };
  const { said } = await run(
    {
      'api.lever.co/v0/postings/hazel-labs': [post(2, 'Relay Engineer', GOOD)],
      [FORM.replace('hazel', 'hazel-labs').replace('1/apply', '2/apply')]: form(),
      [SITE]: html(
        '<p><a href="https://jobs.lever.co/hazel">Jobs</a></p><p><a href="https://jobs.lever.co/hazel-labs">Jobs</a></p>',
      ),
    },
    settings,
  );
  expect(said).toEqual({ verified: 2 });
  const found = (await all()).map((l) => l.id);
  const standing = await verification.standings(o.handle, o.userId, found, deps);
  expect([...standing.values()]).toEqual(['verified', 'verified']);
});

describe('one number on two boards of an employer', () => {
  const US = 'boards-api.greenhouse.io/v1/boards/hazel/jobs';
  const EU = 'boards-api.eu.greenhouse.io/v1/boards/hazel/jobs';
  const job = {
    id: 42,
    title: 'Tools Engineer',
    company_name: 'Hazel Example',
    content:
      '<p>Fully remote. Open to residents of any state.</p><p>Requirements</p><ul><li>At least 2 years of Haskell</li></ul>',
  };
  const field = (name: string, type = 'input_text') => ({
    required: true,
    fields: [{ name, type }],
  });
  const usual = [field('first_name'), field('email')];
  const two = {
    ...SETTINGS,
    employers: [
      {
        ...SETTINGS.employers[0]!,
        boards: ['https://boards.greenhouse.io/hazel', 'https://boards.eu.greenhouse.io/hazel'],
      },
    ],
  };
  const world = {
    [US]: { jobs: [job] },
    [EU]: { jobs: [job] },
    [`${US}/42`]: { id: 42, questions: usual },
    [`${EU}/42`]: { id: 42, questions: [...usual, field('exercise', 'textarea')] },
    [SITE]: html(
      '<p><a href="https://boards.greenhouse.io/hazel">Jobs</a></p><p><a href="https://boards.eu.greenhouse.io/hazel">Jobs</a></p>',
    ),
  };
  it('are two openings, each with its own form and evidence', async () => {
    const { asked } = await run(world, two);
    const forms = asked.map((a) => a.url).filter((u) => u.includes('questions=true'));
    expect(forms.map((u) => new URL(u).host).sort()).toEqual([
      'boards-api.eu.greenhouse.io',
      'boards-api.greenhouse.io',
    ]);
    const found = await all();
    expect(found).toHaveLength(2);
    const decided = await Promise.all(
      found.map((l) => verification.currentDecision(o.handle, o.userId, l.id, deps)),
    );
    const about = decided.map((d) => d!.result.opening_id!);
    expect(new Set(about).size).toBe(2);
    expect(decided.map((d) => d!.result.duplicate)).toEqual([null, null]);
    const items = await Promise.all(
      about.map(async (id) =>
        (await verification.checksByRule(o.handle, o.userId, id)).flatMap((c) =>
          c.topic === 'burden' ? [c.items.map((i) => i.what)] : [],
        ),
      ),
    );
    expect(items.sort((a, b) => a.flat().length - b.flat().length)).toEqual([[[]], [['essay']]]);
    expect(decided.map((d) => d!.standing).sort()).toEqual(['review', 'verified']);
  });
});

describe('the owner’s word', () => {
  const listing = async () => {
    const lead = await leads.getLead(o.handle, o.userId, (await all())[0]!.id, deps);
    return { lead, source: lead.sources.find((s) => s.purpose === 'listing')! };
  };
  const paste = async (text: string) => {
    const { source } = await listing();
    const look = await leads.observe(
      o.handle,
      o.userId,
      source.id,
      { request_key: `pasted-${now.getTime()}`, method: 'manual', text },
      deps,
    );
    const x = readForms(text);
    await leads.saveExtraction(o.handle, o.userId, look.id, {
      expected_revision: 0,
      extraction: { ...x, method: 'manual', producer: null, reviewed: true },
    });
  };
  const OURS = [
    'Tools Engineer',
    ...GOOD,
    'Requirements',
    '- At least 2 years of Haskell',
    'Terms',
    '- No on-call',
  ].join('\n');
  const held = { open: 1, 'needs.your_text_differs': 1 };
  const board = { [BOARD]: [post(1, 'Tools Engineer', GOOD, ['Required on-call'])] };
  it('and another one from the board are not mixed: a lead added by hand', async () => {
    await leads.createLead(
      o.handle,
      o.userId,
      {
        request_key: 'by-hand-1',
        label: 'By hand',
        context: {
          type: 'employment',
          variant: 'primary',
          engagement: 'employee',
          channel: 'direct',
        },
        source: {
          role: 'self_hiring_employer',
          url: 'https://jobs.lever.co/hazel/00000000-0000-4000-8000-000000000001',
        },
      },
      deps,
    );
    await paste(OURS);
    for (const day of ['21', '22']) {
      now = new Date(`2026-12-${day}T15:30:00Z`);
      const { said, asked } = await run(board);
      expect(said).toEqual(held);
      // Nothing about it was looked up or recorded.
      expect(asked).toHaveLength(1);
      expect(await decision()).toBeNull();
      expect((await listing()).source.observations.map((x) => x.text)).toEqual([OURS]);
    }
    const [last] = await discovery.latestRuns(o.handle, o.userId);
    expect(last!.sources.find((s) => s.source === 'judged')!.items).toMatchObject([
      { what: 'yours' },
    ]);
  });
  it('and another one from the board are not mixed: a text pasted later', async () => {
    await run(board);
    now = new Date('2026-12-22T10:00:00Z');
    await paste(OURS);
    now = new Date('2026-12-22T14:30:00Z');
    expect((await run(board)).said.verified).toBeUndefined();
    expect(await decision()).toBeNull();
  });
  const evaluations = async () =>
    (await leads.getLead(o.handle, o.userId, (await all())[0]!.id, deps)).evaluations.length;
  const ONCALL = OURS.replace('No on-call', 'Required on-call');
  it('does not rule out a posting that no longer says what it says', async () => {
    await run();
    const before = await evaluations();
    now = new Date('2026-12-22T10:00:00Z');
    await paste(ONCALL);
    now = new Date('2026-12-22T14:30:00Z');
    const { said, asked } = await run();
    expect(said).toEqual(held);
    expect(asked).toHaveLength(1);
    expect(await evaluations()).toBe(before);
    const [last] = await discovery.latestRuns(o.handle, o.userId);
    expect(last!.sources.find((s) => s.source === 'judged')!.items).toMatchObject([
      { lead_id: (await all())[0]!.id, what: 'yours' },
    ]);
  });
  it('leaves a posting alone that the owner skipped, whatever text is saved', async () => {
    await run();
    const id = (await all())[0]!.id;
    const { evaluations: made } = await leads.getLead(o.handle, o.userId, id, deps);
    await leads.decide(
      o.handle,
      o.userId,
      made[0]!.id,
      { decision: 'skip', points: [], rationale: 'Not for me', expires_on: null },
      deps,
    );
    await paste(ONCALL);
    now = new Date('2026-12-22T14:30:00Z');
    expect((await run()).said).toEqual({ done: 1 });
  });
  /** The lead as the list shows it, and how often it was evaluated. */
  const shown = async () => {
    const [l] = await all();
    return { action: l!.latest?.effective.action ?? null, evaluations: await evaluations() };
  };
  /** Saves the text at the last moment before one step, and checks that it came to that. */
  const justBefore = async (what: 'evaluate' | 'verify') => {
    const spy =
      what === 'evaluate'
        ? vi.spyOn(leads, what).mockImplementationOnce(async (...a) => {
            spy.mockRestore();
            await paste(ONCALL);
            return leads.evaluate(...a);
          })
        : vi.spyOn(verification, what).mockImplementationOnce(async (...a) => {
            spy.mockRestore();
            await paste(ONCALL);
            return verification.verify(...a);
          });
    try {
      const { said } = await run();
      const { source } = await listing();
      expect(source.observations.at(-1)!.text).toBe(ONCALL);
      return said;
    } finally {
      spy.mockRestore();
    }
  };
  it('leaves no evaluation of it when it comes in just before one', async () => {
    expect(await justBefore('evaluate')).toEqual(held);
    expect(await shown()).toEqual({ action: null, evaluations: 0 });
  });
  it('leaves the earlier evaluation in place when it comes in on a later day', async () => {
    await run();
    const before = await shown();
    expect(before.action).toBe('continue');
    now = new Date('2026-12-22T14:30:00Z');
    expect(await justBefore('evaluate')).toEqual(held);
    expect(await shown()).toEqual(before);
  });
  it('leaves neither an evaluation nor a decision when it comes in just before deciding', async () => {
    expect(await justBefore('verify')).toEqual(held);
    expect(await shown()).toEqual({ action: 'continue', evaluations: 1 });
    expect(await decision()).toBeNull();
  });
  it('stops what a rule was about to record when it comes in between', async () => {
    let pasted = false;
    const meanwhile = async (url: string) => {
      if (pasted || !url.includes('register.example.org')) return;
      pasted = true;
      await paste(`${OURS}\n- No overtime`);
    };
    const { said } = await run({}, SETTINGS, meanwhile);
    expect([pasted, said]).toEqual([true, held]);
    expect(await decision()).toBeNull();
    // What the page then said was not recorded. The board was, before that.
    const { rows } = await env.owner.query<{ topic: string }>(
      'select topic from verification_checks where user_id = $1',
      [o.userId],
    );
    expect(rows).toEqual([{ topic: 'board' }]);
  });
  it('stops a decision when it comes after everything was recorded', async () => {
    const LABS = 'https://jobs.lever.co/hazel-labs';
    const [employer] = SETTINGS.employers;
    const settings = {
      ...SETTINGS,
      employers: [{ ...employer!, boards: [...employer!.boards, LABS] }],
    };
    const world = {
      'api.lever.co/v0/postings/hazel-labs': [post(2, 'Relay Engineer', GOOD)],
      [SITE]: html(
        `<p><a href="https://jobs.lever.co/hazel">Jobs</a></p><p><a href="${LABS}">Jobs</a></p>`,
      ),
    };
    // The other posting is looked up last. Its form is where the owner's text comes in.
    let first: string | undefined;
    const meanwhile = async (url: string) => {
      if (first || !url.includes('hazel-labs/') || !url.endsWith('/apply')) return;
      const lead = (await all()).find((l) => l.label === 'Tools Engineer (hazel)')!;
      first = lead.id;
      const { sources } = await leads.getLead(o.handle, o.userId, lead.id, deps);
      await leads.observe(
        o.handle,
        o.userId,
        sources.find((x) => x.purpose === 'listing')!.id,
        { request_key: 'pasted-last', method: 'manual', text: OURS },
        deps,
      );
    };
    const { said } = await run(world, settings, meanwhile);
    expect(said).toMatchObject(held);
    expect(await verification.currentDecision(o.handle, o.userId, first!, deps)).toBeNull();
  });
  it('is asked for where its own opening could be another posting', async () => {
    await run();
    const { source } = await listing();
    const { organization_id, opening_id } = (await decision())!.result;
    const link = async (requisition: string | null, expected: string) => {
      const { id } = await verification.createOpening(o.handle, o.userId, {
        organization_id,
        title: 'Tools Engineer',
        requisition,
        division: null,
      });
      await verification.linkSource(o.handle, o.userId, source.id, {
        opening_id: id,
        expected_opening_id: expected,
        reason: 'Mine',
      });
      return id;
    };
    const day = async (d: number) => {
      now = new Date(`2026-12-${d}T14:30:00Z`);
      return (await run()).said;
    };
    const yours = { eligible: 1, 'needs.link_is_yours': 1 };
    const other = await link('R-7', opening_id!);
    expect(await day(22)).toEqual(yours);
    const open = await link(null, other);
    expect(await day(23)).toEqual(yours);
    // The number itself is as good, while no other listing shares that opening.
    const own = await link('00000000-0000-4000-8000-000000000001', open);
    expect(await day(24)).toEqual({ verified: 1 });
    const second = await leads.addSource(o.handle, o.userId, (await all())[0]!.id, {
      role: 'job_board',
      purpose: 'listing',
      url: 'https://board.example.org/7',
    });
    await verification.linkSource(o.handle, o.userId, second.id, {
      opening_id: own,
      expected_opening_id: null,
      reason: 'Same',
    });
    expect((await day(25))['needs.link_is_yours']).toBe(1);
  });
  it('is not joined by a page that an earlier reader kept today', async () => {
    await run();
    const { rows } = await env.owner.query<{ topic: string }>(
      `update verification_checks set body = jsonb_set(body, '{rule}', to_jsonb(replace(body->>'rule', '/6', '/5'))) where user_id = $1 and body->>'rule' like '%/6' returning topic`,
      [o.userId],
    );
    expect(rows.map((x) => x.topic).sort()).toEqual(['board', 'burden', 'conduct', 'identity']);
    expect((await decision())!.standing).toBe('recheck');
    const again = await verification.verify(o.handle, o.userId, (await all())[0]!.id, deps);
    expect(again.standing).toBe('review');
    // Later that day the pages are read again, and not taken from what the earlier reader kept.
    await env.owner.query(
      `update lead_attempts set request_key = replace(request_key, 'page7.', 'page5.') where user_id = $1`,
      [o.userId],
    );
    now = new Date('2026-12-21T16:30:00Z');
    const { said, asked } = await run();
    expect(said).toEqual({ verified: 1 });
    expect(asked).toHaveLength(5);
  });
  it('is joined by nothing that looser rules recorded', async () => {
    await run();
    await env.owner.query(
      `update verification_checks set body = jsonb_set(body, '{rule}', '"board-link/1"') where user_id = $1 and topic = 'board'`,
      [o.userId],
    );
    expect((await decision())!.standing).toBe('recheck');
    const again = await verification.verify(o.handle, o.userId, (await all())[0]!.id, deps);
    expect(again.standing).toBe('review');
  });
  it('is not replaced: a link taken back stays taken back', async () => {
    await run();
    const lead = await leads.getLead(o.handle, o.userId, (await all())[0]!.id, deps);
    const listing = lead.sources.find((s) => s.purpose === 'listing')!;
    await verification.linkSource(o.handle, o.userId, listing.id, {
      opening_id: null,
      expected_opening_id: (await decision())!.result.opening_id!,
      reason: 'Not this one',
    });
    now = new Date('2026-12-22T14:30:00Z');
    expect((await run()).said).toEqual({ eligible: 1, 'needs.link_is_yours': 1 });
  });
  it('is not lifted: a reason the owner checked outlives a later text that only rules read', async () => {
    const line = 'You will carry the pager.';
    await run({ [BOARD]: [post(1, 'Tools Engineer', [...GOOD, line])] });
    const lead = await leads.getLead(o.handle, o.userId, (await all())[0]!.id, deps);
    const look = lead.sources[0]!.observations[0]!;
    const x = look.extraction!;
    const start = look.text!.indexOf(line);
    await leads.saveExtraction(o.handle, o.userId, look.id, {
      expected_revision: x.revision,
      extraction: {
        ...x.body,
        reviewed: true,
        completeness: 'complete',
        annotations: [
          ...x.body.annotations,
          {
            id: 'pager',
            kind: 'workload',
            what: 'on_call',
            value: null,
            obligation: 'required',
            evidence: [{ start, end: start + line.length }],
          },
        ],
      },
    });
    now = new Date('2026-12-22T14:30:00Z');
    expect((await run()).said).toEqual({ rejected: 1 });
  });
  it('is not faked: a check through the owner’s door names no rule', async () => {
    await expect(
      verification.recordCheck(o.handle, o.userId, {
        rule: 'board-link/6',
        evidence: [{ observation_id: '00000000-0000-4000-8000-000000000001', quote: 'x' }],
        confidence: 'high',
        effective_from: null,
        effective_until: null,
        expires_on: '2027-01-01',
        note: null,
        topic: 'vacancy',
        opening_id: '00000000-0000-4000-8000-000000000001',
        says: 'open',
      }),
    ).rejects.toThrow();
  });
  it('names each judged lead in the run it was judged in', async () => {
    await run();
    const [last] = await discovery.latestRuns(o.handle, o.userId);
    expect(last!.sources.find((s) => s.source === 'judged')!.items).toMatchObject([
      { what: 'verified', label: 'Tools Engineer (hazel)' },
    ]);
  });
});
