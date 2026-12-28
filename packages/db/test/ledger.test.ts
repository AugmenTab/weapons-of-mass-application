import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RecordActivityRequest } from '@wma/shared';
import { leads, ledger } from '../src';
import { pgErrorMessage, setupEnv, type TestEnv } from './helpers';

let env: TestEnv;
let A: Awaited<ReturnType<TestEnv['makeTenant']>>;
let B: Awaited<ReturnType<TestEnv['makeTenant']>>;
let clock = new Date('2026-12-21T15:00:00Z');
const deps = { now: () => clock };
const k = () => `req-${randomUUID()}`;

beforeAll(async () => {
  env = await setupEnv();
  A = await env.makeTenant();
  B = await env.makeTenant();
});
afterAll(async () => {
  await env.cleanup();
});

const app = (over: Partial<RecordActivityRequest> = {}): RecordActivityRequest => ({
  idempotency_key: k(),
  classification: { type: 'employment', variant: 'primary' },
  kind: 'application',
  new_organization: { display_name: 'Acorn Example' },
  new_opportunity: { role_title: 'Backend Engineer', url: 'https://acorn.example/jobs/101' },
  facts: {
    occurred: { precision: 'date', date: '2026-12-13' },
    result: 'submitted',
    method: 'online',
  },
  ...over,
});

const count = async (table: string, tenant: string) =>
  Number(
    (await env.owner.query(`select count(*) from ${table} where tenant_id = $1`, [tenant])).rows[0]
      .count,
  );

const err = async (p: Promise<unknown>) => {
  try {
    await p;
    return null;
  } catch (e) {
    return e as Error & {
      code?: string;
      issues?: { code: string }[];
      detail?: Record<string, unknown>;
    };
  }
};

describe('ledger schema and ownership', () => {
  it('ledger tables use tenant RLS and the app role cannot rewrite history', async () => {
    const r = await ledger.recordActivity(A.handle, A.userId, app(), deps);
    for (const stmt of [
      `update ledger_events set result = 'x' where id = '${r.event_id}'`,
      `delete from ledger_events where id = '${r.event_id}'`,
      `update ledger_activities set domain = 'commercial' where id = '${r.activity_id}'`,
      `update ledger_activities set kind = 'interview' where id = '${r.activity_id}'`,
      `delete from ledger_activities where id = '${r.activity_id}'`,
      `update ledger_opportunities set type = 'consulting' where id = '${r.opportunity_id}'`,
    ]) {
      expect(await pgErrorMessage(A.handle.run((tx) => tx.execute(stmt))), stmt).toMatch(
        /permission denied/,
      );
    }
    // Another tenant sees nothing.
    expect((await ledger.readLedger(B.handle, B.userId)).rows).toEqual([]);
    expect(await err(ledger.getActivityDetail(B.handle, B.userId, r.activity_id))).toBeInstanceOf(
      ledger.LedgerNotFoundError,
    );
  });

  it('one organization can be an employer and a client (distinct roles, one identity)', async () => {
    const t = await env.makeTenant();
    const job = await ledger.recordActivity(t.handle, t.userId, app(), deps);
    await ledger.recordActivity(
      t.handle,
      t.userId,
      {
        idempotency_key: k(),
        classification: { type: 'consulting', variant: null },
        kind: 'prospect',
        organization_id: job.organization_id,
        new_opportunity: { label: 'Advisory' },
        facts: { occurred: { precision: 'date', date: '2026-12-13' }, result: 'identified' },
      },
      deps,
    );
    const orgs = await ledger.listOrganizations(t.handle, t.userId);
    expect(orgs).toHaveLength(1);
    expect(orgs[0]!.roles).toEqual(['employer', 'client']);
    const read = await ledger.readLedger(t.handle, t.userId);
    expect(read.rows.map((x) => [x.kind, x.domain, x.organization_id])).toEqual([
      ['application', 'employment', job.organization_id],
      ['prospect', 'commercial', job.organization_id],
    ]);
  });

  it('records with an explicit context; nothing touches jobs, applications or the queue', async () => {
    const t = await env.makeTenant();
    const before = await Promise.all(
      ['jobs', 'applications', 'pending_jobs', 'activity_log'].map((x) => count(x, t.id)),
    );
    // Application with no URL.
    const noUrl = await ledger.recordActivity(
      t.handle,
      t.userId,
      app({ new_opportunity: { role_title: 'Engineer' } }),
      deps,
    );
    expect(noUrl.warnings.map((w) => w.code)).toEqual(['no_receipt']);
    // Job fair and employer contact: employment context, no opportunity, no candidacy.
    for (const kind of ['job_fair', 'employer_contact'] as const) {
      const r = await ledger.recordActivity(
        t.handle,
        t.userId,
        {
          idempotency_key: k(),
          classification: { type: 'employment', variant: 'primary' },
          kind,
          new_organization: { display_name: 'Indigo Example' },
          facts: {
            occurred: { precision: 'date', date: '2026-12-19' },
            result: kind === 'job_fair' ? 'attended' : 'completed',
            method: kind === 'job_fair' ? 'in_person' : 'phone',
          },
        },
        deps,
      );
      expect([r.opportunity_id, r.subject_id]).toEqual([null, null]);
    }
    // A draft without a result or date.
    const draft = await ledger.recordActivity(
      t.handle,
      t.userId,
      app({ status: 'draft', facts: { occurred: { precision: 'unknown' }, result: null } }),
      deps,
    );
    expect(draft.warnings.map((w) => w.code)).toEqual(['unknown_date']);
    const after = await Promise.all(
      ['jobs', 'applications', 'pending_jobs', 'activity_log'].map((x) => count(x, t.id)),
    );
    expect(after).toEqual(before);
    const rows = (await ledger.readLedger(t.handle, t.userId)).rows;
    expect(rows.map((x) => [x.kind, x.opportunity_type, x.opportunity_variant])).toEqual([
      ['application', 'employment', 'primary'],
      ['job_fair', 'employment', 'primary'],
      ['employer_contact', 'employment', 'primary'],
    ]);
    // Drafts are kept but stay out of the effective read model by default.
    const withDrafts = (await ledger.readLedger(t.handle, t.userId, { includeDrafts: true })).rows;
    expect(withDrafts).toHaveLength(4);
  });

  it('refuses a missing classification, a kind outside the type and bad time', async () => {
    const t = await env.makeTenant();
    const codes = async (req: RecordActivityRequest) =>
      ((await err(ledger.recordActivity(t.handle, t.userId, req, deps)))?.issues ?? []).map(
        (i) => i.code,
      );
    expect(await codes(app({ classification: { type: 'employment', variant: null } }))).toEqual([
      'variant_required',
    ]);
    expect(await codes(app({ classification: { type: 'consulting', variant: null } }))).toEqual([
      'kind_not_allowed',
    ]);
    expect(
      await codes({
        ...app(),
        classification: { type: 'business_idea', variant: null },
        new_opportunity: { label: 'Idea' },
      }),
    ).toEqual(['kind_not_allowed']);
    expect(
      await codes(
        app({
          facts: {
            occurred: { precision: 'local', date: '2026-03-08', time: '02:30' },
            result: 'submitted',
          },
        }),
      ),
    ).toEqual(['nonexistent_time']);
    expect(
      await codes(
        app({
          facts: {
            occurred: { precision: 'local', date: '2026-11-01', time: '01:30' },
            result: 'submitted',
          },
        }),
      ),
    ).toEqual(['ambiguous_time']);
    expect(
      await codes(
        app({
          facts: { occurred: { precision: 'date', date: '2026-02-30' }, result: 'submitted' },
        }),
      ),
    ).toEqual(['invalid_date']);
    expect(await count('ledger_activities', t.id)).toBe(0);
    expect(await count('ledger_opportunities', t.id)).toBe(0);
  });

  it('commercial structure: idea with a label and note; parent rules; a draft price is not a payment', async () => {
    const t = await env.makeTenant();
    const idea = await ledger.recordActivity(
      t.handle,
      t.userId,
      {
        idempotency_key: k(),
        classification: { type: 'business_idea', variant: null },
        kind: 'experiment',
        new_opportunity: { label: 'Dataset validator' },
        facts: {
          occurred: { precision: 'date', date: '2026-12-18' },
          result: 'completed',
          private_note: 'note',
        },
      },
      deps,
    );
    expect(idea.organization_id).toBeNull();
    const base = { classification: { type: 'deliverable', variant: 'batch' } as const };
    const prop = await ledger.recordActivity(
      t.handle,
      t.userId,
      {
        ...base,
        idempotency_key: k(),
        kind: 'proposal',
        new_organization: { display_name: 'Maple Example' },
        new_opportunity: { label: 'Reconciliation' },
        facts: {
          occurred: { precision: 'date', date: '2026-12-14' },
          result: 'submitted',
          terms: { amount: '250.00', currency: 'USD', basis: 'per_batch' },
        },
      },
      deps,
    );
    const eng = await ledger.recordActivity(
      t.handle,
      t.userId,
      {
        ...base,
        idempotency_key: k(),
        kind: 'engagement',
        opportunity_id: prop.opportunity_id,
        parent_subject_id: prop.subject_id,
        facts: { occurred: { precision: 'date', date: '2026-12-15' }, result: 'agreed' },
      },
      deps,
    );
    const payment = (over: Partial<RecordActivityRequest>) =>
      err(
        ledger.recordActivity(
          t.handle,
          t.userId,
          {
            ...base,
            idempotency_key: k(),
            kind: 'payment',
            opportunity_id: prop.opportunity_id,
            facts: {
              occurred: { precision: 'date', date: '2026-12-19' },
              result: 'received',
              terms: { amount: '100.00', currency: 'USD', basis: 'payment' },
            },
            ...over,
          },
          deps,
        ),
      );
    expect((await payment({}))?.issues?.map((i) => i.code)).toEqual(['parent_required']);
    expect(
      (await payment({ parent_subject_id: prop.subject_id }))?.issues?.map((i) => i.code),
    ).toEqual(['parent_kind']);
    expect(await payment({ parent_subject_id: eng.subject_id })).toBeNull();
    // A parent from another opportunity is refused.
    const other = await ledger.recordActivity(
      t.handle,
      t.userId,
      {
        idempotency_key: k(),
        classification: { type: 'managed_service', variant: null },
        kind: 'engagement',
        new_opportunity: { label: 'Recurring reports' },
        facts: {
          occurred: { precision: 'date', date: '2026-12-16' },
          result: 'agreed',
          terms: { amount: '300.00', currency: 'EUR', basis: 'monthly' },
        },
      },
      deps,
    );
    expect(
      (
        await err(
          ledger.recordActivity(
            t.handle,
            t.userId,
            {
              ...base,
              idempotency_key: k(),
              kind: 'delivery',
              opportunity_id: prop.opportunity_id,
              parent_subject_id: other.subject_id,
              facts: { occurred: { precision: 'date', date: '2026-12-17' }, result: 'delivered' },
            },
            deps,
          ),
        )
      )?.issues?.map((i) => i.code),
    ).toContain('parent_other_opportunity');
    // The database refuses a forged parent too (composite key and parent-kind trigger).
    expect(
      await pgErrorMessage(
        t.handle.run((tx) =>
          tx.execute(
            `insert into ledger_subjects (tenant_id, user_id, opportunity_id, kind, parent_id) values ('${t.id}', '${t.userId}', '${prop.opportunity_id}', 'acceptance', '${eng.subject_id}')`,
          ),
        ),
      ),
    ).toMatch(/cannot reference a engagement/);
    // A proposal cannot carry a paid amount.
    expect(
      (
        await err(
          ledger.recordActivity(
            t.handle,
            t.userId,
            {
              ...base,
              idempotency_key: k(),
              kind: 'proposal',
              opportunity_id: prop.opportunity_id,
              facts: {
                occurred: { precision: 'date', date: '2026-12-14' },
                result: 'draft',
                terms: { amount: '0.80', currency: 'USD', basis: 'payment' },
              },
            },
            deps,
          ),
        )
      )?.issues?.map((i) => i.code),
    ).toEqual(['not_a_payment']);
    const rows = (await ledger.readLedger(t.handle, t.userId, { domains: ['commercial'] })).rows;
    expect(rows.filter((r) => r.kind === 'payment').map((r) => r.terms)).toEqual([
      { amount: '100.00', currency: 'USD', basis: 'payment', volume: null, unit: null },
    ]);
  });
});

describe('ledger commands: identity, replay, corrections', () => {
  it('concurrent replays of one request create one event; a reused key with other content conflicts', async () => {
    const t = await env.makeTenant();
    const req = app({ idempotency_key: k() });
    const results = await Promise.all(
      Array.from({ length: 6 }, () => ledger.recordActivity(t.handle, t.userId, req, deps)),
    );
    expect(new Set(results.map((r) => r.activity_id)).size).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(await count('ledger_events', t.id)).toBe(1);
    expect(await count('ledger_opportunities', t.id)).toBe(1);
    const e = await err(
      ledger.recordActivity(
        t.handle,
        t.userId,
        { ...req, facts: { ...req.facts, result: 'submitted', method: 'email' } },
        deps,
      ),
    );
    expect(e).toBeInstanceOf(ledger.LedgerConflictError);
    expect(e?.code).toBe('idempotency_mismatch');
  });

  it('tracking-parameter duplicates ask for a decision; linking adds no second submission', async () => {
    const t = await env.makeTenant();
    const gh = 'https://boards.greenhouse.io/acorn/jobs/4012345';
    const first = await ledger.recordActivity(
      t.handle,
      t.userId,
      app({
        new_opportunity: { role_title: 'Backend Engineer', url: gh },
        facts: { occurred: { precision: 'unknown' }, result: 'submitted' },
      }),
      deps,
    );
    const dup = app({
      new_opportunity: {
        role_title: 'Backend Engineer',
        url: `${gh}?gh_src=abc&utm_source=feed#app`,
      },
    });
    const e = await err(ledger.recordActivity(t.handle, t.userId, dup, deps));
    expect(e?.code).toBe('possible_duplicate');
    expect(
      (e?.detail?.candidates as Array<{ subject_id: string; reason: string }>)[0],
    ).toMatchObject({
      subject_id: first.subject_id,
      reason: 'same_posting',
    });
    // The user links it: a confirmation on the existing candidacy, not another application.
    const conf = await ledger.recordActivity(
      t.handle,
      t.userId,
      {
        ...dup,
        idempotency_key: k(),
        kind: 'confirmation',
        new_opportunity: null,
        new_organization: null,
        subject_id: first.subject_id,
        facts: {
          occurred: { precision: 'date', date: '2026-12-14' },
          result: 'received',
          method: 'email',
        },
      },
      deps,
    );
    expect(conf.subject_id).toBe(first.subject_id);
    // A genuinely different role at the same employer with the same title is allowed when confirmed.
    const again = await ledger.recordActivity(
      t.handle,
      t.userId,
      app({
        organization_id: first.organization_id,
        new_organization: null,
        new_opportunity: { role_title: 'Backend Engineer' },
        duplicate_decision: { confirm_new: true },
      }),
      deps,
    );
    expect(again.subject_id).not.toBe(first.subject_id);
    const subs = (await ledger.readLedger(t.handle, t.userId)).rows.filter(
      (r) => r.kind === 'application',
    );
    expect(subs).toHaveLength(2);
    // Suppression sees the undated Greenhouse submission, with or without tracking.
    const keys = await ledger.listLedgerSubmittedJobKeys(t.handle, t.userId);
    expect(keys).toContain('greenhouse:acorn/4012345');
  });

  it('drafts, failed or unconfirmed attempts and voided applications never suppress', async () => {
    const t = await env.makeTenant();
    const url = (n: number) => ({
      role_title: 'Engineer',
      url: `https://boards.greenhouse.io/elm/jobs/${n}`,
    });
    await ledger.recordActivity(
      t.handle,
      t.userId,
      app({ status: 'draft', new_opportunity: url(1) }),
      deps,
    );
    for (const [n, result] of [
      [2, 'failed'],
      [3, 'unconfirmed'],
    ] as const) {
      await ledger.recordActivity(
        t.handle,
        t.userId,
        app({
          kind: 'attempt',
          new_opportunity: url(n),
          facts: { occurred: { precision: 'date', date: '2026-12-16' }, result },
        }),
        deps,
      );
    }
    const v = await ledger.recordActivity(
      t.handle,
      t.userId,
      app({ new_opportunity: url(4) }),
      deps,
    );
    await ledger.voidActivity(
      t.handle,
      t.userId,
      v.activity_id,
      { idempotency_key: k(), expected_revision: 1, reason: 'Entered by mistake' },
      deps,
    );
    const kept = await ledger.recordActivity(
      t.handle,
      t.userId,
      app({ new_opportunity: url(5) }),
      deps,
    );
    expect(kept.revision).toBe(1);
    expect(await ledger.listLedgerSubmittedJobKeys(t.handle, t.userId)).toEqual([
      'greenhouse:elm/5',
    ]);
  });

  it('a submission marks leads on that posting, under any of its addresses, and on no other', async () => {
    const gh = (board: string) => `https://boards.greenhouse.io/${board}/jobs/42`;
    const indeed = (id: string) => `https://www.indeed.com/viewjob?jk=${id.repeat(16)}`;
    const hn = (id: number) => `https://news.ycombinator.com/item?id=${id}`;
    for (const [submitted, alias, others] of [
      [gh('elm'), gh('%65lm'), [gh('oak'), gh('elm').replace('boards.', 'boards.eu.')]],
      [indeed('a'), indeed('a').replace('viewjob', 'rc/clk'), [indeed('b')]],
      [hn(20), `${hn(20)}#x`, [hn(21)]],
      [
        gh('elm'),
        'https://elm.com/jobs/tools?gh_jid=42',
        ['https://elm.com/jobs/tools?gh_jid=43', 'https://oak.com/jobs/tools?gh_jid=42'],
      ],
      ['https://www.elm.com/jobs?gh_jid=42', gh('elm'), [gh('oak')]],
    ] as const) {
      const t = await env.makeTenant();
      const opening = { role_title: 'Engineer', url: submitted };
      await ledger.recordActivity(t.handle, t.userId, app({ new_opportunity: opening }), deps);
      const repeat = (url: string) => leads.findDuplicate(t.handle, t.userId, randomUUID(), [url]);
      expect(await repeat(alias)).toEqual({ kind: 'submitted', reference: 'history' });
      for (const url of others) expect([url, await repeat(url)]).toEqual([url, null]);
      // The same between two leads.
      const seen = await leads.createLead(
        t.handle,
        t.userId,
        {
          request_key: k(),
          label: 'Other',
          context: {
            type: 'employment',
            variant: 'primary',
            engagement: 'employee',
            channel: 'board',
          },
          source: { role: 'unknown', url: others[0] },
        },
        { now: () => new Date() },
      );
      expect(await repeat(others[0])).toEqual({ kind: 'other_lead', reference: seen.id });
    }
    // With an address beside the number, the board is known.
    const w = await env.makeTenant();
    const both = {
      role_title: 'Engineer',
      ats: 'greenhouse' as const,
      ats_job_id: '42',
      url: gh('elm'),
    };
    await ledger.recordActivity(w.handle, w.userId, app({ new_opportunity: both }), deps);
    const of = (url: string) => leads.findDuplicate(w.handle, w.userId, randomUUID(), [url]);
    expect([(await of(gh('elm')))?.kind, await of(gh('oak'))]).toEqual(['submitted', null]);
    // Only provider and number were recorded: which board is not known, so any may be the one.
    const t = await env.makeTenant();
    const opening = { role_title: 'Engineer', ats: 'greenhouse' as const, ats_job_id: '42' };
    await ledger.recordActivity(t.handle, t.userId, app({ new_opportunity: opening }), deps);
    for (const url of [gh('elm'), gh('oak')])
      expect(await leads.findDuplicate(t.handle, t.userId, randomUUID(), [url])).toMatchObject({
        kind: 'submitted',
      });
  });

  it('an application sent on an unknown day keeps its posting closed and enters no week', async () => {
    const t = await env.makeTenant();
    const url = 'https://boards.greenhouse.io/elm/jobs/42';
    const old = app({
      new_opportunity: { role_title: 'Engineer', url },
      facts: { occurred: { precision: 'unknown' }, result: 'submitted' },
    });
    const { activity_id: id } = await ledger.recordActivity(t.handle, t.userId, old, deps);
    const seen = await ledger.getActivityDetail(t.handle, t.userId, id);
    expect(JSON.stringify(seen)).not.toMatch(/"(?:occurred_at|local_date)":"/);
    const row = await env.owner.query(
      `select time_precision, occurred_at, local_date, evidence_claim, method
         from ledger_events where activity_id = $1`,
      [id],
    );
    expect(row.rows).toEqual([
      {
        time_precision: 'unknown',
        occurred_at: null,
        local_date: null,
        evidence_claim: null,
        method: 'unknown',
      },
    ]);
    // Entered again under the employer's own address, it is asked about and not recorded twice.
    const again = app({
      new_opportunity: { role_title: 'Tools', url: 'https://elm.com/jobs?gh_jid=42' },
    });
    expect(await err(ledger.recordActivity(t.handle, t.userId, again, deps))).toMatchObject({
      code: 'possible_duplicate',
    });
    expect(await count('ledger_activities', t.id)).toBe(1);
  });

  it('stale corrections conflict; corrections, voids and restores append; the cursor freezes history', async () => {
    const t = await env.makeTenant();
    const r = await ledger.recordActivity(t.handle, t.userId, app(), deps);
    const cursor1 = (await ledger.readLedger(t.handle, t.userId)).cursor;
    clock = new Date('2026-12-22T15:00:00Z');
    const c = await ledger.correctActivity(
      t.handle,
      t.userId,
      r.activity_id,
      {
        idempotency_key: k(),
        expected_revision: 1,
        reason: 'Applied a day earlier',
        changes: { occurred: { precision: 'date', date: '2026-12-12' } },
      },
      deps,
    );
    expect(c.revision).toBe(2);
    const stale = await err(
      ledger.correctActivity(
        t.handle,
        t.userId,
        r.activity_id,
        {
          idempotency_key: k(),
          expected_revision: 1,
          reason: 'Other edit',
          changes: { method: 'email' },
        },
        deps,
      ),
    );
    expect(stale?.code).toBe('stale_revision');
    expect(stale?.detail).toMatchObject({ current_revision: 2 });
    expect((stale?.detail?.current as { occurred: { date: string } }).occurred.date).toBe(
      '2026-12-12',
    );
    // Reason required.
    expect(
      await err(
        ledger.correctActivity(
          t.handle,
          t.userId,
          r.activity_id,
          { idempotency_key: k(), expected_revision: 2, reason: '', changes: { method: 'email' } },
          deps,
        ),
      ),
    ).not.toBeNull();
    const v = await ledger.voidActivity(
      t.handle,
      t.userId,
      r.activity_id,
      { idempotency_key: k(), expected_revision: 2, reason: 'Wrong employer' },
      deps,
    );
    expect(v).toMatchObject({ revision: 3, voided: true });
    expect((await ledger.readLedger(t.handle, t.userId)).rows).toEqual([]);
    // Recovery from an erroneous void with a later correction.
    const fix = await ledger.correctActivity(
      t.handle,
      t.userId,
      r.activity_id,
      {
        idempotency_key: k(),
        expected_revision: 3,
        reason: 'The void was a mistake',
        changes: { method: 'online' },
      },
      deps,
    );
    expect(fix).toMatchObject({ revision: 4, voided: false });
    const now = (await ledger.readLedger(t.handle, t.userId)).rows;
    expect(now.map((x) => [x.local_date, x.revision, x.corrected])).toEqual([
      ['2026-12-12', 4, true],
    ]);
    // As of the first cursor the original stands unchanged.
    const then = (await ledger.readLedger(t.handle, t.userId, { cursor: cursor1 })).rows;
    expect(then.map((x) => [x.local_date, x.revision, x.corrected])).toEqual([
      ['2026-12-13', 1, false],
    ]);
    const detail = await ledger.getActivityDetail(t.handle, t.userId, r.activity_id);
    expect(detail.revisions.map((x) => [x.op, x.reason])).toEqual([
      ['record', null],
      ['correct', 'Applied a day earlier'],
      ['void', 'Wrong employer'],
      ['correct', 'The void was a mistake'],
    ]);
    expect(detail.revisions[0]!.facts.occurred).toMatchObject({ date: '2026-12-13' });
    expect(detail.revisions[0]!.recorded_at).toBe('2026-12-21T15:00:00.000Z');
  });

  it('later confirmation, second interview and rejection keep the original submission', async () => {
    const t = await env.makeTenant();
    const a = await ledger.recordActivity(t.handle, t.userId, app(), deps);
    const on = (kind: RecordActivityRequest['kind'], date: string, result: string) =>
      ledger.recordActivity(
        t.handle,
        t.userId,
        {
          idempotency_key: k(),
          classification: { type: 'employment', variant: 'primary' },
          kind,
          subject_id: a.subject_id,
          facts: { occurred: { precision: 'date', date }, result },
        },
        deps,
      );
    await on('confirmation', '2026-12-14', 'received');
    await on('interview', '2026-12-15', 'completed');
    await on('interview', '2026-12-16', 'completed');
    await on('outcome', '2026-12-17', 'rejected');
    const rows = (await ledger.readLedger(t.handle, t.userId)).rows;
    expect(rows.map((x) => [x.kind, x.local_date])).toEqual([
      ['application', '2026-12-13'],
      ['confirmation', '2026-12-14'],
      ['interview', '2026-12-15'],
      ['interview', '2026-12-16'],
      ['outcome', '2026-12-17'],
    ]);
    expect(new Set(rows.map((x) => x.subject_id))).toEqual(new Set([a.subject_id]));
    const detail = await ledger.getActivityDetail(t.handle, t.userId, a.activity_id);
    expect(detail.timeline.map((x) => x.kind)).toEqual([
      'application',
      'confirmation',
      'interview',
      'interview',
      'outcome',
    ]);
    // The candidacy cannot take a commercial action.
    expect(
      (
        await err(
          ledger.recordActivity(
            t.handle,
            t.userId,
            {
              idempotency_key: k(),
              classification: { type: 'employment', variant: 'primary' },
              kind: 'proposal',
              subject_id: a.subject_id,
              facts: { occurred: { precision: 'date', date: '2026-12-18' }, result: 'draft' },
            },
            deps,
          ),
        )
      )?.issues?.map((i) => i.code),
    ).toContain('kind_not_allowed');
  });

  it("another owner's ids cannot be used as links", async () => {
    const a = await ledger.recordActivity(
      A.handle,
      A.userId,
      app({ duplicate_decision: { confirm_new: true } }),
      deps,
    );
    for (const over of [
      { subject_id: a.subject_id },
      { opportunity_id: a.opportunity_id },
      { organization_id: a.organization_id, new_organization: null },
    ]) {
      expect(
        await err(
          ledger.recordActivity(B.handle, B.userId, app({ new_opportunity: null, ...over }), deps),
        ),
      ).toBeInstanceOf(ledger.LedgerNotFoundError);
    }
    expect(
      await err(
        ledger.correctActivity(
          B.handle,
          B.userId,
          a.activity_id,
          {
            idempotency_key: k(),
            expected_revision: 1,
            reason: 'Forged',
            changes: { method: 'email' },
          },
          deps,
        ),
      ),
    ).toBeInstanceOf(ledger.LedgerNotFoundError);
  });

  it('browse filters and stable keyset pagination', async () => {
    const t = await env.makeTenant();
    for (let d = 1; d <= 7; d++) {
      await ledger.recordActivity(
        t.handle,
        t.userId,
        app({
          new_opportunity: { role_title: `Role ${d}` },
          facts: { occurred: { precision: 'date', date: `2026-12-0${d}` }, result: 'submitted' },
        }),
        deps,
      );
    }
    await ledger.recordActivity(
      t.handle,
      t.userId,
      app({
        new_opportunity: { role_title: 'Undated role' },
        facts: { occurred: { precision: 'unknown' }, result: 'submitted' },
      }),
      deps,
    );
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await ledger.listLedgerActivities(t.handle, t.userId, { limit: 3, cursor });
      seen.push(...page.items.map((i) => i.local_date ?? 'undated'));
      cursor = page.next_cursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual([
      '2026-12-07',
      '2026-12-06',
      '2026-12-05',
      '2026-12-04',
      '2026-12-03',
      '2026-12-02',
      '2026-12-01',
      'undated',
    ]);
    const undated = await ledger.listLedgerActivities(t.handle, t.userId, {
      limit: 50,
      undated: '1',
    });
    expect(undated.items.map((i) => [i.title, i.missing])).toEqual([
      ['Undated role', ['date', 'receipt']],
    ]);
    const q = await ledger.listLedgerActivities(t.handle, t.userId, { limit: 50, q: 'role 3' });
    expect(q.items.map((i) => i.title)).toEqual(['Role 3']);
    const ranged = await ledger.listLedgerActivities(t.handle, t.userId, {
      limit: 50,
      from: '2026-12-02',
      to: '2026-12-03',
    });
    expect(ranged.items).toHaveLength(2);
  });
});
