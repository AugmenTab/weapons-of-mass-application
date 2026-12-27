import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FormField } from '@wma/shared/application';
import { applications as apps, ledger, verification } from '../src';
import { canonicalJson, sha256Hex } from '../src/ledger/util';
import { setupEnv, type TestEnv } from './helpers';
import { key } from './lead-fixture';
import { approveMore, nameFact, readyOwner } from './application-fixture';
import { BOARD } from './verification-fixture';

/** Everything is made up, and nothing here sends: these are the records around a sending. */
let env: TestEnv;
let root: string;
const at = (iso: string) => ({ now: () => new Date(iso) });
const T0 = at('2026-12-21T18:00:00Z');
const LATER = at('2026-12-21T18:30:00Z');
beforeAll(async () => {
  env = await setupEnv();
  root = mkdtempSync(join(tmpdir(), 'woma-apply-'));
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
const FORM = {
  url: `${BOARD}`,
  action: BOARD,
  fields: [field('name', 'Full name'), field('resume', 'Resume/CV', { type: 'file' })],
  hidden: [],
  wire: [],
};
async function ready() {
  const o = await env.makeTenant();
  const { lead, world: w, resume, decision } = await readyOwner(o, root, T0);
  const packet = await apps.prepare(
    o.handle,
    o.userId,
    { lead_id: lead.id, decision_id: decision, form: FORM, resume_evidence_id: resume },
    T0,
  );
  expect(packet.body.blocks).toEqual([]);
  const auth = await apps.authorize(
    o.handle,
    o.userId,
    packet.id,
    { sha256: packet.sha256, expires_at: '2026-12-22T18:00:00Z' },
    T0,
  );
  return { o, h: o.handle, u: o.userId, lead, w, resume, decision, packet, auth };
}
type Ready = Awaited<ReturnType<typeof ready>>;
const reserve = (r: Ready, d = T0, per_day = 5) =>
  apps.reserve(r.h, r.u, { authorization_id: r.auth.id, per_day }, d);
const approve = (r: Ready, d = T0) =>
  apps.authorize(
    r.h,
    r.u,
    r.packet.id,
    { sha256: r.packet.sha256, expires_at: '2026-12-22T18:00:00Z' },
    d,
  );
/** The word was used up by the attempt it was for. Only a new one sends again. */
const onlyAnew = async (r: Ready, d = T0) => {
  await expect(reserve(r, d)).rejects.toEqual(refused('not_authorized'));
  const { id } = await approve(r, d);
  expect(id).not.toBe(r.auth.id);
  await expect(reserve({ ...r, auth: { id } }, d)).resolves.toBeTruthy();
};
const receiptFor = (r: Ready, id: string, over: Partial<apps.Receipt> = {}): apps.Receipt => ({
  attempt_id: id,
  posting_key: r.packet.body.posting_key,
  destination: r.packet.body.destination,
  via: 'response',
  receipt_id: 'R-1001',
  at: '2026-12-21T18:00:05Z',
  text: 'Application received.',
  ...over,
});
const history = async (r: Ready) =>
  (await ledger.listLedgerActivities(r.h, r.u, { limit: 50 })).items.filter(
    (a) => a.kind === 'application',
  );
const refused = (code: string) => expect.objectContaining({ code });
const states = async (r: Ready) =>
  (await apps.listAttempts(r.h, r.u)).map((a) => a.events.map((e) => e.state));
const byHand = (r: Ready, url: string | null = r.packet.body.destination, h = r.h) =>
  ledger.recordActivity(
    h,
    r.u,
    {
      idempotency_key: key(),
      classification: { type: 'employment', variant: 'primary' },
      kind: 'application',
      new_organization: { display_name: 'Juniper Example' },
      facts: {
        occurred: { precision: 'date', date: '2026-12-20' },
        result: 'submitted',
        role_title: 'Tools Engineer',
        posting_url: url,
      },
    },
    T0,
  );

/** The same posting, of which only the provider and the number are known. */
const byNumber = (r: Ready, ats_job_id = '42') =>
  ledger.recordActivity(
    r.h,
    r.u,
    {
      idempotency_key: key(),
      classification: { type: 'employment', variant: 'primary' },
      kind: 'application',
      new_organization: { display_name: 'Juniper Example Holdings' },
      new_opportunity: { label: 'An engineer', ats: 'greenhouse', ats_job_id },
      facts: { occurred: { precision: 'date', date: '2026-12-20' }, result: 'submitted' },
    },
    T0,
  );

describe('one attempt from the owner’s word to the history', () => {
  it('is on record before anything leaves, and enters the history once with its receipt', async () => {
    const r = await ready();
    const a = await reserve(r);
    await apps.begin(r.h, r.u, a.id, a.token, T0);
    expect(await history(r)).toEqual([]);
    const done = { state: 'acknowledged' as const, receipt: receiptFor(r, a.id) };
    // Said twice at once, and again later.
    await Promise.all([1, 2].map(() => apps.settle(r.h, r.u, a.id, done, LATER)));
    await apps.settle(r.h, r.u, a.id, done, LATER);
    for (let i = 0; i < 2; i++) await apps.fileReceipt(r.h, r.u, root, a.id, LATER);

    const [entry, ...more] = await history(r);
    expect(more).toEqual([]);
    const full = await ledger.getActivityDetail(r.h, r.u, entry!.activity_id);
    expect(full.revisions).toHaveLength(1);
    expect(full.revisions[0]).toMatchObject({ actor: 'agent' });
    expect(JSON.stringify(full)).toContain('autonomous');
    expect(JSON.stringify(full)).toContain(r.auth.id);
    expect(full.evidence).toHaveLength(1);
    expect(await states(r)).toEqual([['reserved', 'sending', 'acknowledged']]);
    await expect(reserve(r, LATER)).rejects.toEqual(refused('already_tried'));
  });
  it('gives the posting to one of several workers', async () => {
    const r = await ready();
    const all = await Promise.allSettled([1, 2, 3, 4].map(() => reserve(r)));
    expect(all.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(await states(r)).toHaveLength(1);
  });
  it('lets either the worker or an entry by hand have it, never both', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await ready();
      const both = await Promise.allSettled([reserve(r), byHand(r)]);
      expect(both.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    }
  });
  it('waits for an entry by hand that is being saved, and then sees it', async () => {
    const r = await ready();
    let save = () => {};
    const saving = new Promise<void>((go) => (save = go));
    let entered = () => {};
    const isIn = new Promise<void>((go) => (entered = go));
    const hand = r.h.transaction(async (t) => {
      await byHand(r, undefined, t);
      entered();
      await saving;
    });
    await isIn;
    const worker = reserve(r);
    const early = await Promise.race([
      worker.then(() => 'reserved', String),
      new Promise((go) => setTimeout(() => go('waiting'), 300)),
    ]);
    save();
    await hand;
    expect(early).toBe('waiting');
    await expect(worker).rejects.toEqual(refused('already_applied'));
  });
});

describe('what was interrupted', () => {
  it('frees the posting when nothing had been entered', async () => {
    const r = await ready();
    const a = await reserve(r);
    expect(await apps.recover(r.h, r.u, T0)).toEqual([]);
    expect(await apps.recover(r.h, r.u, LATER)).toEqual([{ id: a.id, state: 'not_sent' }]);
    // The old worker comes back and may no longer send.
    await expect(apps.begin(r.h, r.u, a.id, a.token, LATER)).rejects.toEqual(
      refused('attempt_lost'),
    );
    await onlyAnew(r, LATER);
  });
  it('never sends again once it may have been sent, and takes a late receipt once', async () => {
    const r = await ready();
    const a = await reserve(r);
    await apps.begin(r.h, r.u, a.id, a.token, T0);
    expect(await apps.recover(r.h, r.u, LATER)).toEqual([{ id: a.id, state: 'unknown' }]);
    await expect(reserve(r, LATER)).rejects.toEqual(refused('already_tried'));
    const free = { state: 'not_sent' as const, because: 'x', no_request_left: true as const };
    await expect(apps.settle(r.h, r.u, a.id, free, LATER)).rejects.toEqual(refused('wrong_state'));
    expect(await history(r)).toEqual([]);
    await expect(byHand(r)).rejects.toMatchObject({ code: 'attempt_open' });

    const late = at('2026-12-24T09:00:00Z');
    const said = { via: 'message' as const, at: '2026-12-24T08:00:00Z' };
    for (const wrong of [
      { attempt_id: r.packet.id },
      { posting_key: 'greenhouse:other:1' },
      { destination: 'https://boards.greenhouse.io/juniper/jobs/43' },
      { at: '2026-12-21T17:00:00Z' },
    ])
      await expect(
        apps.settle(
          r.h,
          r.u,
          a.id,
          { state: 'acknowledged', receipt: receiptFor(r, a.id, { ...said, ...wrong }) },
          late,
        ),
      ).rejects.toEqual(refused('receipt_mismatch'));
    for (let i = 0; i < 2; i++)
      await apps.settle(
        r.h,
        r.u,
        a.id,
        { state: 'acknowledged', receipt: receiptFor(r, a.id, said) },
        late,
      );
    const [entry, ...more] = await history(r);
    // Dated when it was sent, not when the message came.
    expect([more.length, entry!.local_date]).toEqual([0, '2026-12-21']);
  });
  it('needs proof before it says that a begun attempt sent nothing', async () => {
    const r = await ready();
    const a = await reserve(r);
    await apps.begin(r.h, r.u, a.id, a.token, T0);
    const s = { state: 'not_sent' as const, because: 'the form changed' };
    await expect(apps.settle(r.h, r.u, a.id, s, T0)).rejects.toEqual(refused('wrong_state'));
    await apps.settle(r.h, r.u, a.id, { ...s, no_request_left: true }, T0);
    await onlyAnew(r);
  });
});

describe('what stops it before anything is entered', () => {
  const between = async (change: (r: Ready) => Promise<unknown>, code: string, d = T0) => {
    // Before it is reserved, and again between that and the first character.
    const early = await ready();
    await change(early);
    await expect(reserve(early, d)).rejects.toEqual(refused(code));
    const late = await ready();
    const a = await reserve(late);
    await change(late);
    await expect(apps.begin(late.h, late.u, a.id, a.token, d)).rejects.toEqual(refused(code));
    expect((await states(late))[0]).toEqual(['reserved']);
  };
  it('the owner takes the word back', () =>
    between((r) => apps.revoke(r.h, r.u, r.auth.id, T0), 'not_authorized'));
  it('the profile changes', () =>
    between(
      (r) => approveMore(r.o, T0, 'facts', [nameFact('Robin P. Placeholder')]),
      'profile_changed',
    ));
  it('the form changes', () =>
    between(async (r) => {
      const consent = field('ok', 'I agree to the terms', { type: 'checkbox' });
      const form = { ...FORM, fields: [...FORM.fields, consent] };
      const p = await apps.prepare(
        r.h,
        r.u,
        { lead_id: r.lead.id, decision_id: r.decision, form, resume_evidence_id: r.resume },
        T0,
      );
      expect(p.body.blocks.map((b) => b.code)).toEqual(['consent']);
      await expect(
        apps.authorize(
          r.h,
          r.u,
          p.id,
          { sha256: p.sha256, expires_at: '2027-01-01T00:00:00Z' },
          T0,
        ),
      ).rejects.toEqual(refused('packet_blocked'));
    }, 'packet_replaced'));
  it('the vacancy closes', () =>
    between(
      (r) =>
        verification.linkSource(r.h, r.u, r.lead.source, {
          opening_id: null,
          expected_opening_id: r.w.opening,
          reason: 'Not this one',
        }),
      'not_verified',
    ));
  it('the word runs out, or the day’s limit is reached', async () => {
    const r = await ready();
    await expect(reserve(r, at('2026-12-22T18:00:00Z'))).rejects.toEqual(refused('not_authorized'));
    await expect(reserve(r, T0, 0)).rejects.toEqual(refused('daily_limit'));
  });
  it('the owner applied already, by an entry that knows only the number', async () => {
    const r = await ready();
    await byNumber(r, '43');
    await byNumber(r);
    await expect(reserve(r)).rejects.toEqual(refused('already_applied'));
    const other = await ready();
    await byNumber(other, '43');
    await expect(reserve(other)).resolves.toBeTruthy();
  });
  it('an entry that knows only the number is refused while an attempt is open', async () => {
    const r = await ready();
    const a = await reserve(r);
    await expect(byNumber(r)).rejects.toMatchObject({ code: 'attempt_open' });
    await apps.begin(r.h, r.u, a.id, a.token, T0);
    await expect(byNumber(r)).rejects.toMatchObject({ code: 'attempt_open' });
    await byNumber(r, '43');
  });
  it('the owner applied already, with the address or without it', async () => {
    for (const url of [undefined, null]) {
      const r = await ready();
      await byHand(r, url);
      await expect(reserve(r)).rejects.toEqual(refused('already_applied'));
    }
  });
});

describe('one word for one attempt', () => {
  it('is the same word when it is said twice, and gone when it is taken back once', async () => {
    const r = await ready();
    const all = await Promise.all([approve(r), approve(r), approve(r)]);
    expect(new Set([r.auth.id, ...all.map((x) => x.id)]).size).toBe(1);
    // A second live word from before this rule goes with the first as well.
    await env.owner.query(
      `insert into application_authorizations (tenant_id, user_id, packet_id, expires_at)
       values ($1, $2, $3, '2026-12-22T19:00:00Z')`,
      [r.h.tenantId, r.u, r.packet.id],
    );
    await apps.revoke(r.h, r.u, r.auth.id, T0);
    expect((await apps.listPackets(r.h, r.u, T0))[0]!.authorization).toBeNull();
    const { rows } = await env.owner.query<{ id: string }>(
      'select id from application_authorizations where tenant_id = $1',
      [r.h.tenantId],
    );
    expect(rows).toHaveLength(2);
    for (const auth of rows)
      await expect(reserve({ ...r, auth })).rejects.toEqual(refused('not_authorized'));
  });
  it('is not offered again once an attempt used it', async () => {
    const r = await ready();
    const a = await reserve(r);
    await apps.settle(r.h, r.u, a.id, { state: 'not_sent', because: 'x' }, T0);
    expect((await apps.listPackets(r.h, r.u, T0))[0]!.authorization).toBeNull();
    await onlyAnew(r);
  });
});

describe('a packet of an earlier version', () => {
  it('is listed, and can neither be approved nor sent until it is prepared again', async () => {
    const r = await ready();
    // As 4500da5 stored it, with an approval that still holds.
    const { url, action, fields, sha256 } = r.packet.body.form;
    const form = { url, action, fields, sha256 };
    const body = { ...r.packet.body, schema: 'woma.packet/1', form };
    const { rows } = await env.owner.query<{ sha256: string }>(
      'update application_packets set body = $2, sha256 = $3 where id = $1 returning sha256',
      [r.packet.id, body, sha256Hex(canonicalJson(body))],
    );
    const [seen] = await apps.listPackets(r.h, r.u, T0);
    expect(seen).toMatchObject({ id: r.packet.id, outdated: true, authorization: null });
    await expect(reserve(r)).rejects.toEqual(refused('packet_outdated'));
    await expect(
      apps.authorize(
        r.h,
        r.u,
        r.packet.id,
        { sha256: rows[0]!.sha256, expires_at: '2026-12-22T18:00:00Z' },
        T0,
      ),
    ).rejects.toEqual(refused('packet_outdated'));
    const next = await apps.prepare(
      r.h,
      r.u,
      { lead_id: r.lead.id, decision_id: r.decision, form: FORM, resume_evidence_id: r.resume },
      T0,
    );
    expect(next).toMatchObject({ revision: 2, outdated: false });
  });
});

describe('the form belongs to the decision it was opened for', () => {
  const again = (r: Ready, over: object = {}) =>
    apps.prepare(
      r.h,
      r.u,
      {
        lead_id: r.lead.id,
        decision_id: r.decision,
        form: FORM,
        resume_evidence_id: r.resume,
        ...over,
      },
      T0,
    );
  it('refuses when another decision stands by the time the form was read', async () => {
    const r = await ready();
    await approveMore(r.o, T0, 'facts', [nameFact('Robin P. Placeholder')]);
    const next = await verification.verify(r.h, r.u, r.lead.id, T0);
    expect(next.standing).toBe('verified');
    await expect(again(r)).rejects.toEqual(refused('decision_changed'));
    await expect(again(r, { decision_id: next.id })).resolves.toMatchObject({ revision: 2 });
  });
  it('refuses the form of another posting, and one that sends to another site', async () => {
    const r = await ready();
    const other = BOARD.replace('/42', '/43');
    for (const form of [
      { ...FORM, url: other, action: other },
      { ...FORM, action: 'https://elsewhere.example.net/' },
      // Only where it sends to differs, on the same site.
      { ...FORM, action: other },
    ])
      await expect(again(r, { form })).rejects.toEqual(refused('other_form'));
  });
});

describe('an entry that becomes the posting of an open attempt', () => {
  const by = {
    classification: { type: 'employment' as const, variant: 'primary' as const },
    kind: 'application' as const,
  };
  const occurred = { precision: 'date' as const, date: '2026-12-20' };
  /** An opening the owner wrote down before, known by its number, with an interview and no more. */
  const openingOf = async (r: Ready, ats_job_id: string) => {
    const made = await ledger.recordActivity(
      r.h,
      r.u,
      {
        ...by,
        idempotency_key: key(),
        new_organization: { display_name: 'Juniper Example Holdings' },
        new_opportunity: { label: 'An engineer', ats: 'greenhouse', ats_job_id },
        facts: { occurred, result: 'submitted' },
      },
      T0,
    );
    await ledger.voidActivity(
      r.h,
      r.u,
      made.activity_id,
      { idempotency_key: key(), expected_revision: 1, reason: 'Never sent' },
      T0,
    );
    return made;
  };
  const enter = (r: Ready, over: object) =>
    ledger.recordActivity(
      r.h,
      r.u,
      { ...by, idempotency_key: key(), facts: { occurred, result: 'submitted' }, ...over },
      T0,
    );
  const count = async (r: Ready) =>
    (await env.owner.query('select 1 from ledger_events where tenant_id = $1', [r.h.tenantId]))
      .rowCount;
  const openTo = async (r: Ready, state: 'sending' | 'unknown') => {
    const a = await reserve(r);
    await apps.begin(r.h, r.u, a.id, a.token, T0);
    if (state === 'unknown') await apps.recover(r.h, r.u, LATER);
  };
  it.each(['sending', 'unknown'] as const)(
    'is refused through an existing opening while it is %s',
    async (state) => {
      const r = await ready();
      const [same, other] = [await openingOf(r, '42'), await openingOf(r, '43')];
      await openTo(r, state);
      const n = await count(r);
      for (const over of [
        { opportunity_id: same.opportunity_id, duplicate_decision: { confirm_new: true } },
        { subject_id: same.subject_id },
      ])
        await expect(enter(r, over)).rejects.toMatchObject({ code: 'attempt_open' });
      // Undone altogether.
      expect(await count(r)).toBe(n);
      await enter(r, { opportunity_id: other.opportunity_id });
    },
  );
  it('is refused when it comes back or is corrected into it', async () => {
    const r = await ready();
    const [same, other] = [await openingOf(r, '42'), await openingOf(r, '43')];
    const plain = await enter(r, {
      new_opportunity: { label: 'Something else' },
      new_organization: { display_name: 'Someone Else Example' },
    });
    await openTo(r, 'unknown');
    const change = (reason: string, expected_revision: number) => ({
      idempotency_key: key(),
      expected_revision,
      reason,
    });
    const open = { code: 'attempt_open' };
    await expect(
      ledger.restoreActivity(r.h, r.u, same.activity_id, change('Back', 2), T0),
    ).rejects.toMatchObject(open);
    await ledger.restoreActivity(r.h, r.u, other.activity_id, change('Back', 2), T0);
    const to = (posting_url: string, revision: number) =>
      ledger.correctActivity(
        r.h,
        r.u,
        plain.activity_id,
        { ...change('The address', revision), changes: { posting_url } },
        T0,
      );
    await expect(to(BOARD, 1)).rejects.toMatchObject(open);
    await to(BOARD.replace('/42', '/43'), 1);
  });
  it('is refused by its role when it names no posting', async () => {
    const r = await ready();
    await openTo(r, 'unknown');
    await expect(byHand(r, null)).rejects.toMatchObject({ code: 'attempt_open' });
  });
});

describe('a receipt that was not filed', () => {
  const received = async () => {
    const r = await ready();
    const a = await reserve(r);
    await apps.begin(r.h, r.u, a.id, a.token, T0);
    await apps.settle(
      r.h,
      r.u,
      a.id,
      { state: 'acknowledged', receipt: receiptFor(r, a.id) },
      LATER,
    );
    return { r, a };
  };
  const evidence = async (r: Ready) => {
    const [entry, ...more] = await history(r);
    expect(more).toEqual([]);
    return (await ledger.getActivityDetail(r.h, r.u, entry!.activity_id)).evidence;
  };
  const files = async (r: Ready) =>
    (
      await env.owner.query(
        "select 1 from ledger_evidence where tenant_id = $1 and label = 'receipt'",
        [r.h.tenantId],
      )
    ).rowCount;
  const missing = async (r: Ready) => (await apps.listAttempts(r.h, r.u))[0]!.receipt_missing;

  it('is filed later, once, after a break right behind the confirmation', async () => {
    const { r, a } = await received();
    expect([await evidence(r), await missing(r)]).toEqual([[], true]);
    expect(await apps.fileMissingReceipts(r.h, r.u, root, LATER)).toEqual([
      { id: a.id, filed: true },
    ]);
    expect(await apps.fileMissingReceipts(r.h, r.u, root, LATER)).toEqual([]);
    expect([(await evidence(r)).length, await files(r), await missing(r)]).toEqual([1, 1, false]);
  });
  it('is linked later, once, after a break behind the file', async () => {
    const { r } = await received();
    // The third transaction is the one that links it.
    let n = 0;
    const dying = new Proxy(r.h, {
      get: (t, k) => {
        if (k === 'run' && ++n === 3) throw new Error('gone');
        return Reflect.get(t, k) as unknown;
      },
    });
    const [a] = await apps.listAttempts(r.h, r.u);
    await expect(apps.fileReceipt(dying, r.u, root, a!.id, LATER)).rejects.toThrow('gone');
    expect([await files(r), await evidence(r), await missing(r)]).toEqual([1, [], true]);
    // An earlier version may have worded that file differently. It is still the one to link.
    await env.owner.query(
      "update ledger_requests set request_hash = 'other' where tenant_id = $1 and key like '%.receipt'",
      [r.h.tenantId],
    );
    await Promise.all([1, 2].map(() => apps.fileMissingReceipts(r.h, r.u, root, LATER)));
    expect([(await evidence(r)).length, await files(r), await missing(r)]).toEqual([1, 1, false]);
    expect(await states(r)).toHaveLength(1);
  });
  it('says who gave the confirmation', async () => {
    for (const [via, says] of [
      ['response', 'what the receiving site answered'],
      ['message', 'You entered this message'],
    ] as const) {
      const r = await ready();
      const a = await reserve(r);
      await apps.begin(r.h, r.u, a.id, a.token, T0);
      const receipt = receiptFor(r, a.id, { via });
      await apps.settle(r.h, r.u, a.id, { state: 'acknowledged', receipt }, LATER);
      await apps.fileReceipt(r.h, r.u, root, a.id, LATER);
      expect(JSON.stringify(await evidence(r))).toContain(says);
    }
  });
});

it('keeps another owner’s attempts out of reach', async () => {
  const r = await ready();
  const a = await reserve(r);
  const other = await env.makeTenant();
  await expect(apps.begin(other.handle, other.userId, a.id, a.token, T0)).rejects.toThrow();
  expect(await apps.listAttempts(other.handle, other.userId)).toEqual([]);
});

it('lets the app change the state of an attempt and withdraw a word, and nothing that was said', async () => {
  const { rows } = await env.owner.query<{ t: string; c: string }>(
    `select c.table_name t, c.column_name c from information_schema.columns c
      where c.table_schema = 'public' and c.table_name in
        ('application_packets','application_authorizations','application_attempts','application_events')
        and has_column_privilege('wma_app', c.table_name, c.column_name, 'UPDATE')
      order by 1, 2`,
  );
  expect(rows.map((r) => `${r.t}.${r.c}`)).toEqual([
    'application_attempts.activity_id',
    'application_attempts.lease_token',
    'application_attempts.lease_until',
    'application_attempts.receipt',
    'application_attempts.sending_at',
    'application_attempts.settled_at',
    'application_attempts.state',
    'application_authorizations.revoked_at',
  ]);
  const gone = await env.owner.query<{ d: boolean }>(
    `select bool_or(has_table_privilege('wma_app', t, 'DELETE') or has_table_privilege('wma_app', t, 'TRUNCATE')) d
       from unnest(array['application_packets','application_authorizations','application_attempts','application_events']) t`,
  );
  expect(gone.rows[0]!.d).toBe(false);
});
