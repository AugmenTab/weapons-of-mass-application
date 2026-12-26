import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FormField } from '@wma/shared/application';
import { applications as apps, discovery, verification } from '../src';
import { setupEnv, type TestEnv } from './helpers';
import { approveMore, fileResume, LEVER, nameFact, readyOwner } from './application-fixture';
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
const ALLOW = { employers: ['juniper.example'], item_ids: ['my-name'], per_day: 2, days: 7 };

async function ready(allow: object | null = ALLOW, fields = FIELDS) {
  const o = await env.makeTenant();
  const { lead, world, resume, decision } = await readyOwner(o, root, T0, LEVER);
  const [h, u] = [o.handle, o.userId];
  const prepare = (id = lead.id, url = LEVER.url, f = fields, by = decision) =>
    apps.prepare(
      h,
      u,
      {
        lead_id: id,
        decision_id: by,
        form: { url: `${url}/apply`, action: `${url}/apply`, fields: f, hidden: [], wire: [] },
        resume_evidence_id: resume,
      },
      T0,
    );
  const packet = await prepare();
  if (allow) await apps.grant(h, u, allow, T0);
  const ask = (d = T0, id = packet.id) => apps.authorizeByGrant(h, u, id, d);
  const reserve = async (d = T0, id = packet.id) =>
    apps.reserve(h, u, { authorization_id: (await ask(d, id)).id, per_day: 5 }, d);
  return { o, h, u, lead, world, resume, decision, packet, prepare, ask, reserve };
}
type Ready = Awaited<ReturnType<typeof ready>>;
const refused = (code: string, detail: string | null = null) =>
  expect.objectContaining({ code, detail });

it('is off until the owner gives it, and then covers one sending of one packet', async () => {
  const r = await ready(null);
  await expect(r.ask()).rejects.toEqual(refused('not_authorized'));
  expect(await apps.currentGrant(r.h, r.u, T0)).toBeNull();
  await apps.grant(r.h, r.u, ALLOW, T0);
  const a = await r.reserve();
  await apps.begin(r.h, r.u, a.id, a.token, T0);
  expect((await apps.listAttempts(r.h, r.u))[0]).toMatchObject({
    by_grant: true,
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
  expect((await apps.listAttempts(r.h, r.u))[0]).toMatchObject({ by_grant: false });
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
  await expect(apps.grant(r.h, r.u, { ...ALLOW, item_ids: ['nope'] }, T0)).rejects.toMatchObject({
    code: 'unknown_item',
  });
  for (const bad of [{ days: 31 }, { per_day: 6 }, { employers: [] }, { item_ids: [] }])
    await expect(apps.grant(r.h, r.u, { ...ALLOW, ...bad }, T0)).rejects.toThrow();
  await apps.grant(r.h, r.u, { ...ALLOW, days: 1 }, T0);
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
    await expect(r.ask()).rejects.toEqual(refused('outside_grant', why));
  });
  it('a packet with an open point', async () => {
    const r = await ready(ALLOW, [...FIELDS, field('x', 'Shoe size')]);
    await expect(r.ask()).rejects.toEqual(refused('packet_blocked'));
  });
  it('another kind of form', async () => {
    const r = await ready();
    const g = await apps.currentGrant(r.h, r.u, T0);
    const now = { domain: 'juniper.example', revisions: g!.body.revisions };
    const b = { ...r.packet.body, destination: 'https://boards.greenhouse.io/juniper/jobs/42' };
    expect(apps.misfit(g!.body, r.packet.body, now)).toBeNull();
    expect(apps.misfit(g!.body, b, now)).toBe('route_not_covered');
    expect(
      apps.misfit({ ...g!.body, rules: { ...g!.body.rules, packet: 'packet/0' as never } }, b, now),
    ).toBe('rules_changed');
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
  it('the resume is another one', async () => {
    const r = await ready();
    const other = await fileResume(r.o, root, T0, Buffer.from('%PDF-1.4\n% another\n%%EOF\n'));
    const form = {
      url: `${LEVER.url}/apply`,
      action: `${LEVER.url}/apply`,
      fields: FIELDS,
      hidden: [],
      wire: [],
    };
    const p = await apps.prepare(
      r.h,
      r.u,
      { lead_id: r.lead.id, decision_id: r.decision, form, resume_evidence_id: other },
      T0,
    );
    await expect(r.ask(T0, p.id)).rejects.toEqual(refused('outside_grant', 'resume_changed'));
  });
  it('the time runs out', async () => {
    const r = await ready({ ...ALLOW, days: 1 });
    const early = at('2026-12-22T17:59:00Z');
    const a = await r.reserve(early);
    await expect(apps.begin(r.h, r.u, a.id, a.token, at('2026-12-22T18:00:01Z'))).rejects.toEqual(
      refused('not_authorized'),
    );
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

it('makes one pass after each discovery run, and takes over one that broke off', async () => {
  const o = await env.makeTenant();
  const [h, u] = [o.handle, o.userId];
  expect(await apps.claimPass(h, u, T0)).toBeNull();
  const { run } = await discovery.claimRun(h, u, 's1', T0);
  expect(await apps.claimPass(h, u, T0)).toBeNull();
  await discovery.finishRun(h, u, run!, 'partial', T0);
  const claims = await Promise.all([1, 2, 3].map(() => apps.claimPass(h, u, T0)));
  const [id, ...more] = claims.filter((c) => c !== null);
  expect(more).toEqual([]);
  const later = at('2026-12-21T18:16:00Z');
  expect(await apps.claimPass(h, u, later)).toBe(id);
  await apps.finishPass(h, u, id!, { verified: 1 }, later);
  expect(await apps.claimPass(h, u, at('2026-12-21T20:00:00Z'))).toBeNull();
  expect(await apps.latestPass(h, u)).toMatchObject({ counts: { verified: 1 } });
});
