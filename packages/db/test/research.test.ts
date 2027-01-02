import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Dossier } from '@wma/shared/research';
import { schema, verification } from '../src';
import { digest, dossier, FINE, say, standard, TEXTS } from '../../shared/test/research/dossier';
import { setupEnv, type TestEnv } from './helpers';
import { addLead, verifyAll } from './verification-fixture';

let env: TestEnv;
let o: Awaited<ReturnType<TestEnv['makeTenant']>>;
const deps = { now: () => new Date('2026-12-21T14:30:00Z') };
beforeAll(async () => (env = await setupEnv()));
afterAll(() => env.cleanup());
beforeEach(async () => {
  o = await env.makeTenant();
});
const save = (d: Dossier, texts: Record<string, string> = TEXTS) =>
  verification.saveDossier(o.handle, o.userId, d, texts);
const on = (s = standard()) =>
  verification.setStandard(o.handle, o.userId, {
    standard: s,
    reviewed_sha256: verification.standardDigest(s),
  });
const all = () =>
  o.handle.run((tx) =>
    tx.select().from(schema.employerDossiers).where(eq(schema.employerDossiers.userId, o.userId)),
  );

describe('dossiers', () => {
  it('are kept with their pages, once, under the organization of that domain', async () => {
    const first = await save(dossier());
    expect(first.saved).toBe(true);
    expect(await save(dossier())).toEqual({ id: first.id, saved: false });
    expect((await save(dossier([say(), FINE]))).saved).toBe(true);
    const rows = await all();
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.organizationId)).size).toBe(1);
  });
  it('are refused when a word is not on its page, and nothing is kept', async () => {
    await expect(save(dossier([say({ quote: 'Juniper builds rockets.' })]))).rejects.toThrow(
      'quote_not_found',
    );
    await expect(save(dossier(), { ...TEXTS, s1: 'Other words.' })).rejects.toThrow('text_differs');
    expect(await all()).toEqual([]);
  });
  it('look up for themselves whether a page names the domain', async () => {
    const claimed = dossier();
    claimed.sources = claimed.sources.map((s) => (s.ok ? { ...s, names_domain: true } : s));
    await save(claimed);
    const [row] = await all();
    const kept = (row!.body as Dossier).sources.map((s) => s.ok && s.names_domain);
    expect(kept).toEqual([false, false, true, false]);
  });
  it('do not count a page as read that adds nothing of its own', async () => {
    const long = (t: string) =>
      `${t} ${'It is about the tools they mend and sell. '.repeat(9).trim()}`;
    const texts = { ...TEXTS, s1: long(TEXTS.s1!), s2: `${long(TEXTS.s1!)}\n\n${TEXTS.s2}` };
    const d = dossier();
    d.sources = d.sources.map((s) => {
      const t = texts[s.id as 's1']!;
      return s.ok ? { ...s, sha256: digest(t), characters: t.length } : s;
    });
    await save(d, texts);
    const [row] = await all();
    const read = (row!.body as Dossier).sources.map((s) => s.ok && s.read_in_full);
    expect(read).toEqual([true, false, false, false]);
  });
  it('wait to be read while nobody read them, and hide no earlier reading', async () => {
    await save(dossier());
    expect(await verification.unreadDossiers(o.handle, o.userId)).toEqual([]);
    const pages = dossier([], {
      reader: 'collected/1',
      identity: [],
      looks: [],
      as_of: '2026-12-21',
    });
    await save(pages);
    expect(await verification.unreadDossiers(o.handle, o.userId)).toMatchObject([
      { texts: TEXTS, dossier: { reader: 'collected/1' } },
    ]);
    const [row] = await all();
    const newest = await o.handle.run((tx) =>
      verification.newestDossiers(tx, o.handle, o.userId, [row!.organizationId]),
    );
    expect(newest).toMatchObject([{ dossier: { reader: 'employer-read/1' } }]);
  });
  it('cannot be changed or deleted by the application', async () => {
    await save(dossier());
    for (const q of [
      () => o.handle.run((tx) => tx.update(schema.employerDossiers).set({ reader: 'x' })),
      () => o.handle.run((tx) => tx.delete(schema.employerDossiers)),
      () => o.handle.run((tx) => tx.delete(schema.researchStandards)),
    ])
      await expect(q()).rejects.toThrow();
  });
  it('belong to one owner', async () => {
    await save(dossier());
    const other = await env.makeTenant();
    expect(await verification.researchStatus(other.handle, other.userId)).toEqual({
      employers: [],
      standard: null,
    });
  });
});

describe('the switch', () => {
  it('is off, takes only the standard that was reviewed, and can be turned off', async () => {
    const state = async () => (await verification.researchStatus(o.handle, o.userId)).standard;
    expect(await state()).toBeNull();
    await expect(
      verification.setStandard(o.handle, o.userId, {
        standard: standard({ max_age_days: 180 }),
        reviewed_sha256: verification.standardDigest(standard()),
      }),
    ).rejects.toThrow('not the standard that was reviewed');
    expect(await state()).toBeNull();
    await on();
    expect(await state()).toMatchObject({ sha256: verification.standardDigest(standard()) });
    await verification.setStandard(o.handle, o.userId, null);
    expect(await state()).toBeNull();
  });
  it('changes no decision while off, and makes every one due when turned on', async () => {
    const lead = await addLead(o, deps);
    await verifyAll(o, deps, lead);
    const before = await verification.verify(o.handle, o.userId, lead.id, deps);
    // The page that shows who it is has to have been read, and a few words are no page.
    const texts = {
      ...TEXTS,
      s3: `${TEXTS.s3}\n\n${'It is about the tools they mend and sell. '.repeat(9).trim()}`,
    };
    const d = dossier();
    d.sources = d.sources.map((s) =>
      s.ok && s.id === 's3' ? { ...s, sha256: digest(texts.s3), characters: texts.s3.length } : s,
    );
    await save(d, texts);
    const now = () => verification.currentDecision(o.handle, o.userId, lead.id, deps);
    expect((await now())!.standing).toBe(before.standing);
    expect((await verification.verify(o.handle, o.userId, lead.id, deps)).id).toBe(before.id);
    const decisions = await verification.compareResearch(
      o.handle,
      o.userId,
      lead.id,
      [null, standard()],
      deps,
    );
    expect(decisions).toHaveLength(2);
    expect(decisions[0]).toEqual(before.result);
    // Comparing left nothing behind.
    expect((await now())!.id).toBe(before.id);
    expect((await now())!.standing).toBe(before.standing);
    await on();
    expect((await now())!.standing).toBe('recheck');
    const view = await verification.leadVerification(o.handle, o.userId, lead.id, deps);
    expect(view.research).toMatchObject({ counts: true, employers: [{ identified: true }] });
  });
});
