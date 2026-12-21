import { randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RecordActivityRequest } from '@wma/shared';
import { ledger } from '../src';
import { pgErrorMessage, setupEnv, type TestEnv } from './helpers';

let env: TestEnv;
let A: Awaited<ReturnType<TestEnv['makeTenant']>>;
let B: Awaited<ReturnType<TestEnv['makeTenant']>>;
const root = mkdtempSync(join(tmpdir(), 'woma-evidence-'));
const deps = { now: () => new Date('2026-12-21T15:00:00Z') };
const k = () => `req-${randomUUID()}`;

beforeAll(async () => {
  env = await setupEnv();
  A = await env.makeTenant();
  B = await env.makeTenant();
});
afterAll(async () => {
  await env.cleanup();
  rmSync(root, { recursive: true, force: true });
});

const body = (s: string | Buffer) => Readable.from([Buffer.from(s)]);
const err = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    return e as Error & { code?: string; issues?: { code: string }[] };
  }
};

async function upload(
  t: typeof A,
  bytes: string | Buffer,
  over: Partial<{
    domain: 'employment' | 'commercial';
    type: string;
    name: string;
    redaction_of: string;
    label: string;
  }> = {},
) {
  const staged = await ledger.stageEvidence(root, body(bytes), over.type ?? 'text/plain');
  return ledger.createEvidence(
    t.handle,
    t.userId,
    root,
    staged,
    {
      idempotency_key: k(),
      domain: over.domain ?? 'employment',
      label: (over.label ?? 'receipt') as never,
      display_name: over.name ?? 'receipt.txt',
      redaction_of: over.redaction_of ?? null,
    },
    deps,
  );
}

async function activity(t: typeof A, over: Partial<RecordActivityRequest> = {}) {
  return ledger.recordActivity(
    t.handle,
    t.userId,
    {
      idempotency_key: k(),
      classification: { type: 'employment', variant: 'primary' },
      kind: 'application',
      new_organization: { display_name: 'Acorn Example' },
      new_opportunity: { role_title: 'Backend Engineer' },
      duplicate_decision: { confirm_new: true },
      facts: { occurred: { precision: 'date', date: '2026-12-13' }, result: 'submitted' },
      ...over,
    },
    deps,
  );
}

const link = (
  t: typeof A,
  activityId: string,
  evidenceId: string,
  purpose: 'confirmation' | 'supporting' = 'confirmation',
  attestation: string | null = 'Shows the submission receipt',
) =>
  ledger.linkEvidence(
    t.handle,
    t.userId,
    activityId,
    { idempotency_key: k(), evidence_id: evidenceId, purpose, attestation },
    deps,
  );

const stagingEmpty = () =>
  !existsSync(join(root, '.staging')) || readdirSync(join(root, '.staging')).length === 0;

describe('evidence storage (01-E)', () => {
  it('stores, deduplicates per owner, links deliberately and keeps domains apart', async () => {
    const app = await activity(A);
    const r1 = await upload(A, 'Synthetic receipt: application received.\n');
    expect(r1).toMatchObject({
      media_type: 'text/plain',
      display_name: 'receipt.txt',
      deduplicated: false,
    });
    // Uploading the same bytes again is one physical copy, two artifacts.
    const r2 = await upload(A, 'Synthetic receipt: application received.\n');
    expect(r2.deduplicated).toBe(true);
    expect(r2.evidence_id).not.toBe(r1.evidence_id);
    const blobs = await env.owner.query(
      'select count(*)::int as n from ledger_blobs where tenant_id = $1',
      [A.id],
    );
    expect(blobs.rows[0].n).toBe(1);
    // An upload alone links nothing; a confirmation link needs an attestation.
    expect((await ledger.readLedger(A.handle, A.userId)).rows[0]!.evidence).toEqual([]);
    expect(
      (await err(link(A, app.activity_id, r1.evidence_id, 'confirmation', null)))?.issues?.map(
        (i) => i.code,
      ),
    ).toEqual(['attestation_required']);
    const cursorBefore = (await ledger.readLedger(A.handle, A.userId)).cursor;
    await link(A, app.activity_id, r1.evidence_id);
    const now = (await ledger.readLedger(A.handle, A.userId)).rows[0]!;
    expect(now.evidence.map((e) => [e.purpose, e.label, e.blob_state])).toEqual([
      ['confirmation', 'receipt', 'available'],
    ]);
    // Evidence added later is a dated association: the earlier snapshot did not acquire it.
    expect(
      (await ledger.readLedger(A.handle, A.userId, { cursor: cursorBefore })).rows[0]!.evidence,
    ).toEqual([]);
    // Same bytes as a commercial artifact: separate association history, shared blob.
    const prop = await activity(A, {
      classification: { type: 'consulting', variant: null },
      kind: 'proposal',
      new_opportunity: { label: 'Advisory' },
      duplicate_decision: null,
      facts: { occurred: { precision: 'date', date: '2026-12-14' }, result: 'submitted' },
    });
    const c1 = await upload(A, 'Synthetic receipt: application received.\n', {
      domain: 'commercial',
    });
    expect(c1.deduplicated).toBe(true);
    expect(
      (await err(link(A, app.activity_id, c1.evidence_id)))?.issues?.map((i) => i.code),
    ).toEqual(['cross_domain']);
    expect(
      (await err(link(A, prop.activity_id, r1.evidence_id)))?.issues?.map((i) => i.code),
    ).toEqual(['cross_domain']);
    await link(A, prop.activity_id, c1.evidence_id, 'supporting', null);
    // A forged cross-domain link is refused by the database as well.
    expect(
      await pgErrorMessage(
        A.handle.run((tx) =>
          tx.execute(
            `insert into ledger_evidence_links (tenant_id, user_id, evidence_id, activity_id, domain, purpose, linked_at) values ('${A.id}', '${A.userId}', '${c1.evidence_id}', '${app.activity_id}', 'commercial', 'supporting', now())`,
          ),
        ),
      ),
    ).toMatch(/foreign key/);
    // Download returns the original bytes for the owner only.
    const file = await ledger.openEvidence(A.handle, A.userId, root, r1.evidence_id, deps);
    const chunks: Buffer[] = [];
    for await (const c of file.stream) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).toString()).toBe('Synthetic receipt: application received.\n');
    expect(
      await err(ledger.openEvidence(B.handle, B.userId, root, r1.evidence_id, deps)),
    ).toBeInstanceOf(ledger.LedgerNotFoundError);
    const bApp = await activity(B);
    expect(await err(link(B, bApp.activity_id, r1.evidence_id))).toBeInstanceOf(
      ledger.LedgerNotFoundError,
    );
    expect(await err(link(A, bApp.activity_id, r1.evidence_id))).toBeInstanceOf(
      ledger.LedgerNotFoundError,
    );
  });

  it('refuses invalid, active, mismatched, empty and oversized files, leaving nothing staged', async () => {
    const cases: Array<[string | Buffer, string, string]> = [
      ['<!DOCTYPE html><script>alert(1)</script>', 'text/plain', 'active_content'],
      ['<svg onload="x"/>', 'text/plain', 'active_content'],
      [
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]),
        'application/pdf',
        'type_mismatch',
      ],
      ['%PDF-1.4 fake', 'image/png', 'type_mismatch'],
      ['plain', 'text/html', 'unsupported_type'],
      [Buffer.from([0x41, 0x00, 0x42]), 'text/plain', 'type_mismatch'],
      ['', 'text/plain', 'empty'],
      ['just words, no headers', 'message/rfc822', 'type_mismatch'],
    ];
    for (const [bytes, type, code] of cases) {
      const e = await err(ledger.stageEvidence(root, body(bytes), type));
      expect(e, `${type} ${code}`).toBeInstanceOf(ledger.EvidenceRejectedError);
      expect(e?.code).toBe(code);
    }
    const big = await err(
      ledger.stageEvidence(
        root,
        Readable.from([Buffer.alloc(600), Buffer.alloc(600)]),
        'text/plain',
        1000,
      ),
    );
    expect(big?.code).toBe('too_large');
    expect(stagingEmpty()).toBe(true);
    // Accepted kinds.
    expect(
      (await ledger.stageEvidence(root, body('%PDF-1.4\n%synthetic\n'), 'application/pdf'))
        .mediaType,
    ).toBe('application/pdf');
    expect(
      (
        await ledger.stageEvidence(
          root,
          body('From: a@example.test\nSubject: Received\n\nThanks'),
          'message/rfc822',
        )
      ).mediaType,
    ).toBe('message/rfc822');
    rmSync(join(root, '.staging'), { recursive: true, force: true });
  });

  it('a failed database write removes the promoted file; replay is idempotent', async () => {
    const t = await env.makeTenant();
    const foreign = await upload(A, `foreign ${randomUUID()}`);
    const staged = await ledger.stageEvidence(
      root,
      body(`will fail ${randomUUID()}`),
      'text/plain',
    );
    const e = await err(
      ledger.createEvidence(
        t.handle,
        t.userId,
        root,
        staged,
        {
          idempotency_key: k(),
          domain: 'employment',
          label: 'receipt',
          display_name: 'x.txt',
          redaction_of: foreign.evidence_id,
        },
        deps,
      ),
    );
    expect(e).toBeInstanceOf(ledger.LedgerNotFoundError);
    expect(existsSync(join(root, 'ledger', t.id, staged.sha256.slice(0, 2), staged.sha256))).toBe(
      false,
    );
    expect(stagingEmpty()).toBe(true);
    // Same key, same file: replayed result, no second artifact.
    const key = k();
    const s1 = await ledger.stageEvidence(root, body('replay me'), 'text/plain');
    const a = await ledger.createEvidence(
      t.handle,
      t.userId,
      root,
      s1,
      { idempotency_key: key, domain: 'employment', label: 'receipt', display_name: 'r.txt' },
      deps,
    );
    const s2 = await ledger.stageEvidence(root, body('replay me'), 'text/plain');
    const b = await ledger.createEvidence(
      t.handle,
      t.userId,
      root,
      s2,
      { idempotency_key: key, domain: 'employment', label: 'receipt', display_name: 'r.txt' },
      deps,
    );
    expect(b).toMatchObject({ evidence_id: a.evidence_id, replayed: true });
    const n = await env.owner.query(
      'select count(*)::int as n from ledger_evidence where tenant_id = $1',
      [t.id],
    );
    expect(n.rows[0].n).toBe(1);
  });

  it('a redacted copy is a second, separately linked artifact in the same history', async () => {
    const t = await env.makeTenant();
    const app = await activity(t);
    const orig = await upload(t, 'Receipt with account 12345');
    const red = await upload(t, 'Receipt with account [redacted]', {
      redaction_of: orig.evidence_id,
      name: 'receipt-redacted.txt',
    });
    await link(t, app.activity_id, red.evidence_id);
    const ev = (await ledger.readLedger(t.handle, t.userId)).rows[0]!.evidence;
    expect(ev.map((e) => [e.evidence_id, e.redaction_of])).toEqual([
      [red.evidence_id, orig.evidence_id],
    ]);
    const crossDomain = await err(
      upload(t, 'commercial redaction', { domain: 'commercial', redaction_of: orig.evidence_id }),
    );
    expect((crossDomain as { issues?: { code: string }[] })?.issues?.map((i) => i.code)).toEqual([
      'cross_domain',
    ]);
  });

  it('unlinking keeps history and the blob; missing and damaged files are reported, nothing is deleted', async () => {
    const t = await env.makeTenant();
    const app = await activity(t);
    const keep = await upload(t, 'kept receipt');
    const gone = await upload(t, 'missing receipt');
    const bad = await upload(t, 'damaged receipt');
    const l = await link(t, app.activity_id, keep.evidence_id);
    await link(t, app.activity_id, gone.evidence_id, 'supporting', null);
    const cursor = (await ledger.readLedger(t.handle, t.userId)).cursor;
    await ledger.unlinkEvidence(t.handle, t.userId, l.link_id, 'Wrong file', deps);
    expect(
      await err(ledger.unlinkEvidence(t.handle, t.userId, l.link_id, 'Again', deps)),
    ).toBeInstanceOf(ledger.LedgerConflictError);
    expect(
      await pgErrorMessage(
        t.handle.run((tx) =>
          tx.execute(
            `update ledger_evidence_links set removed_reason = 'x' where id = '${l.link_id}'`,
          ),
        ),
      ),
    ).toMatch(/cannot change/);
    expect(
      (await ledger.readLedger(t.handle, t.userId)).rows[0]!.evidence.map((e) => e.evidence_id),
    ).toEqual([gone.evidence_id]);
    expect(
      (await ledger.readLedger(t.handle, t.userId, { cursor })).rows[0]!.evidence.map(
        (e) => e.evidence_id,
      ),
    ).toEqual([keep.evidence_id, gone.evidence_id]);
    const path = (sha: string) => join(root, 'ledger', t.id, sha.slice(0, 2), sha);
    expect(existsSync(path(keep.sha256))).toBe(true);
    rmSync(path(gone.sha256));
    writeFileSync(path(bad.sha256), 'tampered receipt');
    mkdirSync(join(root, 'ledger', t.id, 'ff'), { recursive: true });
    writeFileSync(join(root, 'ledger', t.id, 'ff', 'f'.repeat(64)), 'stray');
    expect(
      await err(ledger.openEvidence(t.handle, t.userId, root, gone.evidence_id, deps)),
    ).toBeInstanceOf(ledger.LedgerNotFoundError);
    const rep = await ledger.reconcileEvidence(t.handle, t.userId, root, deps);
    expect(rep).toMatchObject({ checked: 3, available: 1 });
    expect(rep.missing.map((m) => m.sha256)).toEqual([gone.sha256]);
    expect(rep.damaged.map((m) => m.sha256)).toEqual([bad.sha256]);
    expect(rep.unreferenced_files).toEqual([`ledger/${t.id}/ff/${'f'.repeat(64)}`]);
    expect(existsSync(path(keep.sha256)) && existsSync(path(bad.sha256))).toBe(true);
    const states = (await ledger.readLedger(t.handle, t.userId)).rows[0]!.evidence.map(
      (e) => e.blob_state,
    );
    expect(states).toEqual(['missing']);
  });

  it('refuses a store whose tenant folder is a link to somewhere else', async () => {
    const t = await env.makeTenant();
    const outside = mkdtempSync(join(tmpdir(), 'woma-outside-'));
    mkdirSync(join(root, 'ledger'), { recursive: true });
    symlinkSync(outside, join(root, 'ledger', t.id));
    const e = await err(upload(t, 'escape attempt'));
    expect(e?.message).toMatch(/link/);
    expect(readdirSync(outside)).toEqual([]);
    rmSync(outside, { recursive: true, force: true });
  });
});
