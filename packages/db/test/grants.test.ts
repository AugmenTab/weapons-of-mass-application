import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FormField } from '@wma/shared/application';
import { applications as apps, discovery, verification, type TenantHandle } from '../src';
import { setupEnv, type TestEnv } from './helpers';
import { approveMore, fileResume, LEVER, nameFact, PDF, readyOwner } from './application-fixture';
import { addLead, base, verifyAll } from './verification-fixture';

/** The standing permission. Everything is made up, and nothing here sends. */
let env: TestEnv;
let root: string;
const at = (iso: string) => ({ now: () => new Date(iso) });
const T0 = at('2026-12-21T18:00:00Z');
beforeAll(async () => {
  env = await setupEnv();
  root = mkdtempSync(join(tmpdir(), 'woma-grant-'));
});
afterAll(async () => {
  await env.cleanup();
  rmSync(root, { recursive: true, force: true });
});
const field = (id: string, label: string, over: Partial<FormField> = {}): FormField => ({
  id,
  label,
  type: 'text',
  required: true,
  maxLength: null,
  ...over,
});
const FIELDS = [field('name', 'Full name'), field('resume', 'Resume/CV', { type: 'file' })];
const MOVE = field('move', 'Are you open to relocation?', {
  type: 'radio',
  options: ['Yes', 'No'],
});
const ALLOW = {
  employers: ['juniper.example'],
  items: [{ section: 'facts', id: 'my-name' }],
  per_day: 2,
  days: 7,
};

/** Gives it for what the owner would see at that moment. */
const give = async (h: TenantHandle, u: string, allow: object, d = T0) =>
  apps.grant(h, u, { version: (await apps.grantOptions(h, u, d)).version, ...allow }, d);

async function ready(allow: object | null = ALLOW, fields = FIELDS) {
  const o = await env.makeTenant();
  const { lead, world, resume, decision } = await readyOwner(o, root, T0, LEVER);
  const [h, u] = [o.handle, o.userId];
  const prepare = (id = lead.id, url = LEVER.url, f = fields, by = decision, d = T0) =>
    apps.prepare(
      h,
      u,
      {
        lead_id: id,
        decision_id: by,
        form: { url: `${url}/apply`, action: `${url}/apply`, fields: f, hidden: [], wire: [] },
        resume_evidence_id: resume,
      },
      d,
    );
  const packet = await prepare();
  if (allow) await give(h, u, allow);
  /** A pass of its own, made when it is first asked for. */
  let held: Promise<apps.PassHold> | null = null;
  const pass = () =>
    (held ??= (async () => {
      const { run } = await discovery.claimRun(h, u, 'ready', T0);
      await discovery.finishRun(h, u, run!, 'finished', T0);
      return (await apps.claimPass(h, u, T0))!;
    })());
  const ask = async (d = T0, id = packet.id) => apps.authorizeByGrant(h, u, id, await pass(), d);
  const reserve = async (d = T0, id = packet.id) =>
    apps.reserve(h, u, { authorization_id: (await ask(d, id)).id, per_day: 5 }, d);
  return { o, h, u, lead, world, resume, decision, packet, prepare, pass, ask, reserve };
}
type Ready = Awaited<ReturnType<typeof ready>>;
const OTHER = Buffer.from('%PDF-1.4\n% another\n%%EOF\n');
const reword = (r: Ready) =>
  approveMore(r.o, T0, 'commercial', [
    {
      id: 'c-new',
      kind: 'client_evidence',
      topic: 'other',
      wording: 'Made a paper tool.',
      fact_id: 'skill-1',
      client_approved: true,
    },
  ]);
const refused = (code: string, detail: string | null = null) =>
  expect.objectContaining({ code, detail });

it('is off until the owner gives it, and then covers one sending of one packet', async () => {
  const r = await ready(null);
  await expect(r.ask()).rejects.toEqual(refused('not_authorized'));
  expect(await apps.currentGrant(r.h, r.u, T0)).toBeNull();
  await give(r.h, r.u, ALLOW);
  const a = await r.reserve();
  await apps.begin(r.h, r.u, a.id, a.token, T0);
  expect((await apps.listAttempts(r.h, r.u))[0]).toMatchObject({
    grant_id: expect.any(String) as unknown,
    state: 'sending',
  });
  await expect(r.reserve()).rejects.toEqual(refused('already_tried'));
  // Verification itself never permits contact. Only this component does.
  const d = await verification.currentDecision(r.h, r.u, r.lead.id, T0);
  expect(d!.result.permission_to_contact).toBe(false);
});

it('is never taken for the word of the owner, nor shown as one', async () => {
  const r = await ready();
  const { id } = await r.ask();
  expect((await apps.listPackets(r.h, r.u, T0))[0]).toMatchObject({ authorization: null });
  const said = { sha256: r.packet.sha256, expires_at: '2026-12-22T18:00:00Z' };
  const own = await apps.authorize(r.h, r.u, r.packet.id, said, T0);
  expect(own.id).not.toBe(id);
  // The one ends with the permission, the other does not.
  await apps.revokeGrant(r.h, r.u, T0);
  const take = (authorization_id: string) =>
    apps.reserve(r.h, r.u, { authorization_id, per_day: 5 }, T0);
  await expect(take(id)).rejects.toEqual(refused('not_authorized'));
  await take(own.id);
  expect((await apps.listAttempts(r.h, r.u))[0]).toMatchObject({ grant_id: null });
});

it('does not cover a packet of an earlier version', async () => {
  const r = await ready();
  await env.owner.query(
    `update application_packets set body = jsonb_set(body, '{schema}', '"woma.packet/1"') where id = $1`,
    [r.packet.id],
  );
  await expect(r.ask()).rejects.toEqual(refused('packet_outdated'));
});

it('names only things that exist, and does not outlive its days', async () => {
  const r = await ready(null);
  await expect(
    give(r.h, r.u, { ...ALLOW, items: [{ section: 'answers', id: 'my-name' }] }),
  ).rejects.toMatchObject({
    code: 'unknown_item',
  });
  for (const bad of [{ days: 31 }, { per_day: 6 }, { employers: [] }, { items: [] }])
    await expect(give(r.h, r.u, { ...ALLOW, ...bad })).rejects.toThrow();
  await give(r.h, r.u, { ...ALLOW, days: 1 });
  await expect(r.ask(at('2026-12-22T18:00:00Z'))).rejects.toEqual(refused('not_authorized'));
});

describe('what it does not cover', () => {
  it.each<[string, object, FormField[], string]>([
    [
      'another employer',
      { ...ALLOW, employers: ['cedar.example'] },
      FIELDS,
      'employer_not_covered',
    ],
    ['an answer that was not ticked', ALLOW, [...FIELDS, MOVE], 'item_not_covered'],
  ])('%s', async (_n, allow, fields, why) => {
    const r = await ready(allow, fields);
    const asks = why === 'item_not_covered' ? ['Are you open to relocation?'] : [];
    await expect(r.ask()).rejects.toEqual(refused('outside_grant', why));
    await expect(r.ask()).rejects.toMatchObject({ asks });
  });
  it('a packet with an open point', async () => {
    const r = await ready(ALLOW, [...FIELDS, field('x', 'Shoe size')]);
    await expect(r.ask()).rejects.toEqual(refused('packet_blocked'));
  });
  it('another kind of form', async () => {
    const r = await ready();
    const g = await apps.currentGrant(r.h, r.u, T0);
    const { revisions, resume } = g!.body;
    const now = { domain: 'juniper.example', revisions, resume };
    const b = { ...r.packet.body, destination: 'https://boards.greenhouse.io/juniper/jobs/42' };
    expect(apps.misfit(g!.body, r.packet.body, now)).toBeNull();
    expect(apps.misfit(g!.body, b, now)).toBe('route_not_covered');
    expect(
      apps.misfit({ ...g!.body, rules: { ...g!.body.rules, packet: 'packet/0' as never } }, b, now),
    ).toBe('rules_changed');
  });
});

describe('two items with the same id in two sections', () => {
  const both = async (items: object[]) => {
    const r = await ready(null);
    // The profile keeps ids apart within a section only.
    const salary = 'What salary do you expect?';
    await approveMore(r.o, T0, 'answers', [
      { id: 'my-name', kind: 'answer', topic: 'other', question: salary, answer: '100000' },
    ]);
    const d = await verification.verify(r.h, r.u, r.lead.id, T0);
    const p = await r.prepare(r.lead.id, LEVER.url, [...FIELDS, field('s', salary)], d.id);
    expect(p.body.blocks).toEqual([]);
    expect(p.body.entries.map((e) => e.value)).toContain('100000');
    await give(r.h, r.u, { ...ALLOW, items });
    return { r, p, salary };
  };
  const [name, answer] = ['facts', 'answers'].map((section) => ({ section, id: 'my-name' }));
  it.each([
    ['the fact', [name!], 'What salary do you expect?'],
    ['the answer', [answer!], 'Full name'],
  ])('only %s allowed', async (_n, items, asks) => {
    const { r, p } = await both(items);
    await expect(r.ask(T0, p.id)).rejects.toMatchObject({
      detail: 'item_not_covered',
      asks: [asks],
    });
    expect(await apps.listAttempts(r.h, r.u)).toEqual([]);
  });
  it('both allowed', async () => {
    const { r, p } = await both([name!, answer!]);
    await r.reserve(T0, p.id);
  });
  it('a permission from before the sections were kept covers nothing', async () => {
    const r = await ready();
    await env.owner.query(
      `update application_grants set body = jsonb_set(body, '{schema}', '"woma.grant/1"') - 'items'
       || '{"item_ids":["my-name"]}' where tenant_id = $1`,
      [r.h.tenantId],
    );
    await expect(r.ask()).rejects.toEqual(refused('outside_grant', 'rules_changed'));
    expect(await apps.currentGrant(r.h, r.u, T0)).toMatchObject({
      covers: false,
      body: { items: [] },
    });
  });
});

describe('the choices changed while the owner looked at them', () => {
  it.each<[string, (r: Ready) => Promise<unknown>]>([
    [
      'an answer under the same id',
      (r) =>
        approveMore(r.o, T0, 'answers', [
          {
            id: 'move',
            kind: 'answer',
            topic: 'other',
            question: 'Are you open to relocation?',
            answer: 'Yes',
          },
        ]),
    ],
    ['another resume', (r) => fileResume(r.o, root, T0, OTHER)],
    ['the same resume under another name', (r) => fileResume(r.o, root, T0, PDF, 'other.pdf')],
    ['a part of the profile that is not on screen', reword],
  ])('%s', async (_n, change) => {
    const r = await ready();
    const before = await apps.currentGrant(r.h, r.u, T0);
    const { version } = await apps.grantOptions(r.h, r.u, T0);
    await change(r);
    await expect(apps.grant(r.h, r.u, { ...ALLOW, per_day: 5, version }, T0)).rejects.toMatchObject(
      { code: 'options_changed' },
    );
    // The one before is as it was. It covers nothing, since it was given for the earlier state.
    expect(await apps.currentGrant(r.h, r.u, T0)).toEqual({ ...before, covers: false });
    expect(await give(r.h, r.u, ALLOW)).toMatchObject({ per_day: 2 });
  });
});

describe('a change after the worker has taken the job', () => {
  const after = async (change: (r: Ready) => Promise<unknown>, code: unknown, d = T0) => {
    const r = await ready();
    const a = await r.reserve();
    await change(r);
    await expect(apps.begin(r.h, r.u, a.id, a.token, d)).rejects.toEqual(code);
    // The same change stops the next one as well.
    await expect(r.ask(d)).rejects.toBeInstanceOf(apps.ApplicationRefusedError);
  };
  it('the owner turns it off', () =>
    after((r) => apps.revokeGrant(r.h, r.u, T0), refused('not_authorized')));
  it('an answer changes', () =>
    after(
      (r) => approveMore(r.o, T0, 'facts', [nameFact('Robin P. Placeholder')]),
      refused('profile_changed'),
    ));
  it('another part of the profile changes', () => after(reword, refused('not_verified')));
  it('and the job was judged again since, which only the permission minds', () =>
    after(
      async (r) => {
        await reword(r);
        expect((await verification.verify(r.h, r.u, r.lead.id, T0)).standing).toBe('verified');
      },
      refused('outside_grant', 'profile_changed'),
    ));
  it('the employer is another one', () =>
    after(
      (r) =>
        verification.updateOrganization(r.h, r.u, r.world.org, {
          expected_version: 1,
          organization: { name: 'Juniper Example', domain: 'elsewhere.example' },
        }),
      expect.any(apps.ApplicationRefusedError),
    ));
  it('the job is no longer open', async () => {
    const r = await ready();
    const a = await r.reserve();
    await verification.recordCheck(r.h, r.u, {
      ...base(r.lead.obs, 'We make paper.'),
      topic: 'vacancy',
      opening_id: r.world.opening,
      says: 'closed',
    });
    const no = refused('not_verified');
    await expect(apps.begin(r.h, r.u, a.id, a.token, T0)).rejects.toEqual(no);
    await apps.settle(r.h, r.u, a.id, { state: 'not_sent', because: 'closed' }, T0);
    await expect(r.reserve()).rejects.toEqual(no);
  });
  it('another resume is filed', () =>
    after((r) => fileResume(r.o, root, T0, OTHER), refused('outside_grant', 'resume_changed')));
  it('the same resume is filed under another name', () =>
    after(
      (r) => fileResume(r.o, root, T0, PDF, 'other.pdf'),
      refused('outside_grant', 'resume_changed'),
    ));
  it('and the page says that it covers nothing then', async () => {
    const r = await ready();
    expect(await apps.currentGrant(r.h, r.u, T0)).toMatchObject({ covers: true });
    await fileResume(r.o, root, T0, OTHER);
    expect(await apps.currentGrant(r.h, r.u, T0)).toMatchObject({ covers: false });
  });
  it.each<[string, (r: Ready) => Promise<unknown>, string, string | null]>([
    ['turned off', (r) => apps.revokeGrant(r.h, r.u, T0), 'not_authorized', null],
    ['replaced', (r) => give(r.h, r.u, ALLOW), 'not_authorized', null],
    [
      'given for another resume',
      (r) => fileResume(r.o, root, T0, OTHER),
      'outside_grant',
      'resume_changed',
    ],
  ])('is asked again when the filled form is about to leave: %s', async (_n, change, code, why) => {
    const r = await ready();
    const a = await r.reserve();
    const leave = () => apps.mayLeave(r.h, r.u, a.id, a.token, T0);
    await expect(leave()).rejects.toEqual(refused('wrong_state'));
    await apps.begin(r.h, r.u, a.id, a.token, T0);
    await leave();
    await change(r);
    await expect(leave()).rejects.toEqual(refused(code, why));
  });
  it('the time runs out', async () => {
    const r = await ready({ ...ALLOW, days: 1 });
    const early = at('2026-12-22T17:59:00Z');
    const a = await r.reserve(early);
    await expect(apps.begin(r.h, r.u, a.id, a.token, at('2026-12-22T18:00:01Z'))).rejects.toEqual(
      refused('not_authorized'),
    );
    await apps.begin(r.h, r.u, a.id, a.token, early);
    await expect(
      apps.mayLeave(r.h, r.u, a.id, a.token, at('2026-12-22T18:00:01Z')),
    ).rejects.toEqual(refused('not_authorized'));
  });
});

it('keeps the limit of the day when two workers ask at once', async () => {
  const r = await ready({ ...ALLOW, per_day: 1 });
  const url = LEVER.url.replace(/1$/, '2');
  const second = await addLead(r.o, T0, url);
  await verifyAll(r.o, T0, second, { ...LEVER, url });
  const d = await verification.verify(r.h, r.u, second.id, T0);
  expect(d.standing).toBe('verified');
  const p = await r.prepare(second.id, url, FIELDS, d.id);
  const both = await Promise.allSettled([r.reserve(), r.reserve(T0, p.id)]);
  expect(both.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
  expect(both.find((x) => x.status === 'rejected')).toMatchObject({
    reason: { code: 'daily_limit' },
  });
});

it('makes one pass after each discovery run, and whoever lost it can do nothing more', async () => {
  const r = await ready();
  const { h, u } = r;
  expect(await apps.claimPass(h, u, T0)).toBeNull();
  const { run } = await discovery.claimRun(h, u, 's1', T0);
  expect(await apps.claimPass(h, u, T0)).toBeNull();
  await discovery.finishRun(h, u, run!, 'partial', T0);
  const claims = await Promise.all([1, 2, 3].map(() => apps.claimPass(h, u, T0)));
  const [a, ...more] = claims.filter((c) => c !== null);
  expect(more).toEqual([]);
  const seen = (result: string) => ({
    lead_id: r.lead.id,
    opening_id: r.world.opening,
    packet_id: r.packet.id,
    result,
    why: null,
    asks: ['Shoe size'],
  });
  // As long as it is heard of, nobody else gets it.
  const [t10, t20, t36] = ['18:10', '18:20', '18:36'].map((t) => at(`2026-12-21T${t}:00Z`));
  expect(await apps.takeForm(h, u, a!, 25, t10!)).toBe('taken');
  expect(await apps.claimPass(h, u, t20!)).toBeNull();
  const b = await apps.claimPass(h, u, t36!);
  expect(b).toMatchObject({ id: a!.id });
  expect(b!.token).not.toBe(a!.token);
  // The first one wakes up.
  expect(await apps.takeForm(h, u, a!, 25, t36!)).toBe('lost');
  expect(await apps.noteVisit(h, u, a!, seen('failed'), t36!)).toBe(false);
  expect(await apps.finishPass(h, u, a!, { verified: 9 }, t36!)).toBe(false);
  expect(await apps.latestPass(h, u)).toMatchObject({ finished_at: null, counts: {} });
  expect(await apps.noteVisit(h, u, b!, seen('needs_you'), t36!)).toBe(true);
  expect(await apps.finishPass(h, u, b!, { verified: 1 }, t36!)).toBe(true);
  expect(await apps.finishPass(h, u, b!, { verified: 2 }, t36!)).toBe(false);
  expect(await apps.claimPass(h, u, at('2026-12-21T20:00:00Z'))).toBeNull();
  const counts = { verified: 1, needs_you: 1 };
  expect(await apps.latestPass(h, u)).toMatchObject({ counts });
  expect(await apps.waitingOpenings(h, u, T0)).toMatchObject([
    {
      lead_id: r.lead.id,
      title: 'Tools Engineer',
      employer: 'Juniper Example',
      asks: ['Shoe size'],
    },
  ]);
  // Sent some way since: nothing waits any more.
  const said = { sha256: r.packet.sha256, expires_at: '2026-12-22T18:00:00Z' };
  const { id } = await apps.authorize(h, u, r.packet.id, said, T0);
  await apps.reserve(h, u, { authorization_id: id, per_day: 5 }, T0);
  expect(await apps.waitingOpenings(h, u, T0)).toEqual([]);
});
it('does not let a pass of the day before go on once the next one began', async () => {
  const r = await ready();
  const claim = async (slot: string, d: typeof T0) => {
    const { run } = await discovery.claimRun(r.h, r.u, slot, d);
    await discovery.finishRun(r.h, r.u, run!, 'finished', d);
    return apps.claimPass(r.h, r.u, d);
  };
  const a = await claim('s1', T0);
  const b = await claim('s2', at('2026-12-22T18:00:00Z'));
  expect(b!.id).not.toBe(a!.id);
  expect(await apps.takeForm(r.h, r.u, a!, 25, at('2026-12-22T18:00:00Z'))).toBe('lost');
  expect(await apps.takeForm(r.h, r.u, b!, 25, at('2026-12-22T18:00:00Z'))).toBe('taken');
});

describe('a word given in a pass is for the worker that has it', () => {
  /** Another worker claims the same pass, though its time is not over. */
  const takeOver = async (r: Ready, d = T0) => {
    await env.owner.query(
      `update application_runs set lease_until = '2026-12-21T00:00:00Z' where tenant_id = $1`,
      [r.h.tenantId],
    );
    const b = await apps.claimPass(r.h, r.u, d);
    expect(b!.id).toBe((await r.pass()).id);
    return b!;
  };
  it('when it is asked for', async () => {
    const r = await ready();
    await r.pass();
    const b = await takeOver(r);
    await expect(r.ask()).rejects.toEqual(refused('pass_lost'));
    await apps.authorizeByGrant(r.h, r.u, r.packet.id, b, T0);
  });
  it('when the job is taken, and the other worker can still do it', async () => {
    const r = await ready();
    const { id } = await r.ask();
    const b = await takeOver(r);
    const input = { authorization_id: id, per_day: 5 };
    await expect(apps.reserve(r.h, r.u, input, T0)).rejects.toEqual(refused('pass_lost'));
    expect(await apps.listAttempts(r.h, r.u)).toEqual([]);
    const own = await apps.authorizeByGrant(r.h, r.u, r.packet.id, b, T0);
    await apps.reserve(r.h, r.u, { ...input, authorization_id: own.id }, T0);
  });
  it('when the form is filled in, and when it leaves', async () => {
    const r = await ready();
    const a = await r.reserve();
    await takeOver(r);
    await expect(apps.begin(r.h, r.u, a.id, a.token, T0)).rejects.toEqual(refused('pass_lost'));
    const s = await ready();
    const c = await s.reserve();
    await apps.begin(s.h, s.u, c.id, c.token, T0);
    await takeOver(s);
    await expect(apps.mayLeave(s.h, s.u, c.id, c.token, T0)).rejects.toEqual(refused('pass_lost'));
  });
  it('also when the pass is finished', async () => {
    const r = await ready();
    const { id } = await r.ask();
    expect(await apps.finishPass(r.h, r.u, await r.pass(), {}, T0)).toBe(true);
    await expect(apps.reserve(r.h, r.u, { authorization_id: id, per_day: 5 }, T0)).rejects.toEqual(
      refused('pass_lost'),
    );
  });
  it('and nobody takes over while an attempt is under way', async () => {
    const r = await ready();
    const t = (m: string) => at(`2026-12-21T18:${m}:00Z`);
    const a = await r.reserve(t('10'));
    expect(await apps.claimPass(r.h, r.u, t('19'))).toBeNull();
    await apps.begin(r.h, r.u, a.id, a.token, t('19'));
    expect(await apps.claimPass(r.h, r.u, t('30'))).toBeNull();
    expect(await apps.claimPass(r.h, r.u, t('35'))).not.toBeNull();
  });
});

it('names a lead that could not be read until the next whole pass, and never one that was sent', async () => {
  const r = await ready();
  const { h, u } = r;
  const unread = {
    lead_id: r.lead.id,
    opening_id: null,
    packet_id: null,
    result: 'failed',
    why: 'the lead could not be read',
    asks: [],
  };
  const waiting = async () => (await apps.waitingOpenings(h, u, T0)).map((w) => w.result);
  const day = at('2026-12-22T18:00:00Z');
  const a = await r.pass();
  await apps.noteVisit(h, u, a, unread, T0);
  await apps.finishPass(h, u, a, {}, T0);
  expect(await waiting()).toEqual(['failed']);
  // The next pass is under way, then done, and did not name it again.
  const { run } = await discovery.claimRun(h, u, 's2', day);
  await discovery.finishRun(h, u, run!, 'finished', day);
  const b = await apps.claimPass(h, u, day);
  expect(await waiting()).toEqual(['failed']);
  // In one pass: first not read, then with its opening. The later one counts.
  await apps.noteVisit(h, u, b!, unread, day);
  const known = { ...unread, opening_id: r.world.opening, result: 'needs_you', why: null };
  await apps.noteVisit(h, u, b!, known, at('2026-12-22T18:00:01Z'));
  expect(await waiting()).toEqual(['needs_you']);
  expect((await apps.latestPass(h, u))!.counts).toEqual({ needs_you: 1 });
  await apps.noteVisit(h, u, b!, unread, at('2026-12-22T18:00:02Z'));
  expect(await waiting()).toEqual(['failed']);
  // Sent by the owner's own word, with no pass since.
  const sent = at('2026-12-22T18:01:00Z');
  const { id: again } = await verification.verify(h, u, r.lead.id, sent);
  const p = await r.prepare(r.lead.id, LEVER.url, FIELDS, again, sent);
  const said = { sha256: p.sha256, expires_at: '2026-12-23T18:00:00Z' };
  const { id } = await apps.authorize(h, u, p.id, said, sent);
  await apps.reserve(h, u, { authorization_id: id, per_day: 5 }, sent);
  expect(await waiting()).toEqual([]);
  // Not read after that: it may be of another opening by now, so it is named.
  await apps.noteVisit(h, u, b!, unread, at('2026-12-22T18:02:00Z'));
  expect(await waiting()).toEqual(['failed']);
});
it('keeps an opening that waits when another lead of it moved on to one that was sent', async () => {
  const r = await ready();
  const { h, u } = r;
  const [x, y] = ['X', 'Y'].map((_, i) => at(`2026-12-21T18:0${i + 1}:00Z`));
  // B is of opening X. A was put to X as well, then corrected to Y.
  const url = LEVER.url.replace(/1$/, '2');
  const b = await addLead(r.o, T0, url);
  const X = (await verifyAll(r.o, T0, b, { ...LEVER, url })).opening;
  const Y = r.world.opening;
  const pass = await r.pass();
  const visit = (lead_id: string, opening_id: string | null, result: string, d: typeof T0) =>
    apps.noteVisit(
      h,
      u,
      pass,
      { lead_id, opening_id, packet_id: null, result, why: null, asks: [] },
      d,
    );
  const waiting = async () =>
    (await apps.waitingOpenings(h, u, T0)).map((w) => [w.lead_id, w.result]);
  await visit(b.id, X, 'not_sent', T0);
  await visit(r.lead.id, X, 'needs_you', x!);
  expect(await waiting()).toEqual([[r.lead.id, 'needs_you']]);
  await visit(r.lead.id, Y, 'acknowledged', y!);
  await r.reserve(y);
  expect(await waiting()).toEqual([[b.id, 'not_sent']]);
  // What was sent still counts for the pass, next to the other one.
  expect((await apps.latestPass(h, u))!.counts).toEqual({ acknowledged: 1, needs_you: 1 });
});
it('drops a lead that could not be read once a whole pass did not name it', async () => {
  const r = await ready();
  const day = at('2026-12-22T18:00:00Z');
  const a = await r.pass();
  const v = { lead_id: r.lead.id, opening_id: null, packet_id: null, why: null, asks: [] };
  await apps.noteVisit(r.h, r.u, a, { ...v, result: 'failed' }, T0);
  await apps.finishPass(r.h, r.u, a, {}, T0);
  const { run } = await discovery.claimRun(r.h, r.u, 's2', day);
  await discovery.finishRun(r.h, r.u, run!, 'finished', day);
  const b = await apps.claimPass(r.h, r.u, day);
  expect(await apps.waitingOpenings(r.h, r.u, day)).toHaveLength(1);
  await apps.finishPass(r.h, r.u, b!, {}, day);
  expect(await apps.waitingOpenings(r.h, r.u, day)).toEqual([]);
});
it('counts the forms of a pass on, whoever has it', async () => {
  const r = await ready();
  const { h, u } = r;
  const a = await r.pass();
  const later = at('2026-12-21T18:16:00Z');
  expect(await apps.takeForm(h, u, a, 2, T0)).toBe('taken');
  const b = await apps.claimPass(h, u, later);
  expect(await apps.takeForm(h, u, a, 2, later)).toBe('lost');
  expect(await apps.takeForm(h, u, b!, 2, later)).toBe('taken');
  expect(await apps.takeForm(h, u, b!, 2, later)).toBe('spent');
});
it('says of an attempt under way whether the owner took it back', async () => {
  const r = await ready();
  const said = { sha256: r.packet.sha256, expires_at: '2026-12-22T18:00:00Z' };
  const { id } = await apps.authorize(r.h, r.u, r.packet.id, said, T0);
  const a = await apps.reserve(r.h, r.u, { authorization_id: id, per_day: 5 }, T0);
  const seen = async () => (await apps.listAttempts(r.h, r.u))[0];
  expect(await seen()).toMatchObject({ authorization_id: id, grant_id: null, taken_back: false });
  await apps.revoke(r.h, r.u, id, T0);
  expect(await seen()).toMatchObject({ state: 'reserved', taken_back: true });
  await apps.settle(r.h, r.u, a.id, { state: 'not_sent', because: 'not_authorized' }, T0);
  expect(await seen()).toMatchObject({ state: 'not_sent', taken_back: false });
});
