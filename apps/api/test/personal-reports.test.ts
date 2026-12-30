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
import { downloadReport, RenderError } from '../src/personal/reports/export';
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
): Promise<{ pages: string[]; info: Record<string, unknown>; fields: Record<string, string> }> {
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
  const fields = Object.fromEntries(
    Object.entries((await doc.getFieldObjects()) ?? {}).map(([k, v]) => [
      k,
      (v as Array<{ value?: string }>).find((x) => x.value !== undefined)?.value ?? '',
    ]),
  );
  return { pages, info: meta.info as Record<string, unknown>, fields };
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

/** One file, drawn when asked for. A refusal comes back as JSON. */
async function download(
  i: Instance,
  id: string,
  format: 'pdf' | 'csv' | 'json' | 'zip',
  more: Record<string, unknown> = {},
) {
  const r = await call(i, `/api/reports/${id}/download`, {
    method: 'POST',
    body: { format, ...more },
  });
  const bytes = new Uint8Array(await r.arrayBuffer());
  return { status: r.status, headers: r.headers, bytes };
}
const refusal = (r: { status: number; bytes: Uint8Array }) => ({
  status: r.status,
  ...(JSON.parse(strFromU8(r.bytes)) as { code: string; detail: { omissions: string[] } }),
});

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
    const pdf = await download(A, v.id, 'pdf');
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get('content-disposition')).toBe(
      'attachment; filename="employment-history-2026-12-06-to-2026-12-26-r1.pdf"',
    );
    expect(pdf.headers.get('cache-control')).toBe('private, no-store');
    expect(pdf.headers.get('x-content-type-options')).toBe('nosniff');
    const { pages, info } = await pdfText(pdf.bytes);
    const text = pages.join('\n');
    expect(text).toContain('Employment history');
    expect(text).toMatch(/Applications submitted: 5 · with an accessible receipt: 3/);
    // One list for the dates asked for, without a heading for each week.
    expect(text).not.toContain('Week of');
    // Nothing without a date, nobody who acted, and nothing that made the file.
    expect(text).not.toMatch(/undated|Ginkgo|by me|assisted|autonomous|woma/i);
    expect(text).toMatch(/Page 1 of \d/);
    noneOf(text);
    expect(`${info.Producer}${info.Creator}`).toBe('');
    expect(info.Author ?? '').toBe('');
    // CSV: same rows, formulas neutralized, no private fields.
    const csv = await download(A, v.id, 'csv');
    const rows = csvRows(csv.bytes);
    expect(rows).toHaveLength(12);
    expect(rows.filter((r) => r.action === 'Application submitted')).toHaveLength(5);
    expect(rows.find((r) => r.employer === 'Birch, Example')!.address).toBe(
      'https://birch.example/openings/B',
    );
    noneOf(strFromU8(csv.bytes));
    // JSON: versioned allowlist, same rows and counts.
    const doc = JSON.parse(strFromU8((await download(A, v.id, 'json')).bytes));
    expect(doc.schema).toBe('report/1');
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
    expect(doc.undated).toEqual([]);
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

  it('any dates are listed as asked for; a later outcome is shown apart and never counted', async () => {
    const v = await report(A, { type: 'employment', start: '2026-12-12', end: '2026-12-13' });
    const text = (await pdfText((await download(A, v.id, 'pdf')).bytes)).pages.join('\n');
    expect(text).toContain('Sat, Dec 12, 2026 – Sun, Dec 13, 2026');
    expect(text).not.toMatch(/partial|Week of/);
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
    const zip = await download(A, v.id, 'zip', {
      evidence_link_ids: receipts.map((e: { link_id: string }) => e.link_id),
    });
    expect(zip.status).toBe(200);
    expect(zip.headers.get('content-type')).toBe('application/zip');
    const entries = unzipSync(zip.bytes);
    const names = Object.keys(entries).sort();
    expect(names.filter((n) => !n.startsWith('evidence/'))).toEqual([
      'manifest.json',
      'report.csv',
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
    // Asked for again it is the same file, and none of them was kept.
    for (const f of ['pdf', 'csv', 'json'] as const)
      expect((await download(A, v.id, f)).bytes).toEqual((await download(A, v.id, f)).bytes);
    const kept = await A.owner.query('select count(*)::int n from report_files');
    expect(kept.rows[0].n).toBe(0);
  });

  it('a file changed after the preview aborts the packet', async () => {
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
      const zip = await download(B, v.id, 'zip', { evidence_link_ids: [d01.link_id] });
      expect(refusal(zip)).toMatchObject({ status: 409, code: 'evidence_changed' });
      // So does a renderer that runs out of time.
      await expect(
        downloadReport(
          B.me.handle,
          B.me.userId,
          v.id,
          { format: 'pdf', evidence_link_ids: [], accept_incomplete: false },
          B.deps,
          0,
        ),
      ).rejects.toBeInstanceOf(RenderError);
    } finally {
      await close(B);
    }
  });

  it('refuses forged ids, other scopes, sessions, origins and malformed requests', async () => {
    expect((await download(A, randomUUID(), 'pdf')).status).toBe(404);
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
    const later = createPersonalApp({
      db: A.db,
      runtime: recordRuntime(),
      origins: [ORIGIN],
      now: () => new Date(NOW.getTime() + 40 * 864e5),
      filesDir: A.files,
    });
    const expired = await later.request(
      req(`/api/reports/${v.id}/download`, {
        method: 'POST',
        cookie: A.cookie,
        body: { format: 'csv' },
      }),
    );
    expect(expired.status).toBe(401);
    // An altered evidence selection is refused neutrally.
    const some = { evidence_link_ids: [randomUUID()] };
    const forged = refusal(await download(A, v.id, 'zip', some));
    expect([forged.status, forged.code]).toEqual([422, 'not_allowed']);
    expect((await download(A, v.id, 'pdf', some)).status).toBe(400);
  });
});

describe('work-search log (02-C, 02-D)', () => {
  it('holds what the agency asks for and not a word more; the ID is a box to type in', async () => {
    const ids = await activityIds(A.me, 'legacy-jobs');
    expect(
      (
        await call(A, '/api/reports/requirements', {
          method: 'POST',
          body: { effective_sunday: '2026-12-13', status: 'value', value: 3 },
        })
      ).status,
    ).toBe(201);
    const range = 'start=2026-12-13&end=2026-12-19';
    const log = await json(await call(A, `/api/reports/log?${range}`));
    const mine = log.candidates.filter((c: { state: string }) => c.state === 'selectable');
    expect(mine).toHaveLength(5);
    expect((await call(A, '/api/reports/log?start=2026-12-13')).status).toBe(400);
    const v = await report(A, {
      type: 'weekly',
      start: '2026-12-13',
      end: '2026-12-19',
      claimant_name: 'Sample Ñame Person',
      leave_out: mine
        .map((c: { activity_id: string }) => c.activity_id)
        .filter((x: string) => x !== ids.B01),
    });
    const pdf = await download(A, v.id, 'pdf');
    expect(pdf.headers.get('content-disposition')).toBe(
      'attachment; filename="work-search-log-2026-12-13-to-2026-12-19.pdf"',
    );
    const { pages, info, fields } = await pdfText(pdf.bytes);
    // Word for word: anything added to the page fails here.
    expect(pages.join('\n').trim()).toMatchInlineSnapshot(
      `"Work Search Activity Log Name: Sample Ñame Person Week of: 12/13/2026 to 12/19/2026 Social Security #: Number of Required Searches: Date Activity Type of Job Employer/Service/Agency Contact Result 12/13/2026 Applied for job online Developer Birch, Example https://birch.example/openings/ B Application filed"`,
    );
    expect(fields).toEqual({ 'Social Security Number': '', 'Number of Required Searches': '3' });
    expect(info.Title).toBe('Work Search Activity Log');
    for (const k of ['Producer', 'Creator', 'Author', 'Subject', 'Keywords'])
      expect(info[k] ?? '', k).toBe('');
    expect(Buffer.from(pdf.bytes).toString('latin1')).not.toMatch(/woma|pdf-lib/i);
    // The other files hold more than the agency asks for.
    for (const f of ['csv', 'json', 'zip'] as const)
      expect((await download(A, v.id, f)).status).toBe(422);
  });

  it('all activity is in it, also of days in two weeks; what is missing is said on the screen only', async () => {
    const v = await report(A, { type: 'weekly', start: '2026-12-12', end: '2026-12-19' });
    const { pages, fields } = await pdfText((await download(A, v.id, 'pdf')).bytes);
    const text = pages.join('\n');
    expect(text).toContain('12/12/2026 to 12/19/2026');
    for (const x of ['Acorn', 'Birch', 'Cedar', 'Hickory', 'Indigo']) expect(text).toContain(x);
    // Not recorded as done by the owner, and not a search: only when ticked, and never.
    expect(text).not.toMatch(/Dogwood|Elm/);
    expect(text).not.toMatch(/draft|partial|missing|blank|assisted|receipt/i);
    expect(v.data.warnings.length).toBeGreaterThan(0);
    expect(fields['Number of Required Searches']).toBe('');
    const empty = await report(A, { type: 'weekly', start: '2027-01-03', end: '2027-01-09' });
    expect((await download(A, empty.id, 'pdf')).status).toBe(200);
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
      const pdf = await download(B, v.id, 'pdf');
      const { pages } = await pdfText(pdf.bytes);
      expect(pages.length).toBeGreaterThanOrEqual(3);
      expect(pages[pages.length - 1]).toContain(`Page ${pages.length} of ${pages.length}`);
      expect(pages.slice(1).every((p) => p.includes('Employment history: '))).toBe(true);
      const all = pages.join('\n');
      for (let n = 0; n < 45; n += 11) expect(all).toContain(`Distributed Systems ${n}`);
      expect(all).not.toMatch(/SECRET|PRIV_NOTE|token=/);
      expect(all).toContain('Kōwhai');
      // No glyph was missing for these characters, so no replacement notice.
      expect(all).not.toContain('could not be shown');
      // The long link wraps inside its column instead of being clipped (query string removed).
      expect(all.replace(/ /g, '')).toContain(`https://careers.example/jobs/${'x'.repeat(120)}0`);
      // Every row made it to the CSV, too.
      expect(csvRows((await download(B, v.id, 'csv')).bytes)).toHaveLength(45);
      // For a visual check: WOMA_KEEP_PDF=<dir>, then render pages with pdftoppm (docs/personal/reports.md).
      if (process.env.WOMA_KEEP_PDF)
        writeFileSync(join(process.env.WOMA_KEEP_PDF, 'long-employment.pdf'), pdf.bytes);
    } finally {
      await close(B);
    }
  });
});

describe('long work-search log (02-D)', () => {
  it('continuation pages repeat the name and dates; every action is printed', async () => {
    const B = await instance();
    try {
      for (let n = 0; n < 40; n++) {
        await ledger.recordActivity(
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
              method: n % 2 ? 'email' : 'online',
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
      }
      const v = await report(B, {
        type: 'weekly',
        start: '2026-12-13',
        end: '2026-12-19',
        claimant_name: 'Sample Person',
      });
      const { bytes } = await download(B, v.id, 'pdf');
      if (process.env.WOMA_KEEP_PDF)
        writeFileSync(join(process.env.WOMA_KEEP_PDF, 'long-weekly.pdf'), bytes);
      const { pages } = await pdfText(bytes);
      expect(pages.length).toBeGreaterThanOrEqual(3);
      for (const p of pages.slice(1)) {
        expect(p).toContain('Name: Sample Person Week of: 12/13/2026 to 12/19/2026');
        expect(p).toContain('Employer/Service/Agency');
      }
      const all = pages.join(' ');
      for (let n = 0; n < 40; n++) expect(all).toContain(`Contact Person ${n} `);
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
      const text = (await pdfText((await download(B, v.id, 'pdf')).bytes)).pages.join(' ');
      expect(text).toContain('?? Example');
      expect(text).toContain('2 characters could not be shown');
      expect(strFromU8((await download(B, v.id, 'csv')).bytes)).toContain('東京 Example');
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
      const text = strFromU8((await download(B, v.id, 'csv')).bytes);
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
      const csv1 = strFromU8((await download(B, emp1.id, 'csv')).bytes);
      const json1 = (await download(B, emp1.id, 'json')).bytes;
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
      const csv2 = strFromU8((await download(B, emp2.id, 'csv')).bytes);
      expect(csv2).toBe(csv1);
      const norm = (b: Uint8Array) => {
        const j = JSON.parse(strFromU8(b));
        delete j.generated_at;
        delete j.revision;
        return j;
      };
      expect(norm((await download(B, emp2.id, 'json')).bytes)).toEqual(norm(json1));
      expect(emp2.data.employment.submitted).toBe(4);
      expect(emp2.data.employment.supplemental).toBe(1);
      // Employment exports with every format and a zip: no commercial trace.
      const ez = await download(B, emp2.id, 'zip', {
        evidence_link_ids: emp2.data.evidence.map((e: { link_id: string }) => e.link_id),
      });
      const entries = unzipSync(ez.bytes);
      const pdfAll = (await pdfText(entries['report.pdf']!)).pages.join('\n');
      for (const [name, bytes] of Object.entries(entries)) {
        const t = name.endsWith('.pdf') ? (name === 'report.pdf' ? pdfAll : '') : strFromU8(bytes);
        noneOf(`${name}\n${t}`);
      }
      // A commercial association in an employment export is refused, as is the reverse.
      const forged = refusal(
        await download(B, emp2.id, 'zip', { evidence_link_ids: [commercialFile.link_id] }),
      );
      expect([forged.status, forged.code]).toEqual([422, 'not_allowed']);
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
      const reverse = await download(B, com.id, 'zip', {
        evidence_link_ids: [emp2.data.evidence[0].link_id],
      });
      expect(reverse.status).toBe(422);
      const cz = await download(B, com.id, 'zip', {
        evidence_link_ids: [commercialFile.link_id],
      });
      const centries = unzipSync(cz.bytes);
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
      for (const f of ['csv', 'json'] as const)
        noneOf(strFromU8((await download(B, plain.id, f)).bytes), [
          '100.00',
          '300.00',
          '950.00',
          'PRIV_',
        ]);
      // A purely commercial week: the work-search log is empty and says nothing about it.
      const weekly = await report(B, { type: 'weekly', start: '2026-12-27', end: '2027-01-02' });
      const { pages } = await pdfText((await download(B, weekly.id, 'pdf')).bytes);
      expect(pages.join('\n')).not.toMatch(/commercial|COMMERCIAL|proposal|payment/i);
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
    const r = await download(i, id, 'zip', body);
    expect(r.status).toBe(200);
    const zip = unzipSync(r.bytes);
    return {
      pdf: (await pdfText(zip['report.pdf']!)).pages.join('\n'),
      csv: strFromU8(zip['report.csv']!),
      json: strFromU8(zip['report.json']!),
      manifest: strFromU8(zip['manifest.json']!),
    };
  }

  it('an action the owner takes out of the log is not named in it', async () => {
    const B = await instance();
    try {
      const { ids } = await seedOracle(B.me, B.files, B.deps);
      const range = { type: 'weekly', start: '2026-12-13', end: '2026-12-19' };
      const text = async (id: string) =>
        (await pdfText((await download(B, id, 'pdf')).bytes)).pages.join(' ');
      expect(await text((await report(B, range)).id)).toContain('Birch');
      const v = await report(B, { ...range, leave_out: [ids.B01!] });
      expect(await text(v.id)).not.toMatch(/Birch|Left out/);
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
      const refused = refusal(await download(B, v.id, 'pdf'));
      expect([refused.status, refused.code]).toEqual([409, 'incomplete_needs_decision']);
      expect(refused.detail.omissions.join(' ')).toMatch(/receipt file for Cedar Example/);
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
});
