import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { insertApplication, ledger, upsertJob } from '@wma/db';
import { dropAlreadyApplied } from '../../src/discovery/applied';
import { discover } from '../../src/discovery/discover';
import type { RemovedCompany, SourceAdapter } from '../../src/discovery/types';
import { setupEnv, type TestEnv } from '../helpers';
import {
  boardRefs,
  candidate,
  createWorld,
  fastHttp,
  NOW,
  profile,
  staticAdapter,
} from './support';

const w = createWorld();
let env: TestEnv;
beforeAll(async () => {
  w.server.listen({ onUnhandledRequest: 'error' });
  env = await setupEnv();
});
afterEach(() => w.reset());
afterAll(async () => {
  w.server.close();
  await env.cleanup();
});

const run = (over: { adapters?: SourceAdapter[]; removed?: RemovedCompany[] } = {}) =>
  discover({ boards: boardRefs, profile, http: fastHttp(), now: NOW, ...over });

describe('discover', () => {
  it('runs every source with per-source status and dedupes across them', async () => {
    const r = await run();
    expect(Object.keys(r.sourceStatus).sort()).toEqual([
      'ashby',
      'greenhouse',
      'hn-who-is-hiring',
      'lever',
      'linkedin-public',
    ]);
    expect(r.sourceStatus.greenhouse).toMatchObject({ status: 'ok', candidates: 2 });
    expect(r.sourceStatus['hn-who-is-hiring']).toMatchObject({ status: 'ok', candidates: 1 });
    // LinkedIn's Brightforge posting is the same job as the Ashby board posting.
    expect(r.sourceStatus['linkedin-public']).toMatchObject({ status: 'ok', candidates: 1 });
    expect(r.fetched).toBe(2 + 2 + 1 + 1 + 1);
    expect(r.candidates).toHaveLength(6);
    expect(r.inRunDuplicates).toBe(1);
    expect(r.fetched).toBe(r.candidates.length + r.inRunDuplicates);
  });

  it('keeps the board candidate when HN links to the same posting', async () => {
    const board = candidate({
      source: 'ashby',
      title: 'Senior Backend Engineer',
      companyName: 'Brightforge',
      companyId: 'c-ab',
      url: 'https://jobs.ashbyhq.com/brightforge/8f2b6c1e-0d44-4f37-9a55-2e3c8b7d1a60',
      ats: 'ashby',
      atsJobId: '8f2b6c1e-0d44-4f37-9a55-2e3c8b7d1a60',
      description: 'board description',
    });
    const hn = candidate({
      source: 'hn',
      title: 'Backend',
      companyName: 'Brightforge Inc',
      url: 'https://jobs.ashbyhq.com/brightforge/8f2b6c1e-0d44-4f37-9a55-2e3c8b7d1a60?utm_source=hn',
      ats: 'ashby',
      atsJobId: '8f2b6c1e-0d44-4f37-9a55-2e3c8b7d1a60',
      description: 'hn text',
    });
    // HN first in the adapter list: the board version must still win.
    for (const order of [
      [staticAdapter('hn-who-is-hiring', [hn]), staticAdapter('ashby', [board])],
      [staticAdapter('ashby', [board]), staticAdapter('hn-who-is-hiring', [hn])],
    ]) {
      const r = await run({ adapters: order });
      expect(r.candidates).toHaveLength(1);
      expect(r.candidates[0]).toMatchObject({
        source: 'ashby',
        description: 'board description',
        companyId: 'c-ab',
      });
      expect(r.inRunDuplicates).toBe(1);
    }
  });

  it('collapses one posting under two URLs (tracking parameters) into one candidate', async () => {
    const a = candidate({ title: 'X', url: 'https://example.com/jobs/1?utm_source=a&gh_jid=77' });
    const b = candidate({
      title: 'X',
      url: 'https://example.com/jobs/1/?gh_jid=77&utm_medium=b#top',
    });
    const r = await run({ adapters: [staticAdapter('hn-who-is-hiring', [a, b])] });
    expect(r.candidates).toHaveLength(1);
  });

  it('an adapter that throws becomes unavailable; the others still run', async () => {
    const boom: SourceAdapter = {
      id: 'lever',
      fetch: async () => {
        throw new Error('kaput');
      },
    };
    const r = await run({ adapters: [boom, staticAdapter('ashby', [candidate({ title: 'Y' })])] });
    expect(r.sourceStatus.lever).toMatchObject({ status: 'unavailable', candidates: 0 });
    expect(r.candidates).toHaveLength(1);
  });

  it('every source unavailable gives zero candidates, not an error', async () => {
    w.world.hn = false;
    w.world.linkedin = 'blocked';
    w.world.failing.add('greenhouse:northwind-labs');
    w.world.failing.add('lever:quillbase');
    w.world.failing.add('ashby:brightforge');
    const r = await run();
    expect(r.candidates).toEqual([]);
    expect(Object.values(r.sourceStatus).every((s) => s.status === 'unavailable')).toBe(true);
  });
});

describe('removed companies', () => {
  const hn = candidate({
    source: 'hn',
    title: 'Backend Engineer',
    companyName: 'Zenith Robotics',
    url: 'https://jobs.lever.co/zenith/0c7c1a52-3f0e-4c63-8b8e-5a1f6d2b9e11',
    ats: 'lever',
    atsJobId: '0c7c1a52-3f0e-4c63-8b8e-5a1f6d2b9e11',
  });
  const other = candidate({
    source: 'linkedin',
    title: 'Data Engineer',
    companyName: 'Fine Co',
    url: 'https://jobs.lever.co/fineco/1c7c1a52-3f0e-4c63-8b8e-5a1f6d2b9e11',
    ats: 'lever',
    atsJobId: '1c7c1a52-3f0e-4c63-8b8e-5a1f6d2b9e11',
  });
  const adapters = [
    staticAdapter('hn-who-is-hiring', [hn]),
    staticAdapter('linkedin-public', [other]),
  ];

  it('drops HN and LinkedIn postings that point at a removed company board', async () => {
    const r = await run({
      adapters,
      removed: [{ name: 'Something Else', ats: 'lever', boardSlug: 'zenith', region: '' }],
    });
    expect(r.candidates.map((c) => c.title)).toEqual(['Data Engineer']);
    expect(r.removedCompany).toBe(1);
    // fetched counts only what survived, so fetched = deduped + in-run duplicates still holds
    expect(r.fetched).toBe(r.candidates.length + r.inRunDuplicates);
  });

  it('drops them by normalized company name when the link names no board on the list', async () => {
    const r = await run({
      adapters,
      removed: [{ name: 'ZENITH Robotics, Inc.', ats: null, boardSlug: null, region: '' }],
    });
    expect(r.candidates.map((c) => c.title)).toEqual(['Data Engineer']);
    expect(r.removedCompany).toBe(1);
  });

  it('a removed Lever EU board does not remove the US board of the same slug', async () => {
    const r = await run({
      adapters,
      removed: [{ name: 'Nope', ats: 'lever', boardSlug: 'zenith', region: 'eu' }],
    });
    expect(r.candidates).toHaveLength(2);
    expect(r.removedCompany).toBe(0);
  });

  it('nothing is dropped when nothing was removed', async () => {
    const r = await run({ adapters, removed: [] });
    expect(r.candidates).toHaveLength(2);
  });
});

describe('dropAlreadyApplied', () => {
  it('drops a candidate matching an existing application by URL only', async () => {
    const t = await env.makeTenant();
    const { job } = await upsertJob(t.handle, {
      title: 'Platform Engineer',
      url: 'https://careers.example.org/jobs/platform-engineer?gh_jid=555',
    });
    await insertApplication(t.handle, { userId: t.userId, jobId: job.id, status: 'closed' });
    const tracked = candidate({
      title: 'Platform Engineer',
      url: 'https://CAREERS.example.org/jobs/platform-engineer/?utm_source=x&gh_jid=555#apply',
    });
    const other = candidate({
      title: 'Other',
      url: 'https://careers.example.org/jobs/other?gh_jid=556',
    });
    const r = await dropAlreadyApplied(t.handle, t.userId, [tracked, other]);
    expect(r.dropped).toEqual([tracked]);
    expect(r.kept).toEqual([other]);
  });

  it('matches by ATS job id regardless of url shape, and only for this user', async () => {
    const a = await env.makeTenant();
    const b = await env.makeTenant();
    const { job } = await upsertJob(a.handle, {
      ats: 'lever',
      atsJobId: '3b9c7e10-2d5a-4f61-8e47-9c0a1b2d3e4f',
      title: 'Senior Backend Engineer',
      url: 'https://jobs.lever.co/lanternworks/3b9c7e10-2d5a-4f61-8e47-9c0a1b2d3e4f',
    });
    await insertApplication(a.handle, { userId: a.userId, jobId: job.id });
    const c = candidate({
      title: 'Senior Backend Engineer',
      url: 'https://jobs.lever.co/lanternworks/3b9c7e10-2d5a-4f61-8e47-9c0a1b2d3e4f/apply?lever-source=hn',
    });
    expect((await dropAlreadyApplied(a.handle, a.userId, [c])).dropped).toHaveLength(1);
    expect((await dropAlreadyApplied(b.handle, b.userId, [c])).dropped).toHaveLength(0);
  });

  it('suppresses an undated Greenhouse role recorded by hand in the ledger (manual check, isolated)', async () => {
    const t = await env.makeTenant();
    const other = await env.makeTenant();
    const record = (
      status: 'draft' | 'recorded',
      url: string,
      kind: 'application' | 'attempt' = 'application',
    ) =>
      ledger.recordActivity(t.handle, t.userId, {
        idempotency_key: `test-${Math.random().toString(36).slice(2)}`,
        status,
        classification: { type: 'employment', variant: 'primary' },
        kind,
        new_organization: { display_name: 'Acorn Example' },
        new_opportunity: { role_title: 'Backend Engineer', url },
        duplicate_decision: { confirm_new: true },
        facts: {
          occurred: { precision: 'unknown' },
          result: status === 'draft' ? null : kind === 'attempt' ? 'failed' : 'submitted',
        },
      });
    await record('recorded', 'https://boards.greenhouse.io/acorn/jobs/4012345?gh_src=feed');
    await record('draft', 'https://boards.greenhouse.io/acorn/jobs/4012346');
    await record('recorded', 'https://boards.greenhouse.io/acorn/jobs/4012347', 'attempt');
    const posted = (id: string, suffix = '') =>
      candidate({
        title: 'Backend Engineer',
        url: `https://job-boards.greenhouse.io/acorn/jobs/${id}${suffix}`,
      });
    const tracked = posted('4012345', '?utm_source=linkedin&gh_src=x#app');
    const draftOnly = posted('4012346');
    const failedOnly = posted('4012347');
    const r = await dropAlreadyApplied(t.handle, t.userId, [tracked, draftOnly, failedOnly]);
    expect(r.dropped).toEqual([tracked]);
    expect(r.kept).toEqual([draftOnly, failedOnly]);
    // Another tenant's suppression is unchanged.
    expect((await dropAlreadyApplied(other.handle, other.userId, [tracked])).dropped).toEqual([]);
  });

  it('follows the effective posting address through correction, void and restore', async () => {
    const t = await env.makeTenant();
    const k = () => `test-${Math.random().toString(36).slice(2)}`;
    const record = (url: string | null) =>
      ledger.recordActivity(t.handle, t.userId, {
        idempotency_key: k(),
        classification: { type: 'employment', variant: 'primary' },
        kind: 'application',
        new_organization: { display_name: 'Birch Example' },
        new_opportunity: { role_title: 'Data Engineer' },
        duplicate_decision: { confirm_new: true },
        facts: {
          occurred: { precision: 'date', date: '2026-12-14' },
          result: 'submitted',
          ...(url ? { posting_url: url } : {}),
        },
      });
    const revise = (
      id: string,
      revision: number,
      op: 'correct' | 'void' | 'restore',
      url?: string,
    ) =>
      op === 'correct'
        ? ledger.correctActivity(t.handle, t.userId, id, {
            idempotency_key: k(),
            expected_revision: revision,
            reason: 'Fix the posting address',
            changes: { posting_url: url },
          })
        : (op === 'void' ? ledger.voidActivity : ledger.restoreActivity)(t.handle, t.userId, id, {
            idempotency_key: k(),
            expected_revision: revision,
            reason: op === 'void' ? 'Entered by mistake' : 'It was real',
          });
    const job = (n: number) =>
      candidate({
        title: 'Data Engineer',
        url: `https://boards.greenhouse.io/birch/jobs/${n}?gh_src=x`,
      });
    const dropped = async (...ns: number[]) =>
      (await dropAlreadyApplied(t.handle, t.userId, ns.map(job))).dropped.map((c) =>
        Number(/jobs\/(\d+)/.exec(c.url)![1]),
      );

    // Recorded for job A (8001), then corrected to job B (8002): only B is suppressed.
    const a = await record('https://boards.greenhouse.io/birch/jobs/8001');
    expect(await dropped(8001, 8002)).toEqual([8001]);
    await revise(a.activity_id, 1, 'correct', 'https://boards.greenhouse.io/birch/jobs/8002');
    expect(await dropped(8001, 8002)).toEqual([8002]);
    // Void releases B; restore brings it back.
    await revise(a.activity_id, 2, 'void');
    expect(await dropped(8001, 8002)).toEqual([]);
    await revise(a.activity_id, 3, 'restore');
    expect(await dropped(8001, 8002)).toEqual([8002]);

    // Recorded without an address, then the missing address added by correction.
    const c = await record(null);
    expect(await dropped(8003)).toEqual([]);
    await revise(c.activity_id, 1, 'correct', 'https://boards.greenhouse.io/birch/jobs/8003');
    expect(await dropped(8003)).toEqual([8003]);
  });

  it('an address cleared on purpose suppresses nothing; an inherited one and an ATS id still do', async () => {
    const t = await env.makeTenant();
    const k = () => `test-${Math.random().toString(36).slice(2)}`;
    const record = (
      opportunity: { url?: string; ats?: 'greenhouse'; ats_job_id?: string },
      postingUrl: string | null,
    ) =>
      ledger.recordActivity(t.handle, t.userId, {
        idempotency_key: k(),
        classification: { type: 'employment', variant: 'primary' },
        kind: 'application',
        new_organization: { display_name: 'Cypress Example' },
        new_opportunity: { role_title: 'Data Engineer', ...opportunity },
        duplicate_decision: { confirm_new: true },
        facts: {
          occurred: { precision: 'date', date: '2026-12-14' },
          result: 'submitted',
          ...(postingUrl ? { posting_url: postingUrl } : {}),
        },
      });
    const correct = (id: string, revision: number, url: string | null) =>
      ledger.correctActivity(t.handle, t.userId, id, {
        idempotency_key: k(),
        expected_revision: revision,
        reason: 'Fix the posting address',
        changes: { posting_url: url },
      });
    const job = (n: number) =>
      candidate({ title: 'Data Engineer', url: `https://boards.greenhouse.io/cypress/jobs/${n}` });
    const dropped = async (...ns: number[]) =>
      (await dropAlreadyApplied(t.handle, t.userId, ns.map(job))).dropped.map((c) =>
        Number(/jobs\/(\d+)/.exec(c.url)![1]),
      );

    // A mistaken address, cleared: the opening's original key no longer suppresses it.
    const cleared = await record({}, 'https://boards.greenhouse.io/cypress/jobs/8100');
    expect(await dropped(8100)).toEqual([8100]);
    await correct(cleared.activity_id, 1, null);
    expect(await dropped(8100)).toEqual([]);

    // Never named an address of its own: it inherits the opening's, and a correction that changes
    // something else keeps that.
    const inherited = await record({ url: 'https://boards.greenhouse.io/cypress/jobs/8101' }, null);
    expect(await dropped(8101)).toEqual([8101]);
    await ledger.correctActivity(t.handle, t.userId, inherited.activity_id, {
      idempotency_key: k(),
      expected_revision: 1,
      reason: 'Applied a day earlier',
      changes: { occurred: { precision: 'date', date: '2026-12-13' } },
    });
    expect(await dropped(8101)).toEqual([8101]);

    // An ATS job id outranks any address the application names, cleared or corrected.
    const ats = await record(
      {
        ats: 'greenhouse',
        ats_job_id: '8102',
        url: 'https://boards.greenhouse.io/cypress/jobs/8102',
      },
      'https://boards.greenhouse.io/cypress/jobs/8102',
    );
    await correct(ats.activity_id, 1, 'https://boards.greenhouse.io/cypress/jobs/8103');
    expect(await dropped(8102, 8103)).toEqual([8102]);
    await correct(ats.activity_id, 2, null);
    expect(await dropped(8102, 8103)).toEqual([8102]);
  });
});
