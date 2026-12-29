import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { inference, schema, verification } from '@wma/db';
import type { AccessSnapshot, CodexPort } from '@wma/llm';
import { readEmployers } from '../../src/personal/research/commands';
import { dueEmployers, gatherEmployer } from '../../src/personal/research/gather';
import { liveClient } from '../../src/personal/semantic';
import { Employer } from '../../src/personal/settings';
import { setupEnv, type TestEnv, type TestTenant } from '../helpers';

/** Everything here is made up: no address is asked, and every reply is written in this file. */
let env: TestEnv;
let o: TestTenant;
const START = new Date('2026-12-21T14:30:00Z');
let clock = START;
const now = () => clock;
beforeAll(async () => (env = await setupEnv()));
afterAll(() => env.cleanup());
beforeEach(async () => {
  clock = START;
  vi.stubEnv('WMA_HOME', '/nowhere');
  vi.stubEnv('WMA_MODE', 'discover');
  o = await env.makeTenant();
});
afterEach(() => vi.unstubAllEnvs());

const TOOLS = 'Hazel Example makes tools for people who mend things.';
const MORE = 'They are sold in shops and by mail to anybody who wants one of them. '.repeat(6);
const PAGES: Record<string, string> = {
  'https://hazel.example/about': `<main><p>${TOOLS}</p><p>${MORE}</p></main>`,
  'https://news.example.org/hazel': `<p>Hazel Example is a maker of tools.</p><p>${MORE} Since 1990.</p><a href="https://hazel.example/">Site</a>`,
};
const MOVED: Record<string, string> = {
  'https://hazel.example/brand': 'https://news.example.org/hazel',
  'https://news.example.org/brand': 'https://hazel.example/about',
};
const HAZEL = Employer.parse({
  name: 'Hazel Example',
  domain: 'hazel.example',
  boards: ['https://jobs.lever.co/hazel'],
  research: [
    { url: 'https://hazel.example/about', publisher: 'employer', kind: 'about' },
    { url: 'https://hazel.example/privacy', publisher: 'employer', kind: 'privacy' },
    { url: 'https://news.example.org/hazel', publisher: 'press', kind: 'article' },
  ],
});
const gather = (stopped = () => false, employer = HAZEL) =>
  gatherEmployer(o.handle, o.userId, employer, {
    fetch: (async (url: string) =>
      MOVED[url]
        ? new Response(null, { status: 302, headers: { location: MOVED[url] } })
        : PAGES[url]
          ? new Response(`<html><body>${PAGES[url]}</body></html>`, {
              headers: { 'content-type': 'text/html' },
            })
          : new Response('', { status: 404 })) as unknown as typeof fetch,
    now,
    sleep: async () => undefined,
    lookup: async () => ['93.184.216.34'],
    stopped,
  });
const statement = {
  page: 's1',
  quote: TOOLS,
  subject: 'business',
  field: 'manufacturing',
  connection: 'own_activity',
  entity: 'employer',
  division: null,
  says: 'does',
  standing: 'described',
  period: 'current',
  weight: 'central',
  summary: 'Makes tools',
};
const READING = {
  identity: [{ page: 's3', quote: 'Hazel Example is a maker of tools.' }],
  parent: null,
  statements: [statement],
  looks: [{ subject: 'business', result: 'described', note: '' }],
};
const credits = { hasCredits: false, unlimited: false, balance: '0' };
function codex(answer?: object) {
  const sent: string[] = [];
  const port: CodexPort = {
    account: async () =>
      ({
        account: { account: { type: 'chatgpt', planType: 'plus' }, requiresOpenaiAuth: true },
        limits: { rateLimits: { credits }, rateLimitsByLimitId: null },
        taken_at: now(),
        cli: 'cli-1',
      }) as AccessSnapshot & { cli: string },
    run: async ({ stdin }) => {
      sent.push(stdin);
      if (answer) return answer as never;
      const mine = stdin.slice(stdin.lastIndexOf('\n---\n') + 5).trim();
      const reply = mine.startsWith('The organization:')
        ? READING
        : { answers: mine.split('\n').map((_, i) => ({ n: i + 1, holds: 'yes' })) };
      return { ok: true, reply, usage: null };
    },
  };
  return { port, sent };
}
const go = (c: ReturnType<typeof codex>, over = {}) => {
  vi.stubEnv('WMA_MODE', 'read');
  return readEmployers(
    o.handle,
    o.userId,
    (id) => liveClient(o.handle, o.userId, c.port, 'm-1', { dossier_id: id }, now, 'build-1'),
    {
      most: 9,
      until: new Date(START.getTime() + 60_000),
      now,
      stopped: () => false,
      signal: new AbortController().signal,
      ...over,
    },
  );
};
const allow = async () => {
  await inference.confirmAccount(o.handle, o.userId, now());
  await inference.givePermission(
    o.handle,
    o.userId,
    { model: 'm-1', max_calls: 9, max_per_day: 9, days: 3 },
    now(),
  );
};
const unread = async () => (await verification.unreadDossiers(o.handle, o.userId)).length;
const status = () => verification.researchStatus(o.handle, o.userId);

describe('researching an employer', () => {
  it('collects the named pages, has them read once, and decides nothing', async () => {
    expect(await gather()).toEqual({
      read: 2,
      failed: { not_found: 1 },
      saved: true,
      stopped: false,
    });
    expect(await unread()).toBe(1);
    await allow();
    const c = codex();
    expect(await go(c)).toEqual({ read: 1, outcomes: { read: 1 }, issues: [], ended: null });
    expect(c.sent).toHaveLength(2);
    expect(await unread()).toBe(0);
    expect(await status()).toMatchObject({
      employers: [{ domain: 'hazel.example', reader: 'employer-read/1', statements: 1 }],
      standard: null,
    });
    const calls = await o.handle.run((tx) => tx.select().from(schema.inferenceCalls));
    expect(calls.map((x) => [x.observationId, x.dossierId !== null, x.outcome])).toEqual([
      [null, true, 'done'],
      [null, true, 'done'],
    ]);
    // Reading an employer shows nothing about reading postings.
    const proof = { build: 'build-1', cli: 'cli-1', model: 'm-1' };
    expect(await inference.liveProof(o.handle, o.userId, proof)).toBeNull();
    expect(await go(c)).toEqual({ read: 0, outcomes: {}, issues: [], ended: null });
    expect(c.sent).toHaveLength(2);
  });
  it('sends nothing without a permission, when stopped, or out of time', async () => {
    await gather();
    const c = codex();
    expect((await go(c)).ended).toBe('billing_unverified');
    await allow();
    expect((await go(c, { stopped: () => true })).ended).toBe('stopped');
    expect((await go(c, { until: START })).ended).toBe('out_of_time');
    expect((await go(c, { most: 0 })).ended).toBe('enough_for_now');
    expect(c.sent).toEqual([]);
    expect(await unread()).toBe(1);
  });
  it('keeps the pages waiting when the plan has no usage left', async () => {
    await gather();
    await allow();
    const spent = codex({ ok: false, reason: 'quota_exhausted' });
    expect((await go(spent)).ended).toBe('quota_exhausted');
    expect(await unread()).toBe(1);
    expect((await status()).employers).toMatchObject([{ reader: 'collected/1' }]);
  });
  it('counts no page for somebody whose site it does not end on, and keeps the rest', async () => {
    const research = [
      { url: 'https://hazel.example/brand', publisher: 'employer', kind: 'about' },
      { url: 'https://news.example.org/brand', publisher: 'press', kind: 'article' },
      { url: 'https://hazel.example/about', publisher: 'employer', kind: 'about' },
    ];
    expect(await gather(undefined, { ...HAZEL, research } as Employer)).toMatchObject({
      read: 1,
      failed: { moved_elsewhere: 2 },
      saved: true,
    });
  });
  it('asks about no more employers than it was told to, also when a reply is no use', async () => {
    await gather();
    await gather(undefined, {
      ...HAZEL,
      name: 'Birch Example',
      domain: 'birch.example',
      research: [HAZEL.research[2]!],
    });
    expect(await unread()).toBe(2);
    await allow();
    const c = codex({ ok: true, reply: { nothing: true }, usage: null });
    expect(await go(c, { most: 1 })).toMatchObject({ read: 0, ended: 'enough_for_now' });
    const before = c.sent.length;
    // The one that failed waits for the owner, and does not hold up the next.
    expect((await go(codex(), { most: 1 })).outcomes).toMatchObject({ waiting: 1, read: 1 });
    expect(before).toBeGreaterThan(0);
    expect(await unread()).toBe(1);
  });
  it('keeps nothing of a run that was stopped, and asks again only after a month', async () => {
    expect(await gather(() => true)).toMatchObject({ saved: false, stopped: true });
    const due = () => dueEmployers(o.handle, o.userId, [HAZEL, { ...HAZEL, research: [] }], clock);
    expect(await due()).toEqual([HAZEL]);
    await gather();
    expect(await due()).toEqual([]);
    clock = new Date(Date.now() + 31 * 86_400_000);
    expect(await due()).toEqual([HAZEL]);
  });
});
