import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  compensationRule,
  competencyTenure,
  engineeringTenure,
  screeningPolicy,
} from '@wma/shared/owner-profile';
import { ledger, ownerProfile as op, reports } from '../src';
import { setupEnv, type TestEnv } from './helpers';
import { approveAll, base, CV, sampleSections } from './profile-fixture';
import { seedOracle } from './report-fixture';

let env: TestEnv;
let root: string;
const now = () => new Date('2026-12-21T18:00:00Z');
const deps = { now };
beforeAll(async () => {
  env = await setupEnv();
  root = mkdtempSync(join(tmpdir(), 'woma-profile-'));
});
afterAll(async () => {
  await env.cleanup();
  rmSync(root, { recursive: true, force: true });
});

const setup = async () => {
  const o = await env.makeTenant();
  const source = (await op.addSource(o.handle, o.userId, { kind: 'document', label: 'Letter' })).id;
  const facts = sampleSections(source).facts!;
  const save = (expected_version: number, items: unknown) =>
    op.saveDraft(o.handle, o.userId, 'facts', { expected_version, items }, deps);
  const approve = (
    expected_version: number,
    expected_revision_id: string | null,
    item_ids: string[],
    remove_ids?: string[],
  ) =>
    op.approve(
      o.handle,
      o.userId,
      'facts',
      { expected_version, expected_revision_id, item_ids, remove_ids },
      deps,
    );
  const get = () => op.getSection(o.handle, o.userId, 'facts');
  return { o, source, facts, save, approve, get };
};

describe('drafts and approval', () => {
  it('a stale tab cannot overwrite a newer draft or approve from an old comparison', async () => {
    const { facts, save, approve, get } = await setup();
    await save(0, [facts[0]]);
    const v1 = await approve(1, null, ['job-1']);
    await save(1, [facts[0], facts[1]]);
    await expect(save(1, [])).rejects.toMatchObject({
      code: 'stale_revision',
      detail: { current_version: 2 },
    });
    await expect(approve(1, v1.id, ['job-1'])).rejects.toMatchObject({ code: 'stale_revision' });
    await expect(approve(2, null, ['job-1'])).rejects.toMatchObject({ code: 'stale_revision' });
    expect((await get()).draft.items).toHaveLength(2);
    // Repeating a save that already went through is harmless.
    expect(await save(1, [facts[0], facts[1]])).toEqual({ version: 2 });
  });

  it('two tabs approving at once make one revision', async () => {
    const { facts, save, approve, get } = await setup();
    await save(0, facts);
    const r = await Promise.allSettled([
      approve(1, null, ['job-1']),
      approve(1, null, ['skill-1']),
    ]);
    expect(r.map((x) => x.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await get()).revisions).toHaveLength(1);
  });

  it('approves only what was chosen and keeps the earlier wording of the rest', async () => {
    const { facts, save, approve, get } = await setup();
    await save(0, facts);
    const v1 = await approve(1, null, ['job-1', 'skill-1']);
    const edited = facts.map((f) => ({ ...f, private_note: 'edited' }));
    await save(1, edited);
    const v2 = await approve(2, v1.id, ['skill-1', 'gap-1'], []);
    expect(v2.items.map((i) => [i.id, i.private_note])).toEqual([
      ['job-1', 'SENTINEL-NOTE'],
      ['skill-1', 'edited'],
      ['gap-1', 'edited'],
    ]);
    expect(v2).toMatchObject({ number: 2, supersedes_id: v1.id });
    const v3 = await approve(2, v2.id, [], ['gap-1']);
    expect(v3.items.map((i) => i.id)).toEqual(['job-1', 'skill-1']);
    expect((await get()).revisions.map((r) => r.number)).toEqual([3, 2, 1]);
  });

  it('refuses disputed facts, unknown sources and items that are not there', async () => {
    const { facts, save, approve, source } = await setup();
    await expect(
      save(0, [{ ...facts[0], ...base('99999999-9999-4999-8999-999999999999') }]),
    ).rejects.toMatchObject({
      issues: [{ field: 'items.0.sources.0', code: 'unknown_source' }],
    });
    await save(0, [{ ...facts[0], ...base(source), state: 'disputed' }]);
    await expect(approve(1, null, ['job-1'])).rejects.toMatchObject({
      issues: [{ code: 'disputed' }],
    });
    await expect(approve(1, null, ['nope'])).rejects.toMatchObject({
      issues: [{ code: 'unknown_item' }],
    });
  });

  it('a revoked revision stops being used, and approval starts over from nothing', async () => {
    const { o, facts, save, approve, get } = await setup();
    await save(0, facts);
    const v1 = await approve(1, null, ['job-1']);
    const v2 = await approve(1, v1.id, ['skill-1']);
    await op.revoke(o.handle, o.userId, v2.id, 'Wrong date', deps);
    const s = await get();
    expect(s.approved).toBeNull();
    expect(s.revisions[0]).toMatchObject({ number: 2, revoke_reason: 'Wrong date' });
    expect((await op.getRevision(o.handle, o.userId, v2.id)).items).toHaveLength(2);
    const v3 = await approve(1, null, ['skill-1']);
    expect(v3).toMatchObject({ number: 3, supersedes_id: v2.id });
    expect(v3.items).toHaveLength(1);
  });

  it('a commercial claim needs its fact approved first', async () => {
    const { o, source } = await setup();
    const items = [sampleSections(source).commercial![0]];
    await op.saveDraft(o.handle, o.userId, 'commercial', { expected_version: 0, items }, deps);
    await expect(
      op.approve(
        o.handle,
        o.userId,
        'commercial',
        { expected_version: 1, expected_revision_id: null, item_ids: ['c1'] },
        deps,
      ),
    ).rejects.toMatchObject({ issues: [{ code: 'fact_not_approved' }] });
  });

  it('the application role cannot rewrite or delete history', async () => {
    const { o, facts, save, approve } = await setup();
    await save(0, facts);
    await approve(1, null, ['job-1']);
    for (const q of [
      `update profile_revisions set items = '[]'`,
      `delete from profile_revisions`,
      `update profile_sources set body = 'x'`,
      `delete from profile_manifests`,
    ]) {
      await expect(o.handle.run((tx) => tx.execute(q))).rejects.toThrow();
    }
  });
});

describe('frozen manifests', () => {
  it('an old decision reproduces after edits, a new approval and a revocation', async () => {
    const o = await env.makeTenant();
    await approveAll(o, now);
    const m = await op.freezeManifest(o.handle, o.userId, '2026-12-21');
    expect(await op.freezeManifest(o.handle, o.userId, '2026-12-21')).toEqual(m);
    const decide = async () => {
      const p = await op.loadManifest(o.handle, o.userId, m.id);
      return {
        tenure: competencyTenure(p.items.facts, 'haskell', p.as_of),
        policy: screeningPolicy(p.items.preferences, p.revisions.preferences!),
        raw: p,
      };
    };
    const before = await decide();
    expect(before.tenure.proven_months).toBe(24);
    expect(before.policy).toMatchObject({
      ok: true,
      policy: { revision: m.revisions.preferences },
    });

    const s = await op.getSection(o.handle, o.userId, 'facts');
    const items = s.draft.items.map((i) =>
      i.kind === 'experience' ? { ...i, periods: [{ start: '2026-01-01', end: null }] } : i,
    );
    await op.saveDraft(o.handle, o.userId, 'facts', { expected_version: 1, items }, deps);
    const v2 = await op.approve(
      o.handle,
      o.userId,
      'facts',
      { expected_version: 2, expected_revision_id: s.approved!.id, item_ids: ['skill-1'] },
      deps,
    );
    await op.revoke(o.handle, o.userId, v2.id, 'test', deps);
    expect(await decide()).toEqual(before);

    const later = await op.freezeManifest(o.handle, o.userId, '2026-12-21');
    expect(later.id).not.toBe(m.id);
    expect(later.revisions.facts).toBeNull();
  });
});

describe('what may leave, and who may look', () => {
  it('the public view carries approved wording only', async () => {
    const o = await env.makeTenant();
    const source = await approveAll(o, now);
    const out = await op.publicView(o.handle, o.userId, '2026-12-21');
    expect(out.profile.entries).toEqual([
      { kind: 'experience', text: 'Two years of production Haskell.', authorship: 'independent' },
    ]);
    expect(out.proposal.entries).toEqual([
      { topic: 'haskell', text: 'Shipped a Haskell service for a client.' },
    ]);
    const text = JSON.stringify(out);
    expect(text).not.toMatch(/SENTINEL|12345|skill-1|OH|sponsorship/);
    expect(text).not.toContain(source);
  });

  it('another owner sees none of it', async () => {
    const [a, b] = [await env.makeTenant(), await env.makeTenant()];
    const source = await approveAll(a, now);
    const s = await op.getSection(a.handle, a.userId, 'facts');
    const m = await op.freezeManifest(a.handle, a.userId, '2026-12-21');
    await expect(op.getRevision(b.handle, b.userId, s.approved!.id)).rejects.toThrow('not found');
    await expect(op.revoke(b.handle, b.userId, s.approved!.id, 'x', deps)).rejects.toThrow(
      'not found',
    );
    await expect(op.loadManifest(b.handle, b.userId, m.id)).rejects.toThrow('not found');
    expect((await op.getSection(b.handle, b.userId, 'facts')).revisions).toEqual([]);
    expect(await op.listSources(b.handle, b.userId)).toEqual([]);
    await expect(
      op.saveDraft(
        b.handle,
        b.userId,
        'facts',
        { expected_version: 0, items: sampleSections(source).facts },
        deps,
      ),
    ).rejects.toMatchObject({ code: 'ledger_invalid' });
  });
});

describe('ranges in a source', () => {
  it('must select whole characters inside the stored text, counted as JavaScript does', async () => {
    const o = await env.makeTenant();
    const text = 'Skills\nHaskell 😀😀, SQL';
    const p = await op.importPreview(o.handle, o.userId, text);
    const { source_id, version } = await op.importResume(
      o.handle,
      o.userId,
      {
        text,
        label: 'CV',
        expected_version: 0,
        choices: p.suggestions.slice(0, 1).map((s) => ({ id: s.item.id, action: 'add' })),
      },
      deps,
    );
    const paper = (await op.addSource(o.handle, o.userId, { kind: 'document', label: 'Paper' })).id;
    const skill = { ...sampleSections(source_id).facts![1]!, id: 'ranged' };
    const save = (start: number | null, end: number | null, id = source_id) =>
      op.saveDraft(
        o.handle,
        o.userId,
        'facts',
        {
          expected_version: version,
          items: [{ ...skill, sources: [{ source_id: id, start, end }] }],
        },
        deps,
      );
    const emoji = text.indexOf('😀');
    for (const [start, end] of [
      [10, 2],
      [3, 3],
      [1, null],
      [null, 4],
    ] as const) {
      await expect(save(start, end)).rejects.toThrow();
    }
    const refused = { issues: [{ field: 'items.0.sources.0', code: 'invalid_range' }] };
    await expect(save(0, text.length + 1)).rejects.toMatchObject(refused);
    await expect(save(emoji + 1, emoji + 4)).rejects.toMatchObject(refused);
    await expect(save(0, emoji + 3)).rejects.toMatchObject(refused);
    await expect(save(0, 1, paper)).rejects.toMatchObject(refused);
    // Past the emoji, and up to the last character: the database counts this text shorter.
    const sql = text.indexOf('SQL');
    expect(await save(sql, sql + 3)).toEqual({ version: version + 1 });
  });
});

describe('minimum pay', () => {
  it('a second minimum for a scope cannot be approved on top of the first', async () => {
    const o = await env.makeTenant();
    const pay = (id: string, over = {}) => ({
      id,
      kind: 'compensation',
      state: 'stated',
      confidence: 'documented',
      channel: 'any',
      arrangement: 'any',
      employer: null,
      minimum: { amount: '1', currency: 'USD' },
      basis: 'base',
      period: 'year',
      ...over,
    });
    let version = 0;
    let revision: string | null = null;
    const step = async (item: ReturnType<typeof pay>) => {
      await op.saveDraft(
        o.handle,
        o.userId,
        'preferences',
        { expected_version: version, items: [item] },
        deps,
      );
      version += 1;
      const r = await op.approve(
        o.handle,
        o.userId,
        'preferences',
        { expected_version: version, expected_revision_id: revision, item_ids: [item.id] },
        deps,
      );
      revision = r.id;
      return r;
    };
    await step(pay('general'));
    const two = await step(pay('contract', { arrangement: 'contract', period: 'hour' }));
    const lead = { channel: 'direct', arrangement: 'contract', employer: null } as const;
    expect(compensationRule(two.items, lead).item?.id).toBe('contract');
    await expect(step(pay('other', { period: 'hour' }))).rejects.toMatchObject({
      issues: [{ code: 'same_scope' }],
    });
  });
});

describe('résumé import', () => {
  const run = async (
    o: Awaited<ReturnType<TestEnv['makeTenant']>>,
    text: string,
    action: 'add' | 'dispute' | 'replace' = 'add',
    version?: number,
  ) => {
    const p = await op.importPreview(o.handle, o.userId, text);
    return op.importResume(
      o.handle,
      o.userId,
      {
        text,
        label: 'CV',
        expected_version: version ?? p.draft_version,
        choices: p.suggestions
          .filter((s) => s.status !== 'duplicate')
          .map((s) => ({ id: s.item.id, action })),
      },
      deps,
    );
  };

  it('previewing stores nothing; importing twice adds once; nothing is approved', async () => {
    const o = await env.makeTenant();
    await op.importPreview(o.handle, o.userId, CV);
    expect(await op.listSources(o.handle, o.userId)).toEqual([]);
    const first = await run(o, CV);
    expect(first).toMatchObject({ version: 1, added: 5, duplicates: 0 });
    expect(await run(o, CV)).toMatchObject({ version: 1, added: 0, source_id: first.source_id });
    const s = await op.getSection(o.handle, o.userId, 'facts');
    expect(s.draft.items).toHaveLength(5);
    expect(s.approved).toBeNull();
    expect(
      s.draft.items.every((i) => i.confidence === 'unverified' && i.disclosure === 'private'),
    ).toBe(true);
  });

  it('a contradictory end date is kept as disputed until the owner settles it', async () => {
    const o = await env.makeTenant();
    await run(o, CV);
    const other = CV.replace('Mar 2022', 'Jun 2022');
    await expect(run(o, other, 'add')).rejects.toMatchObject({ issues: [{ code: 'conflict' }] });
    await run(o, other, 'dispute');
    let s = await op.getSection(o.handle, o.userId, 'facts');
    const both = s.draft.items.filter((i) => i.state === 'disputed');
    expect(both.map((i) => (i.kind === 'employment' ? i.employed.end : null))).toEqual([
      '2022-03',
      '2022-06',
    ]);
    await expect(
      op.approve(
        o.handle,
        o.userId,
        'facts',
        { expected_version: s.draft.version, expected_revision_id: null, item_ids: [both[0]!.id] },
        deps,
      ),
    ).rejects.toMatchObject({ issues: [{ code: 'disputed' }] });
    const settled = s.draft.items
      .filter((i) => i.id !== both[0]!.id)
      .map((i) => (i.id === both[1]!.id ? { ...i, state: 'stated' } : i));
    await op.saveDraft(
      o.handle,
      o.userId,
      'facts',
      { expected_version: s.draft.version, items: settled },
      deps,
    );
    s = await op.getSection(o.handle, o.userId, 'facts');
    const v1 = await op.approve(
      o.handle,
      o.userId,
      'facts',
      { expected_version: s.draft.version, expected_revision_id: null, item_ids: [both[1]!.id] },
      deps,
    );
    expect(v1.items).toHaveLength(1);
  });

  it('a shortened job keeps its active dates, but cannot be approved until they fit', async () => {
    const o = await env.makeTenant();
    await run(o, CV);
    let s = await op.getSection(o.handle, o.userId, 'facts');
    const mill = s.draft.items.find(
      (i) => i.kind === 'employment' && i.organization === 'Example Mill',
    )!;
    const edit = async (over: object) => {
      s = await op.getSection(o.handle, o.userId, 'facts');
      const items = s.draft.items.map((i) => (i.id === mill.id ? { ...i, ...over } : i));
      await op.saveDraft(
        o.handle,
        o.userId,
        'facts',
        { expected_version: s.draft.version, items },
        deps,
      );
    };
    const approve = async () => {
      s = await op.getSection(o.handle, o.userId, 'facts');
      return op.approve(
        o.handle,
        o.userId,
        'facts',
        {
          expected_version: s.draft.version,
          expected_revision_id: s.approved?.id ?? null,
          item_ids: [mill.id],
        },
        deps,
      );
    };
    const active = [{ start: '2020-02-01', end: '2022-03-01' }];
    await edit({ arrangement: 'salaried', engineering: true, active });
    await approve();
    await run(o, CV.replace('Mar 2022', 'Mar 2021'), 'replace');
    await expect(approve()).rejects.toMatchObject({
      issues: [{ code: 'active_outside_employment' }],
    });
    await edit({ active: [{ start: '2020-02-01', end: '2021-03-01' }] });
    const v2 = await approve();
    expect(engineeringTenure(v2.items, '2026-01-01').proven_months).toBe(13);
  });

  it('an exact last day worked replaces the dates of a job and approves as the full year', async () => {
    const { o, facts, save, approve, get } = await setup();
    const job = {
      ...facts[0],
      employed: { start: '2020-01-01', end: '2020-07-01' },
      active: [{ start: '2020-01-01', end: '2021-01-01' }],
      away: [],
    };
    await save(0, [job]);
    await expect(approve(1, null, ['job-1'])).rejects.toMatchObject({
      issues: [{ code: 'active_outside_employment' }],
    });
    const text = 'Experience\nEngineer, Example Mill (2020-01-01 to 2020-12-31)';
    await run(o, text, 'replace');
    const [draft] = (await get()).draft.items;
    expect(draft).toMatchObject({
      id: 'job-1',
      employed: { start: '2020-01-01', end: '2021-01-01' },
      active: job.active,
      private_note: 'SENTINEL-NOTE',
    });
    const v1 = await approve(2, null, ['job-1']);
    expect(engineeringTenure(v1.items, '2026-01-01')).toMatchObject({
      proven_months: 12,
      possible_months: 12,
    });
    // The same dates again agree with what is stored.
    expect((await op.importPreview(o.handle, o.userId, text)).suggestions[0]!.status).toBe(
      'duplicate',
    );
  });

  const LAID_OUT = `Skills
Languages: Erlang; AI-assisted: Zig

Experience
Example Mill — Erlang Developer
2020-01 - 2022-03

Projects
Willow — Task Runner
 • Runs tasks.`;
  /** What the owner typed before: other ids, more detail, and something no résumé mentions. */
  const byHand = async (o: Awaited<ReturnType<TestEnv['makeTenant']>>, end = '2022-03') => {
    const { id } = await op.addSource(o.handle, o.userId, { kind: 'statement', label: 'Me' });
    const base = {
      state: 'stated',
      confidence: 'documented',
      sources: [{ source_id: id, start: null, end: null }],
      last_reviewed: null,
      private_note: 'SENTINEL-NOTE',
      approved_wording: null,
      disclosure: 'private',
    };
    const skill = { ...base, kind: 'experience', basis: 'paid_production', periods: [] };
    const items = [
      { ...skill, id: 'erl', competency: 'Erlang', authorship: 'independent' },
      { ...skill, id: 'zig', competency: 'Zig', authorship: 'unknown' },
      { ...skill, id: 'only-mine', competency: 'Fortran', authorship: 'independent' },
      {
        ...base,
        id: 'mill',
        kind: 'employment',
        organization: 'Example Mill',
        title: 'Erlang Developer',
        arrangement: 'salaried',
        engineering: true,
        employed: { start: '2020-01', end },
        active: [{ start: '2020-02-01', end: '2021-02-01' }],
        away: [],
      },
    ];
    await op.saveDraft(o.handle, o.userId, 'facts', { expected_version: 0, items }, deps);
    return (await op.getSection(o.handle, o.userId, 'facts')).draft.items;
  };
  const statuses = (p: Awaited<ReturnType<typeof op.importPreview>>) =>
    p.suggestions.map((s) => [s.status, s.existing_id]);
  const take = (
    o: Awaited<ReturnType<TestEnv['makeTenant']>>,
    p: Awaited<ReturnType<typeof op.importPreview>>,
    pick: Record<string, 'add' | 'amend' | 'dispute' | 'replace'>,
    text = LAID_OUT,
  ) =>
    op.importResume(
      o.handle,
      o.userId,
      {
        text,
        label: 'CV',
        expected_version: p.draft_version,
        choices: p.suggestions.flatMap((s) =>
          pick[s.status] ? [{ id: s.item.id, action: pick[s.status]! }] : [],
        ),
      },
      deps,
    );

  it('merges into what the owner typed: ids, notes and everything not mentioned stay', async () => {
    const o = await env.makeTenant();
    const before = await byHand(o);
    const p = await op.importPreview(o.handle, o.userId, LAID_OUT);
    expect(statuses(p)).toEqual([
      ['duplicate', 'erl'],
      ['amend', 'zig'],
      ['duplicate', 'mill'],
      ['new', null],
    ]);
    expect(p.untouched.map((i) => i.id)).toEqual(['only-mine']);
    expect(await take(o, p, { new: 'add', amend: 'amend' })).toMatchObject({ added: 2 });
    const after = (await op.getSection(o.handle, o.userId, 'facts')).draft.items;
    expect(after).toHaveLength(5);
    for (const id of ['erl', 'only-mine', 'mill'])
      expect(after.find((i) => i.id === id)).toEqual(before.find((i) => i.id === id));
    expect(after.find((i) => i.id === 'zig')).toMatchObject({
      authorship: 'agent_assisted',
      basis: 'paid_production',
      private_note: 'SENTINEL-NOTE',
      sources: [{}, {}],
    });
    // Once more: nothing to add, nothing changed.
    const again = await op.importPreview(o.handle, o.userId, LAID_OUT);
    expect(again.suggestions.every((s) => s.status === 'duplicate')).toBe(true);
    const all = again.suggestions.map((s) => ({ id: s.item.id, action: 'add' as const }));
    const r = await op.importResume(
      o.handle,
      o.userId,
      { text: LAID_OUT, label: 'CV', expected_version: again.draft_version, choices: all },
      deps,
    );
    expect(r).toMatchObject({ added: 0, version: again.draft_version });
    expect((await op.getSection(o.handle, o.userId, 'facts')).draft.items).toEqual(after);
    expect((await op.getSection(o.handle, o.userId, 'facts')).approved).toBeNull();
  });

  it('changes nothing when a disagreement is not decided, or the preview is old', async () => {
    const o = await env.makeTenant();
    const before = await byHand(o, '2021-06');
    const p = await op.importPreview(o.handle, o.userId, LAID_OUT);
    expect(p.suggestions[2]).toMatchObject({ status: 'conflict', fields: ['employed'] });
    const items = async () => (await op.getSection(o.handle, o.userId, 'facts')).draft.items;
    // The good choices in the same request are not taken either.
    for (const conflict of ['add', 'amend'] as const) {
      await expect(take(o, p, { new: 'add', amend: 'amend', conflict })).rejects.toMatchObject({
        issues: [{ code: 'conflict' }],
      });
    }
    await expect(take(o, p, { amend: 'replace' })).rejects.toMatchObject({
      code: 'stale_revision',
    });
    expect(await items()).toEqual(before);
    await expect(take(o, { ...p, draft_version: 0 }, { new: 'add' })).rejects.toMatchObject({
      code: 'stale_revision',
    });
    expect(await items()).toEqual(before);
    await take(o, p, { conflict: 'replace' });
    expect((await items()).find((i) => i.id === 'mill')).toMatchObject({
      employed: { start: '2020-01', end: '2022-03' },
      arrangement: 'salaried',
      engineering: true,
      private_note: 'SENTINEL-NOTE',
    });
  });

  it('keeps an imported fact the owner renamed, and does not add it again', async () => {
    const o = await env.makeTenant();
    await take(o, await op.importPreview(o.handle, o.userId, LAID_OUT), { new: 'add' });
    const s = await op.getSection(o.handle, o.userId, 'facts');
    const items = s.draft.items.map((i) =>
      i.kind === 'project' ? { ...i, name: 'Willow Runner' } : i,
    );
    await op.saveDraft(
      o.handle,
      o.userId,
      'facts',
      { expected_version: s.draft.version, items },
      deps,
    );
    const again = await op.importPreview(o.handle, o.userId, LAID_OUT);
    expect(again.suggestions.map((x) => x.status)).toEqual(
      again.suggestions.map(() => 'duplicate'),
    );
    expect(again.untouched).toEqual([]);
  });

  it('refuses an import made from an old preview', async () => {
    const o = await env.makeTenant();
    await run(o, CV);
    await expect(run(o, 'Skills\nPython', 'add', 0)).rejects.toMatchObject({
      code: 'stale_revision',
    });
  });
});

it('profile work leaves the ledger, frozen reports and suppression keys exactly as they were', async () => {
  const o = await env.makeTenant();
  const d = { now, filesDir: root };
  await seedOracle(o, root, d);
  const rows = async () => {
    const { rows: tables } = await env.owner.query<{ name: string }>(
      `select table_name as name from information_schema.columns
        where table_schema = 'public' and column_name = 'tenant_id' and table_name not like 'profile%' order by 1`,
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
  await reports.createReport(
    o.handle,
    o.userId,
    {
      version: 1,
      request_key: 'profile-iso-1',
      type: 'employment',
      start: '2026-12-06',
      end: '2026-12-12',
      zone: 'America/Chicago',
    },
    d,
  );
  const keys = () => ledger.listLedgerSubmittedJobKeys(o.handle, o.userId);
  const before = [await rows(), await keys()];
  await approveAll(o, now);
  await op.freezeManifest(o.handle, o.userId, '2026-12-21');
  await op.publicView(o.handle, o.userId, '2026-12-21');
  expect([await rows(), await keys()]).toEqual(before);
});
