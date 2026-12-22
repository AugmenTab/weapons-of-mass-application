/**
 * The shared synthetic oracle state (fixtures/ledger, see its README): the legacy history with
 * deliberately linked synthetic receipts, and optionally the mixed history. Used by the report
 * tests in this package and by the API export tests.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import type { TenantHandle } from '../src/client';
import { ledger } from '../src';

export const FIXTURES = join(__dirname, 'fixtures/ledger');
export const LEGACY_CSV = readFileSync(join(FIXTURES, 'activities.csv'), 'utf8');
export const MIXED_CSV = readFileSync(join(FIXTURES, 'mixed.csv'), 'utf8');

export const SYNTHETIC_PDF = Buffer.from(
  '%PDF-1.4\n% Synthetic confirmation page for C01 (fictional)\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n',
);

export interface Owner {
  handle: TenantHandle;
  userId: string;
}

const k = () => `fx-${randomUUID()}`;

export async function activityIds(
  owner: Owner,
  namespace: string,
): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const domain of ['employment', 'commercial'] as const) {
    let cursor: string | undefined;
    do {
      const page = await ledger.listLedgerActivities(owner.handle, owner.userId, {
        domain,
        limit: 100,
        cursor,
      });
      for (const i of page.items) {
        const d = await ledger.getActivityDetail(owner.handle, owner.userId, i.activity_id);
        if (d.activity.source_namespace === namespace && d.activity.source_key) {
          out[d.activity.source_key] = i.activity_id;
        }
      }
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
  }
  return out;
}

export async function attach(
  owner: Owner,
  root: string,
  activityId: string,
  bytes: Buffer | string,
  opts: {
    type?: string;
    label?: string;
    purpose?: 'confirmation' | 'supporting';
    domain?: 'employment' | 'commercial';
    name?: string;
  },
  deps: { now: () => Date },
) {
  const staged = await ledger.stageEvidence(
    root,
    Readable.from([Buffer.from(bytes)]),
    opts.type ?? 'text/plain',
  );
  const ev = await ledger.createEvidence(
    owner.handle,
    owner.userId,
    root,
    staged,
    {
      idempotency_key: k(),
      domain: opts.domain ?? 'employment',
      label: (opts.label ?? 'receipt') as never,
      display_name: opts.name ?? 'synthetic.txt',
      redaction_of: null,
    },
    deps,
  );
  const purpose = opts.purpose ?? 'confirmation';
  const link = await ledger.linkEvidence(
    owner.handle,
    owner.userId,
    activityId,
    {
      idempotency_key: k(),
      evidence_id: ev.evidence_id,
      purpose,
      attestation: purpose === 'confirmation' ? 'Synthetic receipt for this action' : null,
    },
    deps,
  );
  return { evidence_id: ev.evidence_id, link_id: link.link_id };
}

/**
 * Imports the legacy history (13 valid rows), supplies C01's synthetic authorization reference,
 * links synthetic receipts to A02, D01 and C01 and a separate cover letter to A01.
 */
export async function seedOracle(
  owner: Owner,
  root: string,
  deps: { now: () => Date },
  opts: { authorizeC01?: boolean } = {},
) {
  await ledger.commitImport(owner.handle, owner.userId, { csv: LEGACY_CSV, batch_key: k() }, deps);
  const ids = await activityIds(owner, 'legacy-jobs');
  if (opts.authorizeC01 !== false) {
    await ledger.correctActivity(
      owner.handle,
      owner.userId,
      ids.C01!,
      {
        idempotency_key: k(),
        expected_revision: 1,
        reason: 'Add the synthetic authorization reference',
        changes: { authorization_ref: 'SYNTHETIC-AUTH-C01' },
      },
      deps,
    );
  }
  const links = {
    A02: await attach(
      owner,
      root,
      ids.A02!,
      'Synthetic receipt: Acorn Example received your application.\n',
      { name: 'a02.txt' },
      deps,
    ),
    D01: await attach(
      owner,
      root,
      ids.D01!,
      'Synthetic receipt: Dogwood Example received your application.\n',
      { name: 'd01.txt' },
      deps,
    ),
    C01: await attach(
      owner,
      root,
      ids.C01!,
      SYNTHETIC_PDF,
      { type: 'application/pdf', label: 'confirmation_page', name: 'c01.pdf' },
      deps,
    ),
    A01: await attach(
      owner,
      root,
      ids.A01!,
      'Synthetic cover letter (fictional).\n',
      { label: 'cover_letter', purpose: 'supporting', name: 'cover.txt' },
      deps,
    ),
  };
  return { ids, links };
}

/** Imports the mixed history: S01 alone first, then every row, with ORG1 linked to Acorn. */
export async function seedMixed(
  owner: Owner,
  deps: { now: () => Date },
  opts: { only?: string[] } = {},
) {
  const orgs = await ledger.listOrganizations(owner.handle, owner.userId, 'Acorn Example');
  const acorn = orgs.find((o) => o.display_name === 'Acorn Example');
  return ledger.commitImport(
    owner.handle,
    owner.userId,
    {
      csv: MIXED_CSV,
      batch_key: k(),
      include: opts.only ?? null,
      organization_map: acorn ? { ORG1: acorn.id } : null,
    },
    deps,
  );
}
