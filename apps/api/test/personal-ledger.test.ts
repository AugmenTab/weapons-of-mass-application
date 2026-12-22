import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, type Db } from '@wma/db';
import {
  createScratchDatabase,
  hashOwnerSecret,
  newOwnerSecret,
  provisionLocalOwner,
  type ScratchDatabase,
} from '@wma/db/ops';
import { createPersonalApp } from '../src/personal/app';
import { ORIGIN, recordRuntime, req, testOwnerUrl } from './personal-support';

let scratch: ScratchDatabase;
let db: Db;
let owner: pg.Pool;
let cookie: string;
let app: ReturnType<typeof createPersonalApp>;
const files = mkdtempSync(join(tmpdir(), 'woma-api-ledger-'));
const k = () => `req-${randomUUID()}`;

beforeAll(async () => {
  scratch = await createScratchDatabase(testOwnerUrl);
  db = createDb(scratch.appUrl);
  owner = new pg.Pool({ connectionString: scratch.ownerUrl });
  const secret = newOwnerSecret();
  await provisionLocalOwner(scratch.ownerUrl, { secretHash: hashOwnerSecret(secret) });
  app = createPersonalApp({
    db,
    runtime: recordRuntime(),
    origins: [ORIGIN],
    now: () => new Date('2026-12-21T16:00:00Z'),
    filesDir: files,
  });
  const res = await app.request(req('/auth/local/signin', { method: 'POST', body: { secret } }));
  cookie = res.headers
    .getSetCookie()
    .find((c) => c.startsWith('wma_session='))!
    .split(';')[0]!;
}, 60_000);
afterAll(async () => {
  await db.close();
  await owner.end();
  await scratch.drop();
  rmSync(files, { recursive: true, force: true });
});

const call = (path: string, init: Parameters<typeof req>[1] = {}) =>
  app.request(req(path, { cookie, ...init }));

const application = (over: Record<string, unknown> = {}) => ({
  idempotency_key: k(),
  classification: { type: 'employment', variant: 'primary' },
  kind: 'application',
  new_organization: { display_name: 'Acorn Example' },
  new_opportunity: {
    role_title: 'Backend Engineer',
    url: 'https://acorn.example/jobs/101?utm_source=demo',
  },
  facts: {
    occurred: { precision: 'date', date: '2026-12-13' },
    result: 'submitted',
    method: 'online',
  },
  ...over,
});

function upload(body: string | Uint8Array, type: string, q: Record<string, string> = {}) {
  const params = new URLSearchParams({
    idempotency_key: k(),
    domain: 'employment',
    label: 'receipt',
    name: 'receipt.txt',
    ...q,
  });
  return app.request(
    new Request(`${ORIGIN}/api/ledger/evidence?${params}`, {
      method: 'POST',
      headers: { host: '127.0.0.1:4317', origin: ORIGIN, cookie, 'content-type': type },
      body,
    }),
  );
}

describe('/api/ledger (01-A, 01-C, 01-E)', () => {
  it('requires the owner session and same-origin writes', async () => {
    expect((await app.request(req('/api/ledger/activities'))).status).toBe(401);
    const cross = await app.request(
      req('/api/ledger/activities', {
        method: 'POST',
        cookie,
        body: application(),
        headers: { origin: 'https://evil.example' },
      }),
    );
    expect(cross.status).toBe(403);
    expect(
      Number((await owner.query('select count(*) from ledger_activities')).rows[0].count),
    ).toBe(0);
  });

  it('records, replays, lists, shows detail; validation answers near the field', async () => {
    const body = application();
    const first = await call('/api/ledger/activities', { method: 'POST', body });
    expect(first.status).toBe(201);
    const r = (await first.json()) as { activity_id: string; warnings: Array<{ code: string }> };
    expect(r.warnings.map((w) => w.code)).toEqual(['no_receipt']);
    const again = await call('/api/ledger/activities', { method: 'POST', body });
    expect(again.status).toBe(200);
    expect(((await again.json()) as { replayed: boolean }).replayed).toBe(true);
    const list = (await (await call('/api/ledger/activities?domain=employment')).json()) as {
      items: Array<{ activity_id: string; missing: string[] }>;
    };
    expect(list.items.map((i) => i.activity_id)).toEqual([r.activity_id]);
    expect(list.items[0]!.missing).toEqual(['receipt']);
    const detail = (await (await call(`/api/ledger/activities/${r.activity_id}`)).json()) as {
      revisions: unknown[];
      opportunity: { source_url: string };
    };
    expect(detail.revisions).toHaveLength(1);
    expect(detail.opportunity.source_url).toBe('https://acorn.example/jobs/101?utm_source=demo');

    const bad = await call('/api/ledger/activities', {
      method: 'POST',
      body: application({ classification: { type: 'consulting', variant: null } }),
    });
    expect(bad.status).toBe(422);
    expect(
      ((await bad.json()) as { issues: Array<{ field: string; code: string }> }).issues,
    ).toEqual([expect.objectContaining({ field: 'kind', code: 'kind_not_allowed' })]);
    const shape = await call('/api/ledger/activities', {
      method: 'POST',
      body: { ...application(), kind: 'quote' },
    });
    expect(shape.status).toBe(400);
    const notJson = await app.request(
      new Request(`${ORIGIN}/api/ledger/activities`, {
        method: 'POST',
        headers: {
          host: '127.0.0.1:4317',
          origin: ORIGIN,
          cookie,
          'content-type': 'application/json',
        },
        body: '{',
      }),
    );
    expect(notJson.status).toBe(400);
    expect((await call('/api/ledger/activities/not-a-uuid')).status).toBe(400);
    expect((await call(`/api/ledger/activities/${randomUUID()}`)).status).toBe(404);
    const dup = await call('/api/ledger/activities', {
      method: 'POST',
      body: application({
        new_opportunity: { role_title: 'Backend Engineer', url: 'https://acorn.example/jobs/101' },
      }),
    });
    expect(dup.status).toBe(409);
    expect(((await dup.json()) as { code: string }).code).toBe('possible_duplicate');
  });

  it('stale corrections answer 409 with the current values', async () => {
    const r = (await (
      await call('/api/ledger/activities', {
        method: 'POST',
        body: application({ new_opportunity: { role_title: 'Other role' } }),
      })
    ).json()) as { activity_id: string };
    const fix = (expected: number) =>
      call(`/api/ledger/activities/${r.activity_id}/corrections`, {
        method: 'POST',
        body: {
          idempotency_key: k(),
          expected_revision: expected,
          reason: 'Wrong date',
          changes: { occurred: { precision: 'date', date: '2026-12-12' } },
        },
      });
    expect((await fix(1)).status).toBe(200);
    const stale = await fix(1);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      code: 'stale_revision',
      detail: { current_revision: 2, current: { occurred: { date: '2026-12-12' } } },
    });
    const voided = await call(`/api/ledger/activities/${r.activity_id}/void`, {
      method: 'POST',
      body: { idempotency_key: k(), expected_revision: 2, reason: 'Duplicate entry' },
    });
    expect(voided.status).toBe(200);
    const restored = await call(`/api/ledger/activities/${r.activity_id}/restore`, {
      method: 'POST',
      body: { idempotency_key: k(), expected_revision: 3, reason: 'Not a duplicate after all' },
    });
    expect((await restored.json()) as { revision: number; voided: boolean }).toMatchObject({
      revision: 4,
      voided: false,
    });
  });

  it('uploads inert evidence, links it deliberately and serves it as an attachment', async () => {
    const r = (await (
      await call('/api/ledger/activities', {
        method: 'POST',
        body: application({ new_opportunity: { role_title: 'Evidence role' } }),
      })
    ).json()) as { activity_id: string };
    const up = await upload('Synthetic receipt for A02.\n', 'text/plain', {
      name: '../../etc/receipt "A02".txt',
    });
    expect(up.status).toBe(201);
    const ev = (await up.json()) as { evidence_id: string; display_name: string };
    expect(ev.display_name).toBe('receipt A02.txt');
    const link = await call(`/api/ledger/activities/${r.activity_id}/evidence`, {
      method: 'POST',
      body: {
        idempotency_key: k(),
        evidence_id: ev.evidence_id,
        purpose: 'confirmation',
        attestation: 'Employer receipt',
      },
    });
    expect(link.status).toBe(201);
    const dl = await call(`/api/ledger/evidence/${ev.evidence_id}/download`);
    expect(dl.status).toBe(200);
    expect(await dl.text()).toBe('Synthetic receipt for A02.\n');
    expect(dl.headers.get('content-disposition')).toMatch(
      /^attachment; filename="receipt A02\.txt"/,
    );
    expect(dl.headers.get('x-content-type-options')).toBe('nosniff');
    expect(dl.headers.get('cache-control')).toBe('private, no-store');
    expect(dl.headers.get('content-security-policy')).toContain('sandbox');
    // Refusals: markup, mismatched content, oversized body.
    expect((await upload('<html><body>x</body></html>', 'text/plain')).status).toBe(415);
    expect((await upload('%PDF-1.4', 'image/png')).status).toBe(415);
    process.env.WMA_EVIDENCE_MAX_BYTES = '64';
    try {
      const big = await upload('x'.repeat(200), 'text/plain');
      expect(big.status).toBe(413);
    } finally {
      delete process.env.WMA_EVIDENCE_MAX_BYTES;
    }
    // A forged evidence id cannot be linked or read.
    const forged = await call(`/api/ledger/activities/${r.activity_id}/evidence`, {
      method: 'POST',
      body: {
        idempotency_key: k(),
        evidence_id: randomUUID(),
        purpose: 'supporting',
        attestation: null,
      },
    });
    expect(forged.status).toBe(404);
    expect((await call(`/api/ledger/evidence/${randomUUID()}/download`)).status).toBe(404);
  });

  it('organizations show their roles for suggestions', async () => {
    const res = (await (await call('/api/ledger/organizations?q=acorn')).json()) as {
      organizations: Array<{ display_name: string; roles: string[] }>;
    };
    expect(res.organizations.length).toBeGreaterThan(0);
    expect(res.organizations[0]).toMatchObject({
      display_name: 'Acorn Example',
      roles: ['employer'],
    });
  });

  it('imports CSV: template, preview writes nothing, commit once, explicit refusals', async () => {
    const csv = readFileSync(
      join(__dirname, '../../../packages/db/test/fixtures/ledger/activities.csv'),
      'utf8',
    );
    const tpl = await call('/api/ledger/import/template/mixed-v2');
    expect(tpl.headers.get('content-disposition')).toMatch(/^attachment/);
    expect(await tpl.text()).toMatch(/^external_id,opportunity_key/);
    expect((await call('/api/ledger/import/template/other')).status).toBe(400);
    const before = Number((await owner.query('select count(*) from ledger_events')).rows[0].count);
    const preview = await call('/api/ledger/import/preview', { method: 'POST', body: { csv } });
    expect(preview.status).toBe(200);
    // The Acorn posting was already recorded by hand above, so its rows ask for a check.
    const previewed = (await preview.json()) as {
      counts: Record<string, number>;
      rows: Array<{ external_id: string; status: string; duplicate_of: { match: string } | null }>;
    };
    const counts = previewed.counts;
    expect(counts).toMatchObject({ total: 14, invalid: 1 });
    expect(counts.valid! + counts.review!).toBe(13);
    expect(counts.review).toBeGreaterThan(0);
    expect(Number((await owner.query('select count(*) from ledger_events')).rows[0].count)).toBe(
      before,
    );
    // Ticking a row that needs a check is not a decision: 409, nothing written.
    const a01 = previewed.rows.find((r) => r.external_id === 'A01')!;
    expect(a01).toMatchObject({ status: 'review', duplicate_of: { match: expect.any(String) } });
    const undecided = await call('/api/ledger/import/commit', {
      method: 'POST',
      body: { csv, batch_key: `batch-${randomUUID()}`, include: ['A01', 'B01'] },
    });
    expect(undecided.status).toBe(409);
    expect(await undecided.json()).toMatchObject({
      code: 'needs_review',
      detail: { rows: ['A01'], preview: { counts: { review: counts.review } } },
    });
    expect(Number((await owner.query('select count(*) from ledger_events')).rows[0].count)).toBe(
      before,
    );
    const body = {
      csv,
      batch_key: `batch-${randomUUID()}`,
      include: ['A01', 'B01'],
      confirm_duplicates: [{ external_id: 'A01', match: a01.duplicate_of!.match }],
    };
    const first = await call('/api/ledger/import/commit', { method: 'POST', body });
    expect(first.status).toBe(201);
    expect(((await first.json()) as { counts: object }).counts).toMatchObject({ accepted: 2 });
    const replay = await call('/api/ledger/import/commit', { method: 'POST', body });
    expect(replay.status).toBe(200);
    const unknown = await call('/api/ledger/import/preview', {
      method: 'POST',
      body: { csv: 'when,what\n1,2\n' },
    });
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { code: string }).code).toBe('unknown_layout');
    const cross = await app.request(
      req('/api/ledger/import/commit', {
        method: 'POST',
        cookie,
        body,
        headers: { origin: 'https://evil.example' },
      }),
    );
    expect(cross.status).toBe(403);
  });
});
