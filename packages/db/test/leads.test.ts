import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EvaluationResult, Extraction } from '@wma/shared/evaluation';
import { ledger, leads, ownerProfile } from '../src';
import { canonicalJson, sha256Hex } from '../src/ledger/util';
import { setupEnv, type TestEnv } from './helpers';
import { key, LEAD, LINES, posting } from './lead-fixture';
import { approveAll } from './profile-fixture';
import { seedOracle } from './report-fixture';
import { fact, type Line } from '../../shared/test/evaluation/post';

let env: TestEnv;
let root: string;
const NOW = new Date('2026-12-21T18:00:00Z');
const now = () => NOW;
const deps = { now };
const DAY = '2026-12-21';
beforeAll(async () => {
  env = await setupEnv();
  root = mkdtempSync(join(tmpdir(), 'woma-leads-'));
});
afterAll(async () => {
  await env.cleanup();
  rmSync(root, { recursive: true, force: true });
});

const owner = async (approved = true) => {
  const o = await env.makeTenant();
  if (approved) await approveAll(o, now);
  return o;
};
type Owner = Awaited<ReturnType<typeof owner>>;
async function lead(o: Owner, lines = LINES, url: string | null = null, read = true) {
  const p = posting(lines);
  const { id } = await leads.createLead(
    o.handle,
    o.userId,
    {
      request_key: key(),
      label: 'Synthetic',
      context: LEAD,
      source: { role: 'self_hiring_employer', url },
      text: p.text,
    },
    deps,
  );
  const l = await leads.getLead(o.handle, o.userId, id, deps);
  const obs = l.sources[0]!.observations[0]!;
  if (read)
    await leads.saveExtraction(o.handle, o.userId, obs.id, {
      expected_revision: 0,
      extraction: p.extraction,
    });
  return { id, source: l.sources[0]!.id, obs: obs.id, ...p };
}
const codes = (e: { result: EvaluationResult }) => e.result.sources[0]!.findings.map((f) => f.code);
const judge = (o: Owner, id: string) => leads.evaluate(o.handle, o.userId, id, DAY, deps);

describe('supplied evidence', () => {
  it('keeps the exact text; repeating a request adds nothing; reusing its key is refused', async () => {
    const o = await owner(false);
    const input = {
      request_key: key(),
      label: 'L',
      context: LEAD,
      source: {
        role: 'job_board' as const,
        url: 'https://user:pw@board.example/j/1?token=abc&id=7&utm_source=x#frag',
      },
      text: ' Odd\r\n text 😀 ',
    };
    const a = await leads.createLead(o.handle, o.userId, input, deps);
    expect(await leads.createLead(o.handle, o.userId, input, deps)).toEqual({
      id: a.id,
      created: false,
    });
    await expect(
      leads.createLead(o.handle, o.userId, { ...input, text: 'other' }, deps),
    ).rejects.toMatchObject({ code: 'idempotency_mismatch' });
    const l = await leads.getLead(o.handle, o.userId, a.id, deps);
    expect(l.sources[0]!.url).toBe('https://board.example/j/1?id=7');
    expect(l.sources[0]!.observations.map((x) => x.text)).toEqual([' Odd\r\n text 😀 ']);
  });

  it('a failed look and a late answer never replace good text', async () => {
    const o = await owner();
    const l = await lead(o);
    const before = await judge(o, l.id);
    await leads.observe(
      o.handle,
      o.userId,
      l.source,
      { request_key: key(), method: 'page', outcome: 'blocked' },
      deps,
    );
    await expect(
      leads.observe(
        o.handle,
        o.userId,
        l.source,
        { request_key: key(), method: 'page', text: 'old', observed_at: '2026-12-20T00:00:00Z' },
        deps,
      ),
    ).rejects.toMatchObject({ code: 'stale_revision' });
    const after = await judge(o, l.id);
    expect(after.result.sources[0]).toMatchObject({
      snapshot_id: l.obs,
      screening: { latest_retrieval: { outcome: 'blocked' } },
    });
    // The text stands, but whether the job is still there is now an open question.
    expect([before.result.action, after.result.action]).toEqual(['continue', 'review']);
    expect(after.result.sources[0]!.screening!.reasons.map((r) => r.code)).toEqual(['unavailable']);
  });

  it('an address alone is an open lead, not something to judge', async () => {
    const o = await owner(false);
    const base = {
      request_key: key(),
      label: 'L',
      context: LEAD,
      source: { role: 'unknown' as const, url: 'https://x.example/1' },
    };
    const { id } = await leads.createLead(o.handle, o.userId, base, deps);
    await expect(judge(o, id)).rejects.toMatchObject({ issues: [{ code: 'no_evidence' }] });
    await expect(
      leads.createLead(
        o.handle,
        o.userId,
        { ...base, request_key: key(), source: { role: 'unknown', url: 'file:///etc/passwd' } },
        deps,
      ),
    ).rejects.toMatchObject({ issues: [{ code: 'invalid_url' }] });
  });

  it('refuses readings that do not fit the text, or were made from an old revision', async () => {
    const o = await owner(false);
    const l = await lead(o);
    const save = (expected_revision: number, extraction: unknown) =>
      leads.saveExtraction(o.handle, o.userId, l.obs, { expected_revision, extraction });
    await expect(
      save(1, { ...l.extraction, ignored: [{ start: 0, end: 9999 }] }),
    ).rejects.toMatchObject({ issues: [{ code: 'invalid_span' }] });
    await expect(save(0, { ...l.extraction, reviewed: false })).rejects.toMatchObject({
      code: 'stale_revision',
    });
    expect(await save(0, l.extraction)).toMatchObject({ revision: 1 });
  });
});

describe('a pasted draft', () => {
  const draftOf = (o: Owner, l: { obs: string; text: string }, over: object = {}) =>
    leads.previewDraft(o.handle, o.userId, l.obs, {
      expected_revision: 0,
      sha256: sha256Hex(l.text),
      draft: JSON.stringify(DRAFT),
      ...over,
    });
  const DRAFT = {
    facts: [
      { quote: 'Company: Juniper Example', fact: { kind: 'party', role: 'employer', name: 'X' } },
    ],
    alternatives: [],
  };
  const revisions = async (o: Owner) =>
    (
      await env.owner.query('select count(*)::int n from lead_extractions where tenant_id = $1', [
        o.id,
      ])
    ).rows[0].n as number;

  it('is checked against the stored text, comes back unchecked and stores nothing', async () => {
    const o = await owner(false);
    const l = await lead(o, LINES, null, false);
    const { extraction, revision } = await draftOf(o, l);
    expect(revision).toBe(0);
    expect(extraction).toMatchObject({
      method: 'manual',
      producer: 'owner-draft/1',
      reviewed: false,
      completeness: 'partial',
      ignored: [],
    });
    const at = extraction.annotations[0]!.evidence[0]!;
    expect(l.text.slice(at.start, at.end)).toBe('Company: Juniper Example');
    expect(await revisions(o)).toBe(0);
    const same = { ...DRAFT, observation_id: l.obs, sha256: sha256Hex(l.text), revision: 0 };
    expect((await draftOf(o, l, { draft: JSON.stringify(same) })).extraction).toEqual(extraction);
  });

  it('is refused for another text, version, source or owner, before it is read', async () => {
    const [o, other] = [await owner(false), await owner(false)];
    const l = await lead(o, LINES, null, false);
    const m = await lead(o, [...LINES, 'More.'], null, false);
    await expect(draftOf(o, l, { sha256: sha256Hex(m.text) })).rejects.toMatchObject({
      code: 'stale_revision',
    });
    await expect(draftOf(o, l, { expected_revision: 1 })).rejects.toMatchObject({
      code: 'stale_revision',
    });
    for (const claim of [
      { observation_id: m.obs },
      { sha256: sha256Hex(m.text) },
      { revision: 3 },
    ]) {
      const draft = JSON.stringify({ ...DRAFT, ...claim });
      await expect(draftOf(o, l, { draft })).rejects.toMatchObject({
        issues: [{ code: 'other_source' }],
      });
    }
    await expect(draftOf(other, l, { draft: 'not json' })).rejects.toThrow('not found');
    await expect(draftOf(o, l, { draft: 'not json' })).rejects.toMatchObject({
      issues: [{ code: 'not_json' }],
    });
    expect(await revisions(o)).toBe(0);
  });

  it('two saves from one version cannot both land', async () => {
    const o = await owner(false);
    const l = await lead(o, LINES, null, false);
    const { extraction } = await draftOf(o, l);
    const save = (x: Extraction) =>
      leads.saveExtraction(o.handle, o.userId, l.obs, { expected_revision: 0, extraction: x });
    const done = await Promise.allSettled([save(extraction), save(l.extraction)]);
    expect(done.map((d) => d.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await revisions(o)).toBe(1);
  });

  it('the server says where facts came from, not the request', async () => {
    const o = await owner(false);
    const l = await lead(o, LINES, null, false);
    const kept = async (x: Extraction, expected_revision: number) => {
      await leads.saveExtraction(o.handle, o.userId, l.obs, { expected_revision, extraction: x });
      const v = await leads.getLead(o.handle, o.userId, l.id, deps);
      const { method, producer } = v.sources[0]!.observations[0]!.extraction!.body;
      return [method, producer];
    };
    const claims = { method: 'model', producer: 'someone-else/9' } as const;
    expect(await kept({ ...l.extraction, ...claims }, 0)).toEqual(['manual', null]);
    const { extraction } = await draftOf(o, l, { expected_revision: 1 });
    expect(await kept(extraction, 1)).toEqual(['manual', 'owner-draft/1']);
    // Ticking the box does not turn a draft into the owner's own reading.
    expect(await kept({ ...extraction, reviewed: true, producer: null }, 2)).toEqual([
      'manual',
      'owner-draft/1',
    ]);
  });
});

describe('what the owner checked stands', () => {
  const VETO: Line[] = [
    ...LINES,
    ['Three years of Kubernetes.', fact.need(fact.years('Kubernetes', 36), 'required', 'veto')],
  ];
  const only = (x: Extraction): Extraction => ({
    ...x,
    completeness: 'partial',
    ignored: [],
    annotations: x.annotations.filter((a) => a.id === 'veto'),
  });

  it('one checked exclusion rejects with the rest unread, and survives later drafts and texts', async () => {
    const o = await owner();
    const l = await lead(o, VETO, null, false);
    const save = (expected_revision: number, extraction: Extraction) =>
      leads.saveExtraction(o.handle, o.userId, l.obs, { expected_revision, extraction });
    // Not checked: it decides nothing.
    await save(0, { ...only(l.extraction), reviewed: false });
    const draft = await judge(o, l.id);
    expect(draft.result.action).toBe('review');
    expect(codes(draft)).toContain('not_checked_by_owner');
    await save(1, only(l.extraction));
    const veto = await judge(o, l.id);
    expect(veto.result.action).toBe('reject');
    expect(codes(veto)).toEqual(expect.arrayContaining(['experience_absent', 'passages_not_read']));

    // A newer draft without it.
    await save(2, { ...l.extraction, reviewed: false, annotations: [] });
    const later = await judge(o, l.id);
    expect([later.result.action, codes(later).includes('newer_facts_not_checked')]).toEqual([
      'reject',
      true,
    ]);
    // A newer text nobody has read, and a failed look.
    for (const more of [{ text: 'Another copy.' }, { outcome: 'error' as const }]) {
      await leads.observe(
        o.handle,
        o.userId,
        l.source,
        { request_key: key(), method: 'manual', ...more },
        deps,
      );
      const next = await judge(o, l.id);
      expect(next.result.action).toBe('reject');
      expect((await leads.reproduce(o.handle, o.userId, next.id)).matches).toBe(true);
    }
    for (const e of [draft, veto, later]) {
      expect((await leads.reproduce(o.handle, o.userId, e.id)).matches).toBe(true);
    }
    // Checking a reading without it is what takes it back.
    await save(3, { ...only(l.extraction), annotations: l.extraction.annotations.slice(0, 1) });
    expect((await judge(o, l.id)).result.action).toBe('review');
  });

  it('a newer partial copy keeps the rejection with its own words, and a complete one lifts it', async () => {
    const o = await owner();
    const l = await lead(o, VETO, null, false);
    await leads.saveExtraction(o.handle, o.userId, l.obs, {
      expected_revision: 0,
      extraction: only(l.extraction),
    });
    const look = async (completeness: 'partial' | 'complete') => {
      const p = posting();
      const { id } = await leads.observe(
        o.handle,
        o.userId,
        l.source,
        { request_key: key(), method: 'manual', text: p.text },
        deps,
      );
      await leads.saveExtraction(o.handle, o.userId, id, {
        expected_revision: 0,
        extraction: { ...p.extraction, completeness },
      });
    };
    await look('partial');
    const kept = await judge(o, l.id);
    expect(kept.result.action).toBe('reject');
    const f = kept.result.sources[0]!.findings.find((q) => q.effect === 'reject')!;
    expect(f.evidence[0]!.snapshot_id).toBe(l.obs);
    expect(l.text.slice(f.evidence[0]!.start, f.evidence[0]!.end)).toBe(
      'Three years of Kubernetes.',
    );
    await look('complete');
    expect((await judge(o, l.id)).result.action).toBe('continue');
    // The earlier decision still computes to the same result from what it pinned.
    expect((await leads.reproduce(o.handle, o.userId, kept.id)).matches).toBe(true);
  });

  it('correcting the older text a rejection rests on lifts it, and the first result still computes', async () => {
    const o = await owner();
    const l = await lead(o, VETO, null, false);
    await leads.saveExtraction(o.handle, o.userId, l.obs, {
      expected_revision: 0,
      extraction: only(l.extraction),
    });
    const p = posting();
    const { id } = await leads.observe(
      o.handle,
      o.userId,
      l.source,
      { request_key: key(), method: 'manual', text: p.text },
      deps,
    );
    await leads.saveExtraction(o.handle, o.userId, id, {
      expected_revision: 0,
      extraction: { ...p.extraction, completeness: 'partial' },
    });
    const first = await judge(o, l.id);
    expect(first.result.action).toBe('reject');
    await leads.saveExtraction(o.handle, o.userId, l.obs, {
      expected_revision: 1,
      extraction: { ...only(l.extraction), annotations: [] },
    });
    const second = await judge(o, l.id);
    expect([second.number, second.result.action]).toEqual([2, 'review']);
    expect(second.result.sources[0]!.findings.map((f) => f.effect)).not.toContain('reject');
    for (const e of [first, second]) {
      const again = await leads.reproduce(o.handle, o.userId, e.id);
      expect([again.matches, again.result.action]).toEqual([true, e.result.action]);
    }
  });

  it('a newer draft holds an eligible lead until it is checked', async () => {
    const o = await owner();
    const l = await lead(o);
    expect((await judge(o, l.id)).result.action).toBe('continue');
    await leads.saveExtraction(o.handle, o.userId, l.obs, {
      expected_revision: 1,
      extraction: { ...l.extraction, reviewed: false, annotations: [] },
    });
    expect((await judge(o, l.id)).result).toMatchObject({
      action: 'review',
      review: 'investigate',
    });
  });

  it('readings and evaluations saved by the old rules open and compute again', async () => {
    const o = await owner();
    const l = await lead(o);
    const made = await judge(o, l.id);
    // As a row from before Phase 04R: read by the removed parser, unchecked, judged by rules 1.
    const old: Extraction = {
      ...l.extraction,
      method: 'parser',
      producer: 'plain-rules/1',
      reviewed: false,
      completeness: 'partial',
      ignored: [],
    };
    const x = await env.owner.query(
      `insert into lead_extractions (tenant_id, user_id, observation_id, revision, body, sha256)
       values ($1, $2, $3, 2, $4, $5) returning id`,
      [o.id, o.userId, l.obs, old, sha256Hex(canonicalJson(old))],
    );
    const pinned = await env.owner.query(
      'select input, manifest_id from lead_evaluations where id = $1',
      [made.id],
    );
    const { input, manifest_id } = pinned.rows[0];
    const before = { ...input, extractions: { [l.obs]: x.rows[0].id } };
    const insert = async (number: number, result: unknown) => {
      const { rows } = await env.owner.query(
        `insert into lead_evaluations
           (tenant_id, user_id, lead_id, number, manifest_id, ruleset, input, input_sha256, result, result_sha256)
         values ($1, $2, $3, $4, $5, 'evaluation/1', $6, $7, $8, $9) returning id`,
        [
          ...[o.id, o.userId, l.id, number, manifest_id, before],
          ...[String(number).repeat(64), result, sha256Hex(canonicalJson(result))],
        ],
      );
      return rows[0].id as string;
    };
    const altered = await insert(2, { ...made.result, action: 'reject' });
    const first = await leads.reproduce(o.handle, o.userId, altered);
    expect([first.result.ruleset, first.matches]).toEqual(['evaluation/1', false]);
    const kept = await insert(3, first.result);
    expect((await leads.reproduce(o.handle, o.userId, kept)).matches).toBe(true);
    // The stored result is shown as it was, whatever computing it again says.
    const shown = await leads.getEvaluation(o.handle, o.userId, altered, deps);
    expect(shown.result.action).toBe('reject');
    const v = await leads.getLead(o.handle, o.userId, l.id, deps);
    expect(v.sources[0]!.observations[0]!.extraction!.body.producer).toBe('plain-rules/1');
    const now = await judge(o, l.id);
    expect([now.result.ruleset, now.result.action]).toEqual(['evaluation/11', 'review']);
  });
});

describe('evaluations', () => {
  it('pin what they used: an old one reproduces after the profile and the facts change', async () => {
    const o = await owner();
    const l = await lead(o);
    const first = await judge(o, l.id);
    expect(first.result.action).toBe('continue');
    expect((await judge(o, l.id)).id).toBe(first.id);

    const s = await ownerProfile.getSection(o.handle, o.userId, 'facts');
    const items = s.draft.items.map((i) =>
      i.id === 'skill-1' ? { ...i, periods: [{ start: '2021-12-01', end: '2022-01-01' }] } : i,
    );
    await ownerProfile.saveDraft(o.handle, o.userId, 'facts', { expected_version: 1, items }, deps);
    await ownerProfile.approve(
      o.handle,
      o.userId,
      'facts',
      { expected_version: 2, expected_revision_id: s.approved!.id, item_ids: ['skill-1'] },
      deps,
    );
    const second = await judge(o, l.id);
    expect([second.number, second.result.action]).toEqual([2, 'reject']);

    for (const [id, action] of [
      [first.id, 'continue'],
      [second.id, 'reject'],
    ] as const) {
      const again = await leads.reproduce(o.handle, o.userId, id);
      expect([again.matches, again.result.action]).toEqual([true, action]);
    }
    expect((await leads.getEvaluation(o.handle, o.userId, first.id, deps)).result).toEqual(
      first.result,
    );
  });

  it('nothing read yet means review, and missing approval never clears', async () => {
    const o = await owner(false);
    const unread = await judge(o, (await lead(o, LINES, null, false)).id);
    expect(unread.result).toMatchObject({ action: 'review', review: 'investigate' });
    const read = await judge(o, (await lead(o)).id);
    expect(read.result.action).toBe('review');
    expect(read.result.missing_approvals).toContain('preferences');
  });

  it('flags a repeat without losing its reasons', async () => {
    const o = await owner();
    await seedOracle(o, root, deps);
    const [submitted] = await ledger.listLedgerSubmittedJobKeys(o.handle, o.userId);
    const a = await judge(o, (await lead(o, LINES, submitted)).id);
    expect(a.result).toMatchObject({ action: 'continue', duplicate: { kind: 'submitted' } });
    const one = await lead(o, LINES, 'https://juniper.example/jobs/9?utm_source=a');
    const two = await judge(o, (await lead(o, LINES, 'https://juniper.example/jobs/9')).id);
    expect(two.result.duplicate).toEqual({ kind: 'other_lead', reference: one.id });
  });

  it('a decision is scoped, dated and added beside the untouched original', async () => {
    const o = await owner();
    const l = await lead(o, [...LINES, ['We use VueKit.', fact.tech('VueKit', 'in_use')]]);
    const e = await judge(o, l.id);
    expect(e.result.action).toBe('review');
    const waive = (points: string[], expires_on: string | null = null) =>
      leads.decide(
        o.handle,
        o.userId,
        e.id,
        { decision: 'waive', points, rationale: 'Asked them.', expires_on },
        deps,
      );
    await expect(waive(['text_incomplete'])).rejects.toMatchObject({
      issues: [{ code: 'cannot_waive' }],
    });
    await expect(waive(['who_implements_unknown:VueKit'], DAY)).rejects.toMatchObject({
      issues: [{ code: 'already_expired' }],
    });
    const out = await waive(['who_implements_unknown:VueKit'], '2027-01-01');
    expect(out.effective).toMatchObject({ action: 'continue' });
    expect(out.result).toEqual(e.result);
    const later = await leads.getEvaluation(o.handle, o.userId, e.id, {
      now: () => new Date('2027-01-02T00:00:00Z'),
    });
    expect(later.effective.action).toBe('review');
  });

  it('waiving one of two open requirements leaves the other, now and in later evaluations', async () => {
    const o = await owner();
    const needs = (field: string) =>
      fact.need({ test: 'other', summary: field }, 'required', `need-${field}`);
    const l = await lead(o, [...LINES, ['X and Y needed.', needs('X'), needs('Y')]]);
    const e = await judge(o, l.id);
    expect(e.result).toMatchObject({ action: 'review', review: 'owner_choice' });
    const point = (id: string) => `owner_must_read@${l.source}/need-${id}`;
    const waive = (points: string[]) =>
      leads.decide(
        o.handle,
        o.userId,
        e.id,
        { decision: 'waive', points, rationale: 'X only', expires_on: null },
        deps,
      );
    // The bare code names neither of them.
    await expect(waive(['owner_must_read'])).rejects.toMatchObject({
      issues: [{ code: 'cannot_waive' }],
    });
    const open = { action: 'review', review: 'owner_choice', waived: [point('X')] };
    expect((await waive([point('X')])).effective).toEqual(open);
    const next = await leads.evaluate(o.handle, o.userId, l.id, '2026-12-22', {
      now: () => new Date('2026-12-22T12:00:00Z'),
    });
    expect(next.id).not.toBe(e.id);
    expect(next.effective).toEqual(open);
    expect((await leads.reproduce(o.handle, o.userId, next.id)).matches).toBe(true);
    expect((await waive([point('Y')])).effective.action).toBe('continue');
  });

  it('a decision lasts into later days, and ends when the facts change', async () => {
    const o = await owner();
    const l = await lead(o, [...LINES, ['We use VueKit.', fact.tech('VueKit', 'in_use')]]);
    const e = await judge(o, l.id);
    const point = 'who_implements_unknown:VueKit';
    await leads.decide(
      o.handle,
      o.userId,
      e.id,
      { decision: 'waive', points: [point], rationale: 'Asked them.', expires_on: '2027-01-10' },
      deps,
    );
    const on = (day: string) =>
      leads.evaluate(o.handle, o.userId, l.id, day, { now: () => new Date(`${day}T12:00:00Z`) });
    const next = await on('2026-12-22');
    expect(next.id).not.toBe(e.id);
    expect([next.result.action, next.effective.action]).toEqual(['review', 'continue']);
    expect((await on('2027-01-10')).effective.action).toBe('review');
    const extraction = structuredClone(l.extraction);
    extraction.annotations.find((a) => a.kind === 'title')!.id = 'renamed';
    await leads.saveExtraction(o.handle, o.userId, l.obs, { expected_revision: 1, extraction });
    expect((await on('2026-12-23')).effective.action).toBe('review');
  });

  it('belongs to its owner, and the application cannot rewrite it', async () => {
    const [a, b] = [await owner(), await owner()];
    const l = await lead(a);
    const e = await judge(a, l.id);
    const no = { h: b.handle, u: b.userId };
    await expect(leads.getLead(no.h, no.u, l.id, deps)).rejects.toThrow('not found');
    await expect(leads.getEvaluation(no.h, no.u, e.id, deps)).rejects.toThrow('not found');
    await expect(leads.reproduce(no.h, no.u, e.id)).rejects.toThrow('not found');
    await expect(
      leads.observe(
        no.h,
        no.u,
        l.source,
        { request_key: key(), method: 'manual', text: 'x' },
        deps,
      ),
    ).rejects.toThrow('not found');
    expect(await leads.listLeads(no.h, no.u, deps)).toEqual([]);
    for (const q of [
      `update lead_observations set body = 'x'`,
      `update lead_evaluations set result = '{}'`,
      `delete from lead_decisions`,
    ]) {
      await expect(a.handle.run((tx) => tx.execute(q))).rejects.toThrow();
    }
  });
});

it('judging leads leaves the ledger, reports and profile exactly as they were', async () => {
  const o = await owner();
  await seedOracle(o, root, deps);
  const rows = async () => {
    const { rows: tables } = await env.owner.query<{ name: string }>(
      `select table_name as name from information_schema.columns
        where table_schema = 'public' and column_name = 'tenant_id'
          and table_name not in ('leads','lead_sources','lead_observations','lead_extractions','lead_evaluations','lead_decisions','profile_manifests') order by 1`,
    );
    const out: Record<string, string[]> = {};
    for (const { name } of tables) {
      const r = await env.owner.query<{ row: string }>(
        `select to_jsonb(t)::text as row from "${name}" t where tenant_id = $1 order by 1`,
        [o.id],
      );
      out[name] = r.rows.map((x) => x.row);
    }
    return out;
  };
  const before = await rows();
  const l = await lead(o);
  const e = await judge(o, l.id);
  await leads.decide(
    o.handle,
    o.userId,
    e.id,
    { decision: 'skip', points: [], rationale: 'x', expires_on: null },
    deps,
  );
  await leads.reproduce(o.handle, o.userId, e.id);
  expect(await rows()).toEqual(before);
});
