/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies are read loosely here */
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CV, sampleSections } from '../../../packages/db/test/profile-fixture';
import { personalInstance, req } from './personal-support';

const P = '/api/owner-profile';
let me: Awaited<ReturnType<typeof personalInstance>>;
let source: string;
beforeAll(async () => {
  me = await personalInstance(() => new Date('2026-12-21T18:00:00Z'));
  source = (await me.call('POST', `${P}/sources`, { kind: 'document', label: 'Letter' })).body.id;
}, 60_000);
afterAll(() => me.close());

it('needs the owner session, and a same-origin write', async () => {
  for (const path of ['', '/sections/facts', '/sources']) {
    expect((await me.app.request(req(P + path))).status).toBe(401);
  }
  const cross = await me.call(
    'POST',
    `${P}/import/preview`,
    { text: CV },
    { origin: 'https://evil.example' },
  );
  expect(cross.status).toBe(403);
  // The legacy profile stays closed.
  expect((await me.call('GET', '/api/profile')).status).toBeGreaterThanOrEqual(403);
});

it('walks a section from draft to approved, public view, manifest and revocation', async () => {
  const facts = sampleSections(source).facts!;
  const saved = await me.call('PUT', `${P}/sections/facts/draft`, {
    expected_version: 0,
    items: facts,
  });
  expect([saved.status, saved.body]).toEqual([200, { version: 1 }]);
  const stale = await me.call('PUT', `${P}/sections/facts/draft`, {
    expected_version: 0,
    items: [],
  });
  expect([stale.status, stale.body.code]).toEqual([409, 'stale_revision']);
  const v1 = await me.call('POST', `${P}/sections/facts/approve`, {
    expected_version: 1,
    expected_revision_id: null,
    item_ids: ['job-1', 'skill-1'],
  });
  expect([v1.status, v1.body.number]).toEqual([201, 1]);
  const home = (await me.call('GET', P)).body.sections[0];
  expect(home).toMatchObject({
    section: 'facts',
    pending: true,
    approved: { number: 1, item_count: 2 },
  });
  const pub = await me.call('POST', `${P}/public-view`, { as_of: '2026-12-21' });
  expect(pub.body.profile.entries).toHaveLength(1);
  expect(pub.text).not.toMatch(/SENTINEL/);
  const time = await me.call('POST', `${P}/tenure`, { as_of: '2026-12-21', from: 'draft' });
  // 24 months of active work less a one-month furlough.
  expect(time.body.engineering.proven_months).toBe(23);
  expect(time.body.competencies.map((c: any) => [c.name, c.paid.known, c.independent])).toEqual([
    ['Haskell', 'evidenced', 'evidenced'],
    ['Kubernetes', 'absent', 'absent'],
  ]);
  const m = await me.call('POST', `${P}/manifests`, { as_of: '2026-12-21' });
  const gone = await me.call('POST', `${P}/revisions/${v1.body.id}/revoke`, { reason: 'test' });
  expect(gone.status).toBe(200);
  const pinned = await me.call('GET', `${P}/manifests/${m.body.id}`);
  expect(pinned.body.items.facts).toHaveLength(2);
  expect(
    (await me.call('POST', `${P}/public-view`, { as_of: '2026-12-21' })).body.profile.entries,
  ).toEqual([]);
});

it('errors and logs name fields, never what was typed', async () => {
  const logs = ['log', 'warn', 'error'].map((m) =>
    vi.spyOn(console, m as 'log').mockImplementation(() => {}),
  );
  const bad = [
    await me.call('PUT', `${P}/sections/preferences/draft`, {
      expected_version: 0,
      items: [
        {
          id: 'x',
          kind: 'compensation',
          employer: 'SENTINEL',
          minimum: { amount: 'SENTINEL-5', currency: 'usd' },
        },
      ],
    }),
    await me.call('PUT', `${P}/sections/answers/draft`, {
      expected_version: 0,
      items: [
        {
          id: 'x',
          kind: 'answer',
          state: 'stated',
          confidence: 'documented',
          topic: 'other',
          question: 'Gender',
          answer: 'SENTINEL',
        },
      ],
    }),
    await me.call('POST', `${P}/import`, {
      text: 'SENTINEL',
      label: 'x',
      expected_version: 9,
      choices: [{ id: 'import-9-1', action: 'add' }],
    }),
    await me.call('PUT', `${P}/sections/SENTINEL/draft`, { expected_version: 0, items: [] }),
  ];
  expect(bad.map((b) => b.status)).toEqual([400, 422, 422, 400]);
  expect(bad.map((b) => b.text).join()).not.toMatch(/SENTINEL/);
  expect(logs.flatMap((l) => l.mock.calls)).toEqual([]);
  logs.forEach((l) => l.mockRestore());
});

it('previews and imports a résumé as an unapproved draft', async () => {
  const p = await me.call('POST', `${P}/import/preview`, { text: CV });
  // The sample draft already has Haskell. A list of skills names no basis, so it is the same one.
  expect(p.body.suggestions.map((s: any) => s.status)).toEqual([
    'new',
    'conflict',
    'new',
    'duplicate',
    'new',
  ]);
  expect(p.body.unmapped).toEqual([{ line: 1, text: 'Robin Placeholder' }]);
  const done = await me.call('POST', `${P}/import`, {
    text: CV,
    label: 'CV',
    expected_version: p.body.draft_version,
    choices: p.body.suggestions.map((s: any) => ({
      id: s.item.id,
      action: s.status === 'conflict' ? 'dispute' : 'add',
    })),
  });
  expect(done.body).toMatchObject({ added: 4, duplicates: 1, version: 2 });
  expect((await me.call('GET', `${P}/sections/facts`)).body.approved).toBeNull();
});

it('offers the approved name to the work-search log, and none before', async () => {
  const other = await personalInstance(() => new Date('2026-12-21T18:00:00Z'));
  try {
    const week = async () =>
      (await other.call('GET', '/api/reports/log?start=2026-12-20&end=2026-12-26')).body
        .claimant_name;
    expect(await week()).toBeNull();
    const letter = await other.call('POST', `${P}/sources`, { kind: 'document', label: 'Letter' });
    const name = {
      id: 'name',
      sources: [{ source_id: letter.body.id }],
      kind: 'identity',
      field: 'name',
      state: 'stated',
      value: 'Sample Person',
      confidence: 'remembered',
      disclosure: 'public',
    };
    const saved = await other.call('PUT', `${P}/sections/facts/draft`, {
      expected_version: 0,
      items: [name],
    });
    expect(saved.status).toBe(200);
    expect(await week()).toBeNull();
    const done = await other.call('POST', `${P}/sections/facts/approve`, {
      expected_version: 1,
      expected_revision_id: null,
      item_ids: ['name'],
    });
    expect(done.status).toBe(201);
    expect(await week()).toBe('Sample Person');
  } finally {
    await other.close();
  }
});
