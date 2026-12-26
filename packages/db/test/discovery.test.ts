import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { discovery, leads, verification } from '../src';
import { setupEnv, type TestEnv } from './helpers';
import { approveAll } from './profile-fixture';
import { addLead, BOARD, verifyAll } from './verification-fixture';

let env: TestEnv;
beforeAll(async () => (env = await setupEnv()));
afterAll(() => env.cleanup());
const at = (iso: string) => ({ now: () => new Date(iso) });
const T0 = at('2026-12-21T18:00:00Z');
const T1 = at('2026-12-21T19:00:00Z');
type Owner = Awaited<ReturnType<TestEnv['makeTenant']>>;
const KEY = 'greenhouse:juniper/42';
const seen = (over: Partial<discovery.Sighting> = {}): discovery.Sighting => ({
  key: KEY,
  ledger_key: 'x',
  board: 'greenhouse:juniper',
  url: BOARD,
  label: 'Tools Engineer (juniper)',
  role: 'unknown',
  channel: 'direct',
  method: 'api',
  text: 'Tools Engineer\nWe make paper.',
  ...over,
});
const start = async (o: Owner, d = T0, slot: string | null = null) =>
  (await discovery.claimRun(o.handle, o.userId, slot, d)).run!;
const report = (over: Partial<discovery.SourceReport>): discovery.SourceReport => ({
  source: 'greenhouse:juniper',
  status: 'ok',
  detail: null,
  sightings: [],
  ...over,
});
/** One run with one source. */
async function once(o: Owner, over: Partial<discovery.SourceReport>, d = T0) {
  const run = await start(o, d);
  const r = await discovery.saveReport(o.handle, o.userId, run, report(over), d);
  await discovery.finishRun(o.handle, o.userId, run, 'finished', d);
  return r.counts;
}
const all = { board: 'greenhouse:juniper', keys: [KEY] };
const nothing = { board: 'greenhouse:juniper', keys: [] };

describe('a decision that rests on a posting', () => {
  const verified = async () => {
    const o = await env.makeTenant();
    await approveAll(o, T0.now);
    const lead = await addLead(o, T0);
    await verifyAll(o, T0, lead);
    expect((await verification.verify(o.handle, o.userId, lead.id, T0)).standing).toBe('verified');
    const standing = async () =>
      (await verification.currentDecision(o.handle, o.userId, lead.id, T1))!.standing;
    return { o, lead, standing };
  };
  it('joins a lead added by hand and keeps its text and its decision', async () => {
    const { o, standing } = await verified();
    expect(await once(o, { sightings: [seen()], listed: all })).toMatchObject({
      new: 0,
      unchanged: 1,
    });
    expect(await leads.listLeads(o.handle, o.userId, T1)).toHaveLength(1);
    expect(await standing()).toBe('verified');
  });
  it('outlives a failed or partial poll, and has to be made again when the posting is gone', async () => {
    const { o, standing } = await verified();
    await once(o, { sightings: [seen()], listed: all });
    await once(o, { status: 'failed' }, T1);
    await once(o, { status: 'partial', sightings: [] }, T1);
    expect(await standing()).toBe('verified');
    expect(await once(o, { listed: nothing }, T1)).toMatchObject({ missing: 1 });
    expect(await standing()).toBe('recheck');
    // Still gone is not news.
    expect(await once(o, { listed: nothing }, T1)).toMatchObject({ missing: 0 });
  });
  it('has to be made again when the text changes', async () => {
    const { o, lead, standing } = await verified();
    await once(o, { sightings: [seen()], listed: all });
    expect(
      await once(o, { sightings: [seen({ text: 'Now on call.' })], listed: all }, T1),
    ).toMatchObject({ changed: 1 });
    expect(await standing()).toBe('recheck');
    const l = await leads.getLead(o.handle, o.userId, lead.id, T1);
    expect(l.sources[0]!.observations).toHaveLength(2);
  });
});

describe('what is kept', () => {
  it('cuts secrets before it stores or compares', async () => {
    const o = await env.makeTenant();
    const text = (s: string) => `Tools Engineer\nPassword: ${s}`;
    await once(o, { sightings: [seen({ text: text('SENTINEL-A') })], listed: all });
    // Only the secret differs, so nothing visible did.
    expect(
      await once(o, { sightings: [seen({ text: text('SENTINEL-B') })], listed: all }, T1),
    ).toMatchObject({ unchanged: 1 });
    const [l] = await leads.listLeads(o.handle, o.userId, T1);
    expect(JSON.stringify(await leads.getLead(o.handle, o.userId, l!.id, T1))).not.toContain(
      'SENTINEL',
    );
  });
  it('never makes one job of two with the same title', async () => {
    const o = await env.makeTenant();
    const other = seen({ key: 'greenhouse:juniper/43', url: BOARD.replace('42', '43') });
    expect(await once(o, { sightings: [seen(), other, seen()] })).toMatchObject({ new: 2 });
  });
  it('is invisible to another tenant, and cannot be rewritten by the app', async () => {
    const [a, b] = [await env.makeTenant(), await env.makeTenant()];
    await once(a, { sightings: [seen()], receipts: ['d1'] });
    expect(await discovery.latestRuns(b.handle, b.userId)).toEqual([]);
    expect(await discovery.followed(b.handle, b.userId)).toEqual([]);
    expect((await discovery.readBefore(b.handle, b.userId, ['d1'])).size).toBe(0);
    expect((await discovery.readBefore(a.handle, a.userId, ['d1', 'd2'])).size).toBe(1);
    const { rows } = await env.owner.query<{ t: string; p: string }>(
      `select t, p from unnest(array['discovery_runs','discovery_outcomes','discovery_aliases','discovery_receipts']) t,
       unnest(array['UPDATE','DELETE','TRUNCATE']) p where has_table_privilege('wma_app', t, p)`,
    );
    expect(rows).toEqual([]);
  });
});

describe('claims', () => {
  it('lets one of many triggers run, and one run finish a slot', async () => {
    const o = await env.makeTenant();
    const claims = await Promise.all(
      Array.from({ length: 5 }, () => discovery.claimRun(o.handle, o.userId, 's1', T0)),
    );
    const won = claims.filter((c) => c.run);
    expect(won).toHaveLength(1);
    await discovery.finishRun(o.handle, o.userId, won[0]!.run!, 'partial', T0);
    expect(await discovery.claimRun(o.handle, o.userId, 's1', T1)).toEqual({
      run: null,
      because: 'done',
    });
    expect((await discovery.claimRun(o.handle, o.userId, 's2', T1)).run).not.toBeNull();
  });
  it('refuses the late answer of a run that was taken over', async () => {
    const o = await env.makeTenant();
    const lost = await start(o, T0, 's1');
    const next = await discovery.claimRun(o.handle, o.userId, 's1', T1);
    expect(next).toMatchObject({ recovered: true });
    const late = discovery.saveReport(
      o.handle,
      o.userId,
      lost,
      report({ sightings: [seen()] }),
      T1,
    );
    await expect(late).rejects.toBeInstanceOf(discovery.RunLostError);
    // Nor when its own clock still says it has time.
    await expect(
      discovery.saveReport(o.handle, o.userId, lost, report({ sightings: [seen()] }), T0),
    ).rejects.toBeInstanceOf(discovery.RunLostError);
    expect(await leads.listLeads(o.handle, o.userId, T1)).toEqual([]);
  });
  it('gives up on a slot that keeps failing, but not because it was stopped', async () => {
    const o = await env.makeTenant();
    const end = async (s: 'failed' | 'stopped') =>
      discovery.finishRun(o.handle, o.userId, await start(o, T0, 's1'), s, T0);
    for (let i = 0; i < 4; i++) await end('stopped');
    for (let i = 0; i < discovery.MAX_SLOT_TRIES; i++) await end('failed');
    expect(await discovery.claimRun(o.handle, o.userId, 's1', T0)).toEqual({
      run: null,
      because: 'given_up',
    });
  });
});
