import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EmploymentMetrics, ReportData, ReportRequestInput } from '@wma/shared';
import { ledger, reports } from '../src';
import { pgErrorMessage, setupEnv, type TestEnv } from './helpers';
import { attach, seedMixed, seedOracle } from './report-fixture';

let env: TestEnv;
const roots: string[] = [];
let clock = new Date('2026-12-21T18:00:00Z');
const now = () => clock;
const k = () => `rq-${randomUUID()}`;

beforeAll(async () => {
  env = await setupEnv();
});
afterAll(async () => {
  await env.cleanup();
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

async function owner() {
  const t = await env.makeTenant();
  const root = mkdtempSync(join(tmpdir(), 'woma-reports-'));
  roots.push(root);
  return { ...t, root, deps: { now, filesDir: root } };
}
type Owner = Awaited<ReturnType<typeof owner>>;

const employment = (start: string, end: string, over: Partial<ReportRequestInput> = {}) =>
  ({ version: 1, request_key: k(), type: 'employment', start, end, ...over }) as ReportRequestInput;

const create = (o: Owner, req: ReportRequestInput) =>
  reports.createReport(o.handle, o.userId, req, o.deps);

const pick = (m: EmploymentMetrics) => ({
  submitted: m.submitted,
  personal: m.personal,
  assisted: m.assisted,
  autonomous: m.autonomous,
  with_receipt: m.with_receipt,
  interviews: m.interviews,
  employer_contacts: m.employer_contacts,
  job_fairs: m.job_fairs,
  failed: m.failed,
  unconfirmed: m.unconfirmed,
  rejections: m.rejections,
});

// EXPECTED.md, "Expected counts by activity date".
const WEEK_1 = {
  submitted: 1,
  personal: 1,
  assisted: 0,
  autonomous: 0,
  with_receipt: 1,
  interviews: 0,
  employer_contacts: 0,
  job_fairs: 0,
  failed: 0,
  unconfirmed: 0,
  rejections: 0,
};
const WEEK_2 = {
  submitted: 3,
  personal: 1,
  assisted: 1,
  autonomous: 1,
  with_receipt: 2,
  interviews: 1,
  employer_contacts: 1,
  job_fairs: 1,
  failed: 1,
  unconfirmed: 1,
  rejections: 1,
};
const WEEK_3 = {
  submitted: 1,
  personal: 1,
  assisted: 0,
  autonomous: 0,
  with_receipt: 0,
  interviews: 0,
  employer_contacts: 0,
  job_fairs: 0,
  failed: 0,
  unconfirmed: 0,
  rejections: 0,
};
const TOTAL = {
  submitted: 5,
  personal: 3,
  assisted: 1,
  autonomous: 1,
  with_receipt: 3,
  interviews: 1,
  employer_contacts: 1,
  job_fairs: 1,
  failed: 1,
  unconfirmed: 1,
  rejections: 1,
};

const PRIVATE_MARKERS = [
  'PRIVATE_SENTINEL_42',
  'Synthetic prior',
  'Intentionally invalid',
  'utm_source',
  'COMMERCIAL_ONLY',
  'COMMERCIAL_FILE_ONLY',
  'PRIV_',
  'EMP_PRIVATE',
  '950.00',
  '250.00',
  '300.00',
  '100.00',
  'SYNTHETIC-AUTH',
];

describe('employment history oracle (02-A)', () => {
  it('counts by activity date, week by week, exactly as the shared oracle', async () => {
    const o = await owner();
    const before = await create(o, employment('2026-12-06', '2026-12-26'));
    // Before the authorization reference and receipts: provenance warning, no receipts.
    expect(before.data.employment!.with_receipt).toBe(0);
    await seedOracle(o, o.root, o.deps);
    const r = await create(o, employment('2026-12-06', '2026-12-26'));
    const d = r.data;
    expect(d.weeks.map((w) => [w.week_start, w.week_end, w.partial])).toEqual([
      ['2026-12-06', '2026-12-12', false],
      ['2026-12-13', '2026-12-19', false],
      ['2026-12-20', '2026-12-26', false],
    ]);
    expect(d.weeks.map((w) => pick(w.metrics!))).toEqual([WEEK_1, WEEK_2, WEEK_3]);
    expect(pick(d.employment!)).toEqual(TOTAL);
    // G01 is the one undated submission: excluded from every dated total, warned once.
    expect(d.undated.map((x) => x.organization)).toEqual(['Ginkgo Example']);
    expect(d.warnings.filter((w) => w.code === 'undated')).toHaveLength(1);
    // A02 is a confirmation, never a submission; A04 a rejection independent of A01's period.
    expect(
      d.rows.find((x) => x.organization === 'Acorn Example' && x.kind === 'confirmation')!.category,
    ).toBe('confirmation');
    // A01 is Saturday in Chicago although it is Dec 13 in UTC; J01 is exactly Sunday.
    const a01 = d.rows.find((x) => x.kind === 'application' && x.organization === 'Acorn Example')!;
    expect([a01.date, a01.time]).toEqual(['2026-12-12', '23:59']);
    expect(d.rows.find((x) => x.organization === 'Juniper Example')!.date).toBe('2026-12-20');
    // Chronological: date, known time before unknown time, record order.
    const dates = d.rows.map((x) => x.date);
    expect([...dates].sort()).toEqual(dates);
    // Nothing private: notes, query tokens, authorization references.
    const text = JSON.stringify(d);
    for (const m of PRIVATE_MARKERS) expect(text, m).not.toContain(m);
    // The cover letter is evidence, not a receipt.
    expect(d.evidence.filter((e) => e.purpose === 'confirmation')).toHaveLength(3);
    expect(d.evidence.find((e) => e.label === 'cover_letter')!.purpose).toBe('supporting');
  });

  it('warns about missing provenance until the authorization reference is supplied', async () => {
    const o = await owner();
    await seedOracle(o, o.root, o.deps, { authorizeC01: false });
    const r = await create(o, employment('2026-12-13', '2026-12-19'));
    expect(
      r.data.warnings.filter((w) => w.code === 'incomplete_provenance').map((w) => w.message),
    ).toEqual(['Cedar Example: assisted history without an authorization reference.']);
  });

  it('a partial Dec 12-13 range: A and B only, two short weeks, one linked receipt', async () => {
    const o = await owner();
    await seedOracle(o, o.root, o.deps);
    const d = (await create(o, employment('2026-12-12', '2026-12-13'))).data;
    expect(new Set(d.rows.map((x) => x.organization))).toEqual(
      new Set(['Acorn Example', 'Birch, Example']),
    );
    expect(d.weeks.map((w) => [w.slice_start, w.slice_end, w.partial])).toEqual([
      ['2026-12-12', '2026-12-12', true],
      ['2026-12-13', '2026-12-13', true],
    ]);
    expect(d.evidence.filter((e) => e.purpose === 'confirmation')).toHaveLength(1);
    expect(d.warnings.map((w) => w.code)).toContain('partial_week');
  });

  it('filters intersect; one-record and empty ranges warn plainly', async () => {
    const o = await owner();
    await seedOracle(o, o.root, o.deps);
    const one = (await create(o, employment('2026-12-20', '2026-12-20'))).data;
    expect(one.rows).toHaveLength(1);
    const none = (await create(o, employment('2027-01-03', '2027-01-09'))).data;
    expect(none.rows).toHaveLength(0);
    expect(none.employment!.submitted).toBe(0);
    expect(none.warnings.map((w) => w.code)).toContain('empty');
    const filtered = (
      await create(
        o,
        employment('2026-12-06', '2026-12-26', {
          filters: { modes: ['personal'], kinds: ['application'] },
        } as never),
      )
    ).data;
    expect(filtered.employment!.submitted).toBe(3);
    expect(filtered.rows.every((x) => x.mode === 'personal' && x.kind === 'application')).toBe(
      true,
    );
    expect(filtered.warnings.map((w) => w.code)).toContain('filtered');
    const withEvidence = (
      await create(
        o,
        employment('2026-12-06', '2026-12-26', {
          filters: { evidence: 'with', kinds: ['application'] },
        } as never),
      )
    ).data;
    expect(withEvidence.rows.map((x) => x.organization).sort()).toEqual([
      'Acorn Example',
      'Cedar Example',
      'Dogwood Example',
    ]);
  });

  it('a missing receipt file: three submitted, one accessible receipt, a warning naming Cedar', async () => {
    const o = await owner();
    const { links } = await seedOracle(o, o.root, o.deps);
    const blobs = await env.owner.query(
      `select b.blob_key from ledger_evidence_links l join ledger_evidence e on e.id = l.evidence_id
         join ledger_blobs b on b.id = e.blob_id where l.id = $1`,
      [links.C01.link_id],
    );
    unlinkSync(join(o.root, blobs.rows[0].blob_key));
    const d = (await create(o, employment('2026-12-13', '2026-12-19'))).data;
    expect(d.employment!.submitted).toBe(3);
    expect(d.employment!.with_receipt).toBe(1);
    const w = d.warnings.filter((x) => x.code === 'attachment_unavailable');
    expect(w).toHaveLength(1);
    expect(w[0]!.message).toContain('Cedar Example');
    expect(d.evidence.find((e) => e.link_id === links.C01.link_id)!.available).toBe(false);
    // A missing receipt is a material omission: the report is incomplete, the count is not.
    expect(d.incomplete).toBe(true);
    expect((await create(o, employment('2026-12-20', '2026-12-26'))).data.incomplete).toBe(false);
  });

  it('a receipt missing from a confirmation is named once, with or without its submission', async () => {
    const o = await owner();
    const { links } = await seedOracle(o, o.root, o.deps);
    const blobs = await env.owner.query(
      `select b.blob_key from ledger_evidence_links l join ledger_evidence e on e.id = l.evidence_id
         join ledger_blobs b on b.id = e.blob_id where l.id = $1`,
      [links.A02.link_id],
    );
    unlinkSync(join(o.root, blobs.rows[0].blob_key));
    const missing = async (extra: object) => {
      const d = (await create(o, employment('2026-12-06', '2026-12-26', extra as never))).data;
      const named = d.warnings.filter((w) => w.code === 'attachment_unavailable');
      return {
        incomplete: d.incomplete,
        kinds: named.map((w) => d.rows.find((r) => r.row_id === w.row_id)!.kind),
      };
    };
    expect(await missing({})).toEqual({ incomplete: true, kinds: ['application'] });
    expect(await missing({ filters: { kinds: ['confirmation'] } })).toEqual({
      incomplete: true,
      kinds: ['confirmation'],
    });
  });
});

describe('snapshots and revisions (02-F)', () => {
  it('a correction makes revision 2; revision 1 stays byte-identical; stale weekly selections are flagged', async () => {
    const o = await owner();
    const { ids } = await seedOracle(o, o.root, o.deps);
    const b01 = await ledger.getActivityDetail(o.handle, o.userId, ids.B01!);
    await reports.selectForWeek(
      o.handle,
      o.userId,
      {
        week_start: '2026-12-13',
        activity_id: ids.B01!,
        revision: b01.activity.revision,
        reviewed_assisted: false,
      },
      'America/Chicago',
      o.deps,
    );
    const r1 = await create(o, employment('2026-12-06', '2026-12-26'));
    const stored1 = (
      await env.owner.query('select data_sha256, data from report_snapshots where id = $1', [r1.id])
    ).rows[0];
    clock = new Date('2026-12-22T15:00:00Z');
    await ledger.correctActivity(
      o.handle,
      o.userId,
      ids.B01!,
      {
        idempotency_key: k(),
        expected_revision: b01.activity.revision,
        reason: 'Applied a day earlier',
        changes: { occurred: { precision: 'date', date: '2026-12-12' } },
      },
      o.deps,
    );
    const reopened = await reports.getReport(o.handle, o.userId, r1.id);
    expect(reopened.live_changed).toBe(true);
    expect(reopened.data).toEqual(r1.data);
    const r2 = await reports.regenerateReport(o.handle, o.userId, r1.id, k(), o.deps);
    expect([r2.revision, r2.parent_id, r2.root_id]).toEqual([2, r1.id, r1.id]);
    expect(r2.data.weeks.map((w) => w.metrics!.submitted)).toEqual([2, 2, 1]);
    expect(r2.data.employment!.submitted).toBe(5);
    expect(r2.revisions.map((x) => x.revision)).toEqual([1, 2]);
    // Same public row ids across the chain; revision 1 unchanged in storage.
    expect(r2.data.rows.map((x) => x.row_id).sort()).toEqual(
      r1.data.rows.map((x) => x.row_id).sort(),
    );
    const after1 = (
      await env.owner.query('select data_sha256, data from report_snapshots where id = $1', [r1.id])
    ).rows[0];
    expect(after1).toEqual(stored1);
    // The weekly log now flags B01's selection as stale and leaves it out.
    const weekly = await create(o, {
      version: 1,
      request_key: k(),
      type: 'weekly',
      start: '2026-12-13',
      end: '2026-12-19',
    });
    expect(weekly.data.rows).toHaveLength(0);
    expect(weekly.data.warnings.map((w) => w.code)).toContain('stale_selection');
    // The app role cannot rewrite a snapshot.
    expect(
      await pgErrorMessage(
        o.handle.run((tx) =>
          tx.execute(`update report_snapshots set data = '{}'::jsonb where id = '${r1.id}'`),
        ),
      ),
    ).toMatch(/permission denied/);
    expect(
      await pgErrorMessage(
        o.handle.run((tx) => tx.execute(`delete from report_snapshots where id = '${r1.id}'`)),
      ),
    ).toMatch(/permission denied/);
  });

  it('void and restore of a correction move the count back and forth on new revisions', async () => {
    const o = await owner();
    const { ids } = await seedOracle(o, o.root, o.deps);
    const r1 = await create(o, employment('2026-12-13', '2026-12-19'));
    const det = await ledger.getActivityDetail(o.handle, o.userId, ids.B01!);
    await ledger.voidActivity(
      o.handle,
      o.userId,
      ids.B01!,
      { idempotency_key: k(), expected_revision: det.activity.revision, reason: 'Testing a void' },
      o.deps,
    );
    const r2 = await reports.regenerateReport(o.handle, o.userId, r1.id, k(), o.deps);
    expect(r2.data.employment!.submitted).toBe(2);
    await ledger.restoreActivity(
      o.handle,
      o.userId,
      ids.B01!,
      {
        idempotency_key: k(),
        expected_revision: det.activity.revision + 1,
        reason: 'Restore after the test',
      },
      o.deps,
    );
    const r3 = await reports.regenerateReport(o.handle, o.userId, r2.id, k(), o.deps);
    expect(r3.data.employment!.submitted).toBe(3);
    expect(r3.revision).toBe(3);
  });

  it('a repeated request key returns the same snapshot; a different request under it conflicts', async () => {
    const o = await owner();
    const req = employment('2026-12-06', '2026-12-12');
    const a = await create(o, req);
    const b = await create(o, req);
    expect(b.id).toBe(a.id);
    await expect(create(o, { ...req, end: '2026-12-13' } as never)).rejects.toMatchObject({
      code: 'idempotency_mismatch',
    });
    await expect(
      reports.createReport(
        o.handle,
        o.userId,
        { ...req, request_key: k(), type: 'everything' },
        o.deps,
      ),
    ).rejects.toThrow();
    await expect(
      reports.createReport(o.handle, o.userId, { ...req, request_key: k(), version: 2 }, o.deps),
    ).rejects.toThrow();
  });
});

describe('weekly work-search log (02-C)', () => {
  it('a selected action whose linked receipt is missing makes the log incomplete', async () => {
    const o = await owner();
    const { ids, links } = await seedOracle(o, o.root, o.deps);
    const select = async (week: string, id: string) =>
      reports.selectForWeek(
        o.handle,
        o.userId,
        {
          week_start: week,
          activity_id: id,
          revision: (await ledger.getActivityDetail(o.handle, o.userId, id)).activity.revision,
          reviewed_assisted: false,
        },
        'America/Chicago',
        o.deps,
      );
    const log = (start: string, end: string) =>
      create(o, { version: 1, request_key: k(), type: 'weekly', start, end } as never);
    const prepare = (id: string, accept: boolean) =>
      reports.prepareExport(
        o.handle,
        o.userId,
        id,
        {
          request_key: k(),
          formats: ['pdf'],
          zip: false,
          evidence_link_ids: [],
          accept_incomplete: accept,
        },
        o.deps,
      );
    const missing = (d: { warnings: Array<{ code: string; message: string }> }) =>
      d.warnings.filter((w) => w.code === 'attachment_unavailable');

    await select('2026-12-06', ids.A01!);
    const intact = await log('2026-12-06', '2026-12-12');
    expect(intact.data.incomplete).toBe(false);
    // A01's receipt sits on the later confirmation A02; its file disappears.
    const blobs = await env.owner.query(
      `select b.blob_key from ledger_evidence_links l join ledger_evidence e on e.id = l.evidence_id
         join ledger_blobs b on b.id = e.blob_id where l.id = $1`,
      [links.A02.link_id],
    );
    unlinkSync(join(o.root, blobs.rows[0].blob_key));
    const v = await log('2026-12-06', '2026-12-12');
    expect(v.data.incomplete).toBe(true);
    expect(v.data.weeks[0]!.selected).toBe(1);
    expect(v.data.rows).toHaveLength(1);
    expect(missing(v.data)).toEqual([
      {
        code: 'attachment_unavailable',
        message:
          'The receipt file for Acorn Example (Backend Engineer) is missing or damaged; it is counted without a receipt.',
        row_id: v.data.rows[0]!.row_id,
      },
    ]);
    await expect(prepare(v.id, false)).rejects.toMatchObject({
      code: 'incomplete_needs_decision',
    });
    await expect(prepare(v.id, true)).resolves.toMatchObject({ prior: null });

    // Controls: B01 never had a receipt, and A03 is an interview of the affected application,
    // which is itself not selected in this week.
    await select('2026-12-13', ids.B01!);
    await select('2026-12-13', ids.A03!);
    const next = await log('2026-12-13', '2026-12-19');
    expect(next.data.weeks[0]!.selected).toBe(2);
    expect(missing(next.data)).toEqual([]);
    expect(next.data.incomplete).toBe(false);
    // The affected application, unselected, leaves its own week's log alone too.
    await reports.deselectForWeek(o.handle, o.userId, '2026-12-06', ids.A01!);
    expect(missing((await log('2026-12-06', '2026-12-12')).data)).toEqual([]);
  });

  it('two reviewed selections against a target of three; nothing is selected automatically', async () => {
    const o = await owner();
    const { ids } = await seedOracle(o, o.root, o.deps);
    const week = await reports.weekCandidates(o.handle, o.userId, '2026-12-13', 'America/Chicago');
    const state = Object.fromEntries(
      week.candidates.map((c) => [`${c.organization}:${c.kind}`, c.state]),
    );
    expect(state).toMatchObject({
      'Birch, Example:application': 'selectable',
      'Acorn Example:interview': 'selectable',
      'Cedar Example:application': 'needs_review',
      'Dogwood Example:application': 'not_creditable',
      'Acorn Example:outcome': 'not_an_action',
      'Elm Example:attempt': 'not_an_action',
      'Hickory Example:employer_contact': 'selectable',
      'Indigo Example:job_fair': 'selectable',
    });
    expect(week.candidates.every((c) => !c.selected)).toBe(true);
    const sel = async (id: string, reviewed = false) => {
      const det = await ledger.getActivityDetail(o.handle, o.userId, id);
      return reports.selectForWeek(
        o.handle,
        o.userId,
        {
          week_start: '2026-12-13',
          activity_id: id,
          revision: det.activity.revision,
          reviewed_assisted: reviewed,
        },
        'America/Chicago',
        o.deps,
      );
    };
    await sel(ids.B01!);
    await sel(ids.A03!);
    await expect(sel(ids.D01!)).rejects.toMatchObject({ code: 'not_allowed' });
    await expect(sel(ids.C01!)).rejects.toThrow(/individually/);
    await expect(sel(ids.A04!)).rejects.toMatchObject({ code: 'not_allowed' });
    await reports.addRequirement(o.handle, o.userId, {
      effective_sunday: '2026-12-06',
      end_sunday: null,
      status: 'value',
      value: 3,
      note: 'Synthetic target',
    });
    const weekly = (
      await create(o, {
        version: 1,
        request_key: k(),
        type: 'weekly',
        start: '2026-12-13',
        end: '2026-12-19',
        claimant_name: 'Sample Person',
      })
    ).data;
    expect(weekly.rows.map((r) => `${r.organization}:${r.kind}`)).toEqual([
      'Birch, Example:application',
      'Acorn Example:interview',
    ]);
    expect(weekly.weeks[0]).toMatchObject({
      selected: 2,
      requirement: { status: 'value', value: 3 },
      difference: 1,
    });
    expect(weekly.excluded.find((e) => e.reason === 'Not selected')!.count).toBeGreaterThanOrEqual(
      2,
    );
    expect(JSON.stringify(weekly)).not.toMatch(/eligible|certif|complian/i);
    // Unknown, exempt and a change at the following Sunday apply only to their weeks.
    await reports.addRequirement(o.handle, o.userId, {
      effective_sunday: '2026-12-13',
      end_sunday: '2026-12-13',
      status: 'unknown',
      value: null,
      note: null,
    });
    let w = (
      await create(o, {
        version: 1,
        request_key: k(),
        type: 'weekly',
        start: '2026-12-13',
        end: '2026-12-26',
      })
    ).data;
    expect(w.weeks.map((x) => [x.requirement!.status, x.difference])).toEqual([
      ['unknown', null],
      ['value', 3],
    ]);
    await reports.addRequirement(o.handle, o.userId, {
      effective_sunday: '2026-12-13',
      end_sunday: '2026-12-13',
      status: 'exempt',
      value: null,
      note: null,
    });
    await reports.addRequirement(o.handle, o.userId, {
      effective_sunday: '2026-12-20',
      end_sunday: null,
      status: 'value',
      value: 5,
      note: null,
    });
    w = (
      await create(o, {
        version: 1,
        request_key: k(),
        type: 'weekly',
        start: '2026-12-13',
        end: '2026-12-26',
      })
    ).data;
    expect(w.weeks.map((x) => [x.requirement!.status, x.requirement!.value, x.difference])).toEqual(
      [
        ['exempt', null, null],
        ['value', 5, 5],
      ],
    );
    expect(await reports.listRequirements(o.handle, o.userId)).toHaveLength(4);
    // An assisted entry counts only after an individual review.
    await sel(ids.C01!, true);
    const w3 = (
      await create(o, {
        version: 1,
        request_key: k(),
        type: 'weekly',
        start: '2026-12-13',
        end: '2026-12-19',
      })
    ).data;
    expect(w3.rows).toHaveLength(3);
  });

  it('reminders: states from the clock, dedupe, acknowledge and snooze; incomplete-week warning', async () => {
    const o = await owner();
    const add = (title: string, due: string) =>
      reports.addReminder(o.handle, o.userId, {
        kind: 'payment_request',
        title,
        due_date: due,
        note: null,
      });
    const a = await add('Request payment', '2026-12-21');
    expect((await add('  request PAYMENT ', '2026-12-21')).id).toBe(a.id);
    await add('Documentation deadline', '2026-12-18');
    await add('Filing date', '2026-12-30');
    await add('Far away', '2027-03-01');
    clock = new Date('2026-12-21T18:00:00Z');
    let dash = await reports.dashboard(o.handle, o.userId, 'America/Chicago', { now });
    expect(Object.fromEntries(dash.reminders.map((r) => [r.title, r.state]))).toEqual({
      'Documentation deadline': 'overdue',
      'Request payment': 'due',
      'Filing date': 'upcoming',
      'Far away': 'later',
    });
    const overdue = dash.reminders.find((r) => r.state === 'overdue')!;
    await reports.updateReminder(
      o.handle,
      o.userId,
      overdue.id,
      { snooze_until: '2026-12-23' },
      { now },
    );
    await reports.updateReminder(o.handle, o.userId, a.id, { acknowledge: true }, { now });
    dash = await reports.dashboard(o.handle, o.userId, 'America/Chicago', { now });
    expect(dash.reminders.find((r) => r.id === overdue.id)!.state).toBe('snoozed');
    expect(dash.reminders.find((r) => r.id === a.id)!.state).toBe('done');
    // Date rollover: on the 24th the snooze is over.
    clock = new Date('2026-12-24T15:00:00Z');
    dash = await reports.dashboard(o.handle, o.userId, 'America/Chicago', { now });
    expect(dash.reminders.find((r) => r.id === overdue.id)!.state).toBe('overdue');
    await reports.addRequirement(o.handle, o.userId, {
      effective_sunday: '2026-12-13',
      end_sunday: null,
      status: 'value',
      value: 3,
      note: null,
    });
    expect(dash.weeks).toHaveLength(2);
    dash = await reports.dashboard(o.handle, o.userId, 'America/Chicago', { now });
    expect(dash.weeks[0]).toMatchObject({
      week_start: '2026-12-13',
      selected: 0,
      incomplete: true,
    });
    clock = new Date('2026-12-21T18:00:00Z');
  });
});

describe('mixed history isolation (02-H)', () => {
  const normalize = (d: ReportData) => ({ ...d, generated_at: 'x' });

  it('commercial data change nothing in employment output; commercial report matches the oracle', async () => {
    const o = await owner();
    await seedOracle(o, o.root, o.deps);
    await seedMixed(o, o.deps, { only: ['S01'] });
    const salt = randomUUID();
    const base = await create(o, employment('2026-12-13', '2026-12-19'));
    expect(pick(base.data.employment!)).toMatchObject({
      submitted: 4,
      personal: 2,
      assisted: 1,
      autonomous: 1,
      with_receipt: 2,
    });
    expect(base.data.employment!.supplemental).toBe(1);
    const whole = await create(o, employment('2026-12-06', '2026-12-26'));
    expect(whole.data.employment!.submitted).toBe(6);
    expect(whole.data.undated).toHaveLength(1);
    void salt;
    await seedMixed(o, o.deps);
    const again = await reports.regenerateReport(o.handle, o.userId, base.id, k(), o.deps);
    expect(normalize(again.data)).toEqual(normalize(base.data));
    // Commercial: five opportunities, eleven events, per category; terms hidden by default.
    const com = (
      await create(o, {
        version: 1,
        request_key: k(),
        type: 'commercial',
        start: '2026-12-13',
        end: '2026-12-19',
      })
    ).data;
    expect(com.commercial).toEqual({
      opportunities: 5,
      events: 11,
      by_category: {
        prospect: 1,
        proposal_submitted: 2,
        proposal_draft: 1,
        engagement: 2,
        delivery: 2,
        acceptance: 1,
        payment: 1,
        experiment: 1,
      },
    });
    expect(com.rows.every((x) => x.terms === null)).toBe(true);
    expect(JSON.stringify(com)).not.toMatch(
      /PRIV_|EMP_PRIVATE|950\.00|Birch, Example|Backend Engineer|PRIVATE_SENTINEL/,
    );
    const withTerms = (
      await create(o, {
        version: 1,
        request_key: k(),
        type: 'commercial',
        start: '2026-12-13',
        end: '2026-12-19',
        include_terms: true,
      })
    ).data;
    expect(withTerms.commercial!.payments_by_currency).toEqual({ USD: '100.00' });
    const terms = withTerms.rows
      .filter((x) => x.terms)
      .map((x) => `${x.terms!.amount} ${x.terms!.currency} ${x.terms!.basis}`);
    expect(terms.sort()).toEqual([
      '0.80 USD per_item',
      '100.00 USD payment',
      '250.00 USD per_batch',
      '300.00 EUR monthly',
      '950.00 USD fixed',
    ]);
    expect(withTerms.rows.filter((x) => x.category === 'acceptance')).toHaveLength(1);
    expect(JSON.stringify(withTerms)).not.toMatch(/PRIV_/);
  });

  it('cross-scope selections fail: weekly, export evidence and a shared blob', async () => {
    const o = await owner();
    const { ids } = await seedOracle(o, o.root, o.deps);
    await seedMixed(o, o.deps);
    const mixed = await (await import('./report-fixture')).activityIds(o, 'mixed-v2');
    // A commercial activity can never be a weekly selection (also refused by the schema).
    const b06 = await ledger.getActivityDetail(o.handle, o.userId, mixed.B06!);
    await expect(
      reports.selectForWeek(
        o.handle,
        o.userId,
        {
          week_start: '2026-12-13',
          activity_id: mixed.B06!,
          revision: b06.activity.revision,
          reviewed_assisted: false,
        },
        'America/Chicago',
        o.deps,
      ),
    ).rejects.toMatchObject({ code: 'not_allowed' });
    expect(
      await pgErrorMessage(
        o.handle.run((tx) =>
          tx.execute(
            `insert into report_selections (tenant_id, user_id, week_start, activity_id, domain, revision, selected_at) values ('${o.id}', '${o.userId}', '2026-12-13', '${mixed.B06}', 'commercial', 1, now())`,
          ),
        ),
      ),
    ).toMatch(/violates/);
    // The same neutral bytes linked to an employment and a commercial action stay two associations.
    const shared = 'Synthetic neutral file (fictional).\n';
    const emp = await attach(
      o,
      o.root,
      ids.B01!,
      shared,
      { purpose: 'supporting', label: 'other' },
      o.deps,
    );
    const com = await attach(
      o,
      o.root,
      mixed.B06!,
      `COMMERCIAL_FILE_ONLY\n`,
      { domain: 'commercial', purpose: 'supporting', label: 'other' },
      o.deps,
    );
    const comShared = await attach(
      o,
      o.root,
      mixed.B05!,
      shared,
      { domain: 'commercial', purpose: 'supporting', label: 'other' },
      o.deps,
    );
    const blobs = await env.owner.query(
      'select count(distinct b.id)::int as n from ledger_evidence e join ledger_blobs b on b.id = e.blob_id where e.id = any($1)',
      [[emp.evidence_id, comShared.evidence_id]],
    );
    expect(blobs.rows[0].n).toBe(1);
    const empReport = await create(o, employment('2026-12-13', '2026-12-19'));
    const linkIds = empReport.data.evidence.map((e) => e.link_id);
    expect(linkIds).toContain(emp.link_id);
    expect(linkIds).not.toContain(com.link_id);
    expect(linkIds).not.toContain(comShared.link_id);
    for (const forged of [com.link_id, comShared.link_id]) {
      await expect(
        reports.prepareExport(
          o.handle,
          o.userId,
          empReport.id,
          {
            request_key: k(),
            formats: ['json'],
            zip: true,
            evidence_link_ids: [forged],
            accept_incomplete: false,
          },
          o.deps,
        ),
      ).rejects.toMatchObject({ code: 'not_allowed' });
    }
    // The reverse direction: the commercial report never offers employment evidence.
    const comReport = await create(o, {
      version: 1,
      request_key: k(),
      type: 'commercial',
      start: '2026-12-13',
      end: '2026-12-19',
    });
    expect(comReport.data.evidence.map((e) => e.link_id).sort()).toEqual(
      [com.link_id, comShared.link_id].sort(),
    );
    await expect(
      reports.prepareExport(
        o.handle,
        o.userId,
        comReport.id,
        {
          request_key: k(),
          formats: ['json'],
          zip: true,
          evidence_link_ids: [emp.link_id],
          accept_incomplete: false,
        },
        o.deps,
      ),
    ).rejects.toMatchObject({ code: 'not_allowed' });
    // Another owner cannot read or export either report.
    const other = await owner();
    await expect(reports.getReport(other.handle, other.userId, empReport.id)).rejects.toThrow(
      /not found/,
    );
    await expect(
      reports.getReport(other.handle, other.userId, empReport.id),
    ).rejects.toBeInstanceOf(ledger.LedgerNotFoundError);
  });

  it('a purely commercial week has zero employment actions and no hint; unclassified stays outside', async () => {
    const o = await owner();
    await seedOracle(o, o.root, o.deps);
    await seedMixed(o, o.deps);
    await ledger.recordActivity(
      o.handle,
      o.userId,
      {
        idempotency_key: k(),
        classification: { type: 'business_idea', variant: null },
        kind: 'experiment',
        new_opportunity: { label: 'COMMERCIAL_ONLY late idea' },
        facts: {
          occurred: { precision: 'date', date: '2026-12-28' },
          result: 'completed',
          private_note: 'PRIV_LATE',
        },
      },
      o.deps,
    );
    await ledger.recordActivity(
      o.handle,
      o.userId,
      {
        idempotency_key: k(),
        classification: 'unclassified',
        kind: 'other',
        facts: {
          occurred: { precision: 'date', date: '2026-12-29' },
          result: 'completed',
          contact: { organization_name: 'UNCLASSIFIED_ORG' },
        },
      } as never,
      o.deps,
    );
    const weekly = (
      await create(o, {
        version: 1,
        request_key: k(),
        type: 'weekly',
        start: '2026-12-27',
        end: '2027-01-02',
      })
    ).data;
    expect(weekly.rows).toHaveLength(0);
    expect(JSON.stringify(weekly)).not.toMatch(/COMMERCIAL|PRIV_|UNCLASSIFIED|experiment/i);
    const emp = (await create(o, employment('2026-12-27', '2027-01-02'))).data;
    expect(emp.employment!.submitted).toBe(0);
    expect(JSON.stringify(emp)).not.toMatch(/COMMERCIAL|UNCLASSIFIED/);
    const com = (
      await create(o, {
        version: 1,
        request_key: k(),
        type: 'commercial',
        start: '2026-12-27',
        end: '2027-01-02',
      })
    ).data;
    expect(com.commercial!.events).toBe(1);
    expect(JSON.stringify(com)).not.toMatch(/UNCLASSIFIED|PRIV_LATE/);
  });
});

describe('time (02-B)', () => {
  it('DST days, year boundary, leap day and date-only records keep their dates', async () => {
    const o = await owner();
    const rec = (occurred: object, kind = 'employer_contact', result = 'completed') =>
      ledger.recordActivity(
        o.handle,
        o.userId,
        {
          idempotency_key: k(),
          classification: { type: 'employment', variant: 'primary' },
          kind: kind as never,
          new_organization: { display_name: `Time Example ${randomUUID().slice(0, 4)}` },
          facts: { occurred: occurred as never, result, method: 'phone' },
        },
        o.deps,
      );
    await rec({ precision: 'local', date: '2026-03-08', time: '03:30' });
    await rec({ precision: 'local', date: '2026-11-01', time: '01:30', offset: '-05:00' });
    await rec({ precision: 'local', date: '2026-11-01', time: '01:30', offset: '-06:00' });
    await rec({ precision: 'date', date: '2026-12-31' });
    await rec({ precision: 'date', date: '2027-01-01' });
    await rec({ precision: 'date', date: '2028-02-29' });
    const nov = (await create(o, employment('2026-11-01', '2026-11-01'))).data;
    expect(nov.rows.map((r) => r.time)).toEqual(['01:30', '01:30']);
    expect(nov.employment!.employer_contacts).toBe(2);
    const mar = (await create(o, employment('2026-03-08', '2026-03-08'))).data;
    expect(mar.rows.map((r) => r.time)).toEqual(['03:30']);
    const yearEnd = (await create(o, employment('2026-12-27', '2027-01-02'))).data;
    expect(yearEnd.rows.map((r) => r.date)).toEqual(['2026-12-31', '2027-01-01']);
    expect(yearEnd.weeks).toHaveLength(1);
    const leap = (await create(o, employment('2028-02-29', '2028-02-29'))).data;
    expect(leap.rows).toHaveLength(1);
    // A date-only record keeps its date in another report zone; an instant moves with the zone.
    const tokyo = (
      await create(o, employment('2026-12-31', '2026-12-31', { zone: 'Asia/Tokyo' } as never))
    ).data;
    expect(tokyo.rows.map((r) => r.date)).toEqual(['2026-12-31']);
    const novTokyo = (
      await create(o, employment('2026-11-01', '2026-11-01', { zone: 'Asia/Tokyo' } as never))
    ).data;
    expect(novTokyo.rows).toHaveLength(2);
    expect(novTokyo.rows.map((r) => r.time)).toEqual(['15:30', '16:30']);
    await expect(rec({ precision: 'local', date: '2026-03-08', time: '02:30' })).rejects.toThrow();
  });
});

describe('late evidence and delayed outcomes (02-B)', () => {
  it("a follow-up without its own posting address uses its opportunity's, so it is not flagged", async () => {
    const o = await owner();
    const app = await ledger.recordActivity(
      o.handle,
      o.userId,
      {
        idempotency_key: k(),
        classification: { type: 'employment', variant: 'primary' },
        kind: 'application',
        new_organization: { display_name: 'Rowan Example' },
        new_opportunity: { role_title: 'Engineer' },
        facts: {
          occurred: { precision: 'date', date: '2026-12-14' },
          result: 'submitted',
          method: 'online',
          posting_url: 'https://rowan.example/jobs/3?utm_source=board',
        },
      },
      o.deps,
    );
    const interview = await ledger.recordActivity(
      o.handle,
      o.userId,
      {
        idempotency_key: k(),
        classification: { type: 'employment', variant: 'primary' },
        kind: 'interview',
        opportunity_id: app.opportunity_id,
        subject_id: app.subject_id,
        organization_id: app.organization_id,
        facts: {
          occurred: { precision: 'date', date: '2026-12-16' },
          result: 'completed',
          method: 'video',
        },
      },
      o.deps,
    );
    const r = await create(o, employment('2026-12-13', '2026-12-19'));
    const row = (kind: string) => r.data.rows.find((x) => x.kind === kind)!;
    expect(row('application').address).toBe('https://rowan.example/jobs/3');
    expect(row('interview').address).toBe('https://rowan.example/jobs/3');
    await reports.selectForWeek(
      o.handle,
      o.userId,
      {
        week_start: '2026-12-13',
        activity_id: interview.activity_id,
        revision: 1,
        reviewed_assisted: false,
      },
      'America/Chicago',
      o.deps,
    );
    const weekly = await create(o, {
      version: 1,
      request_key: k(),
      type: 'weekly',
      start: '2026-12-13',
      end: '2026-12-19',
    });
    expect(weekly.data.rows.map((x) => [x.kind, x.address])).toEqual([
      ['interview', 'https://rowan.example/jobs/3'],
    ]);
    expect(weekly.data.warnings.map((w) => w.message).join('\n')).not.toMatch(
      /Rowan Example: missing/,
    );
    // What an agency asks for and nobody filled in is said, and makes no draft of it.
    expect(
      weekly.data.warnings.filter((w) => w.code === 'blank_fields').map((w) => w.message),
    ).toEqual([
      expect.stringMatching(
        /^Rowan Example: the phone number and the city, state and ZIP are blank/,
      ),
      'Your name is blank.',
    ]);
    expect(weekly.data.incomplete).toBe(false);
  });

  it('a late receipt, a correction and a later rejection never move the submission', async () => {
    const o = await owner();
    const app = await ledger.recordActivity(
      o.handle,
      o.userId,
      {
        idempotency_key: k(),
        classification: { type: 'employment', variant: 'primary' },
        kind: 'application',
        new_organization: { display_name: 'Late Example' },
        new_opportunity: { role_title: 'Analyst' },
        facts: {
          occurred: { precision: 'date', date: '2026-12-14' },
          result: 'submitted',
          method: 'online',
        },
      },
      o.deps,
    );
    const before = await create(o, employment('2026-12-13', '2026-12-19'));
    expect(pick(before.data.employment!)).toMatchObject({ submitted: 1, with_receipt: 0 });
    // The employer's confirmation arrives the next week, with a receipt linked to it.
    const follow = (kind: string, date: string, result: string) =>
      ledger.recordActivity(
        o.handle,
        o.userId,
        {
          idempotency_key: k(),
          classification: { type: 'employment', variant: 'primary' },
          kind: kind as never,
          opportunity_id: app.opportunity_id,
          subject_id: app.subject_id,
          organization_id: app.organization_id,
          facts: { occurred: { precision: 'date', date }, result, method: 'email' },
        },
        o.deps,
      );
    const conf = await follow('confirmation', '2026-12-22', 'received');
    await attach(o, o.root, conf.activity_id, 'Synthetic late receipt.\n', {}, o.deps);
    // A correction that does not touch the date, and a rejection weeks later.
    await ledger.correctActivity(
      o.handle,
      o.userId,
      app.activity_id,
      {
        idempotency_key: k(),
        expected_revision: 1,
        reason: 'Fix the role title',
        changes: { role_title: 'Data Analyst' },
      },
      o.deps,
    );
    await follow('outcome', '2027-01-08', 'rejected');
    const after = await reports.regenerateReport(o.handle, o.userId, before.id, k(), o.deps);
    const week = after.data.weeks[0]!;
    expect(pick(after.data.employment!)).toMatchObject({
      submitted: 1,
      with_receipt: 1,
      rejections: 0,
    });
    expect(after.data.rows.find((r) => r.kind === 'application')).toMatchObject({
      date: '2026-12-14',
      receipt: 'available',
    });
    expect(week.row_ids).toHaveLength(1);
    // The later confirmation and rejection are shown apart, never counted in this period.
    expect(after.data.later.map((r) => [r.kind, r.date])).toEqual([
      ['confirmation', '2026-12-22'],
      ['outcome', '2027-01-08'],
    ]);
    // Filters apply to the later rows too; the receipt on the filtered-out confirmation still
    // substantiates the submission.
    const only = (kinds: string[]) =>
      create(o, employment('2026-12-13', '2026-12-19', { filters: { kinds } } as never));
    const apps = (await only(['application'])).data;
    expect(apps.later).toEqual([]);
    expect(apps.rows.map((r) => [r.kind, r.receipt])).toEqual([['application', 'available']]);
    expect(apps.employment).toMatchObject({ submitted: 1, with_receipt: 1 });
    expect((await only(['application', 'outcome'])).data.later.map((r) => r.kind)).toEqual([
      'outcome',
    ]);
    // Their own week counts the confirmation, and the application stays in the earlier one.
    const next = await create(o, employment('2026-12-20', '2026-12-26'));
    expect(next.data.employment!).toMatchObject({ submitted: 0, confirmations: 1 });
  });
});
