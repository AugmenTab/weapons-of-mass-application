import { afterAll, beforeAll, expect, it } from 'vitest';
import { operationStore, resumeOperation } from '../src';
import { setupEnv, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await setupEnv();
});
afterAll(() => env.cleanup());

const paused = (over = {}) => ({
  status: 'paused' as const,
  reason: 'quota_exhausted' as const,
  attempts: 1,
  elapsed_ms: 40,
  retry_at: null as Date | null,
  resume_requested: false,
  output: null,
  usage: null,
  ...over,
});
const now = new Date('2026-12-23T12:00:00Z');

it('a pause survives a new connection, holds the owner only, and lifts once per resume', async () => {
  const [a, b] = [await env.makeTenant(), await env.makeTenant()];
  await operationStore(a.handle, a.userId).write('k1', 't/v1', paused());
  const restarted = operationStore(env.db.forTenant(a.id), a.userId);
  expect(await restarted.read('k1')).toEqual(paused());
  expect(await restarted.quotaPause(now)).toEqual({ retry_at: null });

  const other = operationStore(b.handle, b.userId);
  expect(await other.read('k1')).toBeNull();
  expect(await other.quotaPause(now)).toBeNull();
  expect(await resumeOperation(b.handle, b.userId, 'k1')).toBe(false);

  expect(await resumeOperation(a.handle, a.userId, 'k1')).toBe(true);
  expect(await resumeOperation(a.handle, a.userId, 'k1')).toBe(true);
  expect(await restarted.quotaPause(now)).toBeNull();
  await restarted.write('k1', 't/v1', paused({ status: 'done', reason: null, output: { a: 1 } }));
  expect(await resumeOperation(a.handle, a.userId, 'k1')).toBe(false);
  expect((await restarted.read('k1'))!.output).toEqual({ a: 1 });
});

it('a known reset time ends the pause by itself; an attempt that never ran does not cause one', async () => {
  const a = await env.makeTenant();
  const store = operationStore(a.handle, a.userId);
  await store.write('k1', 't/v1', paused({ retry_at: now }));
  await store.write('k2', 't/v1', paused({ attempts: 0 }));
  expect(await store.quotaPause(new Date(now.getTime() - 1))).toEqual({ retry_at: now });
  expect(await store.quotaPause(now)).toBeNull();
});

it('one slot for the whole database: workers of different owners never overlap', async () => {
  const owners = [await env.makeTenant(), await env.makeTenant(), await env.makeTenant()];
  let active = 0;
  let most = 0;
  const work = owners.map((o, i) => {
    const store = operationStore(env.db.forTenant(o.id), o.userId);
    return store.withSlot(async () => {
      most = Math.max(most, ++active);
      await store.write('busy', 't/v1', paused({ status: 'running', reason: null }));
      await new Promise((r) => setTimeout(r, 20));
      active--;
      if (i === 0) throw new Error('worker lost');
    });
  });
  const settled = await Promise.allSettled(work);
  expect(settled.map((s) => s.status)).toEqual(['rejected', 'fulfilled', 'fulfilled']);
  expect(most).toBe(1);
  // The lost worker's record is still there for the next one to find.
  expect((await operationStore(owners[0]!.handle, owners[0]!.userId).read('busy'))!.status).toBe(
    'running',
  );
});

it('the application cannot delete the record of a call', async () => {
  const a = await env.makeTenant();
  await expect(
    a.handle.run((tx) => tx.execute('delete from inference_operations')),
  ).rejects.toThrow();
});
