import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { applications } from '@wma/db';
import { readyOwner } from '../../../packages/db/test/application-fixture';
import { BOARD } from '../../../packages/db/test/verification-fixture';
import { personalInstance, req } from './personal-support';

const A = '/api/sending';
const now = () => new Date('2026-12-21T18:00:00Z');
let me: Awaited<ReturnType<typeof personalInstance>>;
let root: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'woma-api-apply-'));
  me = await personalInstance(now, root);
}, 60_000);
afterAll(async () => {
  await me.close();
  rmSync(root, { recursive: true, force: true });
});

it('takes the owner’s word for one packet, takes it back, and sends nothing itself', async () => {
  const net = vi.spyOn(globalThis, 'fetch');
  const { handle, userId } = me.me;
  const { lead, resume, decision } = await readyOwner(me.me, root, { now });
  const field = (id: string, label: string, type: 'text' | 'file') => ({
    id,
    label,
    type,
    required: true,
    maxLength: null,
  });
  const form = {
    url: BOARD,
    action: BOARD,
    fields: [field('name', 'Full name', 'text'), field('cv', 'Resume', 'file')],
    hidden: [],
    wire: [],
  };
  const input = { lead_id: lead.id, decision_id: decision, form, resume_evidence_id: resume };
  const p = await applications.prepare(handle, userId, input, { now });
  const say = (sha256: string) => me.call('POST', `${A}/packets/${p.id}/authorize`, { sha256 });
  expect(await say('0'.repeat(64))).toMatchObject({
    status: 409,
    body: { code: 'packet_replaced' },
  });
  const ok = await say(p.sha256);
  expect(ok.status).toBe(200);
  const seen = async () => (await me.call('GET', A)).body;
  expect((await seen()).packets[0].authorization.id).toBe(ok.body.id);
  await me.call('POST', `${A}/authorizations/${ok.body.id}/revoke`, {});
  expect((await seen()).packets[0].authorization).toBeNull();

  // An attempt that was left open is settled by what the owner heard, once.
  const again = (await say(p.sha256)).body.id as string;
  const deps = { now };
  const a = await applications.reserve(
    handle,
    userId,
    { authorization_id: again, per_day: 1 },
    deps,
  );
  const settle = (body: object) => me.call('POST', `${A}/attempts/${a.id}/settle`, body);
  const heard = {
    outcome: 'received',
    at: now().toISOString(),
    receipt_id: 'R-7',
    text: 'We have it.',
  };
  expect((await settle(heard)).status).toBe(409);
  await applications.begin(handle, userId, a.id, a.token, deps);
  await applications.settle(handle, userId, a.id, { state: 'unknown', because: 'x' }, deps);
  expect((await settle({ ...heard, at: '2026-12-20T00:00:00Z' })).body.code).toBe(
    'receipt_mismatch',
  );
  // The place for files fails right behind the confirmation. The entry stands, the file comes later.
  const file = vi.spyOn(applications, 'fileReceipt').mockRejectedValueOnce(new Error('full'));
  expect((await settle(heard)).body).toEqual({ state: 'acknowledged', receipt_filed: false });
  file.mockRestore();
  expect((await seen()).attempts[0].receipt_missing).toBe(true);
  const receipt = () => me.call('POST', `${A}/attempts/${a.id}/receipt`, {});
  const filed = (await receipt()).body;
  expect((await receipt()).body).toEqual(filed);
  expect((await seen()).attempts[0].receipt_missing).toBe(false);
  expect((await settle(heard)).status).toBe(409);
  expect((await seen()).attempts[0].receipt).toMatchObject({ via: 'message', receipt_id: 'R-7' });
  expect(net).not.toHaveBeenCalled();
  net.mockRestore();
});

it('refuses strangers and malformed requests', async () => {
  expect((await me.app.request(req(A))).status).toBe(401);
  const id = '11111111-1111-4111-8111-111111111111';
  expect((await me.call('POST', `${A}/packets/${id}/authorize`, {})).status).toBe(400);
  expect(
    (await me.call('POST', `${A}/packets/${id}/authorize`, { sha256: 'a'.repeat(64) })).status,
  ).toBe(404);
});
