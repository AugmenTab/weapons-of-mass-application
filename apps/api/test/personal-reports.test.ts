import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync, strFromU8 } from 'fflate';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, ledger, type Db } from '@wma/db';
import {
  createScratchDatabase,
  hashOwnerSecret,
  newOwnerSecret,
  provisionLocalOwner,
  type ScratchDatabase,
} from '@wma/db/ops';
import { createPersonalApp } from '../src/personal/app';
import { exportReport, RenderError } from '../src/personal/reports/export';
import { neutralize } from '../src/personal/reports/files';
import { ORIGIN, recordRuntime, req, testOwnerUrl } from './personal-support';
// The shared synthetic oracle setup (packages/db/test/fixtures/ledger).
import {
  activityIds,
  attach,
  seedMixed,
  seedOracle,
} from '../../../packages/db/test/report-fixture';

const NOW = new Date('2026-12-21T18:00:00Z');
const k = () => `rq-${randomUUID()}`;

async function pdfText(
  bytes: Uint8Array,
): Promise<{ pages: string[]; info: Record<string, unknown> }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(bytes),
    isEvalSupported: false,
    useSystemFonts: false,
  }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    // Lines wrapped in the PDF become single spaces, so assertions read like the page does.
    pages.push(
      tc.items
        .map((x) => ('str' in x ? x.str : ''))
        .join(' ')
        .replace(/\s+/g, ' '),
    );
  }
  const meta = await doc.getMetadata();
  return { pages, info: meta.info as Record<string, unknown> };
}

interface Instance {
  scratch: ScratchDatabase;
  db: Db;
  owner: pg.Pool;
  files: string;
  app: ReturnType<typeof createPersonalApp>;
  cookie: string;
  me: { handle: ReturnType<Db['forTenant']>; userId: string };
  deps: { now: () => Date; filesDir: string };
}

async function instance(): Promise<Instance> {
  const scratch = await createScratchDatabase(testOwnerUrl);
  const db = createDb(scratch.appUrl);
  const owner = new pg.Pool({ connectionString: scratch.ownerUrl });
  const secret = newOwnerSecret();
  await provisionLocalOwner(scratch.ownerUrl, { secretHash: hashOwnerSecret(secret) });
  const files = mkdtempSync(join(tmpdir(), 'woma-api-reports-'));
  const app = createPersonalApp({
    db,
    runtime: recordRuntime(),
    origins: [ORIGIN],
    now: () => NOW,
    filesDir: files,
  });
  const res = await app.request(req('/auth/local/signin', { method: 'POST', body: { secret } }));
  const cookie = res.headers
    .getSetCookie()
    .find((c) => c.startsWith('wma_session='))!
    .split(';')[0]!;
  const u = (await owner.query(`select tenant_id, id from users where identity_kind = 'local'`))
    .rows[0];
  return {
    scratch,
    db,
    owner,
    files,
    app,
    cookie,
    me: { handle: db.forTenant(u.tenant_id), userId: u.id },
    deps: { now: () => NOW, filesDir: files },
  };
}

async function close(i: Instance) {
  await i.db.close();
  await i.owner.end();
  await i.scratch.drop();
  rmSync(i.files, { recursive: true, force: true });
}

const call = (i: Instance, path: string, init: Parameters<typeof req>[1] = {}) =>
  i.app.request(req(path, { cookie: i.cookie, ...init }));
const json = async <T = any>(r: Response): Promise<T> => (await r.json()) as T; // eslint-disable-line @typescript-eslint/no-explicit-any

async function report(i: Instance, body: Record<string, unknown>) {
  const r = await call(i, '/api/reports', {
    method: 'POST',
    body: { version: 1, request_key: k(), ...body },
  });
  expect(r.status, await r.clone().text()).toBe(201);
  return json(r);
}

async function exportAll(i: Instance, id: string, body: Record<string, unknown>) {
  const r = await call(i, `/api/reports/${id}/exports`, {
    method: 'POST',
    body: { request_key: k(), ...body },
  });
  return { status: r.status, body: await json(r) };
}

async function download(i: Instance, fileId: string) {
  const r = await call(i, `/api/reports/files/${fileId}`);
  expect(r.status).toBe(200);
  return { headers: r.headers, bytes: new Uint8Array(await r.arrayBuffer()) };
}

const csvRows = (bytes: Uint8Array) => {
  const { header, records } = ledger.parseCsv(strFromU8(bytes));
  return records.map((r) => Object.fromEntries(header.map((h, j) => [h, r.cells[j]!])));
};

const PRIVATE = [
  'PRIVATE_SENTINEL_42',
  'Synthetic prior',
  'utm_source',
  'SYNTHETIC-AUTH',
  'a02.txt',
  'c01.pdf',
  'cover.txt',
  'COMMERCIAL_ONLY',
  'COMMERCIAL_FILE_ONLY',
  'PRIV_',
  'EMP_PRIVATE',
  '950.00',
  '300.00',
  '250.00',
];
const noneOf = (text: string, markers = PRIVATE) => {
  for (const m of markers) expect(text, m).not.toContain(m);
};

let A: Instance;
beforeAll(async () => {
  A = await instance();
  await seedOracle(A.me, A.files, A.deps);
}, 120_000);
afterAll(async () => {
  await close(A);
});

describe('employment exports match the oracle in every format (02-A, 02-E)', () => {
  it('PDF, CSV and JSON share one population; downloads are private attachments', async () => {
    const v = await report(A, { type: 'employment', start: '2026-12-06', end: '2026-12-26' });
    const ex = await exportAll(A, v.id, { formats: ['pdf', 'csv', 'json'] });
    expect(ex.status).toBe(201);
    const byFormat = Object.fromEntries(
      ex.body.files.map((f: { format: string; id: string }) => [f.format, f.id]),
    );
    const pdf = await download(A, byFormat.pdf);
    expect(pdf.headers.get('content-disposition')).toBe(
      'attachment; filename="woma-employment-2026-12-06-to-2026-12-26-r1.pdf"',
    );
    expect(pdf.headers.get('cache-control')).toBe('private, no-store');
    expect(pdf.headers.get('x-content-type-options')).toBe('nosniff');
    const { pages, info } = await pdfText(pdf.bytes);
    const text = pages.join('\n');
    expect(text).toContain('Employment history');
    expect(text).toMatch(/Applications submitted: 5 · by me: 3 · assisted: 1 · autonomous: 1/);
    expect(text).toMatch(/Applications submitted: 1 · by me: 1 · with an accessible receipt: 1/);
    expect(text).toMatch(
      /Applications submitted: 3 · by me: 1 · assisted: 1 · autonomous: 1 · with an accessible receipt: 2 · Interviews completed: 1 · Employer contacts: 1 · Job fairs: 1/,
    );
    expect(text).toContain('Undated: not in any dated total');
    expect(text).toContain('Ginkgo Example');
    expect(text).toMatch(/Page 1 of \d/);
    noneOf(text);
    expect(info.Producer).toBe('WoMA');
    expect(info.Author ?? '').toBe('');
    // CSV: same rows, formulas neutralized, no private fields.
    const csv = await download(A, byFormat.csv);
    const rows = csvRows(csv.bytes);
    expect(rows).toHaveLength(12);
    expect(rows.filter((r) => r.action === 'Application submitted')).toHaveLength(5);
    expect(rows.find((r) => r.employer === 'Birch, Example')!.address).toBe(
      'https://birch.example/openings/B',
    );
    noneOf(strFromU8(csv.bytes));
    // JSON: versioned allowlist, same rows and counts.
    const doc = JSON.parse(strFromU8((await download(A, byFormat.json)).bytes));
    expect(doc.schema).toBe('woma.report/1');
    expect(doc.counts.submitted).toBe(5);
    expect(
      doc.weeks.map((w: { counts: { submitted: number; with_receipt: number } }) => [
        w.counts.submitted,
        w.counts.with_receipt,
      ]),
    ).toEqual([
      [1, 1],
      [3, 2],
      [1, 0],
    ]);
    expect(doc.included_row_ids).toEqual(rows.map((r) => r.row_id));
    expect(doc.undated).toHaveLength(1);
    expect(doc.undated[0].date).toBeNull();
    const keys = JSON.stringify(doc);
    for (const internal of [
      'activity_id',
      'link_id',
      'evidence_id',
      'subject_id',
      'private_note',
      'authorization_ref',
      'revision"',
    ]) {
      expect(keys.includes(internal) && internal !== 'revision"' ? internal : 'ok').toBe('ok');
    }
    noneOf(keys);
  });

  it('a partial range is labeled; a later outcome is shown apart and never counted', async () => {
    const v = await report(A, { type: 'employment', start: '2026-12-12', end: '2026-12-13' });
    const ex = await exportAll(A, v.id, { formats: ['pdf'] });
    const text = (await pdfText((await download(A, ex.body.files[0].id)).bytes)).pages.join('\n');
    expect(text).toContain('partial: Sat, Dec 12, 2026 only');
    expect(text).toContain('Later, outside this period');
    expect(text).toMatch(/Applications submitted: 2/);
  });

  it('ZIP: selected report files and evidence under generated names, a manifest, verified', async () => {
    const v = await report(A, { type: 'employment', start: '2026-12-13', end: '2026-12-19' });
    const receipts = v.data.evidence.filter(
      (e: { purpose: string }) => e.purpose === 'confirmation',
    );
    // A02's and D01's receipts and C01's PDF; B01 has none.
    expect(receipts.map((e: { label: string }) => e.label).sort()).toEqual([
      'confirmation_page',
      'receipt',
      'receipt',
    ]);
    const ex = await exportAll(A, v.id, {
      formats: ['pdf', 'json'],
      zip: true,
      evidence_link_ids: receipts.map((e: { link_id: string }) => e.link_id),
    });
    expect(ex.status).toBe(201);
    expect(ex.body.files).toHaveLength(1);
    const zip = await download(A, ex.body.files[0].id);
    expect(zip.headers.get('content-type')).toBe('application/zip');
    const entries = unzipSync(zip.bytes);
    const names = Object.keys(entries).sort();
    expect(names.filter((n) => !n.startsWith('evidence/'))).toEqual([
      'manifest.json',
      'report.json',
      'report.pdf',
    ]);
    expect(
      names
        .filter((n) => n.startsWith('evidence/'))
        .map((n) => n.replace(/^evidence\/\d\d-/, ''))
        .sort(),
    ).toEqual(['confirmation_page.pdf', 'receipt.txt', 'receipt.txt']);
    const manifest = JSON.parse(strFromU8(entries['manifest.json']!));
    for (const f of manifest.files) {
      const { createHash } = await import('node:crypto');
      expect(createHash('sha256').update(entries[f.path]!).digest('hex')).toBe(f.sha256);
    }
    expect(manifest.files.map((f: { path: string }) => f.path)).not.toContain('manifest.json');
    expect(manifest.rows).toHaveLength(3);
    for (const [name, bytes] of Object.entries(entries)) {
      if (!name.startsWith('evidence/')) noneOf(strFromU8(bytes).replace(/[^\x20-\x7e\n]/g, ''));
    }
    noneOf(Object.keys(entries).join('\n'));
    // Repeating the confirmation returns the same export, without new files.
    const again = await call(A, `/api/reports/${v.id}/exports`, {
      method: 'POST',
      body: { request_key: 'repeat-key-0001', formats: ['csv'] },
    });
    const twice = await call(A, `/api/reports/${v.id}/exports`, {
      method: 'POST',
      body: { request_key: 'repeat-key-0001', formats: ['csv'] },
    });
    expect(again.status).toBe(201);
    expect(twice.status).toBe(200);
    expect((await json(twice)).export_id).toBe((await json(again)).export_id);
    expect((await json(await call(A, `/api/reports/${v.id}`))).files).toHaveLength(2);
  });

  it('a file changed after the preview aborts the packet; nothing is saved', async () => {
    const B = await instance();
    try {
      const { ids } = await seedOracle(B.me, B.files, B.deps);
      void ids;
      const v = await report(B, { type: 'employment', start: '2026-12-13', end: '2026-12-19' });
      const d01 = v.data.evidence.find(
        (e: { label: string; purpose: string }) => e.label === 'receipt',
      );
      const key = (
        await B.owner.query(
          `select b.blob_key from ledger_evidence_links l join ledger_evidence e on e.id = l.evidence_id join ledger_blobs b on b.id = e.blob_id where l.id = $1`,
          [d01.link_id],
        )
      ).rows[0].blob_key;
      writeFileSync(join(B.files, key), 'altered\n');
      const ex = await exportAll(B, v.id, {
        formats: ['pdf'],
        zip: true,
        evidence_link_ids: [d01.link_id],
      });
      expect(ex.status).toBe(409);
      expect(ex.body.code).toBe('evidence_changed');
      expect((await json(await call(B, `/api/reports/${v.id}`))).files).toHaveLength(0);
      // A renderer that runs out of time saves nothing either.
      await expect(
        exportReport(
          B.me.handle,
          B.me.userId,
          v.id,
          {
            request_key: k(),
            formats: ['pdf'],
            zip: false,
            evidence_link_ids: [],
            accept_incomplete: false,
          },
          B.deps,
          0,
        ),
      ).rejects.toBeInstanceOf(RenderError);
      expect((await json(await call(B, `/api/reports/${v.id}`))).files).toHaveLength(0);
      // A stored export whose bytes change is refused on download.
      const ok = await exportAll(B, v.id, { formats: ['csv'] });
      const fileKey = (
        await B.owner.query('select blob_key from report_files where id = $1', [
          ok.body.files[0].id,
        ])
      ).rows[0].blob_key;
      writeFileSync(join(B.files, fileKey), 'tampered');
      expect((await call(B, `/api/reports/files/${ok.body.files[0].id}`)).status).toBe(409);
    } finally {
      await close(B);
    }
  });

  it('refuses forged ids, other scopes, sessions, origins and malformed requests', async () => {
    expect((await call(A, `/api/reports/files/${randomUUID()}`)).status).toBe(404);
    expect((await call(A, '/api/reports/files/../../etc/passwd')).status).toBe(404);
    expect((await call(A, '/api/reports/not-a-uuid')).status).toBe(400);
    expect((await A.app.request(req('/api/reports'))).status).toBe(401);
    const bad = await call(A, '/api/reports', {
      method: 'POST',
      body: { version: 1, request_key: k(), type: 'all', start: '2026-12-06', end: '2026-12-26' },
    });
    expect(bad.status).toBe(400);
    const inverted = await call(A, '/api/reports', {
      method: 'POST',
      body: {
        version: 1,
        request_key: k(),
        type: 'employment',
        start: '2026-12-26',
        end: '2026-12-06',
      },
    });
    expect(inverted.status).toBe(400);
    const cross = await A.app.request(
      req('/api/reports', {
        method: 'POST',
        cookie: A.cookie,
        headers: { origin: 'https://evil.example' },
        body: {
          version: 1,
          request_key: k(),
          type: 'employment',
          start: '2026-12-06',
          end: '2026-12-26',
        },
      }),
    );
    expect(cross.status).toBe(403);
    // An expired session cannot download.
    const v = await report(A, { type: 'employment', start: '2026-12-06', end: '2026-12-12' });
    const ex = await exportAll(A, v.id, { formats: ['csv'] });
    const later = createPersonalApp({
      db: A.db,
      runtime: recordRuntime(),
      origins: [ORIGIN],
      now: () => new Date(NOW.getTime() + 40 * 864e5),
      filesDir: A.files,
    });
    expect(
      (await later.request(req(`/api/reports/files/${ex.body.files[0].id}`, { cookie: A.cookie })))
        .status,
    ).toBe(401);
    // An altered evidence selection is refused neutrally.
    const forged = await exportAll(A, v.id, {
      formats: ['pdf'],
      zip: true,
      evidence_link_ids: [randomUUID()],
    });
    expect([forged.status, forged.body.code]).toEqual([422, 'not_allowed']);
    const notZip = await exportAll(A, v.id, {
      formats: ['pdf'],
      evidence_link_ids: [randomUUID()],
    });
    expect(notZip.status).toBe(400);
  });
});

describe('weekly log (02-C, 02-D)', () => {
  it('two selected actions, a target of three, blank ID field, no certification', async () => {
    const ids = await activityIds(A.me, 'legacy-jobs');
    for (const id of [ids.B01!, ids.A03!]) {
      const d = await json(await call(A, `/api/ledger/activities/${id}`));
      const r = await call(A, '/api/reports/selections', {
        method: 'POST',
        body: { week_start: '2026-12-13', activity_id: id, revision: d.activity.revision },
      });
      expect(r.status).toBe(204);
    }
    const auto = await json(await call(A, `/api/ledger/activities/${ids.D01!}`));
    const refused = await call(A, '/api/reports/selections', {
      method: 'POST',
      body: { week_start: '2026-12-13', activity_id: ids.D01!, revision: auto.activity.revision },
    });
    expect([refused.status, (await json(refused)).code]).toEqual([422, 'not_allowed']);
    expect(
      (
        await call(A, '/api/reports/requirements', {
          method: 'POST',
          body: { effective_sunday: '2026-12-13', status: 'value', value: 3 },
        })
      ).status,
    ).toBe(201);
    const week = await json(await call(A, '/api/reports/weeks/2026-12-13'));
    expect(week.candidates.filter((c: { selected: boolean }) => c.selected)).toHaveLength(2);
    const v = await report(A, {
      type: 'weekly',
      start: '2026-12-13',
      end: '2026-12-19',
      claimant_name: 'Sample Ñame Person',
    });
    const ex = await exportAll(A, v.id, { formats: ['pdf', 'csv', 'json'] });
    expect(ex.status).toBe(201);
    const f = Object.fromEntries(
      ex.body.files.map((x: { format: string; id: string }) => [x.format, x.id]),
    );
    const text = (await pdfText((await download(A, f.pdf)).bytes)).pages.join('\n');
    expect(text).toContain('Work search activity log');
    expect(text).toContain('Sample Ñame Person');
    expect(text).toContain('Claimant ID (leave blank; complete privately)');
    expect(text).toContain('Activity 1');
    expect(text).toContain('Activity 2');
    expect(text).not.toContain('Activity 3');
    expect(text).toContain('Activities listed: 2 · 1 fewer than the number you entered');
    expect(text).toContain('Birch, Example');
    expect(text).not.toMatch(
      /Cedar|Dogwood|Hickory|Indigo|eligible|compliant|meets the requirement/i,
    );
    expect(text).not.toContain('DRAFT');
    const rows = csvRows((await download(A, f.csv)).bytes);
    expect(rows.map((r) => r.activity)).toEqual(['Applied for a job', 'Interviewed']);
    const doc = JSON.parse(strFromU8((await download(A, f.json)).bytes));
    expect(doc.weeks[0]).toMatchObject({
      selected: 2,
      requirement: { status: 'value', value: 3 },
      difference: 1,
    });
    noneOf(JSON.stringify(doc));
  });

  it('a partial or empty week is a draft: it needs an explicit decision and says so', async () => {
    const v = await report(A, { type: 'weekly', start: '2026-12-13', end: '2026-12-16' });
    const refused = await exportAll(A, v.id, { formats: ['pdf'] });
    expect([refused.status, refused.body.code]).toEqual([409, 'incomplete_needs_decision']);
    expect(refused.body.detail.omissions.join(' ')).toMatch(/part of a week/);
    const ok = await exportAll(A, v.id, { formats: ['pdf'], accept_incomplete: true });
    const text = (await pdfText((await download(A, ok.body.files[0].id)).bytes)).pages.join('\n');
    expect(text).toContain('DRAFT — INCOMPLETE');
    const blank = await report(A, { type: 'weekly', start: '2027-01-03', end: '2027-01-09' });
    const b = await exportAll(A, blank.id, { formats: ['pdf'], accept_incomplete: true });
    const btext = (await pdfText((await download(A, b.body.files[0].id)).bytes)).pages.join('\n');
    expect(btext).toContain('No activities are listed for this week.');
    expect(btext).not.toContain('Activity 1');
  });
});

describe('long reports render legibly (02-D)', () => {
  it('many long Unicode rows: several pages, repeated headings, wrapped links, no clipped rows', async () => {
    const B = await instance();
    try {
      const long =
        'Kōwhai Ōtautahi Wānanga Example Holdings, Limited Liability Partnership (Unicode: ü é ñ ç ø å ß — “quotes”)';
      for (let n = 0; n < 45; n++) {
        await ledger.recordActivity(
          B.me.handle,
          B.me.userId,
          {
            idempotency_key: k(),
            classification: {
              type: 'employment',
              variant: n % 5 === 0 ? 'supplemental' : 'primary',
            },
            kind: 'application',
            new_organization: { display_name: `${long} ${n}` },
            new_opportunity: {
              role_title: `Senior Platform Reliability Engineer, Distributed Systems ${n}`,
            },
            duplicate_decision: { confirm_new: true },
            facts: {
              occurred: {
                precision: 'date',
                date: `2026-11-${String((n % 28) + 1).padStart(2, '0')}`,
              },
              result: 'submitted',
              method: 'online',
              posting_url: `https://careers.example/jobs/${'x'.repeat(120)}${n}?token=SECRET${n}`,
              private_note: `PRIV_NOTE_${n}`,
            },
          },
          B.deps,
        );
      }
      const v = await report(B, { type: 'employment', start: '2026-11-01', end: '2026-11-30' });
      const ex = await exportAll(B, v.id, { formats: ['pdf', 'csv'] });
      const files = Object.fromEntries(
        ex.body.files.map((x: { format: string; id: string }) => [x.format, x.id]),
      );
      const pdf = await download(B, files.pdf);
      const { pages } = await pdfText(pdf.bytes);
      expect(pages.length).toBeGreaterThanOrEqual(3);
      expect(pages[pages.length - 1]).toContain(`Page ${pages.length} of ${pages.length}`);
      expect(pages.slice(1).every((p) => p.includes('(continued)'))).toBe(true);
      const all = pages.join('\n');
      for (let n = 0; n < 45; n += 11) expect(all).toContain(`Distributed Systems ${n}`);
      expect(all).not.toMatch(/SECRET|PRIV_NOTE|token=/);
      expect(all).toContain('Kōwhai');
      // No glyph was missing for these characters, so no replacement notice.
      expect(all).not.toContain('could not be shown');
      // The long link wraps inside its column instead of being clipped (query string removed).
      expect(all.replace(/ /g, '')).toContain(`https://careers.example/jobs/${'x'.repeat(120)}0`);
      // Every row made it to the CSV, too.
      expect(csvRows((await download(B, files.csv)).bytes)).toHaveLength(45);
      // For a visual check: WOMA_KEEP_PDF=<dir>, then render pages with pdftoppm (docs/personal/reports.md).
      if (process.env.WOMA_KEEP_PDF)
        writeFileSync(join(process.env.WOMA_KEEP_PDF, 'long-employment.pdf'), pdf.bytes);
    } finally {
      await close(B);
    }
  });
});

describe('long weekly log (02-D)', () => {
  it('continuation pages repeat the name and week; every selected action is printed', async () => {
    const B = await instance();
    try {
      for (let n = 0; n < 7; n++) {
        const r = await ledger.recordActivity(
          B.me.handle,
          B.me.userId,
          {
            idempotency_key: k(),
            classification: { type: 'employment', variant: 'primary' },
            kind: n % 3 === 2 ? 'employer_contact' : 'application',
            new_organization: { display_name: `Weekly Example Organization With A Long Name ${n}` },
            duplicate_decision: { confirm_new: true },
            facts: {
              occurred: {
                precision: 'date',
                date: `2026-12-${String(13 + (n % 7)).padStart(2, '0')}`,
              },
              result: n % 3 === 2 ? 'completed' : 'submitted',
              method: n % 2 ? 'phone' : 'online',
              role_title: `Role ${n}`,
              contact: {
                person: `Contact Person ${n}`,
                city: 'Austin',
                state: 'TX',
                postal_code: '78701',
                phone: '512-555-0100',
              },
            },
          },
          B.deps,
        );
        const sel = await call(B, '/api/reports/selections', {
          method: 'POST',
          body: { week_start: '2026-12-13', activity_id: r.activity_id, revision: 1 },
        });
        expect(sel.status).toBe(204);
      }
      const v = await report(B, {
        type: 'weekly',
        start: '2026-12-13',
        end: '2026-12-19',
        claimant_name: 'Sample Person',
      });
      const ex = await exportAll(B, v.id, { formats: ['pdf'], accept_incomplete: true });
      const bytes = (await download(B, ex.body.files[0].id)).bytes;
      if (process.env.WOMA_KEEP_PDF)
        writeFileSync(join(process.env.WOMA_KEEP_PDF, 'long-weekly.pdf'), bytes);
      const { pages } = await pdfText(bytes);
      expect(pages.length).toBeGreaterThanOrEqual(2);
      expect(pages[0]).toContain('Claimant ID (leave blank; complete privately)');
      for (const p of pages.slice(1)) {
        expect(p).toContain(
          'Work search activity log · Week: Sun, Dec 13, 2026 – Sat, Dec 19, 2026 · Name: Sample Person (continued)',
        );
      }
      const all = pages.join(' ');
      for (let n = 1; n <= 7; n++) expect(all).toContain(`Activity ${n}`);
      expect(all).not.toContain('Activity 8');
      expect(all).toContain('Contact Person 6');
      expect(pages[pages.length - 1]).toContain(`Page ${pages.length} of ${pages.length}`);
    } finally {
      await close(B);
    }
  });
});

describe('unsupported characters are replaced visibly (02-D)', () => {
  it('shows "?" with a notice in the PDF and keeps the original text in CSV', async () => {
    const B = await instance();
    try {
      await ledger.recordActivity(
        B.me.handle,
        B.me.userId,
        {
          idempotency_key: k(),
          classification: { type: 'employment', variant: 'primary' },
          kind: 'application',
          new_organization: { display_name: '東京 Example' },
          duplicate_decision: { confirm_new: true },
          facts: {
            occurred: { precision: 'date', date: '2026-12-14' },
            result: 'submitted',
            method: 'online',
          },
        },
        B.deps,
      );
      const v = await report(B, { type: 'employment', start: '2026-12-13', end: '2026-12-19' });
      const ex = await exportAll(B, v.id, { formats: ['pdf', 'csv'] });
      const f = Object.fromEntries(
        ex.body.files.map((x: { format: string; id: string }) => [x.format, x.id]),
      );
      const text = (await pdfText((await download(B, f.pdf)).bytes)).pages.join(' ');
      expect(text).toContain('?? Example');
      expect(text).toContain('2 characters could not be shown');
      expect(strFromU8((await download(B, f.csv)).bytes)).toContain('東京 Example');
    } finally {
      await close(B);
    }
  });
});

describe('spreadsheet safety (02-E)', () => {
  it('neutralizes formula prefixes, including after whitespace, without changing stored text', async () => {
    expect(neutralize('=1+1')).toBe("'=1+1");
    expect(neutralize('  +SUM(A1)')).toBe("'  +SUM(A1)");
    expect(neutralize('\t@cmd')).toBe("'\t@cmd");
    expect(neutralize('\n-2')).toBe("'\n-2");
    expect(neutralize('\rx')).toBe("'\rx");
    expect(neutralize('Plain, "quoted"\nline')).toBe('Plain, "quoted"\nline');
    const B = await instance();
    try {
      await ledger.recordActivity(
        B.me.handle,
        B.me.userId,
        {
          idempotency_key: k(),
          classification: { type: 'employment', variant: 'primary' },
          kind: 'employer_contact',
          new_organization: { display_name: '=HYPERLINK("http://evil.example","x")' },
          facts: {
            occurred: { precision: 'date', date: '2026-12-14' },
            result: 'completed',
            method: 'phone',
            contact: { person: ' @admin, "Ops"\nTeam' },
          },
        },
        B.deps,
      );
      const v = await report(B, { type: 'employment', start: '2026-12-13', end: '2026-12-19' });
      const ex = await exportAll(B, v.id, { formats: ['csv'] });
      const text = strFromU8((await download(B, ex.body.files[0].id)).bytes);
      expect(text).toContain(`"'=HYPERLINK(""http://evil.example"",""x"")"`);
      const stored = (await B.owner.query('select display_name from ledger_organizations')).rows[0]
        .display_name;
      expect(stored).toBe('=HYPERLINK("http://evil.example","x")');
    } finally {
      await close(B);
    }
  });
});

describe('mixed history in every format (02-H)', () => {
  it('employment files are byte-for-byte unaffected by commercial data; commercial files stay private', async () => {
    const B = await instance();
    try {
      await seedOracle(B.me, B.files, B.deps);
      await seedMixed(B.me, B.deps, { only: ['S01'] });
      const emp1 = await report(B, { type: 'employment', start: '2026-12-13', end: '2026-12-19' });
      const files1 = (await exportAll(B, emp1.id, { formats: ['csv', 'json'] })).body.files;
      await seedMixed(B.me, B.deps);
      const mixed = await activityIds(B.me, 'mixed-v2');
      const commercialFile = await attach(
        B.me,
        B.files,
        mixed.B06!,
        'COMMERCIAL_FILE_ONLY synthetic receipt\n',
        { domain: 'commercial', label: 'receipt' },
        B.deps,
      );
      const emp2 = await json(
        await call(B, `/api/reports/${emp1.id}/regenerate`, {
          method: 'POST',
          body: { request_key: k() },
        }),
      );
      const files2 = (await exportAll(B, emp2.id, { formats: ['csv', 'json'] })).body.files;
      const csv1 = strFromU8(
        (await download(B, files1.find((f: { format: string }) => f.format === 'csv').id)).bytes,
      );
      const csv2 = strFromU8(
        (await download(B, files2.find((f: { format: string }) => f.format === 'csv').id)).bytes,
      );
      expect(csv2).toBe(csv1);
      const norm = (b: Uint8Array) => {
        const j = JSON.parse(strFromU8(b));
        delete j.generated_at;
        delete j.revision;
        return j;
      };
      expect(
        norm(
          (await download(B, files2.find((f: { format: string }) => f.format === 'json').id)).bytes,
        ),
      ).toEqual(
        norm(
          (await download(B, files1.find((f: { format: string }) => f.format === 'json').id)).bytes,
        ),
      );
      expect(emp2.data.employment.submitted).toBe(4);
      expect(emp2.data.employment.supplemental).toBe(1);
      // Employment exports with every format and a zip: no commercial trace.
      const ez = await exportAll(B, emp2.id, {
        formats: ['pdf', 'csv', 'json'],
        zip: true,
        evidence_link_ids: emp2.data.evidence.map((e: { link_id: string }) => e.link_id),
      });
      const entries = unzipSync((await download(B, ez.body.files[0].id)).bytes);
      const pdfAll = (await pdfText(entries['report.pdf']!)).pages.join('\n');
      for (const [name, bytes] of Object.entries(entries)) {
        const t = name.endsWith('.pdf') ? (name === 'report.pdf' ? pdfAll : '') : strFromU8(bytes);
        noneOf(`${name}\n${t}`);
      }
      // A commercial association in an employment export is refused, as is the reverse.
      const forged = await exportAll(B, emp2.id, {
        formats: ['pdf'],
        zip: true,
        evidence_link_ids: [commercialFile.link_id],
      });
      expect([forged.status, forged.body.code]).toEqual([422, 'not_allowed']);
      // Private commercial export: the selected file only when selected; terms only when asked.
      const com = await report(B, {
        type: 'commercial',
        start: '2026-12-13',
        end: '2026-12-19',
        include_terms: true,
      });
      expect(com.data.commercial).toMatchObject({
        opportunities: 5,
        events: 11,
        payments_by_currency: { USD: '100.00' },
      });
      const reverse = await exportAll(B, com.id, {
        formats: ['pdf'],
        zip: true,
        evidence_link_ids: [emp2.data.evidence[0].link_id],
      });
      expect(reverse.status).toBe(422);
      const cz = await exportAll(B, com.id, {
        formats: ['pdf', 'csv', 'json'],
        zip: true,
        evidence_link_ids: [commercialFile.link_id],
      });
      const centries = unzipSync((await download(B, cz.body.files[0].id)).bytes);
      expect(Object.keys(centries)).toContain('evidence/01-receipt.txt');
      expect(strFromU8(centries['evidence/01-receipt.txt']!)).toContain('COMMERCIAL_FILE_ONLY');
      const ctext = [
        (await pdfText(centries['report.pdf']!)).pages.join('\n'),
        strFromU8(centries['report.csv']!),
        strFromU8(centries['report.json']!),
        strFromU8(centries['manifest.json']!),
      ].join('\n');
      expect(ctext).toContain('100.00');
      expect(ctext).toContain('300.00');
      noneOf(ctext, [
        'PRIV_',
        'EMP_PRIVATE',
        'PRIVATE_SENTINEL_42',
        'Backend Engineer',
        'Birch, Example',
        'Support role',
        'Cedar Example',
      ]);
      const plain = await report(B, { type: 'commercial', start: '2026-12-13', end: '2026-12-19' });
      const pz = await exportAll(B, plain.id, { formats: ['csv', 'json'] });
      for (const f of pz.body.files)
        noneOf(strFromU8((await download(B, f.id)).bytes), ['100.00', '300.00', '950.00', 'PRIV_']);
      // A purely commercial week: the weekly log is empty and says nothing about it.
      const weekly = await report(B, { type: 'weekly', start: '2026-12-27', end: '2027-01-02' });
      const wx = await exportAll(B, weekly.id, {
        formats: ['pdf', 'json'],
        accept_incomplete: true,
      });
      for (const f of wx.body.files) {
        const bytes = (await download(B, f.id)).bytes;
        const t = f.format === 'pdf' ? (await pdfText(bytes)).pages.join('\n') : strFromU8(bytes);
        expect(t).not.toMatch(/commercial|COMMERCIAL|proposal|payment/i);
      }
    } finally {
      await close(B);
    }
  });
});

describe('reminders and dashboard (02-C)', () => {
  it('dedupes reminders across refreshes and computes states from the clock', async () => {
    const add = () =>
      call(A, '/api/reports/reminders', {
        method: 'POST',
        body: { kind: 'documentation', title: 'Keep records', due_date: '2026-12-22' },
      });
    const a = await json(await add());
    const b = await json(await add());
    expect(b.id).toBe(a.id);
    const dash = await json(await call(A, '/api/reports/dashboard'));
    expect(dash.today).toBe('2026-12-21');
    expect(dash.reminders.filter((r: { title: string }) => r.title === 'Keep records')).toEqual([
      expect.objectContaining({ state: 'upcoming' }),
    ]);
    expect(
      (
        await call(A, `/api/reports/reminders/${a.id}`, {
          method: 'POST',
          body: { acknowledge: true },
        })
      ).status,
    ).toBe(204);
    const after = await json(await call(A, '/api/reports/dashboard'));
    expect(after.reminders.find((r: { id: string }) => r.id === a.id).state).toBe('done');
  });
});

describe('exports carry only what the report lists (review)', () => {
  /** Every text an export publishes: PDF, CSV, JSON and each entry of the ZIP around them. */
  async function published(i: Instance, id: string, body: Record<string, unknown> = {}) {
    const ex = await exportAll(i, id, { formats: ['pdf', 'csv', 'json'], zip: true, ...body });
    expect(ex.status, JSON.stringify(ex.body)).toBe(201);
    const zip = unzipSync((await download(i, ex.body.files[0].id)).bytes);
    return {
      pdf: (await pdfText(zip['report.pdf']!)).pages.join('\n'),
      csv: strFromU8(zip['report.csv']!),
      json: strFromU8(zip['report.json']!),
      manifest: strFromU8(zip['manifest.json']!),
    };
  }

  it('a selection left out as stale is counted, never named, in any format', async () => {
    const B = await instance();
    try {
      const { ids } = await seedOracle(B.me, B.files, B.deps);
      for (const id of [ids.B01!, ids.A03!]) {
        const d = await json(await call(B, `/api/ledger/activities/${id}`));
        const r = await call(B, '/api/reports/selections', {
          method: 'POST',
          body: { week_start: '2026-12-13', activity_id: id, revision: d.activity.revision },
        });
        expect(r.status).toBe(204);
      }
      await ledger.correctActivity(
        B.me.handle,
        B.me.userId,
        ids.B01!,
        {
          idempotency_key: k(),
          expected_revision: 1,
          reason: 'Fix the role title',
          changes: { role_title: 'Senior Developer' },
        },
        B.deps,
      );
      const v = await report(B, { type: 'weekly', start: '2026-12-13', end: '2026-12-19' });
      // The private screen still says which one, so it can be reconfirmed.
      const note = v.data.warnings.find((w: { code: string }) => w.code === 'stale_selection');
      expect(note.message).toContain('Birch');
      expect((await exportAll(B, v.id, { formats: ['pdf'] })).status).toBe(409);
      const out = await published(B, v.id, { accept_incomplete: true });
      for (const [name, text] of Object.entries(out)) {
        expect(text, name).not.toContain('Birch');
        expect(text, name).not.toContain(note.row_id);
        if (name !== 'csv') expect(text, name).toContain('1 selected action is left out');
      }
      expect(JSON.parse(out.json).rows).toHaveLength(1);
    } finally {
      await close(B);
    }
  });

  it('filters apply to later events in every format', async () => {
    const range = { type: 'employment', start: '2026-12-12', end: '2026-12-13' };
    const all = await published(A, (await report(A, range)).id);
    expect(JSON.parse(all.json).later.map((r: { category: string }) => r.category)).toContain(
      'outcome',
    );
    expect(all.pdf).toContain('Not selected (rejection)');
    const v = await report(A, { ...range, filters: { kinds: ['application'] } });
    const out = await published(A, v.id);
    const doc = JSON.parse(out.json);
    expect(doc.later).toEqual([]);
    // A02, the confirmation holding the receipt, is filtered out and still substantiates A01.
    expect(
      doc.rows.find((r: { organization: string }) => r.organization === 'Acorn Example').receipt,
    ).toBe('available');
    for (const [name, text] of Object.entries(out)) {
      expect(text, name).not.toMatch(/Not selected \(rejection\)|Later, outside this period/);
    }
  });

  it('a missing receipt needs a decision; the accepted draft keeps the count and says so', async () => {
    const B = await instance();
    try {
      const { links } = await seedOracle(B.me, B.files, B.deps);
      const key = (
        await B.owner.query(
          `select b.blob_key from ledger_evidence_links l join ledger_evidence e on e.id = l.evidence_id join ledger_blobs b on b.id = e.blob_id where l.id = $1`,
          [links.C01.link_id],
        )
      ).rows[0].blob_key;
      unlinkSync(join(B.files, key));
      const v = await report(B, { type: 'employment', start: '2026-12-13', end: '2026-12-19' });
      const refused = await exportAll(B, v.id, { formats: ['pdf'] });
      expect([refused.status, refused.body.code]).toEqual([409, 'incomplete_needs_decision']);
      expect(refused.body.detail.omissions.join(' ')).toMatch(/receipt file for Cedar Example/);
      expect((await json(await call(B, `/api/reports/${v.id}`))).files).toHaveLength(0);
      const out = await published(B, v.id, { accept_incomplete: true });
      expect(out.pdf).toContain('DRAFT — INCOMPLETE');
      expect(out.pdf).toContain('Applications submitted: 3');
      for (const name of ['pdf', 'json', 'manifest'] as const) {
        expect(out[name], name).toMatch(/receipt file for Cedar Example.*missing or damaged/);
      }
      expect(JSON.parse(out.json)).toMatchObject({ incomplete: true, counts: { submitted: 3 } });
      expect(csvRows(new TextEncoder().encode(out.csv)).map((r) => r.receipt)).toContain(
        'unavailable',
      );
    } finally {
      await close(B);
    }
  });

  it('a weekly log with a missing receipt exports as a draft that names only the action', async () => {
    const B = await instance();
    try {
      const { ids, links } = await seedOracle(B.me, B.files, B.deps);
      const a01 = await json(await call(B, `/api/ledger/activities/${ids.A01!}`));
      const selected = await call(B, '/api/reports/selections', {
        method: 'POST',
        body: { week_start: '2026-12-06', activity_id: ids.A01!, revision: a01.activity.revision },
      });
      expect(selected.status).toBe(204);
      const key = (
        await B.owner.query(
          `select b.blob_key from ledger_evidence_links l join ledger_evidence e on e.id = l.evidence_id join ledger_blobs b on b.id = e.blob_id where l.id = $1`,
          [links.A02.link_id],
        )
      ).rows[0].blob_key;
      unlinkSync(join(B.files, key));
      const v = await report(B, { type: 'weekly', start: '2026-12-06', end: '2026-12-12' });
      const refused = await exportAll(B, v.id, { formats: ['pdf'] });
      expect([refused.status, refused.body.code]).toEqual([409, 'incomplete_needs_decision']);
      const out = await published(B, v.id, { accept_incomplete: true });
      expect(out.pdf).toContain('DRAFT — INCOMPLETE');
      expect(out.pdf).toContain('Activities listed: 1');
      for (const name of ['pdf', 'json', 'manifest'] as const)
        expect(out[name], name).toMatch(/receipt file for Acorn Example.*missing or damaged/);
      // Nothing of the later confirmation (A02, December 13) that held the file.
      for (const [name, text] of Object.entries(out))
        expect(text, name).not.toMatch(/Confirmation received|2026-12-13|Dec 13/);
      // A CSV has rows only: no note and no draft label.
      expect(out.csv).not.toMatch(/DRAFT|missing or damaged/);
      expect(csvRows(new TextEncoder().encode(out.csv))).toHaveLength(1);
    } finally {
      await close(B);
    }
  });
});
