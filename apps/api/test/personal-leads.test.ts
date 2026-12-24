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
  // Reading prose is gone. A page from before says so instead of failing oddly.
  const guess = await me.call('GET', `${L}/observations/${obs.id}/suggestion`);
  expect([guess.status, guess.body.code]).toEqual([410, 'suggestions_retired']);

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

it('checks a pasted draft for its owner only, and changes nothing by looking at it', async () => {
  const net = vi.spyOn(globalThis, 'fetch');
  const { text } = posting();
  const context = { label: 'Draft job', context: LEAD, source: { role: 'unknown' }, text };
  const made = await me.call('POST', L, { request_key: key(), ...context });
  const obs = (await me.call('GET', `${L}/${made.body.id}`)).body.sources[0].observations[0];
  const path = `${L}/observations/${obs.id}/draft`;
  const fact = { kind: 'party', role: 'employer', name: 'Juniper Example' };
  const draft = (over: object = {}) =>
    JSON.stringify({
      facts: [{ quote: 'Company: Juniper Example', fact }],
      alternatives: [],
      ...over,
    });
  const body = { expected_revision: 0, sha256: obs.sha256, draft: draft() };
  const counts = async () =>
    (
      await me.owner.query(
        `select (select count(*)::int from lead_extractions) x, (select count(*)::int from lead_evaluations) e,
                (select count(*)::int from ledger_activities) a, (select count(*)::int from inference_operations) i`,
      )
    ).rows[0];
  const before = await counts();

  const ok = await me.call('POST', path, body);
  expect([ok.status, ok.body.extraction.producer, ok.body.extraction.reviewed]).toEqual([
    200,
    'owner-draft/1',
    false,
  ]);
  const invented = await me.call('POST', path, {
    ...body,
    draft: draft({ facts: [{ quote: 'SENTINEL words', fact }] }),
  });
  expect(invented.status).toBe(422);
  expect(invented.body.issues[0]).toMatchObject({
    field: 'draft.facts.0.quote',
    code: 'quote_absent',
  });
  expect(invented.text).not.toContain('SENTINEL');
  for (const extra of [{ reviewed: true }, { ignored: [] }, { action: 'continue' }]) {
    expect((await me.call('POST', path, { ...body, draft: draft(extra) })).status).toBe(422);
    expect((await me.call('POST', path, { ...body, ...extra })).status).toBe(400);
  }
  expect((await me.call('POST', path, { ...body, sha256: 'a'.repeat(64) })).status).toBe(409);
  expect((await me.call('POST', path, { ...body, expected_revision: 4 })).status).toBe(409);
  expect((await me.call('POST', path, { ...body, draft: 'x'.repeat(500_001) })).status).toBe(400);
  expect((await me.call('POST', path, body, { origin: 'https://evil.example' })).status).toBe(403);
  expect((await me.app.request(req(path, { method: 'POST', body: '{}' }))).status).toBe(401);
  const nobody = `${L}/observations/11111111-1111-4111-8111-111111111111/draft`;
  expect((await me.call('POST', nobody, body)).status).toBe(404);
  expect(await counts()).toEqual(before);
  expect(net).not.toHaveBeenCalled();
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
