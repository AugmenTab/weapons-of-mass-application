import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ledger } from '../src';
import { setupEnv, type TestEnv } from './helpers';

const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures/ledger', name), 'utf8');
const LEGACY = fixture('activities.csv');
const MIXED = fixture('mixed.csv');

let env: TestEnv;
const deps = { now: () => new Date('2026-12-21T15:00:00Z') };
const batch = () => `batch-${randomUUID()}`;

beforeAll(async () => {
  env = await setupEnv();
});
afterAll(async () => {
  await env.cleanup();
});

const count = async (table: string, tenant: string) =>
  Number(
    (await env.owner.query(`select count(*) from ${table} where tenant_id = $1`, [tenant])).rows[0]
      .count,
  );

/** The same file with its data rows in reverse order. */
function reversed(csv: string): string {
  const { header, records } = ledger.parseCsv(csv);
  const q = (c: string) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
  return [header, ...records.reverse().map((r) => r.cells)]
    .map((r) => r.map(q).join(','))
    .join('\n');
}

describe('CSV parsing', () => {
  it('handles a BOM, CRLF, quoted commas, quotes and embedded newlines', () => {
    const csv = '\uFEFFa,b,c\r\n1,"x, y","say ""hi"""\r\n2,"line one\nline two",\r\n\r\n';
    const { header, records } = ledger.parseCsv(csv);
    expect(header).toEqual(['a', 'b', 'c']);
    expect(records).toEqual([
      { line: 2, cells: ['1', 'x, y', 'say "hi"'] },
      { line: 3, cells: ['2', 'line one\nline two', ''] },
    ]);
  });
  it('refuses unterminated quotes, oversize files and too many rows', () => {
    expect(() => ledger.parseCsv('a\n"open')).toThrow(/never ends/);
    expect(() => ledger.parseCsv('a\n' + 'x'.repeat(ledger.IMPORT_MAX_BYTES))).toThrow(/larger/);
    expect(() => ledger.parseCsv('a\n' + '1\n'.repeat(ledger.IMPORT_MAX_ROWS + 1))).toThrow(
      /more than/,
    );
  });
  it('never guesses an unknown layout; an explicit mapping works', () => {
    expect(() => ledger.resolveLayout(['when', 'what'])).toThrow(/not recognized/);
    const renamed = [...ledger.LEGACY_COLUMNS].map((c) => `My ${c}`);
    const mapping = Object.fromEntries(ledger.LEGACY_COLUMNS.map((c) => [c, `My ${c}`]));
    expect(ledger.resolveLayout(renamed, 'legacy-jobs', mapping).format).toBe('legacy-jobs');
    expect(() =>
      ledger.resolveLayout(renamed, 'legacy-jobs', { ...mapping, kind: 'nope' }),
    ).toThrow(/Map the "kind"/);
  });
  it('the downloadable templates are synthetic and parse to their own layout', () => {
    for (const f of ['legacy-jobs', 'mixed-v2'] as const) {
      const t = ledger.importTemplate(f);
      expect(ledger.resolveLayout(ledger.parseCsv(t).header).format).toBe(f);
      expect(t).toMatch(/example/i);
    }
  });
});

describe('legacy-jobs import (oracle)', () => {
  it('previews 13 valid and K01 invalid at line 15 without writing anything', async () => {
    const T = await env.makeTenant();
    const p = await ledger.previewImport(T.handle, T.userId, { csv: LEGACY });
    expect(p.format).toBe('legacy-jobs');
    expect(p.counts).toMatchObject({ total: 14, valid: 13, invalid: 1 });
    const bad = p.rows.filter((r) => r.status === 'invalid');
    expect(bad).toEqual([expect.objectContaining({ external_id: 'K01', line: 15 })]);
    expect(bad[0]!.issues[0]).toMatchObject({ field: 'occurred', code: 'invalid_date' });
    const g = p.rows.find((r) => r.external_id === 'G01')!;
    expect(g.date).toBeNull();
    expect(g.warnings.map((w) => w.code)).toEqual(['unknown_date']);
    expect(p.rows.find((r) => r.external_id === 'C01')!.warnings.map((w) => w.code)).toEqual([
      'incomplete_provenance',
    ]);
    // A01 is Saturday in Chicago even though it is Dec 13 in UTC.
    expect(p.rows.find((r) => r.external_id === 'A01')!.date).toBe('2026-12-12');
    for (const t of [
      'ledger_activities',
      'ledger_events',
      'ledger_organizations',
      'ledger_import_batches',
    ]) {
      expect(await count(t, T.id), t).toBe(0);
    }
  });

  it('imports 13 rows once; a retry with a new batch key changes nothing', async () => {
    const T = await env.makeTenant();
    const key = batch();
    const r = await ledger.commitImport(T.handle, T.userId, { csv: LEGACY, batch_key: key }, deps);
    expect(r.counts).toMatchObject({ accepted: 13, invalid: 1, unchanged: 0 });
    expect(await count('ledger_events', T.id)).toBe(13);
    // Acorn: four events, one candidacy, one opportunity; one organization per employer.
    const acorn = await env.owner.query(
      `select count(distinct a.subject_id) as subjects, count(*) as events, count(distinct a.opportunity_id) as opps
         from ledger_activities a join ledger_organizations o on o.id = a.organization_id
        where a.tenant_id = $1 and o.display_name = 'Acorn Example'`,
      [T.id],
    );
    expect(acorn.rows[0]).toMatchObject({ subjects: '1', events: '4', opps: '1' });
    expect(await count('ledger_organizations', T.id)).toBe(10);
    // Unlinked actions have no candidacy.
    const unlinked = await env.owner.query(
      `select source_key from ledger_activities where tenant_id = $1 and subject_id is null order by source_key`,
      [T.id],
    );
    expect(unlinked.rows.map((x) => x.source_key)).toEqual(['H01', 'I01']);
    // The same batch key replays the stored result.
    const again = await ledger.commitImport(
      T.handle,
      T.userId,
      { csv: LEGACY, batch_key: key },
      deps,
    );
    expect(again).toMatchObject({ replayed: true, batch_id: r.batch_id });
    // A new batch key: 13 unchanged, 1 invalid, no events.
    const retry = await ledger.commitImport(
      T.handle,
      T.userId,
      { csv: LEGACY, batch_key: batch() },
      deps,
    );
    expect(retry.counts).toMatchObject({ accepted: 0, unchanged: 13, invalid: 1 });
    expect(await count('ledger_events', T.id)).toBe(13);
    // History rows read like manual ones; the source claim is not an attachment.
    const list = await ledger.listLedgerActivities(T.handle, T.userId, {
      domain: 'employment',
      limit: 50,
    });
    expect(list.items).toHaveLength(13);
    expect(list.items.every((i) => i.evidence_count === 0)).toBe(true);
    // Suppression covers imported submissions, including the undated one.
    const keys = await ledger.listLedgerSubmittedJobKeys(T.handle, T.userId);
    expect(keys.length).toBe(5 + 1);
  });

  it('a changed row is a conflict, never a silent overwrite', async () => {
    const T = await env.makeTenant();
    await ledger.commitImport(T.handle, T.userId, { csv: LEGACY, batch_key: batch() }, deps);
    const edited = LEGACY.replace(
      '2026-12-15,America/Chicago,personal,completed',
      '2026-12-16,America/Chicago,personal,completed',
    );
    const p = await ledger.previewImport(T.handle, T.userId, { csv: edited });
    expect(p.counts).toMatchObject({ unchanged: 12, conflict: 1, invalid: 1 });
    expect(p.rows.find((r) => r.status === 'conflict')!.external_id).toBe('A03');
  });

  it('selection imports only chosen rows; a posting already recorded by hand needs review', async () => {
    const T = await env.makeTenant();
    await ledger.recordActivity(
      T.handle,
      T.userId,
      {
        idempotency_key: `req-${randomUUID()}`,
        classification: { type: 'employment', variant: 'primary' },
        kind: 'application',
        new_organization: { display_name: 'Cedar Example' },
        new_opportunity: { role_title: 'API Engineer', url: 'https://cedar.example/c?ref=mail' },
        facts: { occurred: { precision: 'date', date: '2026-12-14' }, result: 'submitted' },
      },
      deps,
    );
    const p = await ledger.previewImport(T.handle, T.userId, { csv: LEGACY });
    const c = p.rows.find((r) => r.external_id === 'C01')!;
    expect(c.status).toBe('review');
    expect(c.warnings.map((w) => w.code)).toContain('possible_duplicate');
    const r = await ledger.commitImport(
      T.handle,
      T.userId,
      { csv: LEGACY, batch_key: batch(), include: ['B01', 'K01'] },
      deps,
    );
    expect(r.accepted.map((a) => a.external_id)).toEqual(['B01']);
    expect(r.counts.skipped).toBe(12);
  });
});

describe('mixed-v2 import (oracle)', () => {
  it('previews 12 valid and X01-X03 invalid, whatever the row order', async () => {
    const T = await env.makeTenant();
    for (const csv of [MIXED, reversed(MIXED)]) {
      const p = await ledger.previewImport(T.handle, T.userId, { csv });
      expect(p.counts).toMatchObject({ total: 15, valid: 12, invalid: 3 });
      const bad = Object.fromEntries(
        p.rows
          .filter((r) => r.status === 'invalid')
          .map((r) => [r.external_id, r.issues.map((i) => i.code)]),
      );
      expect(bad).toEqual({
        X01: ['kind_not_allowed'],
        X02: [expect.stringMatching(/variant/)],
        X03: ['parent_other_opportunity'],
      });
    }
    expect(await count('ledger_activities', T.id)).toBe(0);
  });

  it('a cycle or a missing parent is refused before anything is written', async () => {
    const T = await env.makeTenant();
    const head = ledger.MIXED_COLUMNS.join(',');
    const csv = [
      head,
      'E1,O,G,Org Example,Work,deliverable,batch,delivery,DA,DB,2026-12-14,delivered,,,,',
      'E2,O,G,Org Example,Work,deliverable,batch,delivery,DB,DA,2026-12-14,delivered,,,,',
      'E3,O,G,Org Example,Work,deliverable,batch,acceptance,AC,DZ,2026-12-15,accepted,,,,',
      'E4,O,G,Org Example,Work,deliverable,batch,payment,PY,,2026-12-15,received,1.00,USD,payment,',
    ].join('\n');
    const p = await ledger.previewImport(T.handle, T.userId, {
      csv,
      format: 'mixed-v2',
      namespace: 'cycles',
    });
    const codes = Object.fromEntries(
      p.rows.map((r) => [r.external_id, r.issues.map((i) => i.code)]),
    );
    expect(codes.E1).toContain('cyclic_reference');
    expect(codes.E2).toContain('cyclic_reference');
    expect(codes.E3).toEqual(['missing_parent']);
    expect(codes.E4).toEqual([expect.stringMatching(/parent/)]);
  });

  it('S01 first, then the commercial rows; employment is untouched and replays are unchanged', async () => {
    const T = await env.makeTenant();
    await ledger.commitImport(T.handle, T.userId, { csv: LEGACY, batch_key: batch() }, deps);
    const [acorn] = (
      await env.owner.query(
        `select id from ledger_organizations where tenant_id = $1 and display_name = 'Acorn Example'`,
        [T.id],
      )
    ).rows;
    const s = await ledger.commitImport(
      T.handle,
      T.userId,
      { csv: MIXED, batch_key: batch(), include: ['S01'], organization_map: { ORG1: acorn.id } },
      deps,
    );
    expect(s.accepted.map((a) => a.external_id)).toEqual(['S01']);
    const employment = async () =>
      (
        await env.owner.query(
          `select a.source_namespace, a.source_key, a.local_date, a.result, a.opportunity_variant
             from ledger_activities a where a.tenant_id = $1 and a.domain = 'employment'
            order by 1, 2`,
          [T.id],
        )
      ).rows;
    const baseline = await employment();
    expect(baseline).toHaveLength(14);
    expect(baseline.find((r) => r.source_key === 'S01')).toMatchObject({
      source_namespace: 'mixed-v2',
      opportunity_variant: 'supplemental',
    });
    const c = await ledger.commitImport(
      T.handle,
      T.userId,
      { csv: MIXED, batch_key: batch(), organization_map: { ORG1: acorn.id } },
      deps,
    );
    expect(c.counts).toMatchObject({ accepted: 11, unchanged: 1, invalid: 3 });
    expect(await employment()).toEqual(baseline);
    // ORG1 is Acorn: an employer (legacy) and a client (consulting); still one organization.
    const orgs = await ledger.listOrganizations(T.handle, T.userId, 'Acorn');
    expect(orgs).toEqual([
      expect.objectContaining({ id: acorn.id, roles: ['employer', 'client'] }),
    ]);
    // Overlapping source ids (A01, B01, I01) stay separate per namespace.
    const overlap = await env.owner.query(
      `select source_namespace, domain from ledger_activities where tenant_id = $1 and source_key = 'B01' order by 1`,
      [T.id],
    );
    expect(overlap.rows).toEqual([
      { source_namespace: 'legacy-jobs', domain: 'employment' },
      { source_namespace: 'mixed-v2', domain: 'commercial' },
    ]);
    // Replaying all 15 rows: twelve unchanged, three invalid, nothing new.
    const events = await count('ledger_events', T.id);
    const replay = await ledger.commitImport(
      T.handle,
      T.userId,
      { csv: MIXED, batch_key: batch(), organization_map: { ORG1: acorn.id } },
      deps,
    );
    expect(replay.counts).toMatchObject({ accepted: 0, unchanged: 12, invalid: 3 });
    expect(await count('ledger_events', T.id)).toBe(events);
    // Commercial Dec 13-19: five opportunities and eleven events; the chain is linked.
    const comm = await env.owner.query(
      `select count(distinct opportunity_id) as opps, count(*) as events from ledger_activities
        where tenant_id = $1 and domain = 'commercial' and local_date between '2026-12-13' and '2026-12-19'`,
      [T.id],
    );
    expect(comm.rows[0]).toEqual({ opps: '5', events: '11' });
    const chain = await env.owner.query(
      `select s.source_key, p.source_key as parent from ledger_subjects s
         left join ledger_subjects p on p.id = s.parent_id
        where s.tenant_id = $1 and s.source_namespace = 'mixed-v2' and s.parent_id is not null order by 1`,
      [T.id],
    );
    expect(chain.rows).toEqual([
      { source_key: 'AC1', parent: 'D1' },
      { source_key: 'D1', parent: 'E3' },
      { source_key: 'D2', parent: 'E3' },
      { source_key: 'E3', parent: 'P3' },
      { source_key: 'R1', parent: 'E3' },
    ]);
    // Imported commercial rows never feed reapplication suppression.
    expect((await ledger.listLedgerSubmittedJobKeys(T.handle, T.userId)).length).toBe(6);
  });

  it('an organization link to someone else is refused', async () => {
    const T = await env.makeTenant();
    const p = await ledger.previewImport(T.handle, T.userId, {
      csv: MIXED,
      organization_map: { ORG1: randomUUID() },
    });
    expect(
      p.rows
        .filter((r) => r.issues.some((i) => i.code === 'unknown_link'))
        .map((r) => r.external_id),
    ).toEqual(['S01', 'A01', 'Q02']);
  });
});

describe('one posting, one candidacy (review P1)', () => {
  const lines = LEGACY.split('\n');
  const header = lines[0]!;
  const row = (id: string) => lines.find((l) => l.startsWith(`${id},`))!;
  // A01's posting under a new application key, with a different tracking query only.
  const Z01 = row('A01')
    .replace(/^A01,A,/, 'Z01,Z,')
    .replace('?utm_source=demo', '?utm_source=board&ref=feed');
  const csv = (...rs: string[]) => [header, ...rs].join('\n') + '\n';
  const candidacies = (tenant: string) =>
    env.owner
      .query(`select count(*) from ledger_subjects where tenant_id = $1 and kind = 'candidacy'`, [
        tenant,
      ])
      .then((r) => Number(r.rows[0].count));
  const statuses = (p: { rows: Array<{ external_id: string; status: string }> }) =>
    Object.fromEntries(p.rows.map((r) => [r.external_id, r.status]));

  it('the same posting twice in one file: whichever comes second needs review, in either order', async () => {
    for (const [file, flagged, match] of [
      [csv(row('A01'), row('A02'), Z01), ['Z01'], 'row:A01'],
      [csv(Z01, row('A01'), row('A02')), ['A01', 'A02'], 'row:Z01'],
    ] as const) {
      const T = await env.makeTenant();
      const p = await ledger.previewImport(T.handle, T.userId, { csv: file });
      const review = p.rows.filter((r) => r.status === 'review');
      expect(review.map((r) => r.external_id)).toEqual(flagged);
      for (const r of review) {
        expect(r.duplicate_of?.match).toBe(match);
        expect(r.warnings.map((w) => w.code)).toContain('possible_duplicate');
      }
      // The default commit takes only valid rows: one candidacy, one submission.
      await ledger.commitImport(T.handle, T.userId, { csv: file, batch_key: batch() }, deps);
      expect(await candidacies(T.id)).toBe(1);
      expect(await ledger.listLedgerSubmittedJobKeys(T.handle, T.userId)).toHaveLength(1);
    }
  });

  it('a split import into the same namespace needs review too, and an explicit, bound decision', async () => {
    const T = await env.makeTenant();
    await ledger.commitImport(
      T.handle,
      T.userId,
      { csv: csv(row('A01'), row('A02')), batch_key: batch() },
      deps,
    );
    const later = csv(Z01);
    const p = await ledger.previewImport(T.handle, T.userId, { csv: later });
    expect(statuses(p)).toEqual({ Z01: 'review' });
    const match = p.rows[0]!.duplicate_of!.match;
    expect(match).toMatch(/^opportunity:[0-9a-f-]{36}$/);
    // Ticking the row is not a decision; a decision about another match is not either.
    for (const confirm of [null, [{ external_id: 'Z01', match: 'opportunity:other' }]]) {
      await expect(
        ledger.commitImport(
          T.handle,
          T.userId,
          { csv: later, batch_key: batch(), include: ['Z01'], confirm_duplicates: confirm },
          deps,
        ),
      ).rejects.toMatchObject({ code: 'needs_review', detail: { rows: ['Z01'] } });
    }
    expect(await candidacies(T.id)).toBe(1);
    const r = await ledger.commitImport(
      T.handle,
      T.userId,
      {
        csv: later,
        batch_key: batch(),
        include: ['Z01'],
        confirm_duplicates: [{ external_id: 'Z01', match }],
      },
      deps,
    );
    expect(r.accepted.map((a) => a.external_id)).toEqual(['Z01']);
    expect(await candidacies(T.id)).toBe(2);
  });

  it('A01/A02 and later follow-ups are one candidacy and never need review', async () => {
    const T = await env.makeTenant();
    const first = csv(row('A01'), row('A02'), row('A03'));
    const p = await ledger.previewImport(T.handle, T.userId, { csv: first });
    expect(Object.values(statuses(p))).toEqual(['valid', 'valid', 'valid']);
    await ledger.commitImport(T.handle, T.userId, { csv: first, batch_key: batch() }, deps);
    const followUp = csv(row('A04'));
    expect(statuses(await ledger.previewImport(T.handle, T.userId, { csv: followUp }))).toEqual({
      A04: 'valid',
    });
    await ledger.commitImport(T.handle, T.userId, { csv: followUp, batch_key: batch() }, deps);
    expect(await candidacies(T.id)).toBe(1);
  });

  it('a stale preview cannot approve a duplicate that appeared after it (review P1-2)', async () => {
    const T = await env.makeTenant();
    const file = csv(row('C01'));
    const p = await ledger.previewImport(T.handle, T.userId, { csv: file });
    expect(statuses(p)).toEqual({ C01: 'valid' });
    // Meanwhile, in another tab, the same posting is recorded by hand.
    const manual = await ledger.recordActivity(
      T.handle,
      T.userId,
      {
        idempotency_key: `req-${randomUUID()}`,
        classification: { type: 'employment', variant: 'primary' },
        kind: 'application',
        new_organization: { display_name: 'Cedar Example' },
        new_opportunity: { role_title: 'API Engineer', url: 'https://cedar.example/c?ref=tab' },
        facts: { occurred: { precision: 'date', date: '2026-12-14' }, result: 'submitted' },
      },
      deps,
    );
    const before = await count('ledger_activities', T.id);
    // The old preview's selection is refused with a refreshed preview; nothing is written.
    const err = await ledger
      .commitImport(T.handle, T.userId, { csv: file, batch_key: batch(), include: ['C01'] }, deps)
      .catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'needs_review', detail: { rows: ['C01'] } });
    const refreshed = (err as { detail: { preview: ledger.ImportPreview } }).detail.preview;
    expect(refreshed.rows[0]).toMatchObject({
      external_id: 'C01',
      status: 'review',
      duplicate_of: { match: `opportunity:${manual.opportunity_id}` },
    });
    expect(await count('ledger_activities', T.id)).toBe(before);
    expect(await ledger.listLedgerSubmittedJobKeys(T.handle, T.userId)).toHaveLength(1);
  });
});

describe('effective posting identity (review round 2)', () => {
  const lines = LEGACY.split('\n');
  const header = lines[0]!;
  const row = (id: string) => lines.find((l) => l.startsWith(`${id},`))!;
  const csv = (...rs: string[]) => [header, ...rs].join('\n') + '\n';
  const A101 = 'https://acorn.example/jobs/101';
  const A100 = 'https://acorn.example/jobs/100';
  // A02 with a refused date (February 30) and another posting's address.
  const badA02 = row('A02').replace(A101, A100).replace('2026-12-13T00:02:00-06:00', '2026-02-30');
  const Z01 = row('A01').replace(/^A01,A,/, 'Z01,Z,');
  const k = () => `req-${randomUUID()}`;
  const submittedFor = async (tenant: string, url: string) =>
    Number(
      (
        await env.owner.query(
          `select count(distinct a.subject_id) from ledger_activities a
             join ledger_events e on e.tenant_id = a.tenant_id and e.activity_id = a.id
            where a.tenant_id = $1 and a.kind = 'application' and a.result = 'submitted'
              and not a.voided and e.revision = (select max(x.revision) from ledger_events x where x.tenant_id = e.tenant_id and x.activity_id = e.activity_id) and e.posting_url like $2`,
          [tenant, `${url}%`],
        )
      ).rows[0].count,
    );
  const recordByHand = (T: { handle: never; userId: string }, url: string, org = 'Acorn Example') =>
    ledger.recordActivity(
      T.handle,
      T.userId,
      {
        idempotency_key: k(),
        classification: { type: 'employment', variant: 'primary' },
        kind: 'application',
        new_organization: { display_name: org },
        new_opportunity: { role_title: 'Backend Engineer', url },
        duplicate_decision: { confirm_new: true },
        facts: { occurred: { precision: 'date', date: '2026-12-10' }, result: 'submitted' },
      },
      deps,
    );

  it('a saved application corrected to the posting after a preview stops the old selection', async () => {
    const T = await env.makeTenant();
    const manual = await recordByHand(T as never, A100);
    const file = csv(row('A01'), row('A02'));
    const p = await ledger.previewImport(T.handle, T.userId, { csv: file });
    expect(p.rows.map((r) => r.status)).toEqual(['valid', 'valid']);
    await ledger.correctActivity(
      T.handle,
      T.userId,
      manual.activity_id,
      {
        idempotency_key: k(),
        expected_revision: 1,
        reason: 'It was the 101 posting',
        changes: { posting_url: A101 },
      },
      deps,
    );
    // A fresh preview sees it; the old selection is refused and nothing is written.
    const fresh = await ledger.previewImport(T.handle, T.userId, { csv: file });
    expect(fresh.rows[0]).toMatchObject({
      status: 'review',
      duplicate_of: { match: `opportunity:${manual.opportunity_id}` },
    });
    const before = await count('ledger_events', T.id);
    await expect(
      ledger.commitImport(
        T.handle,
        T.userId,
        { csv: file, batch_key: batch(), include: ['A01', 'A02'] },
        deps,
      ),
    ).rejects.toMatchObject({ code: 'needs_review' });
    expect(await count('ledger_events', T.id)).toBe(before);
    expect(await submittedFor(T.id, A101)).toBe(1);
    // The address it was created with no longer matches it.
    const old = csv(row('A01').replace('/jobs/101?utm_source=demo', '/jobs/100'));
    expect((await ledger.previewImport(T.handle, T.userId, { csv: old })).rows[0]!.status).toBe(
      'valid',
    );
  });

  it('manual entry matches a corrected posting, and no longer the original one', async () => {
    const T = await env.makeTenant();
    const manual = await recordByHand(T as never, A100);
    await ledger.correctActivity(
      T.handle,
      T.userId,
      manual.activity_id,
      {
        idempotency_key: k(),
        expected_revision: 1,
        reason: 'Wrong link',
        changes: { posting_url: A101 },
      },
      deps,
    );
    const attempt = (url: string) =>
      ledger.recordActivity(
        T.handle,
        T.userId,
        {
          idempotency_key: k(),
          classification: { type: 'employment', variant: 'primary' },
          kind: 'application',
          new_organization: { display_name: 'Other Example' },
          new_opportunity: { role_title: 'Different Title', url },
          facts: { occurred: { precision: 'date', date: '2026-12-12' }, result: 'submitted' },
        },
        deps,
      );
    await expect(attempt(`${A101}?ref=x`)).rejects.toMatchObject({
      code: 'possible_duplicate',
      detail: { candidates: [{ opportunity_id: manual.opportunity_id, reason: 'same_posting' }] },
    });
    await expect(attempt(A100)).resolves.toMatchObject({ revision: 1 });
  });

  it('a refused row never decides which posting an application is for, in either order', async () => {
    for (const order of [
      [badA02, row('A01'), Z01],
      [row('A01'), badA02, Z01],
    ]) {
      const T = await env.makeTenant();
      const file = csv(...order);
      const p = await ledger.previewImport(T.handle, T.userId, { csv: file });
      const by = Object.fromEntries(p.rows.map((r) => [r.external_id, r]));
      expect(by.A02!.status).toBe('invalid');
      expect(by.A01!.status).toBe('valid');
      expect(by.Z01).toMatchObject({ status: 'review', duplicate_of: { match: 'row:A01' } });
      await expect(
        ledger.commitImport(
          T.handle,
          T.userId,
          { csv: file, batch_key: batch(), include: ['A01', 'Z01'] },
          deps,
        ),
      ).rejects.toMatchObject({ code: 'needs_review', detail: { rows: ['Z01'] } });
      const r = await ledger.commitImport(
        T.handle,
        T.userId,
        { csv: file, batch_key: batch(), include: ['A01'] },
        deps,
      );
      expect(r.accepted.map((a) => a.external_id)).toEqual(['A01']);
      const opp = await env.owner.query(
        `select source_url from ledger_opportunities where tenant_id = $1`,
        [T.id],
      );
      expect(opp.rows.map((o) => o.source_url)).toEqual([`${A101}?utm_source=demo`]);
      expect(await submittedFor(T.id, A101)).toBe(1);
      expect(await submittedFor(T.id, A100)).toBe(0);
    }
  });

  it('valid rows of one application naming different postings are refused together', async () => {
    const T = await env.makeTenant();
    const file = csv(row('A01'), row('A02').replace(A101, A100), row('B01'));
    const p = await ledger.previewImport(T.handle, T.userId, { csv: file });
    const by = Object.fromEntries(p.rows.map((r) => [r.external_id, r]));
    for (const id of ['A01', 'A02']) {
      expect(by[id]!.status).toBe('invalid');
      expect(by[id]!.issues.map((i) => i.code)).toContain('conflicting_posting');
    }
    expect(by.B01!.status).toBe('valid');
  });
});

describe('a known candidacy getting its posting later (review round 3)', () => {
  const lines = LEGACY.split('\n');
  const header = lines[0]!;
  const row = (id: string) => lines.find((l) => l.startsWith(`${id},`))!;
  const csv = (...rs: string[]) => [header, ...rs].join('\n') + '\n';
  // A02 without an address: candidacy A exists with no posting until A01 arrives.
  const bareA02 = row('A02').replace(',https://acorn.example/jobs/101,', ',,');
  const Z01 = row('A01').replace(/^A01,A,/, 'Z01,Z,');
  const submitted101 = async (tenant: string) =>
    Number(
      (
        await env.owner.query(
          `select count(distinct a.subject_id) from ledger_activities a
             join ledger_events e on e.tenant_id = a.tenant_id and e.activity_id = a.id
            where a.tenant_id = $1 and a.kind = 'application' and a.result = 'submitted'
              and not a.voided and e.posting_url like 'https://acorn.example/jobs/101%'`,
          [tenant],
        )
      ).rows[0].count,
    );
  const oppOf = async (tenant: string, key: string) =>
    (
      await env.owner.query(
        `select id from ledger_opportunities where tenant_id = $1 and source_key = $2`,
        [tenant, key],
      )
    ).rows[0].id as string;

  it('an application naming a posting another candidacy holds needs a bound decision', async () => {
    const T = await env.makeTenant();
    const first = csv(bareA02, Z01);
    const p1 = await ledger.previewImport(T.handle, T.userId, { csv: first });
    expect(p1.rows.map((r) => r.status)).toEqual(['valid', 'valid']);
    await ledger.commitImport(T.handle, T.userId, { csv: first, batch_key: batch() }, deps);

    const second = csv(row('A01'));
    const p2 = await ledger.previewImport(T.handle, T.userId, { csv: second });
    expect(p2.rows[0]).toMatchObject({
      external_id: 'A01',
      status: 'review',
      duplicate_of: { match: `opportunity:${await oppOf(T.id, 'Z')}` },
    });
    const before = await count('ledger_events', T.id);
    // The default commit leaves it out; an explicit selection without a decision is refused.
    expect(
      (await ledger.commitImport(T.handle, T.userId, { csv: second, batch_key: batch() }, deps))
        .accepted,
    ).toEqual([]);
    await expect(
      ledger.commitImport(
        T.handle,
        T.userId,
        { csv: second, batch_key: batch(), include: ['A01'] },
        deps,
      ),
    ).rejects.toMatchObject({ code: 'needs_review', detail: { rows: ['A01'] } });
    expect(await count('ledger_events', T.id)).toBe(before);
    expect(await submitted101(T.id)).toBe(1);
    // A follow-up of A naming that posting (an interview) stays frictionless.
    const interview = await ledger.previewImport(T.handle, T.userId, { csv: csv(row('A03')) });
    expect(interview.rows[0]!.status).toBe('valid');
  });

  it('a known candidacy naming its own posting again is never its own duplicate', async () => {
    const T = await env.makeTenant();
    await ledger.commitImport(
      T.handle,
      T.userId,
      { csv: csv(row('A01'), row('A02')), batch_key: batch() },
      deps,
    );
    // A second application row for A (a resubmission) on the same posting.
    const again = csv(row('A01').replace(/^A01,/, 'A05,'));
    const p = await ledger.previewImport(T.handle, T.userId, { csv: again });
    expect(p.rows[0]).toMatchObject({ external_id: 'A05', status: 'valid', duplicate_of: null });
  });

  it('the same in one later file: whichever of A01 and Z01 comes second needs review', async () => {
    for (const [order, flagged] of [
      [[row('A01'), Z01], 'Z01'],
      [[Z01, row('A01')], 'A01'],
    ] as const) {
      const T = await env.makeTenant();
      await ledger.commitImport(
        T.handle,
        T.userId,
        { csv: csv(bareA02), batch_key: batch() },
        deps,
      );
      const p = await ledger.previewImport(T.handle, T.userId, { csv: csv(...order) });
      expect(p.rows.filter((r) => r.status === 'review').map((r) => r.external_id)).toEqual([
        flagged,
      ]);
    }
  });

  it('control: A02 then A01 with no competing candidacy imports freely as one candidacy', async () => {
    const T = await env.makeTenant();
    await ledger.commitImport(T.handle, T.userId, { csv: csv(bareA02), batch_key: batch() }, deps);
    const later = csv(row('A01'), row('A03'));
    const p = await ledger.previewImport(T.handle, T.userId, { csv: later });
    expect(p.rows.map((r) => r.status)).toEqual(['valid', 'valid']);
    const r = await ledger.commitImport(
      T.handle,
      T.userId,
      { csv: later, batch_key: batch() },
      deps,
    );
    expect(r.accepted.map((a) => a.external_id)).toEqual(['A01', 'A03']);
    expect(
      Number(
        (
          await env.owner.query(
            `select count(*) from ledger_subjects where tenant_id = $1 and kind = 'candidacy'`,
            [T.id],
          )
        ).rows[0].count,
      ),
    ).toBe(1);
    expect(await submitted101(T.id)).toBe(1);
  });
});
