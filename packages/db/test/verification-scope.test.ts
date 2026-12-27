import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Line } from '../../shared/test/evaluation/post';
import { fact } from '../../shared/test/evaluation/post';
import { cleanUrl, redact } from '@wma/shared/verification';
import { leads, ownerProfile, verification } from '../src';
import { LEASE_MS, MAX_REQUESTS, MAX_TRIES } from '../src/verification';
import { setupEnv, type TestEnv } from './helpers';
import { key, LINES, posting } from './lead-fixture';
import { approveAll } from './profile-fixture';
import { addLead, base, BOARD, verifyAll } from './verification-fixture';

/** The review findings that only show where records, locks and time meet the database. */
let env: TestEnv;
let clock = new Date('2026-12-21T18:00:00Z');
const deps = { now: () => clock };
beforeAll(async () => {
  env = await setupEnv();
});
afterAll(() => env.cleanup());
const owner = async () => {
  clock = new Date('2026-12-21T18:00:00Z');
  const o = await env.makeTenant();
  await approveAll(o, deps.now);
  return o;
};
type Owner = Awaited<ReturnType<typeof owner>>;
const verify = (o: Owner, id: string) => verification.verify(o.handle, o.userId, id, deps);
const now = (o: Owner, id: string) => verification.currentDecision(o.handle, o.userId, id, deps);
const codes = (d: Awaited<ReturnType<typeof verify>>, source: string) =>
  d.result.sources
    .find((s) => s.source_id === source)!
    .findings.filter((f) => f.effect !== 'note')
    .map((f) => f.code);
const count = async (o: Owner, table: string) =>
  (await env.owner.query(`select count(*)::int n from ${table} where tenant_id = $1`, [o.id]))
    .rows[0].n as number;

async function copy(
  o: Owner,
  lead: string,
  lines: Line[],
  opening: string | null,
  url: string,
  role: 'self_hiring_employer' | 'recruiting_firm' = 'self_hiring_employer',
  over = {},
) {
  const s = await leads.addSource(o.handle, o.userId, lead, { role, url });
  const p = posting(lines);
  const seen = await leads.observe(
    o.handle,
    o.userId,
    s.id,
    { request_key: key(), method: 'manual', text: p.text },
    deps,
  );
  await leads.saveExtraction(o.handle, o.userId, seen.id, {
    expected_revision: 0,
    extraction: { ...p.extraction, ...over },
  });
  if (opening) {
    await verification.linkSource(o.handle, o.userId, s.id, {
      opening_id: opening,
      expected_opening_id: null,
      reason: 'Same job',
    });
  }
  return { source: s.id, obs: seen.id };
}
const ready = async () => {
  const o = await owner();
  const lead = await addLead(o, deps);
  const w = await verifyAll(o, deps, lead);
  return { o, lead, w };
};

describe('eligibility of the whole lead', () => {
  it('a reason against the job on another copy survives the better one', async () => {
    const { o, lead, w } = await ready();
    expect((await verify(o, lead.id)).result.outcome).toBe('verified');
    await copy(
      o,
      lead.id,
      [...LINES, ['Five years of Kubernetes.', fact.need(fact.years('Kubernetes', 60))]],
      w.opening,
      'https://boards.greenhouse.io/juniper/jobs/42?gh_src=x',
    );
    await copy(o, lead.id, LINES, w.opening, 'https://job-boards.greenhouse.io/juniper/jobs/42');
    const e = await leads.evaluate(o.handle, o.userId, lead.id, '2026-12-21', deps);
    expect(e.result.sources.map((s) => s.action).sort()).toEqual(['continue', 'reject', 'review']);
    expect(e.effective.action).toBe('review');
    const d = await verify(o, lead.id);
    expect([d.result.outcome, d.result.destination]).toEqual(['review', null]);
    expect(d.result.sources.map((s) => s.outcome).sort()).toEqual(['reject', 'review', 'review']);
  });

  it('a skip by the owner holds for every copy', async () => {
    const { o, lead, w } = await ready();
    await copy(o, lead.id, LINES, w.opening, 'https://job-boards.greenhouse.io/juniper/jobs/42');
    const e = await leads.evaluate(o.handle, o.userId, lead.id, '2026-12-21', deps);
    await leads.decide(
      o.handle,
      o.userId,
      e.id,
      { decision: 'skip', points: [], rationale: 'Not now', expires_on: null },
      deps,
    );
    const d = await verify(o, lead.id);
    expect(d.result.sources.map((s) => s.outcome)).toEqual(['reject', 'reject']);
  });

  it('an anonymous repost that is excluded leaves the original usable', async () => {
    const { o, lead, w } = await ready();
    const anonymous: Line[] = [
      LINES[0]!,
      ['Our client is confidential.', { kind: 'party_withheld', role: 'end_client' }],
      ...LINES.slice(2),
    ];
    const r = await copy(
      o,
      lead.id,
      anonymous,
      w.opening,
      'https://jobs.example.net/ad/9',
      'recruiting_firm',
    );
    const d = await verify(o, lead.id);
    expect(d.result.sources.find((s) => s.source_id === r.source)!.outcome).toBe('reject');
    expect(d.result).toMatchObject({
      outcome: 'verified',
      source_id: lead.source,
      destination: BOARD,
    });
  });
});

const vacancyOf = (w: { opening: string; site: { obs: string } }) => ({
  ...base(w.site.obs, 'We make paper.'),
  topic: 'vacancy',
  opening_id: w.opening,
  says: 'closed',
});
describe('a decision stands only while what it rests on does', () => {
  const vacancy = (w: { opening: string; site: { obs: string } }, over = {}) => ({
    ...base(w.site.obs, 'We make paper.'),
    topic: 'vacancy',
    opening_id: w.opening,
    says: 'closed',
    ...over,
  });
  it('asking changes nothing and leaves nothing behind', async () => {
    const { o, lead } = await ready();
    expect(await now(o, lead.id)).toBeNull();
    const d = await verify(o, lead.id);
    const before = [await count(o, 'lead_evaluations'), await count(o, 'profile_manifests')];
    clock = new Date('2026-12-22T09:00:00Z');
    expect(await now(o, lead.id)).toMatchObject({ id: d.id, standing: 'verified' });
    expect([await count(o, 'lead_evaluations'), await count(o, 'profile_manifests')]).toEqual(
      before,
    );
  });
  it.each<[string, (x: Awaited<ReturnType<typeof ready>>) => Promise<unknown>]>([
    [
      'a closure the same day',
      ({ o, w }) => verification.recordCheck(o.handle, o.userId, vacancy(w)),
    ],
    [
      'unlinking',
      ({ o, lead, w }) =>
        verification.linkSource(o.handle, o.userId, lead.source, {
          opening_id: null,
          expected_opening_id: w.opening,
          reason: 'Wrong one',
        }),
    ],
    [
      'new listing text',
      ({ o, lead }) =>
        leads.observe(
          o.handle,
          o.userId,
          lead.source,
          { request_key: key(), method: 'manual', text: 'Something else.' },
          deps,
        ),
    ],
    [
      'an owner skip',
      async ({ o, lead }) => {
        const e = await leads.evaluate(o.handle, o.userId, lead.id, '2026-12-21', deps);
        await leads.decide(
          o.handle,
          o.userId,
          e.id,
          { decision: 'skip', points: [], rationale: 'No', expires_on: null },
          deps,
        );
      },
    ],
    [
      'a new domain',
      ({ o, w }) =>
        verification.updateOrganization(o.handle, o.userId, w.org, {
          expected_version: 1,
          organization: { name: 'Juniper Example', domain: 'other.example' },
        }),
    ],
    [
      'another approved profile',
      async ({ o }) => {
        await env.owner.query(
          `update profile_revisions set revoked_at = now() where tenant_id = $1 and section = 'principles'`,
          [o.id],
        );
      },
    ],
    [
      'damage to the text it quotes',
      ({ w }) =>
        env.owner.query(`update lead_observations set body = 'changed' where id = $1`, [
          w.register.obs,
        ]),
    ],
  ])('%s asks for another look, and history stays as it was', async (_n, change) => {
    const x = await ready();
    const d = await verify(x.o, x.lead.id);
    expect((await now(x.o, x.lead.id))!.standing).toBe('verified');
    await change(x);
    const after = (await now(x.o, x.lead.id))!;
    expect([after.id, after.standing, after.result]).toEqual([d.id, 'recheck', d.result]);
    expect(await verification.reproduceDecision(x.o.handle, x.o.userId, d.id)).toEqual({
      matches: true,
    });
    expect((await verify(x.o, x.lead.id)).result.outcome).not.toBe('verified');
  });
  it('a damaged listing does not stand, and the lead can still be opened', async () => {
    const { o, lead } = await ready();
    await verify(o, lead.id);
    await env.owner.query(`update lead_observations set body = 'changed' where id = $1`, [
      lead.obs,
    ]);
    const v = await verification.leadVerification(o.handle, o.userId, lead.id, deps);
    expect([v.decisions[0]!.standing, v.evidence.damaged]).toEqual(['recheck', [lead.obs]]);
  });
  it.each<[string, (x: Awaited<ReturnType<typeof ready>>) => Promise<unknown>]>([
    [
      'a newly checked listing with other duties',
      async ({ o, lead }) => {
        const p = posting([...LINES, 'You will also look after the ink.']);
        const seen = await leads.observe(
          o.handle,
          o.userId,
          lead.source,
          { request_key: key(), method: 'manual', text: p.text },
          deps,
        );
        await leads.saveExtraction(o.handle, o.userId, seen.id, {
          expected_revision: 0,
          extraction: p.extraction,
        });
      },
    ],
    [
      'an edited profile',
      async ({ o }) => {
        const s = await ownerProfile.getSection(o.handle, o.userId, 'preferences');
        const items = s.draft.items.map((i) =>
          i.id === 'pay' ? { ...i, private_note: 'Another note' } : i,
        );
        const { version } = await ownerProfile.saveDraft(
          o.handle,
          o.userId,
          'preferences',
          { expected_version: s.draft.version, items },
          deps,
        );
        await ownerProfile.approve(
          o.handle,
          o.userId,
          'preferences',
          {
            expected_version: version,
            expected_revision_id: s.approved!.id,
            item_ids: ['pay'],
          },
          deps,
        );
      },
    ],
  ])('%s that leaves the verdict as it was still asks for a new decision', async (_n, change) => {
    const x = await ready();
    const d = await verify(x.o, x.lead.id);
    await change(x);
    expect((await now(x.o, x.lead.id))!.standing).toBe('recheck');
    const next = await verify(x.o, x.lead.id);
    expect([next.standing, next.number]).toEqual(['verified', 2]);
    expect(next.evaluation_id).not.toBe(d.evaluation_id);
    expect((await now(x.o, x.lead.id))!.standing).toBe('verified');
    expect((await verify(x.o, x.lead.id)).id).toBe(next.id);
  });
  it('unrelated work changes nothing', async () => {
    const { o, lead } = await ready();
    await verify(o, lead.id);
    await addLead(o, deps, 'https://jobs.lever.co/elsewhere/1');
    await verification.answerQuestion(
      o.handle,
      o.userId,
      { question_key: 'a'.repeat(64), answer: 'accept', rationale: 'Other', expires_on: null },
      deps,
    );
    expect((await now(o, lead.id))!.standing).toBe('verified');
  });
  it('a closure announced for tomorrow ends it tomorrow', async () => {
    const { o, lead, w } = await ready();
    await verification.recordCheck(
      o.handle,
      o.userId,
      vacancy(w, { effective_from: '2026-12-22' }),
    );
    const d = await verify(o, lead.id);
    expect([d.standing, d.result.valid_until]).toEqual(['verified', '2026-12-22']);
    clock = new Date('2026-12-22T00:00:01Z');
    expect((await now(o, lead.id))!.standing).toBe('recheck');
  });
  it('a change that arrives while deciding waits for the decision, and then counts', async () => {
    const { o, lead, w } = await ready();
    const [d] = await Promise.all([
      verify(o, lead.id),
      verification.recordCheck(o.handle, o.userId, vacancy(w)),
    ]);
    const last = (await now(o, lead.id))!;
    // Either it was seen and decided on, or it came after and the decision no longer stands.
    expect(
      d.result.outcome === 'verified' ? last.standing === 'recheck' : last.standing === 'review',
    ).toBe(true);
  });
});

describe('the owner lock', () => {
  it('everything a decision rests on waits while one is being made', async () => {
    const { o, lead, w } = await ready();
    const { handle: h, userId: u } = o;
    const other = (await verification.createOrganization(h, u, { name: 'Other', domain: null })).id;
    const c = await env.owner.connect();
    let done = 0;
    try {
      await c.query('begin');
      await c.query('select pg_advisory_xact_lock(hashtext($1))', [u]);
      const all = [
        verification.recordCheck(h, u, vacancyOf(w)),
        verification.addRelation(h, u, {
          from_id: w.org,
          to_id: other,
          kind: 'parent_of',
          starts: 'unknown',
          ends: null,
          evidence: [{ observation_id: w.register.obs, quote: 'registered company' }],
        }),
        verification.linkSource(h, u, lead.source, {
          opening_id: null,
          expected_opening_id: w.opening,
          reason: 'Wrong one',
        }),
        verification.updateOrganization(h, u, w.org, {
          expected_version: 1,
          organization: { name: 'Juniper Example', domain: null },
        }),
        leads.observe(
          h,
          u,
          lead.source,
          { request_key: key(), method: 'manual', text: 'New text.' },
          deps,
        ),
      ].map((p) => p.then(() => (done += 1)));
      await new Promise((r) => setTimeout(r, 300));
      expect(done).toBe(0);
      await c.query('commit');
      await Promise.all(all);
      expect(done).toBe(all.length);
    } finally {
      c.release();
    }
  });
});

describe('what is stored', () => {
  it('holds no credential in text, digests, notes, labels or addresses', async () => {
    const o = await owner();
    const raw =
      'See https://example.org/path?code=SAMPLE&key=EXAMPLE&token=123456&access-token=HYPHEN now';
    const { id } = await leads.createLead(
      o.handle,
      o.userId,
      {
        request_key: 'redact-request-1',
        label: 'Password: LABELSECRET',
        context: {
          type: 'employment',
          variant: 'primary',
          engagement: 'employee',
          channel: 'direct',
        },
        source: { role: 'unknown', url: 'https://example.org/a?access-token=HYPHEN&id=1' },
        text: raw,
      },
      deps,
    );
    const { rows } = await env.owner.query(
      `select o.body, o.sha256, o.removed, o.request_sha256, s.locator, l.label
       from lead_observations o join lead_sources s on s.id = o.source_id join leads l on l.id = s.lead_id where l.id = $1`,
      [id],
    );
    const r = rows[0];
    expect(JSON.stringify(r)).not.toMatch(/SAMPLE|EXAMPLE|123456|HYPHEN|LABELSECRET/);
    expect([r.removed, r.locator]).toEqual([4, 'https://example.org/a?id=1']);
    expect(r.sha256).toBe(createHash('sha256').update(r.body).digest('hex'));
  });
  it('nor a quoted one, one behind a form-encoded name, or a sign-in inside another address', async () => {
    const { o, lead, w } = await ready();
    const nested = 'https%3A%2F%2Fuser%3ASAMPLE%40example.org';
    const s = await leads.addSource(o.handle, o.userId, lead.id, {
      role: 'unknown',
      purpose: 'evidence',
      url: `https://example.org/a?id=1&api+key=SAMPLE&next=${nested}`,
    });
    const seen = await leads.observe(
      o.handle,
      o.userId,
      s.id,
      {
        request_key: key(),
        method: 'manual',
        text: `We make paper.\npassword="SAMPLE phrase"\nhttps://example.org/?api+key=SAMPLE&next=${nested}\n(See https://example.org/?access_token=one)SAMPLE'phrase, please.)\nOr https://example.org/?access_token=one&#39;-SAMPLE, https://example.org/?access_token=one&apos;.SAMPLE and https://example.org/?access_token=one&#x27;/SAMPLE.\nAnd https://example.org/?access_token=one&vert;-SAMPLE, https://example.org/?access_token=one&#x0000027;-SAMPLE and https://example.org/?access_token=one&quot;,[SAMPLE.\npassword=‘SAMPLE words’ and the job requires travel\nThen https://example.org/?token=!!!&id=2, https://example.org/?access_token=abc!!&amp;id=2 and https://example.org/?id=2&access_to&#107;en=SAMPLE.\npassword='the dogs' SAMPLE' and more travel\n<x password="SAMPLE" hours="≥50 hours a week"/>\npassword='the dogs' SAMPLE=' and we're remote`,
      },
      deps,
    );
    // Quoted from what was kept.
    await verification.recordCheck(o.handle, o.userId, {
      ...base(
        seen.id,
        "And https://example.org/?access_token=[removed], https://example.org/?access_token=[removed] and https://example.org/?access_token=[removed].\npassword=‘[removed]’ and the job requires travel\nThen https://example.org/?token=[removed]&id=2, https://example.org/?access_token=[removed]&amp;id=2 and https://example.org/?id=2&access_to&#107;en=[removed].\npassword='[removed]' and more travel\n<x password=\"[removed]\" hours=\"≥50 hours a week\"/>\npassword='[removed]' and we're remote",
      ),
      topic: 'vacancy',
      opening_id: w.opening,
      says: 'open',
    });
    const { rows } = await env.owner.query(
      `select o.body, o.sha256, o.removed, s.locator, c.body as "check"
       from lead_observations o join lead_sources s on s.id = o.source_id
       join verification_checks c on c.body->'evidence'->0->>'observation_id' = o.id::text where o.id = $1`,
      [seen.id],
    );
    const r = rows[0];
    expect(JSON.stringify(r)).not.toMatch(/SAMPLE|phrase/);
    expect(r.locator).toBe('https://example.org/a?id=1');
    expect(r.sha256).toBe(createHash('sha256').update(r.body).digest('hex'));
    expect([redact(r.body), cleanUrl(r.locator)]).toEqual([
      { text: r.body, removed: 0 },
      r.locator,
    ]);
  });
});

describe('damaged text', () => {
  it('cannot verify, whichever text it is, and cannot be quoted again', async () => {
    for (const which of ['register', 'listing'] as const) {
      const { o, lead, w } = await ready();
      const obs = which === 'register' ? w.register.obs : lead.obs;
      await env.owner.query(`update lead_observations set body = body || ' ' where id = $1`, [obs]);
      if (which === 'listing') {
        // The job itself cannot be judged from it, so there is no decision to act on.
        await expect(verify(o, lead.id)).rejects.toMatchObject({
          issues: [{ code: 'damaged_text' }],
        });
      } else {
        const d = await verify(o, lead.id);
        expect(d.result.outcome).toBe('review');
        expect(codes(d, lead.source)).toContain('evidence_damaged');
      }
      await expect(
        verification.recordCheck(o.handle, o.userId, {
          ...base(obs, which === 'register' ? 'registered' : 'We make paper.'),
          topic: 'vacancy',
          opening_id: w.opening,
          says: 'open',
        }),
      ).rejects.toMatchObject({ issues: [{ code: 'damaged_text' }] });
    }
  });
});

describe('suggestions', () => {
  it('come from checked listings that name who is hiring, after the early screen', async () => {
    const o = await owner();
    const make = async (lines: Line[], over = {}, n = Math.random()) => {
      const lead = await leads.createLead(
        o.handle,
        o.userId,
        {
          request_key: key(),
          label: 'Other',
          context: {
            type: 'employment',
            variant: 'primary',
            engagement: 'employee',
            channel: 'direct',
          },
          source: { role: 'recruiting_firm', url: `https://jobs.example.net/ad/${n}` },
        },
        deps,
      );
      const l = await leads.getLead(o.handle, o.userId, lead.id, deps);
      const p = posting(lines);
      const seen = await leads.observe(
        o.handle,
        o.userId,
        l.sources[0]!.id,
        { request_key: key(), method: 'manual', text: p.text },
        deps,
      );
      await leads.saveExtraction(o.handle, o.userId, seen.id, {
        expected_revision: 0,
        extraction: { ...p.extraction, ...over },
      });
      return { lead: lead.id, source: l.sources[0]!.id };
    };
    const judge = (id: string) => leads.evaluate(o.handle, o.userId, id, '2026-12-21', deps);
    const here = await addLead(o, deps);
    await judge(here.id);
    const seen = async () =>
      (await verification.leadVerification(o.handle, o.userId, here.id, deps)).suggestions.map(
        (s) => s.other_id,
      );
    const good = await make(LINES);
    expect(await seen()).toEqual([]);
    await judge(good.lead);
    for (const [lines, over] of [
      [LINES, { reviewed: false }],
      [LINES, { form: 'summary', completeness: 'partial' }],
      [
        [
          ...LINES,
          ['For a client we do not name.', { kind: 'party_withheld', role: 'end_client' }],
        ],
        {},
      ],
      [[...LINES, ['Hiring for a client.', { kind: 'hiring_for', value: 'client' }]], {}],
    ] as [Line[], object][]) {
      await judge((await make(lines, over)).lead);
    }
    expect(await seen()).toEqual([good.source]);

    // From here on it is one source, and only what was judged of it counts.
    const save = async (lines: Line[], over = {}) => {
      const p = posting(lines);
      const { id } = await leads.observe(
        o.handle,
        o.userId,
        good.source,
        { request_key: key(), method: 'manual', text: p.text },
        deps,
      );
      const read = (expected_revision: number, more = {}) =>
        leads.saveExtraction(o.handle, o.userId, id, {
          expected_revision,
          extraction: { ...p.extraction, ...over, ...more },
        });
      await read(0);
      return { id, read };
    };
    const other: Line[] = [
      LINES[0]!,
      ['Company: Cedar Example', fact.employer('Cedar Example')],
      ...LINES.slice(2),
      'Requisition ID: R-99',
    ];
    await save(other);
    expect(await seen()).toEqual([]);
    await judge(good.lead);
    expect(await seen()).toEqual([]);
    const back = await save([...LINES, 'We make ink.']);
    expect(await seen()).toEqual([]);
    await judge(good.lead);
    expect(await seen()).toEqual([good.source]);
    // Another reading of the same text has to be judged too.
    await back.read(1, { completeness: 'partial' });
    expect(await seen()).toEqual([]);
    await judge(good.lead);
    expect(await seen()).toEqual([good.source]);
    // An older listing does not come back behind a summary or a damaged text.
    await save(LINES, { form: 'summary', completeness: 'partial' });
    expect(await seen()).toEqual([]);
    await judge(good.lead);
    expect(await seen()).toEqual([]);
    const last = await save([...LINES, 'We make glue.']);
    await judge(good.lead);
    expect(await seen()).toEqual([good.source]);
    await env.owner.query(`update lead_observations set body = body || ' ' where id = $1`, [
      last.id,
    ]);
    expect(await seen()).toEqual([]);
  });
});

describe('reading once, whoever asks', () => {
  const page = {
    ok: true as const,
    text: 'Fresh.',
    url: BOARD,
    fetched_at: '2026-12-21T17:00:00Z',
  };
  const setup = async () => {
    const o = await owner();
    const lead = await addLead(o, deps);
    const s = await leads.addSource(o.handle, o.userId, lead.id, {
      role: 'unknown',
      purpose: 'evidence',
      url: 'https://job-boards.greenhouse.io/juniper/jobs/42',
    });
    const go = (
      k: string,
      read: verification.SourceReader['read'],
      sleep: (ms: number) => Promise<void> = async () => undefined,
    ) => verification.acquire(o.handle, o.userId, s.id, k, { ...deps, reader: { read }, sleep });
    return { o, s, go };
  };
  it.each([
    ['/jobs/42', '/jobs/43'],
    ['/jobs/42', '/careers'],
    ['/jobs?gh_jid=42', '/jobs?gh_jid=43'],
  ])('%s of the employer’s site answered by %s is not kept', async (asked, answered) => {
    const o = await owner();
    const lead = await addLead(o, deps);
    const s = await leads.addSource(o.handle, o.userId, lead.id, {
      role: 'unknown',
      purpose: 'evidence',
      url: `https://juniper.example${asked}`,
    });
    const read = (path: string) =>
      verification.acquire(o.handle, o.userId, s.id, key(), {
        ...deps,
        reader: {
          read: async () => ({
            ...page,
            url: `https://www.juniper.example${path}`,
            fetched_at: clock.toISOString(),
          }),
        },
        sleep: async () => undefined,
      });
    expect(await read(answered)).toMatchObject({ status: 'failed', outcome: 'address_mismatch' });
    const bodies = async () =>
      (
        await env.owner.query(
          'select body, outcome from lead_observations where source_id = $1 order by sequence',
          [s.id],
        )
      ).rows;
    expect(await bodies()).toEqual([{ body: null, outcome: 'error' }]);
    expect(await read(asked)).toMatchObject({ status: 'succeeded' });
    expect((await bodies())[1]).toEqual({ body: 'Fresh.', outcome: null });
  });
  it('two callers at once make one read', async () => {
    const { o, go } = await setup();
    let reads = 0;
    let arrived!: () => void;
    let release!: () => void;
    const reading = new Promise<void>((r) => (arrived = r));
    const gate = new Promise<void>((r) => (release = r));
    const read = async () => {
      reads += 1;
      arrived();
      await gate;
      return page;
    };
    const k = key();
    const first = go(k, read);
    await reading;
    // The lock is free while the page is read, so the second caller gets an answer at once.
    expect(await go(k, read)).toMatchObject({ status: 'started', tries: 1 });
    release();
    expect(await first).toMatchObject({ status: 'succeeded', tries: 1 });
    const many = key();
    await Promise.all(Array.from({ length: 6 }, () => go(many, async () => (reads++, page))));
    expect(reads).toBe(2);
    expect(await count(o, 'lead_attempts')).toBe(2);
  });
  it('an interrupted read is taken over later, and its late answer is dropped', async () => {
    const { o, s, go } = await setup();
    const k = key();
    let arrived!: () => void;
    let release!: () => void;
    const reading = new Promise<void>((r) => (arrived = r));
    const gate = new Promise<void>((r) => (release = r));
    const slow = go(k, async () => {
      arrived();
      await gate;
      return { ...page, text: 'Late.' };
    });
    await reading;
    clock = new Date(clock.getTime() + LEASE_MS + 1);
    expect(await go(k, async () => page)).toMatchObject({ status: 'succeeded', tries: 2 });
    release();
    expect(await slow).toMatchObject({ status: 'succeeded', tries: 2 });
    const { rows } = await env.owner.query(
      'select body from lead_observations where source_id = $1',
      [s.id],
    );
    expect(rows).toEqual([{ body: 'Fresh.' }]);
    expect(await count(o, 'lead_attempts')).toBe(1);
  });
  it('an answer after the claim ran out is dropped even when nobody took over', async () => {
    const { go } = await setup();
    const k = key();
    const late = await go(k, async () => {
      clock = new Date(clock.getTime() + LEASE_MS + 1);
      return page;
    });
    expect(late).toMatchObject({ status: 'started', observation_id: null });
  });
  it('requests are counted across tries and restarts, and end the attempt', async () => {
    const { go } = await setup();
    let sent = 0;
    const greedy: verification.SourceReader['read'] = async (_u, spend) => {
      while (await spend()) sent += 1;
      return { ok: false, outcome: 'unavailable' };
    };
    expect(await go(key(), greedy)).toMatchObject({ status: 'failed', outcome: 'unavailable' });
    expect(sent).toBe(MAX_REQUESTS);
    // Crashes use up tries too: each one ends with its claim still held.
    const k = key();
    let reads = 0;
    for (let i = 0; i < MAX_TRIES + 2; i++) {
      await go(k, async () => {
        reads += 1;
        clock = new Date(clock.getTime() + LEASE_MS + 1);
        return page;
      });
    }
    expect(reads).toBe(MAX_TRIES);
  });
});
