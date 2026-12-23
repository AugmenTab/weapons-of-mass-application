import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { key, LEAD, LINES, posting } from '../../../packages/db/test/lead-fixture';
import { approveAll } from '../../../packages/db/test/profile-fixture';
import { personalInstance, req } from './personal-support';

const L = '/api/leads';
const now = () => new Date('2026-12-21T18:00:00Z');
let me: Awaited<ReturnType<typeof personalInstance>>;
beforeAll(async () => {
  me = await personalInstance(now);
  await approveAll(me.me, now);
}, 60_000);
afterAll(() => me.close());

it('walks from pasted text to an explained, reproducible answer without any network use', async () => {
  const net = vi.spyOn(globalThis, 'fetch');
  const { text, extraction } = posting([...LINES, 'SENTINEL paragraph.']);
  const made = await me.call('POST', L, {
    request_key: key(),
    label: 'Tools job',
    context: LEAD,
    source: { role: 'self_hiring_employer', url: 'https://juniper.example/jobs/1' },
    text,
  });
  expect(made.status).toBe(201);
  const lead = `${L}/${made.body.id}`;
  const obs = (await me.call('GET', lead)).body.sources[0].observations[0];
  expect(obs.text).toBe(text);
  const guess = await me.call('GET', `${L}/observations/${obs.id}/suggestion`);
  expect(guess.body).toMatchObject({ method: 'parser', reviewed: false });

  const early = await me.call('POST', `${lead}/evaluate`, { as_of: '2026-12-21' });
  expect(early.body.effective).toMatchObject({ action: 'review' });
  const saved = await me.call('POST', `${L}/observations/${obs.id}/extractions`, {
    expected_revision: 0,
    extraction,
  });
  expect(saved.status).toBe(201);
  const e = await me.call('POST', `${lead}/evaluate`, { as_of: '2026-12-21' });
  expect(e.body).toMatchObject({ number: 2, effective: { action: 'continue' } });
  expect(JSON.stringify(e.body.result)).not.toContain('SENTINEL');
  expect((await me.call('POST', `${L}/evaluations/${e.body.id}/reproduce`, {})).body).toEqual({
    matches: true,
  });
  const skip = await me.call('POST', `${L}/evaluations/${e.body.id}/decisions`, {
    decision: 'skip',
    points: [],
    rationale: 'Not now',
    expires_on: null,
  });
  expect(skip.body.effective.action).toBe('skipped');
  expect((await me.call('GET', L)).body.leads[0].latest.effective.action).toBe('skipped');
  expect(net).not.toHaveBeenCalled();
  expect((await me.owner.query('select count(*)::int n from ledger_activities')).rows[0].n).toBe(0);
  net.mockRestore();
});

it('refuses strangers, cross-site writes, and bad input without repeating it', async () => {
  expect((await me.app.request(req(L))).status).toBe(401);
  const body = { request_key: key(), label: 'x', context: LEAD, source: { role: 'unknown' } };
  expect((await me.call('POST', L, body, { origin: 'https://evil.example' })).status).toBe(403);
  const bad = [
    await me.call('POST', L, body),
    await me.call('POST', L, { ...body, text: 'x', context: { ...LEAD, variant: 'SENTINEL' } }),
    await me.call('POST', L, { ...body, source: { role: 'unknown', url: 'javascript:SENTINEL' } }),
  ];
  expect(bad.map((b) => b.status)).toEqual([422, 400, 422]);
  expect(bad.map((b) => b.text).join()).not.toContain('SENTINEL');
});

it('projects a pilot without storing it', async () => {
  const hours = {
    review_per_attempt: '0.25',
    rework: '0',
    acquisition: '0',
    support: '0',
    maintenance: '2',
    setup: '12',
  };
  const scenario = {
    name: 'base',
    attempted: '20',
    accepted: '15',
    price_per_unit: '250',
    compute_per_attempt: '3',
    platform_fees: '0',
    rework_cost: '0',
    other_costs: '0',
    hours,
  };
  const r = await me.call('POST', `${L}/pilot`, {
    currency: 'USD',
    period: 'month',
    scenarios: [scenario],
  });
  expect(r.body.outcomes[0].net).toBe('3690.00');
  expect((await me.owner.query('select count(*)::int n from ledger_activities')).rows[0].n).toBe(0);
});
