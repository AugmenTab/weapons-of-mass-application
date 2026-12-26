import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ledger, leads, verification } from '../src';
import { setupEnv, type TestEnv } from './helpers';
import { key, LINES, posting } from './lead-fixture';
import { approveAll } from './profile-fixture';
import { seedOracle } from './report-fixture';
import { addEvidence, addLead, base, BOARD, verifyAll } from './verification-fixture';

let env: TestEnv;
let root: string;
const at = (iso: string) => ({ now: () => new Date(iso) });
const deps = at('2026-12-21T18:00:00Z');
beforeAll(async () => {
  env = await setupEnv();
  root = mkdtempSync(join(tmpdir(), 'woma-verify-'));
});
afterAll(async () => {
  await env.cleanup();
  rmSync(root, { recursive: true, force: true });
});
const owner = async () => {
  const o = await env.makeTenant();
  await approveAll(o, deps.now);
  return o;
};
type Owner = Awaited<ReturnType<typeof owner>>;
const verify = (o: Owner, id: string, d = deps) => verification.verify(o.handle, o.userId, id, d);
const view = (o: Owner, id: string) => verification.leadVerification(o.handle, o.userId, id, deps);
const codes = (d: Awaited<ReturnType<typeof verify>>, i = 0) =>
  d.result.sources[i]!.findings.filter((f) => f.effect !== 'note').map((f) => f.code);

describe('the acceptance walk', () => {
  it('verifies an original, blocks its repost, expires, and is corrected, while old decisions stand', async () => {
    const o = await owner();
    const lead = await addLead(o, deps);
    const first = await verify(o, lead.id);
    expect([first.result.outcome, codes(first)]).toEqual(['review', ['opening_not_linked']]);
    const w = await verifyAll(o, deps, lead);

    // A recruiter reposts it. The original stays usable, and nothing may go to the recruiter.
    const repost = await leads.addSource(o.handle, o.userId, lead.id, {
      role: 'recruiting_firm',
      url: 'https://jobs.example.net/ad/9',
    });
    const p = posting(LINES);
    const seen = await leads.observe(
      o.handle,
      o.userId,
      repost.id,
      { request_key: key(), method: 'manual', text: p.text },
      deps,
    );
    await leads.saveExtraction(o.handle, o.userId, seen.id, {
      expected_revision: 0,
      extraction: p.extraction,
    });
    await verification.linkSource(o.handle, o.userId, repost.id, {
      opening_id: w.opening,
      expected_opening_id: null,
      reason: 'Same number',
    });
    const good = await verify(o, lead.id);
    expect(good.result).toMatchObject({
      outcome: 'verified',
      source_id: lead.source,
      destination: BOARD,
      permission_to_contact: false,
    });
    expect(good.result.sources.map((s) => [s.outcome, s.may_collect])).toEqual([
      ['verified', true],
      ['review', false],
    ]);
    expect((await verify(o, lead.id)).id).toBe(good.id);

    // The form goes down for a while.
    const route = (says: string) => ({
      ...base(lead.obs, 'Fully remote. Ohio residents are eligible.'),
      topic: 'route',
      opening_id: w.opening,
      url: BOARD,
      says,
    });
    await verification.recordCheck(o.handle, o.userId, route('temporarily_down'));
    expect((await verify(o, lead.id)).result.outcome).toBe('hold');
    await verification.recordCheck(o.handle, o.userId, route('available'));
    expect((await verify(o, lead.id)).result.outcome).toBe('verified');

    // Days later the evidence is too old to act on.
    const later = at('2027-01-05T18:00:00Z');
    expect(codes(await verify(o, lead.id, later))).toEqual(
      expect.arrayContaining(['route_stale', 'vacancy_stale']),
    );
    const all = (await verification.leadVerification(o.handle, o.userId, lead.id, later)).decisions;
    expect(all.find((d) => d.id === good.id)).toMatchObject({
      standing: 'recheck',
      result: good.result,
    });

    // A corrected listing changes the eligibility that verification builds on.
    const x = posting([
      ...LINES.slice(0, 2),
      [
        'Three days a week in the office.',
        { kind: 'location', mode: 'hybrid', residence: { rule: 'unspecified' } },
      ],
    ]);
    const moved = await leads.observe(
      o.handle,
      o.userId,
      lead.source,
      { request_key: key(), method: 'manual', text: x.text },
      deps,
    );
    await leads.saveExtraction(o.handle, o.userId, moved.id, {
      expected_revision: 0,
      extraction: x.extraction,
    });
    const after = await verify(o, lead.id);
    expect(after.result.sources[0]!.outcome).not.toBe('verified');
    for (const d of all) {
      expect(await verification.reproduceDecision(o.handle, o.userId, d.id)).toEqual({
        matches: true,
      });
    }
  });

  it('keeps an audit of links, and refuses one made from an old view', async () => {
    const o = await owner();
    const lead = await addLead(o, deps);
    const w = await verifyAll(o, deps, lead);
    const link = (opening_id: string | null, expected_opening_id: string | null) =>
      verification.linkSource(o.handle, o.userId, lead.source, {
        opening_id,
        expected_opening_id,
        reason: 'Checked again',
      });
    await expect(link(null, null)).rejects.toMatchObject({ code: 'stale_revision' });
    await link(null, w.opening);
    expect(codes(await verify(o, lead.id))).toEqual(['opening_not_linked']);
    await link(w.opening, null);
    expect((await view(o, lead.id)).links.map((l) => l.opening_id)).toEqual([
      w.opening,
      null,
      w.opening,
    ]);
  });
});

describe('records', () => {
  it('need exact words found once, a clean address, and the owner’s own data', async () => {
    const [o, other] = [await owner(), await owner()];
    const lead = await addLead(o, deps);
    const w = await verifyAll(o, deps, lead);
    const add = (over: object, who = o) =>
      verification.recordCheck(who.handle, who.userId, {
        ...base(lead.obs, 'We make paper.'),
        topic: 'vacancy',
        opening_id: w.opening,
        says: 'open',
        ...over,
      });
    const quote = (q: string) => add({ evidence: [{ observation_id: lead.obs, quote: q }] });
    await expect(quote('We are hiring')).rejects.toMatchObject({
      issues: [{ code: 'quote_not_found' }],
    });
    await expect(quote('per')).rejects.toMatchObject({
      issues: [{ code: 'quote_not_unique' }],
    });
    await expect(add({}, other)).rejects.toThrow('not found');
    const theirs = await addLead(other, deps);
    await expect(
      add({ evidence: [{ observation_id: theirs.obs, quote: 'We make paper.' }] }),
    ).rejects.toMatchObject({ issues: [{ code: 'no_text' }] });
    const v = await view(o, lead.id);
    expect(JSON.stringify(v)).not.toContain('SENTINEL');
    await expect(
      verification.leadVerification(other.handle, other.userId, lead.id, deps),
    ).rejects.toThrow('not found');
    await expect(verify(other, lead.id)).rejects.toThrow('not found');
    for (const q of [
      'update verification_checks set body = body',
      'delete from opening_links',
      'update verification_decisions set number = 9',
    ]) {
      await expect(o.handle.run((tx) => tx.execute(q))).rejects.toThrow();
    }
  });

  it('evidence pages are not judged as listings', async () => {
    const o = await owner();
    const lead = await addLead(o, deps);
    await addEvidence(o, deps, lead.id, 'https://juniper.example/about', 'We make paper.');
    const e = await leads.evaluate(o.handle, o.userId, lead.id, '2026-12-21', deps);
    expect(e.result.sources.map((s) => s.source_id)).toEqual([lead.source]);
    await expect(
      leads.addSource(o.handle, o.userId, lead.id, {
        role: 'unknown',
        purpose: 'evidence',
        url: BOARD,
      }),
    ).rejects.toMatchObject({ issues: [{ code: 'address_in_use' }] });
  });

  it('takes credentials out of text before keeping it, and says when text is damaged', async () => {
    const o = await owner();
    const lead = await addLead(o, deps);
    const e = await addEvidence(
      o,
      deps,
      lead.id,
      'https://juniper.example/a',
      'Open https://u:hunter2@juniper.example/x?token=abcdef now.',
    );
    const l = await leads.getLead(o.handle, o.userId, lead.id, deps);
    expect(JSON.stringify(l)).not.toMatch(/hunter2|abcdef/);
    expect(l.sources.find((s) => s.id === e.source)!.observations[0]!.removed).toBe(2);
    expect((await view(o, lead.id)).evidence).toMatchObject({ kept: 2, damaged: [] });
    await env.owner.query(`update lead_observations set body = 'changed' where id = $1`, [e.obs]);
    expect((await view(o, lead.id)).evidence.damaged).toEqual([e.obs]);
  });

  it('an answer settles one question until the evidence changes', async () => {
    const o = await owner();
    const lead = await addLead(o, deps);
    const w = await verifyAll(o, deps, lead);
    const past = (quote: string) =>
      verification.recordCheck(o.handle, o.userId, {
        ...base(w.register.obs, quote),
        topic: 'conduct',
        organization_id: w.org,
        division: null,
        category: 'neutral_a',
        relation: 'own_activity',
        period: 'historical',
        role_contributes: 'no',
      });
    await past('registered company.');
    const asked = await verify(o, lead.id);
    expect([asked.result.outcome, asked.result.review, codes(asked)]).toEqual([
      'review',
      'owner_choice',
      ['no_longer_current'],
    ]);
    const question_key = asked.result.sources[0]!.findings.find(
      (f) => f.question_key,
    )!.question_key!;
    await verification.answerQuestion(
      o.handle,
      o.userId,
      { question_key, answer: 'accept', rationale: 'Long ago', expires_on: null },
      deps,
    );
    expect((await verify(o, lead.id)).result.outcome).toBe('verified');
    await past('Juniper Example Ltd');
    expect((await verify(o, lead.id)).result.outcome).toBe('review');
  });

  describe('two acts in one transaction, which the clock cannot tell apart', () => {
    const [LOW, HIGH] = ['0', 'f'].map((c) => () => randomUUID().replace(/^./, c)) as [
      () => string,
      () => string,
    ];
    /** Gives the first one the higher id, and proves that the clock says nothing. */
    const reverse = async (table: string, ids: string[]) => {
      const { rows } = await env.owner.query<{ n: number }>(
        `select count(distinct created_at)::int n from ${table} where id = any($1)`,
        [ids],
      );
      expect(rows[0]!.n).toBe(1);
      await env.owner.query(`update ${table} set id = $1 where id = $2`, [HIGH(), ids[0]]);
      await env.owner.query(`update ${table} set id = $1 where id = $2`, [LOW(), ids[1]]);
    };
    const forget = (table: string, o: Owner) =>
      env.owner.query(`update ${table} set seq = null where tenant_id = $1`, [o.id]);
    const setup = async () => {
      const o = await owner();
      const lead = await addLead(o, deps);
      return { o, lead, w: await verifyAll(o, deps, lead) };
    };
    const shown = async (o: Owner, id: string) => {
      const d = await verify(o, id);
      expect(await verification.reproduceDecision(o.handle, o.userId, d.id)).toEqual({
        matches: true,
      });
      return [d.result.outcome, d.result.destination, codes(d)];
    };

    it.each([
      [
        ['available', 'disabled'],
        ['review', null, ['route_disabled']],
      ],
      [
        ['disabled', 'available'],
        ['verified', BOARD, []],
      ],
    ] as const)('checks: %s', async (says, expected) => {
      const { o, lead, w } = await setup();
      const add = (h: typeof o.handle, x: string) =>
        verification.recordCheck(h, o.userId, {
          ...base(lead.obs, 'Fully remote. Ohio residents are eligible.'),
          topic: 'route',
          opening_id: w.opening,
          url: BOARD,
          says: x,
        });
      const ids = await o.handle.transaction(async (h) => [
        (await h.transaction((inner) => add(inner, says[0]))).id,
        (await h.transaction((inner) => add(inner, says[1]))).id,
      ]);
      await reverse('verification_checks', ids);
      expect(await shown(o, lead.id)).toEqual(expected);
      // Rows from before the order was recorded: nobody knows, so nothing is said to be available.
      await forget('verification_checks', o);
      expect(await shown(o, lead.id)).toEqual(['review', null, ['route_conflicting']]);
      await add(o.handle, 'available');
      expect(await shown(o, lead.id)).toEqual(['verified', BOARD, []]);
    });

    it.each([
      [['accept', 'exclude'], 'reject'],
      [['exclude', 'accept'], 'verified'],
    ] as const)('answers: %s', async (says, expected) => {
      const { o, lead, w } = await setup();
      await verification.recordCheck(o.handle, o.userId, {
        ...base(w.register.obs, 'registered company.'),
        topic: 'conduct',
        organization_id: w.org,
        division: null,
        category: 'neutral_a',
        relation: 'own_activity',
        period: 'historical',
        role_contributes: 'no',
      });
      const question_key = (await verify(o, lead.id)).result.sources[0]!.findings.find(
        (f) => f.question_key,
      )!.question_key!;
      await o.handle.transaction(async (h) => {
        for (const answer of says)
          await verification.answerQuestion(
            h,
            o.userId,
            { question_key, answer, rationale: 'Synthetic', expires_on: null },
            deps,
          );
      });
      const { rows } = await env.owner.query<{ id: string }>(
        'select id from verification_answers where tenant_id = $1 order by seq',
        [o.id],
      );
      await reverse(
        'verification_answers',
        rows.map((r) => r.id),
      );
      expect((await shown(o, lead.id))[0]).toBe(expected);
      await forget('verification_answers', o);
      expect((await shown(o, lead.id))[0]).toBe('review');
    });

    it('ties between organizations: the later one, or both where nobody knows', async () => {
      const { o, lead, w } = await setup();
      const other = await verification.createOrganization(o.handle, o.userId, {
        name: 'Alder Example',
        domain: null,
      });
      const ids = await o.handle.transaction(async (h) => {
        const out: string[] = [];
        for (const kind of ['parent_of', 'spun_off'])
          out.push(
            (
              await verification.addRelation(h, o.userId, {
                from_id: w.org,
                to_id: other.id,
                kind,
                starts: '2020',
                ends: null,
                evidence: [{ observation_id: w.register.obs, quote: 'registered company.' }],
              })
            ).id,
          );
        return out;
      });
      await reverse('organization_relations', ids);
      const kinds = async () => {
        const d = await verify(o, lead.id);
        const { rows } = await env.owner.query<{ input: { relations: { kind: string }[] } }>(
          'select input from verification_decisions where id = $1',
          [d.id],
        );
        return rows[0]!.input.relations.map((r) => r.kind);
      };
      expect(await kinds()).toEqual(['spun_off']);
      await forget('organization_relations', o);
      expect(await kinds()).toEqual(['parent_of', 'spun_off']);
    });
  });
});

describe('repeats', () => {
  it('an opening already applied to on one board is flagged on the second, and nothing is added', async () => {
    const o = await owner();
    await seedOracle(o, root, deps);
    const count = async () =>
      (
        await env.owner.query(
          'select count(*)::int n from ledger_activities where tenant_id = $1',
          [o.id],
        )
      ).rows[0].n;
    const [before, submitted] = [
      await count(),
      (await ledger.listLedgerSubmittedJobKeys(o.handle, o.userId))[0]!,
    ];
    const one = await addLead(o, deps, submitted);
    const two = await addLead(o, deps, BOARD);
    const w = await verifyAll(o, deps, two);
    // Neither went through the early screen yet, so nothing is suggested.
    expect((await view(o, two.id)).suggestions).toEqual([]);
    await verify(o, one.id);
    await verify(o, two.id);
    expect((await view(o, two.id)).suggestions).toMatchObject([
      { other_id: one.source, strength: 'possible' },
    ]);
    expect((await verify(o, two.id)).result.duplicate).toBeNull();
    await verification.linkSource(o.handle, o.userId, one.source, {
      opening_id: w.opening,
      expected_opening_id: null,
      reason: 'Same job',
    });
    const d = await verify(o, two.id);
    expect(d.result).toMatchObject({ outcome: 'verified', duplicate: { kind: 'submitted' } });
    expect((await view(o, two.id)).suggestions).toEqual([]);
    expect(await count()).toBe(before);
  });
});

describe('the injected reader (offline)', () => {
  const page = (over = {}) => ({
    ok: true as const,
    text: 'Fresh text.',
    url: BOARD,
    fetched_at: '2026-12-21T17:00:00.000Z',
    ...over,
  });
  const run = (o: Owner, source: string, replies: unknown[], request_key = key()) => {
    const read = vi.fn(async () => {
      const r = replies.length > 1 ? replies.shift() : replies[0];
      if (r instanceof Error) throw r;
      return r as verification.ReadResult;
    });
    const sleep = vi.fn(async () => undefined);
    return verification
      .acquire(o.handle, o.userId, source, request_key, { ...deps, reader: { read }, sleep })
      .then((attempt) => ({
        attempt,
        reads: read.mock.calls.length,
        waits: sleep.mock.calls.map((c) => (c as unknown[])[0]),
      }));
  };
  const source = async (o: Owner) => {
    const { id } = await leads.createLead(
      o.handle,
      o.userId,
      {
        request_key: key(),
        label: 'L',
        context: {
          type: 'employment',
          variant: 'primary',
          engagement: 'employee',
          channel: 'direct',
        },
        source: { role: 'self_hiring_employer', url: BOARD },
      },
      deps,
    );
    const l = await leads.getLead(o.handle, o.userId, id, deps);
    return {
      lead: id,
      id: l.sources[0]!.id,
      looks: async () =>
        (await leads.getLead(o.handle, o.userId, id, deps)).sources[0]!.observations,
    };
  };

  it('waits and tries an outage again, up to its budget, and never a refusal', async () => {
    const o = await owner();
    const s = await source(o);
    const down = { ok: false, outcome: 'unavailable' };
    const out = await run(o, s.id, [down, new Error('reset'), page()]);
    expect(out).toMatchObject({ attempt: { status: 'succeeded', tries: 3 }, waits: [1000, 4000] });
    expect(await run(o, s.id, [{ ...down, retry_after_ms: 9e9 }])).toMatchObject({
      attempt: { status: 'failed', outcome: 'unavailable' },
      reads: 3,
      waits: [60_000, 60_000],
    });
    expect(await run(o, s.id, [{ ok: false, outcome: 'blocked' }])).toMatchObject({
      attempt: { outcome: 'blocked' },
      reads: 1,
    });
    expect((await s.looks()).map((l) => l.text ?? l.outcome)).toEqual([
      'Fresh text.',
      'error',
      'blocked',
    ]);
  });

  it('refuses another tenant’s page and a cached copy older than what is here', async () => {
    const o = await owner();
    const s = await source(o);
    await run(o, s.id, [page()]);
    expect(
      (await run(o, s.id, [page({ url: 'https://boards.greenhouse.io/other/jobs/42' })])).attempt
        .outcome,
    ).toBe('address_mismatch');
    expect(
      (await run(o, s.id, [page({ fetched_at: '2026-12-01T00:00:00.000Z', text: 'Old.' })]))
        .attempt,
    ).toMatchObject({ status: 'failed', outcome: 'stale_response', observation_id: null });
    expect((await s.looks()).map((l) => l.text)).toEqual(['Fresh text.', null]);
  });

  it('a crash before or after saving leaves one result', async () => {
    const o = await owner();
    const s = await source(o);
    const k = key();
    // Dies while reading: the attempt is on record and unfinished.
    await env.owner.query(
      `insert into lead_attempts (tenant_id, user_id, source_id, request_key, tries) values ($1,$2,$3,$4,1)`,
      [o.id, o.userId, s.id, k],
    );
    expect((await view(o, s.lead)).evidence.unfinished_reads).toBe(1);
    const done = await run(o, s.id, [page()], k);
    expect(done.attempt).toMatchObject({ status: 'succeeded', tries: 2 });
    // Runs again after it had finished: nothing is read.
    expect(await run(o, s.id, [page({ text: 'Different.' })], k)).toMatchObject({
      attempt: done.attempt,
      reads: 0,
    });
    expect(await s.looks()).toHaveLength(1);
    expect((await view(o, s.lead)).evidence.unfinished_reads).toBe(0);
  });
});

it('ledger, reports, profile and suppression keys are the same after all of it', async () => {
  const o = await owner();
  await seedOracle(o, root, deps);
  const snapshot = async () => {
    const { rows: tables } = await env.owner.query<{ name: string }>(
      `select table_name as name from information_schema.columns where table_schema = 'public' and column_name = 'tenant_id'
         and (table_name like 'ledger_%' or table_name like 'report%' or table_name like 'profile_%' and table_name <> 'profile_manifests'
              or table_name in ('applications','pending_jobs')) order by 1`,
    );
    const out: Record<string, unknown> = {
      keys: await ledger.listLedgerSubmittedJobKeys(o.handle, o.userId),
    };
    for (const { name } of tables) {
      out[name] = (
        await env.owner.query(
          `select to_jsonb(t)::text as row from "${name}" t where tenant_id = $1 order by 1`,
          [o.id],
        )
      ).rows;
    }
    return out;
  };
  const before = await snapshot();
  expect(Object.keys(before).length).toBeGreaterThan(10);
  const lead = await addLead(o, deps);
  await verifyAll(o, deps, lead);
  expect((await verify(o, lead.id)).result.outcome).toBe('verified');
  expect(await snapshot()).toEqual(before);
});

it('hides supporting pages from code that does not know them, as after going back to an earlier version', async () => {
  const o = await owner();
  const lead = await addLead(o, deps);
  await addEvidence(o, deps, lead.id, 'https://juniper.example/careers', 'We make paper.');
  const now = await leads.getLead(o.handle, o.userId, lead.id, deps);
  expect(now.sources.map((s) => s.purpose).sort()).toEqual(['evidence', 'listing']);
  // Earlier code sets the tenant only.
  const seen = await o.handle.run(async (tx) => {
    await tx.execute(sql`select set_config('app.knows_purpose', '', true)`);
    return (await tx.execute<{ purpose: string }>(sql`select purpose from lead_sources`)).rows;
  });
  expect(seen).toEqual([{ purpose: 'listing' }]);
});
