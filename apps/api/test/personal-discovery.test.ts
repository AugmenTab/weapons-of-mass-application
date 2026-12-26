import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { discovery } from '@wma/db';
import { personalInstance, req } from './personal-support';

const now = () => new Date('2026-12-21T18:00:00Z');
let me: Awaited<ReturnType<typeof personalInstance>>;
beforeAll(async () => {
  me = await personalInstance(now);
}, 60_000);
afterAll(() => me.close());

it('shows the owner what a run found, starts none, and tells strangers nothing', async () => {
  const net = vi.spyOn(globalThis, 'fetch');
  expect((await me.call('GET', '/api/discovery')).body).toEqual({ runs: [] });
  const { handle, userId } = me.me;
  const { run } = await discovery.claimRun(handle, userId, 's1', { now });
  await discovery.saveReport(
    handle,
    userId,
    run!,
    { source: 'hn-jobs', status: 'failed', detail: 'down', sightings: [] },
    { now },
  );
  const seen = await me.call('GET', '/api/discovery');
  expect(seen.body.runs).toMatchObject([
    {
      slot: 's1',
      status: 'running',
      sources: [{ source: 'hn-jobs', status: 'failed', items: [] }],
    },
  ]);
  expect(seen.text).not.toContain(run!.token);
  expect((await me.app.request(req('/api/discovery'))).status).toBe(401);
  expect((await me.call('POST', '/api/discovery', {})).status).toBe(404);
  expect(net).not.toHaveBeenCalled();
  net.mockRestore();
});
