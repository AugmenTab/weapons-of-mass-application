import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { approveAll } from '../../../packages/db/test/profile-fixture';
import { addLead, base, verifyAll } from '../../../packages/db/test/verification-fixture';
import { personalInstance, req } from './personal-support';

const V = '/api/verification';
const now = () => new Date('2026-12-21T18:00:00Z');
let me: Awaited<ReturnType<typeof personalInstance>>;
beforeAll(async () => {
  me = await personalInstance(now);
  await approveAll(me.me, now);
}, 60_000);
afterAll(() => me.close());

it('decides from recorded evidence without using the network, and permits no contact', async () => {
  const net = vi.spyOn(globalThis, 'fetch');
  const lead = await addLead(me.me, { now });
  const w = await verifyAll(me.me, { now }, lead);
  const d = await me.call('POST', `${V}/leads/${lead.id}/decide`, {});
  expect(d.status).toBe(201);
  expect(d.body).toMatchObject({
    standing: 'verified',
    result: { schema: 'woma.decision/1', permission_to_contact: false },
  });
  expect((await me.call('POST', `${V}/decisions/${d.body.id}/reproduce`, {})).body).toEqual({
    matches: true,
  });

  const closed = {
    ...base(lead.obs, 'We make paper.'),
    topic: 'vacancy',
    opening_id: w.opening,
    says: 'closed',
  };
  expect((await me.call('POST', `${V}/checks`, closed)).status).toBe(201);
  expect((await me.call('POST', `${V}/leads/${lead.id}/decide`, {})).body.standing).toBe('closed');
  const v = await me.call('GET', `${V}/leads/${lead.id}`);
  expect(v.body.decisions.map((x: { standing: string }) => x.standing)).toEqual([
    'closed',
    // Replaced, so it stands for nothing now.
    'recheck',
  ]);
  expect(net).not.toHaveBeenCalled();
  net.mockRestore();
  expect((await me.owner.query('select count(*)::int n from ledger_activities')).rows[0].n).toBe(0);
});

it('refuses strangers, other sites and bad records without repeating them', async () => {
  expect(
    (await me.app.request(req(`${V}/leads/11111111-1111-4111-8111-111111111111`))).status,
  ).toBe(401);
  const org = { name: 'SENTINEL', domain: 'boards.greenhouse.io' };
  expect(
    (await me.call('POST', `${V}/organizations`, org, { origin: 'https://evil.example' })).status,
  ).toBe(403);
  const bad = await me.call('POST', `${V}/organizations`, org);
  expect([bad.status, bad.text.includes('SENTINEL')]).toEqual([400, false]);
  const missing = await me.call('GET', `${V}/leads/11111111-1111-4111-8111-111111111111`);
  expect(missing.status).toBe(404);
});
