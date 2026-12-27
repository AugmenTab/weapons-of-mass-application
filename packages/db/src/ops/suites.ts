/**
 * Phase suites for `pnpm test:personal`. Each suite runs twice: against the original instance
 * (before the backup) and against the instance restored from that backup, so a suite can record
 * what it saw the first time and compare the second.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import pg from 'pg';
import { REPO_ROOT } from './instance';
import { ownerUrl, personalPaths, readPersonalConfig } from './paths';

/** The synthetic legacy history from the db test fixtures (no real applications). */
const LEDGER_FIXTURE_CSV = readFileSync(
  join(import.meta.dirname, '../../test/fixtures/ledger/activities.csv'),
  'utf8',
);

export interface SuiteContext {
  home: string;
  url: string;
  secretFile: string;
  evidence: string;
  check: (id: string, name: string, ok: boolean, detail?: string) => void;
  /** Restarts the instance (down, then up) and answers its address. */
  restart: () => Promise<string>;
  phase: 'original' | 'restored';
}
export type PersonalSuite = (ctx: SuiteContext) => Promise<void>;

/** The parts of API answers this suite reads. */
interface Body {
  counts?: Record<string, number>;
  accepted?: Array<{ external_id: string; activity_id: string }>;
  evidence_id?: string;
  items?: Array<{ activity_id: string; evidence_count: number }>;
  evidence?: Array<{ evidence_id: string }>;
}

async function session(url: string, secretFile: string): Promise<string> {
  const r = await fetch(`${url}/auth/local/signin`, {
    method: 'POST',
    headers: { origin: url, 'content-type': 'application/json' },
    body: JSON.stringify({ secret: readFileSync(secretFile, 'utf8').trim() }),
  });
  const c = r.headers.getSetCookie().find((x) => x.startsWith('wma_session='));
  if (!r.ok || !c) throw new Error(`sign-in failed (${r.status})`);
  return c.split(';')[0]!;
}

function api(url: string, cookie: string) {
  return async (method: string, path: string, body?: unknown, type?: string) => {
    const r = await fetch(`${url}${path}`, {
      method,
      headers: {
        cookie,
        origin: url,
        ...(body === undefined ? {} : { 'content-type': type ?? 'application/json' }),
      },
      body: body === undefined ? undefined : type ? (body as string) : JSON.stringify(body),
    });
    const text = await r.text();
    const json = r.headers.get('content-type')?.includes('json') ? (JSON.parse(text) as Body) : {};
    return { status: r.status, body: json, text };
  };
}

/**
 * A digest of the whole ledger: every event (by revision and content), evidence association,
 * evidence record and stored blob, plus the bytes of each file on disk.
 */
async function ledgerFingerprint(
  home: string,
): Promise<{ digest: string; events: number; files: number; missing: number }> {
  const paths = personalPaths(home);
  const cfg = readPersonalConfig(paths)!;
  const db = new pg.Client({ connectionString: ownerUrl(cfg) });
  await db.connect();
  try {
    const q = async (sql: string) => (await db.query(sql)).rows;
    const events = await q(
      `select id, activity_id, revision, seq, op, status, reason, local_date, occurred_at, result, mode,
              role_title, posting_url, amount, currency, basis, private_note
         from ledger_events order by seq`,
    );
    const activities = await q(
      `select id, domain, kind, opportunity_id, subject_id, organization_id, source_namespace, source_key,
              current_revision, voided, status from ledger_activities order by id`,
    );
    const links = await q(
      `select id, activity_id, evidence_id, purpose, added_seq, removed_seq from ledger_evidence_links order by id`,
    );
    const evidence = await q(
      `select id, blob_id, domain, label, display_name, redaction_of from ledger_evidence order by id`,
    );
    const blobs = await q(`select id, sha256, byte_count, blob_key from ledger_blobs order by id`);
    let missing = 0;
    const files = blobs.map((b) => {
      const p = join(paths.filesDir, b.blob_key as string);
      if (!existsSync(p)) {
        missing++;
        return null;
      }
      return createHash('sha256').update(readFileSync(p)).digest('hex') === b.sha256;
    });
    const digest = createHash('sha256')
      .update(JSON.stringify({ events, activities, links, evidence, blobs, files }))
      .digest('hex');
    return { digest, events: events.length, files: blobs.length, missing };
  } finally {
    await db.end();
  }
}

const seen: { digest?: string; download?: string } = {};

/** 01-F: the ledger and its files survive restarts and an encrypted backup and restore. */
export const ledgerSuite: PersonalSuite = async (ctx) => {
  const { check } = ctx;
  if (ctx.phase === 'original') {
    const call = api(ctx.url, await session(ctx.url, ctx.secretFile));
    const imported = await call('POST', '/api/ledger/import/commit', {
      csv: LEDGER_FIXTURE_CSV,
      batch_key: 'test-personal-legacy-01',
    });
    check(
      '01-D',
      'synthetic history imports through the API (13 rows, K01 refused)',
      imported.status === 201 &&
        imported.body.counts?.invalid === 1 &&
        (imported.body.counts?.accepted ?? 0) + (imported.body.counts?.review ?? 0) === 13,
      `status ${imported.status}`,
    );
    const a02 = imported.body.accepted?.find(
      (x: { external_id: string }) => x.external_id === 'A02',
    );
    const text = 'Synthetic receipt for A02 (test:personal).\n';
    const up = await call(
      'POST',
      '/api/ledger/evidence?idempotency_key=test-personal-a02&domain=employment&label=receipt&name=a02-receipt.txt',
      text,
      'text/plain',
    );
    const link = a02
      ? await call('POST', `/api/ledger/activities/${a02.activity_id}/evidence`, {
          idempotency_key: 'test-personal-a02-link',
          evidence_id: up.body.evidence_id,
          purpose: 'confirmation',
          attestation: 'Synthetic employer receipt',
        })
      : { status: 0 };
    check(
      '01-A',
      'a receipt is stored and linked deliberately',
      up.status === 201 && link.status === 201,
    );
    const before = await ledgerFingerprint(ctx.home);
    const url = await ctx.restart();
    const after = await ledgerFingerprint(ctx.home);
    const again = api(url, await session(url, ctx.secretFile));
    const dl = await again('GET', `/api/ledger/evidence/${up.body.evidence_id}/download`);
    seen.download = dl.text;
    check(
      '01-F',
      'ledger events, links and files are unchanged across a restart',
      before.digest === after.digest && before.missing === 0 && dl.text === text,
      `${before.events} events, ${before.files} files`,
    );
    seen.digest = after.digest;
    return;
  }
  const fp = await ledgerFingerprint(ctx.home);
  check(
    '01-F',
    'restored ledger matches: events, revisions, links, evidence and file hashes',
    seen.digest !== undefined && fp.digest === seen.digest && fp.missing === 0,
    `${fp.events} events, ${fp.files} files`,
  );
  const call = api(ctx.url, await session(ctx.url, ctx.secretFile));
  const list = await call('GET', '/api/ledger/activities?domain=employment&q=Acorn');
  const withFile = (list.body.items ?? []).find(
    (i: { evidence_count: number }) => i.evidence_count > 0,
  );
  const detail = withFile
    ? await call('GET', `/api/ledger/activities/${withFile.activity_id}`)
    : null;
  const ev = detail?.body.evidence?.[0];
  const dl = ev ? await call('GET', `/api/ledger/evidence/${ev.evidence_id}/download`) : null;
  check(
    '01-F',
    'restored receipt downloads with the same bytes',
    !!dl && dl.text === seen.download,
  );
};

/** Saved reports and export files: snapshot hashes, file hashes and bytes on disk. */
async function reportFingerprint(
  home: string,
): Promise<{ digest: string; snapshots: number; files: number; bad: number }> {
  const paths = personalPaths(home);
  const cfg = readPersonalConfig(paths)!;
  const db = new pg.Client({ connectionString: ownerUrl(cfg) });
  await db.connect();
  try {
    const snapshots = (
      await db.query(
        `select id, root_id, revision, type, data_sha256 from report_snapshots order by id`,
      )
    ).rows;
    const files = (
      await db.query(
        `select id, format, sha256, byte_count, blob_key from report_files order by id`,
      )
    ).rows;
    let bad = 0;
    for (const f of files) {
      const p = join(paths.filesDir, f.blob_key as string);
      if (!existsSync(p) || createHash('sha256').update(readFileSync(p)).digest('hex') !== f.sha256)
        bad++;
    }
    const digest = createHash('sha256').update(JSON.stringify({ snapshots, files })).digest('hex');
    return { digest, snapshots: snapshots.length, files: files.length, bad };
  } finally {
    await db.end();
  }
}

async function downloadSha(url: string, cookie: string, fileId: string) {
  const r = await fetch(`${url}/api/reports/files/${fileId}`, { headers: { cookie } });
  const bytes = Buffer.from(await r.arrayBuffer());
  return {
    status: r.status,
    sha: createHash('sha256').update(bytes).digest('hex'),
    disposition: r.headers.get('content-disposition') ?? '',
    cache: r.headers.get('cache-control') ?? '',
  };
}

const reportSeen: {
  digest?: string;
  files?: Record<string, string>;
  reportId?: string;
  revision2?: string;
  digests?: { r1: string; r2: string };
} = {};

/**
 * 02-F: a report exported through the running instance survives a restart and an encrypted
 * backup and restore: same snapshot, same files, same bytes. Runs after the ledger suite,
 * which imported the synthetic history and linked A02's receipt.
 */
export const reportsSuite: PersonalSuite = async (ctx) => {
  const { check } = ctx;
  if (ctx.phase === 'original') {
    const cookie = await session(ctx.url, ctx.secretFile);
    const call = api(ctx.url, cookie);
    const made = await call('POST', '/api/reports', {
      version: 1,
      request_key: 'test-personal-report-01',
      type: 'employment',
      // The fixture-only week: the browser checks record their own activities from Dec 14.
      start: '2026-12-06',
      end: '2026-12-12',
      zone: 'America/Chicago',
    });
    const view = made.body as unknown as {
      id?: string;
      data?: {
        employment?: { submitted: number; with_receipt: number };
        evidence?: Array<{ link_id: string; purpose: string }>;
      };
    };
    check(
      '02-A',
      'an employment report freezes the synthetic oracle (Dec 6-12: 1 submitted, with its receipt)',
      made.status === 201 &&
        view.data?.employment?.submitted === 1 &&
        view.data?.employment?.with_receipt === 1,
      `status ${made.status}; submitted ${view.data?.employment?.submitted}, with receipt ${view.data?.employment?.with_receipt}`,
    );
    const receipt = view.data?.evidence?.find((e) => e.purpose === 'confirmation');
    const ex = await call('POST', `/api/reports/${view.id}/exports`, {
      request_key: 'test-personal-export-01',
      formats: ['pdf', 'csv', 'json'],
      zip: false,
    });
    const zip = await call('POST', `/api/reports/${view.id}/exports`, {
      request_key: 'test-personal-export-02',
      formats: ['pdf'],
      zip: true,
      evidence_link_ids: receipt ? [receipt.link_id] : [],
    });
    const files = [
      ...(((ex.body as unknown as { files?: Array<{ id: string; format: string }> }).files ??
        []) as Array<{ id: string; format: string }>),
      ...(((zip.body as unknown as { files?: Array<{ id: string; format: string }> }).files ??
        []) as Array<{ id: string; format: string }>),
    ];
    const shas: Record<string, string> = {};
    let headersOk = true;
    for (const f of files) {
      const d = await downloadSha(ctx.url, cookie, f.id);
      shas[f.id] = d.sha;
      headersOk &&=
        d.status === 200 &&
        d.disposition.startsWith('attachment;') &&
        d.cache === 'private, no-store';
    }
    check(
      '02-E',
      'PDF, CSV, JSON and a ZIP with one chosen receipt download as private attachments',
      ex.status === 201 && zip.status === 201 && files.length === 4 && headersOk,
      `${files.length} files`,
    );
    const before = await reportFingerprint(ctx.home);
    const url = await ctx.restart();
    const after = await reportFingerprint(ctx.home);
    const again = await session(url, ctx.secretFile);
    let same = true;
    for (const [id, sha] of Object.entries(shas))
      same &&= (await downloadSha(url, again, id)).sha === sha;
    check(
      '02-F',
      'saved reports and export files are unchanged across a restart',
      before.digest === after.digest && after.bad === 0 && same,
      `${after.snapshots} reports, ${after.files} files`,
    );
    // 02-F: correct a record, prepare revision 2; revision 1 and its files stay as they were.
    const call2 = api(url, again);
    const r1 = (await call2('GET', `/api/reports/${view.id}`)).body as unknown as {
      data_sha256?: string;
      live_changed?: boolean;
      data?: { rows?: Array<{ activity_id: string; kind: string }> };
    };
    const target = r1.data?.rows?.find((r) => r.kind === 'application');
    const detail = target
      ? ((await call2('GET', `/api/ledger/activities/${target.activity_id}`)).body as unknown as {
          activity?: { revision: number };
        })
      : {};
    const fixed = target
      ? await call2('POST', `/api/ledger/activities/${target.activity_id}/corrections`, {
          idempotency_key: 'test-personal-correct-01',
          expected_revision: detail.activity?.revision ?? 1,
          reason: 'Synthetic correction for the revision check',
          changes: { role_title: 'Corrected Synthetic Role' },
        })
      : { status: 0 };
    const r1b = (await call2('GET', `/api/reports/${view.id}`)).body as unknown as {
      data_sha256?: string;
      live_changed?: boolean;
    };
    const rev2 = await call2('POST', `/api/reports/${view.id}/regenerate`, {
      request_key: 'test-personal-regenerate-01',
    });
    const v2 = rev2.body as unknown as { id?: string; revision?: number; data_sha256?: string };
    const ex2 = await call2('POST', `/api/reports/${v2.id}/exports`, {
      request_key: 'test-personal-export-03',
      formats: ['csv'],
    });
    const f2 = ((ex2.body as unknown as { files?: Array<{ id: string }> }).files ?? [])[0];
    const csv2 = f2
      ? await fetch(`${url}/api/reports/files/${f2.id}`, { headers: { cookie: again } })
      : null;
    const csv2Text = csv2 ? await csv2.text() : '';
    let rev1Same = true;
    for (const [id, sha] of Object.entries(shas))
      rev1Same &&= (await downloadSha(url, again, id)).sha === sha;
    check(
      '02-F',
      'after a correction, revision 1 keeps its digest and file bytes; revision 2 shows the change',
      fixed.status === 200 &&
        r1b.data_sha256 === r1.data_sha256 &&
        r1b.live_changed === true &&
        rev2.status === 201 &&
        v2.revision === 2 &&
        v2.data_sha256 !== r1.data_sha256 &&
        csv2Text.includes('Corrected Synthetic Role') &&
        rev1Same,
      `correction ${fixed.status}, revision ${v2.revision}`,
    );
    if (f2) shas[f2.id] = createHash('sha256').update(Buffer.from(csv2Text)).digest('hex');
    reportSeen.digest = (await reportFingerprint(ctx.home)).digest;
    // The correction is a new ledger event; the backup (taken after every suite) includes it.
    seen.digest = (await ledgerFingerprint(ctx.home)).digest;
    reportSeen.files = shas;
    reportSeen.reportId = view.id;
    reportSeen.revision2 = v2.id;
    reportSeen.digests = { r1: r1.data_sha256 ?? '', r2: v2.data_sha256 ?? '' };
    return;
  }
  const fp = await reportFingerprint(ctx.home);
  check(
    '02-F',
    'restored reports match: snapshot hashes, export records and file bytes',
    reportSeen.digest !== undefined && fp.digest === reportSeen.digest && fp.bad === 0,
    `${fp.snapshots} reports, ${fp.files} files`,
  );
  const cookie = await session(ctx.url, ctx.secretFile);
  let same = Object.keys(reportSeen.files ?? {}).length === 5;
  for (const [id, sha] of Object.entries(reportSeen.files ?? {}))
    same &&= (await downloadSha(ctx.url, cookie, id)).sha === sha;
  const get = api(ctx.url, cookie);
  const one = (await get('GET', `/api/reports/${reportSeen.reportId}`)).body as unknown as {
    data_sha256?: string;
    revisions?: unknown[];
  };
  const two = (await get('GET', `/api/reports/${reportSeen.revision2}`)).body as unknown as {
    data_sha256?: string;
  };
  check(
    '02-F',
    'restored: both revisions open with their digests, and all five files have the same bytes',
    same &&
      one.data_sha256 === reportSeen.digests?.r1 &&
      two.data_sha256 === reportSeen.digests?.r2 &&
      one.revisions?.length === 2,
  );
};

const profileSeen: { digest?: string; manifest?: string; pinned?: string; pub?: string } = {};

const PROFILE_TABLES = [
  'profile_sources',
  'profile_drafts',
  'profile_revisions',
  'profile_manifests',
  'inference_operations',
];
const LEAD_TABLES = [
  'leads',
  'lead_sources',
  'lead_observations',
  'lead_extractions',
  'lead_evaluations',
  'lead_decisions',
];

/** Every row of these tables, by content. */
async function rowsFingerprint(
  home: string,
  tables: string[],
): Promise<{ digest: string; counts: Record<string, number> }> {
  const db = new pg.Client({
    connectionString: ownerUrl(readPersonalConfig(personalPaths(home))!),
  });
  await db.connect();
  try {
    const rows: Record<string, string[]> = {};
    for (const t of tables) {
      const r = await db.query<{ row: string }>(
        `select to_jsonb(t)::text as row from ${t} t order by 1`,
      );
      rows[t] = r.rows.map((x) => x.row);
    }
    return {
      digest: createHash('sha256').update(JSON.stringify(rows)).digest('hex'),
      counts: Object.fromEntries(tables.map((t) => [t, rows[t]!.length])),
    };
  } finally {
    await db.end();
  }
}

/**
 * 03: approved versions, a frozen manifest and the public view are the same after a restart and
 * after an encrypted backup is restored somewhere else, and leave the ledger alone.
 */
export const profileSuite: PersonalSuite = async (ctx) => {
  const { check } = ctx;
  const P = '/api/owner-profile';
  const day = { as_of: '2026-12-21' };
  let call = api(ctx.url, await session(ctx.url, ctx.secretFile));
  if (ctx.phase === 'original') {
    const ledgerBefore = await ledgerFingerprint(ctx.home);
    const source = (
      (await call('POST', `${P}/sources`, { kind: 'document', label: 'Synthetic letter' }))
        .body as unknown as { id: string }
    ).id;
    const view = (await call('GET', `${P}/sections/facts`)).body as unknown as {
      draft: { version: number; items: unknown[] };
      approved: { id: string } | null;
    };
    const saved = await call('PUT', `${P}/sections/facts/draft`, {
      expected_version: view.draft.version,
      items: [
        ...view.draft.items,
        {
          id: 'suite-skill',
          kind: 'experience',
          state: 'stated',
          confidence: 'documented',
          sources: [{ source_id: source }],
          competency: 'Synthetic Skill',
          basis: 'paid_production',
          authorship: 'independent',
          periods: [{ start: '2020-01-01', end: '2021-01-01' }],
          approved_wording: 'A synthetic claim.',
          disclosure: 'public',
          private_note: 'SENTINEL-PRIVATE',
        },
      ],
    });
    const approved = await call('POST', `${P}/sections/facts/approve`, {
      expected_version: view.draft.version + 1,
      expected_revision_id: view.approved?.id ?? null,
      item_ids: ['suite-skill'],
    });
    const manifest = await call('POST', `${P}/manifests`, day);
    profileSeen.manifest = (manifest.body as unknown as { id: string }).id;
    const pub = await call('POST', `${P}/public-view`, day);
    check(
      '03-A',
      'a fact is approved and only its approved wording is public',
      saved.status === 200 &&
        approved.status === 201 &&
        pub.text.includes('A synthetic claim.') &&
        !pub.text.includes('SENTINEL'),
      `save ${saved.status}, approve ${approved.status}`,
    );
    profileSeen.pinned = (await call('GET', `${P}/manifests/${profileSeen.manifest}`)).text;
    profileSeen.pub = pub.text;
    const before = await rowsFingerprint(ctx.home, PROFILE_TABLES);
    const url = await ctx.restart();
    call = api(url, await session(url, ctx.secretFile));
    const after = await rowsFingerprint(ctx.home, PROFILE_TABLES);
    profileSeen.digest = after.digest;
    check(
      '03-F',
      'the profile is unchanged across a restart, and the ledger was never touched',
      before.digest === after.digest &&
        (await ledgerFingerprint(ctx.home)).digest === ledgerBefore.digest,
      `${after.counts.profile_revisions} approved versions`,
    );
    return;
  }
  const fp = await rowsFingerprint(ctx.home, PROFILE_TABLES);
  const pinned = await call('GET', `${P}/manifests/${profileSeen.manifest}`);
  const pub = await call('POST', `${P}/public-view`, day);
  check(
    '03-F',
    'restored profile matches: sources, drafts, versions, manifest and public view',
    fp.digest === profileSeen.digest &&
      pinned.text === profileSeen.pinned &&
      pub.text === profileSeen.pub,
    `${fp.counts.profile_revisions} approved versions`,
  );
};

const leadSeen: { digest?: string; id?: string; text?: string } = {};

/**
 * 04: a frozen evaluation, its evidence and the decision on it are the same after a restart and
 * after a restore somewhere else, compute again to the same result, and leave the ledger alone.
 */
export const evaluationSuite: PersonalSuite = async (ctx) => {
  const { check } = ctx;
  const L = '/api/leads';
  let call = api(ctx.url, await session(ctx.url, ctx.secretFile));
  const reproduces = async () =>
    (
      (await call('POST', `${L}/evaluations/${leadSeen.id}/reproduce`, {})).body as unknown as {
        matches: boolean;
      }
    ).matches;
  if (ctx.phase === 'original') {
    const ledgerBefore = await ledgerFingerprint(ctx.home);
    const text = 'Synthetic Engineer\nCompany: Juniper Example\nSENTINEL-LEAD last line.';
    const made = await call('POST', L, {
      request_key: 'suite-lead-0001',
      label: 'Synthetic lead',
      context: {
        type: 'employment',
        variant: 'primary',
        engagement: 'employee',
        channel: 'direct',
      },
      source: {
        role: 'self_hiring_employer',
        url: 'https://juniper.example/jobs/1?token=SENTINEL',
      },
      text,
    });
    const lead = (made.body as unknown as { id: string }).id;
    const view = (await call('GET', `${L}/${lead}`)).text;
    const e = await call('POST', `${L}/${lead}/evaluate`, { as_of: '2026-12-21' });
    const body = e.body as unknown as { id: string; effective: { action: string } };
    leadSeen.id = body.id;
    const skip = await call('POST', `${L}/evaluations/${leadSeen.id}/decisions`, {
      decision: 'skip',
      points: [],
      rationale: 'Synthetic decision',
      expires_on: null,
    });
    check(
      '04-A',
      'pasted text is kept, the address loses its token, and text nobody read is not cleared',
      made.status === 201 &&
        view.includes('SENTINEL-LEAD') &&
        !view.includes('token=') &&
        e.status === 201 &&
        body.effective.action === 'review' &&
        skip.status === 201,
      `lead ${made.status}, evaluation ${e.status}, decision ${skip.status}`,
    );
    leadSeen.text = (await call('GET', `${L}/evaluations/${leadSeen.id}`)).text;
    const before = await rowsFingerprint(ctx.home, LEAD_TABLES);
    const url = await ctx.restart();
    call = api(url, await session(url, ctx.secretFile));
    const after = await rowsFingerprint(ctx.home, LEAD_TABLES);
    leadSeen.digest = after.digest;
    check(
      '04-F',
      'leads are unchanged across a restart, compute again the same, and never touched the ledger',
      before.digest === after.digest &&
        (await reproduces()) &&
        (await ledgerFingerprint(ctx.home)).digest === ledgerBefore.digest,
      `${after.counts.lead_evaluations} evaluations`,
    );
    return;
  }
  const fp = await rowsFingerprint(ctx.home, LEAD_TABLES);
  const same = (await call('GET', `${L}/evaluations/${leadSeen.id}`)).text === leadSeen.text;
  check(
    '04-F',
    'restored leads match: evidence, facts, evaluations and decisions, and compute again the same',
    fp.digest === leadSeen.digest && same && (await reproduces()),
    `${fp.counts.lead_observations} observations, ${fp.counts.lead_evaluations} evaluations`,
  );
};

const VERIFICATION_TABLES = [
  ...LEAD_TABLES,
  'lead_attempts',
  'organizations',
  'organization_relations',
  'openings',
  'opening_links',
  'verification_checks',
  'verification_answers',
  'verification_decisions',
];
const verified: { digest?: string; id?: string; text?: string; lead?: string } = {};

/**
 * 05: records, link history and frozen decisions are the same after a restart and after a restore
 * somewhere else, and none of phases 03 to 05 ever touched the ledger or the reports.
 */
export const verificationSuite: PersonalSuite = async (ctx) => {
  const { check } = ctx;
  const V = '/api/verification';
  let call = api(ctx.url, await session(ctx.url, ctx.secretFile));
  const idOf = (r: { body: unknown }) => (r.body as { id: string }).id;
  const reproduces = async () =>
    (
      (await call('POST', `${V}/decisions/${verified.id}/reproduce`, {})).body as unknown as {
        matches: boolean;
      }
    ).matches;
  if (ctx.phase === 'original') {
    const before = [await ledgerFingerprint(ctx.home), await reportFingerprint(ctx.home)].map(
      (f) => f.digest,
    );
    const board = 'https://boards.greenhouse.io/juniper/jobs/42';
    const lead = idOf(
      await call('POST', '/api/leads', {
        request_key: 'suite-verify-0001',
        label: 'Synthetic opening',
        context: {
          type: 'employment',
          variant: 'primary',
          engagement: 'employee',
          channel: 'direct',
        },
        source: { role: 'self_hiring_employer', url: board },
        text: 'Synthetic Engineer\nCompany: Juniper Example\nPassword: SENTINEL-SECRET',
      }),
    );
    verified.lead = lead;
    const first = (await call('GET', `/api/leads/${lead}`)).body as unknown as {
      sources: { id: string; observations: { id: string }[] }[];
    };
    const source = first.sources[0]!;
    const org = idOf(
      await call('POST', `${V}/organizations`, {
        name: 'Juniper Example',
        domain: 'juniper.example',
      }),
    );
    const opening = idOf(
      await call('POST', `${V}/openings`, {
        organization_id: org,
        title: 'Synthetic Engineer',
        requisition: 'R-1',
        division: null,
      }),
    );
    const link = await call('PUT', `${V}/sources/${source.id}/link`, {
      opening_id: opening,
      expected_opening_id: null,
      reason: 'Synthetic link',
    });
    const record = (quote: string) =>
      call('POST', `${V}/checks`, {
        topic: 'vacancy',
        opening_id: opening,
        says: 'open',
        evidence: [{ observation_id: source.observations[0]!.id, quote }],
        confidence: 'high',
        effective_from: null,
        effective_until: null,
        expires_on: '2099-01-01',
        note: null,
      });
    const good = await record('Synthetic Engineer');
    const invented = await record('Words nobody wrote');
    const d = await call('POST', `${V}/leads/${lead}/decide`, {});
    const body = d.body as unknown as {
      id: string;
      standing: string;
      result: { permission_to_contact: boolean };
    };
    verified.id = body.id;
    check(
      '05-A',
      'secrets are cut, invented quotes refused, and an unverified opening stays in review',
      !JSON.stringify(first).includes('SENTINEL-SECRET') &&
        link.status === 200 &&
        good.status === 201 &&
        invented.status === 422 &&
        body.standing === 'review' &&
        body.result.permission_to_contact === false,
      `check ${good.status}, invented quote ${invented.status}, decision ${d.status}`,
    );
    const rows = await rowsFingerprint(ctx.home, VERIFICATION_TABLES);
    // The lead added here is newer than what the evaluation suite saw.
    leadSeen.digest = (await rowsFingerprint(ctx.home, LEAD_TABLES)).digest;
    profileSeen.digest = (await rowsFingerprint(ctx.home, PROFILE_TABLES)).digest;
    const url = await ctx.restart();
    call = api(url, await session(url, ctx.secretFile));
    verified.digest = (await rowsFingerprint(ctx.home, VERIFICATION_TABLES)).digest;
    verified.text = (await call('GET', `${V}/leads/${lead}`)).text;
    const after = [await ledgerFingerprint(ctx.home), await reportFingerprint(ctx.home)].map(
      (f) => f.digest,
    );
    check(
      '05-F',
      'verification is unchanged across a restart, computes again the same, and never touched ledger or reports',
      rows.digest === verified.digest && (await reproduces()) && before.join() === after.join(),
      `${rows.counts.verification_checks} checks, ${rows.counts.verification_decisions} decisions`,
    );
    return;
  }
  const fp = await rowsFingerprint(ctx.home, VERIFICATION_TABLES);
  const same = (await call('GET', `${V}/leads/${verified.lead}`)).text === verified.text;
  check(
    '05-F',
    'restored verification matches: records, link history and decisions, and computes again the same',
    fp.digest === verified.digest && same && (await reproduces()),
    `${fp.counts.verification_checks} checks, ${fp.counts.verification_decisions} decisions`,
  );
};

const DISCOVERY_TABLES = [
  'discovery_runs',
  'discovery_outcomes',
  'discovery_aliases',
  'discovery_receipts',
];
const found: { digest?: string; text?: string } = {};
/** The public interfaces a run may ask. Everything else is a failure of this suite. */
const PUBLIC = new Set([
  'boards-api.greenhouse.io',
  'api.lever.co',
  'api.ashbyhq.com',
  'hacker-news.firebaseio.com',
]);

/**
 * 06: after the two runs of the browser check, the same answers again add no lead and no text. The
 * real command, with the network cut, asks only public interfaces and loses nothing. A stop flag
 * keeps it from asking at all. What was found survives a restart and a restore.
 */
export const discoverySuite: PersonalSuite = async (ctx) => {
  const { check } = ctx;
  const D = '/api/discovery';
  let call = api(ctx.url, await session(ctx.url, ctx.secretFile));
  if (ctx.phase === 'original') {
    const root = dirname(ctx.home);
    const worker = join(REPO_ROOT, 'apps/worker');
    const node = (args: string[], env: Record<string, string> = {}) =>
      spawnSync(process.execPath, ['--import', 'tsx', ...args], {
        cwd: worker,
        encoding: 'utf8',
        timeout: 120_000,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          WMA_MODE: 'discover',
          WMA_HOME: ctx.home,
          ...env,
        },
      });
    const report = join(root, 'discover-egress.json');
    const real = (command: string) => {
      const r = node(
        [
          '--import',
          join(REPO_ROOT, 'tests/personal/egress-spy.mjs'),
          'src/personal/main.ts',
          command,
        ],
        { WMA_EGRESS_REPORT: report },
      );
      const e = JSON.parse(readFileSync(report, 'utf8')) as Record<string, string[]>;
      const other = [...e.connections!, ...e.lookups!, ...e.processes!];
      return { out: r.stdout + r.stderr, status: r.status, asked: e.fetches!, other };
    };
    const ledger = await ledgerFingerprint(ctx.home);

    const alerts = mkdtempSync(join(root, 'alerts-'));
    const cycle = () => node(['test/personal/cycle.ts', alerts, '2', 'now']).status === 0;
    const kept = LEAD_TABLES.filter((t) => t !== 'lead_evaluations');
    const texts = await rowsFingerprint(ctx.home, kept);
    const again = cycle();
    check(
      '06-A',
      'the same answers a third time add no lead and no text',
      again && (await rowsFingerprint(ctx.home, kept)).digest === texts.digest,
      `${texts.counts.leads} leads`,
    );
    // The profile was changed since the walk, so that run judged anew. The next one has no reason to.
    const all = [...PROFILE_TABLES, ...VERIFICATION_TABLES];
    const before = await rowsFingerprint(ctx.home, all);
    check(
      '06-A',
      'and a fourth time change nothing at all: no judgement, check, link or decision',
      cycle() && (await rowsFingerprint(ctx.home, all)).digest === before.digest,
      `${before.counts.lead_evaluations} evaluations`,
    );

    const stop = personalPaths(ctx.home).stopFile;
    writeFileSync(stop, '');
    const stopped = real('due');
    rmSync(stop);
    const cut = real('due');
    const second = real('due');
    check(
      '06-B',
      'the real command asks public interfaces only, once a day, and nobody while stopped',
      stopped.status === 0 &&
        !stopped.asked.length &&
        cut.status === 0 &&
        cut.asked.length > 0 &&
        cut.asked.every((h) => PUBLIC.has(h)) &&
        second.out.includes('nothing is due') &&
        !second.asked.length &&
        ![stopped, cut, second].some((r) => r.other.length),
      [...new Set(cut.asked)].join(', '),
    );
    check(
      '06-C',
      'with every source down, no lead, decision or ledger entry changed',
      (await rowsFingerprint(ctx.home, all)).digest === before.digest &&
        (await ledgerFingerprint(ctx.home)).digest === ledger.digest,
    );
    // What was judged here is newer than what the earlier suites saw.
    profileSeen.digest = (await rowsFingerprint(ctx.home, PROFILE_TABLES)).digest;
    leadSeen.digest = (await rowsFingerprint(ctx.home, LEAD_TABLES)).digest;
    verified.digest = (await rowsFingerprint(ctx.home, VERIFICATION_TABLES)).digest;
    writeFileSync(join(ctx.evidence, '06-discover-status.txt'), real('status').out);

    const rows = await rowsFingerprint(ctx.home, DISCOVERY_TABLES);
    const url = await ctx.restart();
    call = api(url, await session(url, ctx.secretFile));
    found.digest = (await rowsFingerprint(ctx.home, DISCOVERY_TABLES)).digest;
    found.text = (await call('GET', D)).text;
    check(
      '06-F',
      'runs and what they found are unchanged across a restart',
      rows.digest === found.digest,
      `${rows.counts.discovery_runs} runs, ${rows.counts.discovery_aliases} postings`,
    );
    return;
  }
  const fp = await rowsFingerprint(ctx.home, DISCOVERY_TABLES);
  check(
    '06-F',
    'restored discovery matches: runs, answers, postings and receipts',
    fp.digest === found.digest && (await call('GET', D)).text === found.text,
    `${fp.counts.discovery_runs} runs, ${fp.counts.discovery_aliases} postings`,
  );
};

const APPLICATION_TABLES = [
  'application_packets',
  'application_authorizations',
  'application_attempts',
  'application_events',
  'application_grants',
  'application_runs',
  'application_visits',
];
const sentBefore: { digest?: string; attempts?: string } = {};

/**
 * 07 and 08: what the browser checks sent to an endpoint on this machine stays one attempt each
 * through a restart, another turn of the timer and a restore. A restored copy cannot know what was
 * sent since, so it holds no approval and no standing permission.
 */
export const applicationSuite: PersonalSuite = async (ctx) => {
  const { check } = ctx;
  const url = ctx.phase === 'original' ? await ctx.restart() : ctx.url;
  const call = api(url, await session(url, ctx.secretFile));
  const REVOCABLE = ['application_authorizations', 'application_grants'];
  const kept = APPLICATION_TABLES.filter((t) => !REVOCABLE.includes(t));
  const db = new pg.Client({
    connectionString: ownerUrl(readPersonalConfig(personalPaths(ctx.home))!),
  });
  await db.connect();
  try {
    const live = async () => {
      const out: number[] = [];
      for (const t of REVOCABLE) {
        const { rows } = await db.query<{ n: number }>(
          `select count(*)::int n from ${t} where revoked_at is null`,
        );
        out.push(rows[0]!.n);
      }
      return out;
    };
    const seen = async () => {
      const fp = await rowsFingerprint(ctx.home, kept);
      const { attempts } = (await call('GET', '/api/sending')).body as { attempts: unknown[] };
      return { digest: fp.digest, counts: fp.counts, attempts: JSON.stringify(attempts) };
    };
    const now = await seen();
    if (ctx.phase === 'original') {
      const [words, grants] = await live();
      check(
        '07-A',
        'one attempt for each approval, one of them taken back, and one under the standing permission',
        now.counts.application_attempts === 4 && words === 3 && grants === 1,
      );
      const root = dirname(ctx.home);
      const ledger = await ledgerFingerprint(ctx.home);
      // The earlier suites changed the profile, which ended the permission. It is given again, and
      // another daily run is due: every source answers as before, with both ways to the same job.
      const can = (await call('GET', '/api/sending/grant/options')).body as unknown as {
        version: string;
        items: { section: string; id: string; asks: string }[];
      };
      const given = await call('POST', '/api/sending/grant', {
        employers: 'verified',
        version: can.version,
        // The one the owner did not allow before is not allowed now either.
        items: can.items
          .filter((i) => !i.asks.includes('driving licence'))
          .map(({ section, id }) => ({ section, id })),
        per_day: 5,
        days: 7,
      });
      const file = join(personalPaths(ctx.home).configDir, 'discovery.json');
      const settings = JSON.parse(readFileSync(file, 'utf8')) as object;
      writeFileSync(file, JSON.stringify({ ...settings, at: '00:02' }));
      const r = spawnSync(
        process.execPath,
        ['--import', 'tsx', 'test/personal/timer-tick.ts', root, 'glass_trade'],
        {
          cwd: join(REPO_ROOT, 'apps/worker'),
          encoding: 'utf8',
          timeout: 120_000,
          env: { PATH: process.env.PATH, HOME: process.env.HOME, WMA_HOME: ctx.home },
        },
      );
      writeFileSync(join(ctx.evidence, '08-tick-after-restart.json'), r.stdout + r.stderr);
      const tick = JSON.parse(r.stdout || '{"commands":[]}') as {
        got?: unknown[];
        commands: { status: number; said: string[] }[];
      };
      const [found, applied] = tick.commands.map((c) => c.said.join('\n'));
      const after = await seen();
      check(
        '08-A',
        'after a restart, with the permission on, the next daily run reads the same jobs and sends nothing',
        given.status === 201 &&
          tick.commands.every((c) => c.status === 0) &&
          /^run .*: partial/.test(found ?? '') &&
          /hn-thread: ok, 1 unchanged/.test(found ?? '') &&
          !/^(?:off|nothing)/.test(applied ?? 'off') &&
          tick.got?.length === 0 &&
          after.attempts === now.attempts &&
          (await ledgerFingerprint(ctx.home)).digest === ledger.digest,
        (applied ?? '').replaceAll('\n', ', '),
      );
      Object.assign(sentBefore, after);
      rmSync(file);
      return;
    }
    check(
      '07-F 08-F',
      'a restore keeps every attempt and withdraws every approval and permission',
      now.digest === sentBefore.digest &&
        now.attempts === sentBefore.attempts &&
        (await live()).every((n) => n === 0),
    );
  } finally {
    await db.end();
  }
};
