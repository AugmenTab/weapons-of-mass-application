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

describe('what was read only in part', () => {
  const lead = async () => {
    const o = await env.makeTenant();
    await approveAll(o, T0.now);
    const l = await addLead(o, T0);
    await once(o, { sightings: [seen()], listed: all });
    await verifyAll(o, T0, l);
    await verification.verify(o.handle, o.userId, l.id, T0);
    const now = async () => ({
      standing: (await verification.currentDecision(o.handle, o.userId, l.id, T1))!.standing,
      texts: (await leads.getLead(o.handle, o.userId, l.id, T1)).sources[0]!.observations.length,
    });
    expect(await now()).toEqual({ standing: 'verified', texts: 1 });
    return { o, now };
  };
  it.each<[string, Partial<discovery.SourceReport>]>([
    ['another text from a partial board', { sightings: [seen({ text: 'Engineer' })] }],
    ['a title alone', { sightings: [seen({ text: null, gap: 'error', incomplete: true })] }],
  ])('%s replaces nothing, until the board is read in full', async (_n, over) => {
    const { o, now } = await lead();
    expect(await once(o, { status: 'partial', ...over }, T1)).toMatchObject({
      held: 1,
      changed: 0,
      unchanged: 0,
    });
    expect(await now()).toEqual({ standing: 'verified', texts: 1 });
    expect(await once(o, { sightings: [seen()], listed: all }, T1)).toMatchObject({ unchanged: 1 });
    expect(await once(o, { sightings: [seen({ text: 'New.' })] }, T1)).toMatchObject({
      changed: 1,
    });
    expect(await now()).toEqual({ standing: 'recheck', texts: 2 });
  });
  it.each<[string, Partial<discovery.SourceReport>, string]>([
    [
      'listed with its text on a partial board',
      { status: 'partial', sightings: [seen()] },
      'unchanged',
    ],
    [
      'listed without its text',
      { status: 'partial', sightings: [seen({ text: null, gap: 'error', incomplete: true })] },
      'unchanged',
    ],
    [
      'named while its board could not be read',
      { source: 'alerts', sightings: [seen({ text: null, gap: 'error' })] },
      'unchanged',
    ],
    [
      'named, and not on its board',
      { source: 'alerts', sightings: [seen({ text: null, gap: 'not_found' })] },
      'missing',
    ],
  ])(
    'a lead added by hand and first %s is missed once when it is gone',
    async (_n, first, what) => {
      const o = await env.makeTenant();
      await approveAll(o, T0.now);
      const l = await addLead(o, T0);
      await verifyAll(o, T0, l);
      await verification.verify(o.handle, o.userId, l.id, T0);
      const read = async () => {
        const looks = (await leads.getLead(o.handle, o.userId, l.id, T1)).sources[0]!.observations;
        const d = await verification.currentDecision(o.handle, o.userId, l.id, T1);
        return [d!.standing, looks.filter((x) => x.outcome === 'not_found').length, looks.length];
      };
      expect(await once(o, first)).toMatchObject({ [what]: 1 });
      const gone = what === 'missing';
      expect(await read()).toEqual(gone ? ['recheck', 1, 2] : ['verified', 0, 1]);
      // The whole board is read, and it is not there. Then the same again.
      for (const missing of [gone ? 0 : 1, 0]) {
        expect(await once(o, { listed: nothing }, T1)).toMatchObject({ missing });
        expect(await read()).toEqual(['recheck', 1, 2]);
      }
      // Back again, it is a new look, and the owner's text is still on record.
      expect(await once(o, { sightings: [seen()], listed: all }, T1)).toMatchObject({ changed: 1 });
      const texts = (await leads.getLead(o.handle, o.userId, l.id, T1)).sources[0]!.observations;
      expect(texts.filter((x) => x.text !== null)).toHaveLength(2);
    },
  );
  it('says of each posting whether its board had it, not only whether its text is known', async () => {
    const o = await env.makeTenant();
    await addLead(o, T0);
    const state = async () =>
      (
        await env.owner.query<{ state: string; content_sha256: string | null }>(
          'select state, content_sha256 from discovery_aliases where user_id = $1',
          [o.userId],
        )
      ).rows.map((r) => [r.state, r.content_sha256 !== null]);
    const nameOnly = seen({ text: null, gap: 'error' });
    await once(o, { source: 'alerts', sightings: [nameOnly] });
    expect(await state()).toEqual([['unresolved', false]]);
    await once(o, { status: 'partial', sightings: [seen({ ...nameOnly, incomplete: true })] });
    expect(await state()).toEqual([['listed', false]]);
    await once(o, { sightings: [seen()], listed: all });
    expect(await state()).toEqual([['listed', true]]);
    await once(o, { listed: nothing }, T1);
    expect(await state()).toEqual([['missing', true]]);
    const p = await env.makeTenant();
    await addLead(p, T0);
    await once(p, { status: 'partial', sightings: [seen()] });
    const { rows } = await env.owner.query<{ state: string }>(
      'select state from discovery_aliases where user_id = $1 and content_sha256 is null',
      [p.userId],
    );
    expect(rows).toEqual([{ state: 'listed' }]);
  });
  it('is not what the owner’s text is compared with later', async () => {
    const o = await env.makeTenant();
    await addLead(o, T0);
    expect(await once(o, { status: 'partial', sightings: [seen({ text: 'Half' })] })).toMatchObject(
      {
        unchanged: 1,
      },
    );
    expect(await once(o, { sightings: [seen()], listed: all }, T1)).toMatchObject({ unchanged: 1 });
  });
});

describe('a posting the owner and a source both have', () => {
  const HEX = 'a204bb4aacc24d63';
  const cases = [
    ['linkedin:1234', 'https://www.linkedin.com/comm/jobs/view/1234/?trackingId=x'],
    [`indeed:${HEX}`, `https://www.indeed.com/viewjob?jk=${HEX}&tk=x`],
    ['hn:20', 'https://news.ycombinator.com/item?id=20'],
    [KEY, 'https://job-boards.greenhouse.io/juniper/jobs/42?gh_src=x'],
  ] as const;
  const named = (key: string, url: string) =>
    seen({ key, url, board: null, text: null, method: 'email' });
  const all = (o: Owner) => leads.listLeads(o.handle, o.userId, T1);
  it.each(cases)('%s, added by hand first', async (key, url) => {
    const o = await env.makeTenant();
    const { id } = await addLead(o, T0, url);
    for (const at of [T0, T1]) {
      const counts = await once(o, { sightings: [named(key, url)] }, at);
      expect(counts).toMatchObject({ new: 0, unresolved: 0, unchanged: 1 });
    }
    expect((await all(o)).map((l) => l.id)).toEqual([id]);
    // Without a text it is still one without a text, whoever added it.
    const p = await env.makeTenant();
    const bare = { type: 'employment', variant: 'primary', engagement: 'employee' } as const;
    await leads.createLead(
      p.handle,
      p.userId,
      {
        request_key: 'k1-manual',
        label: 'x',
        context: { ...bare, channel: 'board' },
        source: { role: 'unknown', url },
      },
      T0,
    );
    for (const at of [T0, T1])
      expect(await once(p, { sightings: [named(key, url)] }, at)).toMatchObject({ unresolved: 1 });
    expect(await all(p)).toHaveLength(1);
  });
  it.each(cases)('%s, named first and filled in by hand', async (key, url) => {
    const o = await env.makeTenant();
    expect(await once(o, { sightings: [named(key, url)] })).toMatchObject({ unresolved: 1 });
    expect(await once(o, { sightings: [named(key, url)] })).toMatchObject({ unresolved: 1 });
    const [l] = await all(o);
    const read = async () => (await leads.getLead(o.handle, o.userId, l!.id, T1)).sources[0]!;
    await leads.observe(
      o.handle,
      o.userId,
      (await read()).id,
      { request_key: 'k1-pasted', method: 'manual', text: 'What I pasted.' },
      T0,
    );
    expect(await once(o, { sightings: [named(key, url)] }, T1)).toMatchObject({
      unresolved: 0,
      unchanged: 1,
    });
    // The first text from the source does not push the owner's away. A later change does.
    const text = (t: string) => seen({ key, url, text: t });
    expect(await once(o, { sightings: [text('A')] }, T1)).toMatchObject({ unchanged: 1 });
    expect((await read()).observations.map((x) => x.text)).toEqual(['What I pasted.']);
    expect(await once(o, { sightings: [text('B')] }, T1)).toMatchObject({ changed: 1 });
    expect(await all(o)).toHaveLength(1);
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
