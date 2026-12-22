/**
 * Phase suites for `pnpm test:personal`. Each suite runs twice: against the original instance
 * (before the backup) and against the instance restored from that backup, so a suite can record
 * what it saw the first time and compare the second.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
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
