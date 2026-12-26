import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { discovery, leads, ownerProfile, verification } from '@wma/db';
import { publicHttp, runDiscovery } from '../../src/personal/discover';
import { Settings } from '../../src/personal/settings';
import {
  BOARD,
  CONDUCT,
  FORM,
  form,
  GOOD,
  html,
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

async function run(over: Record<string, unknown> = {}, settings: object = SETTINGS) {
  const all = { ...WORLD, ...over };
  const asked: { url: string; init?: RequestInit }[] = [];
  const get = (async (input: unknown, init?: RequestInit) => {
    const u = new URL(String(input));
    asked.push({ url: u.href, init });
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
      ['posting-forms/1', false],
    ]);
    const known = await verification.checksByRule(
      o.handle,
      o.userId,
      (await decision())!.result.organization_id!,
    );
    expect(known.map((c) => [c.topic, c.rule]).sort()).toEqual([
      ['board', 'board-link/1'],
      ['conduct', 'reference-page/1'],
      ['identity', 'reference-page/1'],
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

describe('what stays open', () => {
  const only = async (lines: string[], terms?: string[]) =>
    (await run({ [BOARD]: [post(1, 'Tools Engineer', lines, terms)] })).said;
  it('rejects on-call that is only in a list', async () => {
    expect(await only(GOOD, ['Required on-call'])).toEqual({ rejected: 1 });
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

describe('the owner’s word', () => {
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
        rule: 'board-link/1',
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
