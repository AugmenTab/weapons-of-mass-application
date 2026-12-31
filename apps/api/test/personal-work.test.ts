import { afterAll, beforeAll, expect, it } from 'vitest';
import { discovery, leads } from '@wma/db';
import { personalInstance, req } from './personal-support';

const now = () => new Date('2026-12-31T18:00:00Z');
let me: Awaited<ReturnType<typeof personalInstance>>;
beforeAll(async () => {
  me = await personalInstance(now);
}, 60_000);
afterAll(() => me.close());

it('lets the owner reject an opening in their own words, and take it back', async () => {
  const { handle, userId } = me.me;
  const { run } = await discovery.claimRun(handle, userId, null, { now });
  const url = 'https://hazel.example/careers/tools';
  await discovery.saveReport(
    handle,
    userId,
    run!,
    {
      source: 'import',
      status: 'ok',
      detail: null,
      sightings: [
        {
          key: url,
          board: null,
          url,
          label: 'Tools Engineer (Hazel)',
          role: 'unknown',
          channel: 'direct',
          method: 'search',
          text: `Tools Engineer. ${'Write Haskell services. '.repeat(12)}`,
        },
      ],
    },
    { now },
  );
  const opening = async () => (await me.call('GET', '/api/work')).body.openings[0];
  const { lead_id } = await opening();
  const at = `/api/work/openings/${lead_id}/rejection`;
  expect((await me.call('PUT', at, { reason: 'Pays less outside the city.' })).status).toBe(200);
  expect(await opening()).toMatchObject({
    state: 'rejected',
    rejected: { reason: 'Pays less outside the city.', at: now().toISOString() },
  });
  // What verifying and applying go by says so too.
  const e = await leads.evaluate(handle, userId, lead_id, '2026-12-31', { now });
  expect(e.effective.action).toBe('skipped');
  expect((await me.call('PUT', at, { reason: '  ' })).status).toBe(400);
  expect((await me.call('PUT', at, {})).status).toBe(400);
  const nobody = '/api/work/openings/00000000-0000-4000-8000-000000000000/rejection';
  expect((await me.call('PUT', nobody, { reason: 'Pay' })).status).toBe(404);
  expect((await me.app.request(req(at, { method: 'PUT' }))).status).toBeGreaterThanOrEqual(401);
  expect((await me.call('PUT', at, { reason: null })).status).toBe(200);
  expect(await opening()).toMatchObject({ rejected: null });
  const again = await leads.evaluate(handle, userId, lead_id, '2026-12-31', { now });
  expect(again.effective.action).not.toBe('skipped');
});
