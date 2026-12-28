import { describe, expect, it } from 'vitest';
import { assess, Dossier, faultsOf, identified, Standard } from '../../src/research';
import type { Statement } from '../../src/research';
import {
  digest,
  dossier,
  FINE,
  NO_SALE,
  PRINCIPLE,
  requirement,
  say,
  standard,
  TEXTS,
} from './dossier';

const go = (d = dossier(), s = standard(), division: string | null = null, today = '2026-12-28') =>
  assess(d, s, PRINCIPLE, division, today);
const without = (id: string, d = dossier()) => ({
  ...d,
  sources: d.sources.map((s) => (s.ok && s.id === id ? { ...s, read_in_full: false } : s)),
});
const codes = (r: { code: string }[]) => r.map((x) => x.code);

describe('what a dossier may say', () => {
  const faults = (d: Dossier, texts = TEXTS) =>
    codes(faultsOf(d, new Map(Object.entries(texts)), digest));
  it('is made up of words that stand on its pages, once', () => {
    expect(faults(dossier())).toEqual([]);
    expect(faults(dossier([say({ quote: 'Juniper builds rockets.' })]))).toEqual([
      'quote_not_found',
    ]);
    expect(faults(dossier([say({ source: 's3', quote: 'The company ' })]))).toEqual([
      'quote_not_unique',
    ]);
    expect(faults(dossier([say({ source: 's9' })]))).toEqual(['unknown_source']);
    expect(faults(dossier(), { ...TEXTS, s1: `${TEXTS.s1}!` })).toContain('text_differs');
  });
  it('does not take the employer for somebody else, or the other way round', () => {
    const d = dossier();
    const as = (id: string, publisher: string) =>
      Dossier.parse({
        ...d,
        sources: d.sources.map((s) => (s.id === id ? { ...s, publisher } : s)),
      });
    expect(faults(as('s1', 'press'))).toEqual(['publisher_is_employer']);
    expect(faults(as('s4', 'employer'))).toEqual(['publisher_is_not_employer']);
  });
});

describe('the five results', () => {
  it('adequate: enough was read, and nothing of the kind was in it', () => {
    expect(go()).toMatchObject({
      result: 'adequate',
      reasons: [],
      missing: [],
      until: '2027-03-20',
    });
    expect(codes(go().noted)).toEqual(['denied']);
  });
  it('violation: shown by a record of it, also when little else was read', () => {
    const a = go(dossier([say(), FINE]));
    expect(a).toMatchObject({ result: 'violation', reasons: [{ code: 'shown', statements: [1] }] });
    expect(go(without('s1', without('s2', dossier([say(), FINE])))).result).toBe('violation');
  });
  it('contradictory: a record of it, and the employer denies it', () => {
    expect(go(dossier([say(), NO_SALE, FINE]))).toMatchObject({
      result: 'contradictory',
      reasons: [{ code: 'sources_disagree', statements: [2, 1] }],
    });
  });
  it.each<[string, Partial<Statement>]>([
    ['not_settled', { standing: 'alleged' }],
    ['not_current', { period: 'historical' }],
    ['unclear_words', { says: 'unclear' }],
    ['extent_unclear', { weight: 'minor' }],
    ['about_another_entity', { entity: 'subsidiary' }],
    ['field_asks', { field: 'tracking_of_people' }],
    ['your_rule_asks', { connection: 'partnership' }],
    ['no_rule_for_relation', { connection: 'procurement' }],
    ['role_contribution', { connection: 'direct_services' }],
    ['division_unknown', { division: 'Retail' }],
  ])('ambiguous: %s', (code, over) => {
    const a = go(dossier([say(), NO_SALE, { ...FINE, ...over }]));
    expect(a.result).toBe('ambiguous');
    expect(codes(a.reasons)).toEqual([code]);
    expect(a.missing).toEqual([]);
  });
  it('takes no praise or blame from an interested party as proof', () => {
    const d = dossier([say(), { ...FINE }]);
    d.sources[2] = { ...d.sources[2]!, publisher: 'interested' };
    expect(codes(go(d).reasons)).toEqual(['needs_independent_evidence']);
  });
  it('leaves out what is incidental, or about another unit', () => {
    const near = go(dossier([say(), NO_SALE, { ...FINE, connection: 'incidental_customer' }]));
    expect([near.result, codes(near.noted)]).toEqual(['adequate', ['denied', 'incidental']]);
    const other = go(
      dossier([say(), NO_SALE, { ...FINE, division: 'Retail' }]),
      standard(),
      'Labs',
    );
    expect([other.result, codes(other.noted)]).toEqual(['adequate', ['denied', 'other_division']]);
  });
});

describe('insufficient: finding nothing is no result by itself', () => {
  const missing = (d: Dossier, s = standard(), today = '2026-12-28') => {
    const a = go(d, s, null, today);
    expect(a.result).toBe('insufficient');
    return a.missing.map((m) => (m.subject ? `${m.code}:${m.subject}` : m.code));
  };
  it('when a page was only searched, or could not be read', () => {
    expect(missing(without('s2'))).toEqual(['few_employer_pages', 'not_covered:personal_data']);
    const d = dossier();
    const { url, final_url, publisher, kind, retrieved_at } = d.sources[3]!;
    d.sources[3] = {
      ok: false,
      id: 's4',
      url,
      final_url,
      publisher,
      kind,
      retrieved_at,
      failure: 'refused',
    };
    expect(missing(d)).toEqual(['few_independent_pages']);
  });
  it('when a subject was not asked about, whatever pages were read', () => {
    const d = dossier();
    expect(missing({ ...d, looks: d.looks.filter((l) => l.subject !== 'record') })).toEqual([
      'not_covered:record',
    ]);
    expect(missing(dossier([say()]))).toEqual(['not_covered:personal_data']);
  });
  it('when nobody else shows who the employer is', () => {
    const d = dossier();
    expect(identified(d)).toBe(true);
    expect(missing({ ...d, identity: [] })).toEqual(['identity_not_shown']);
    expect(missing({ ...d, employer: { ...d.employer, name: 'Junip' } })).toEqual([
      'identity_not_shown',
    ]);
    const nameless = d.sources.map((s) => (s.ok ? { ...s, names_domain: false } : s));
    expect(missing({ ...d, sources: nameless })).toEqual(['identity_not_shown']);
  });
  it('when its parent was not looked at', () => {
    const d = dossier();
    const owned = { ...d, employer: { ...d.employer, parent: 'Birch' } };
    expect(missing(owned)).toEqual(['parent_not_read:ownership']);
    const looked = [...owned.statements, say({ entity: 'parent', field: 'investment' })];
    expect(go({ ...owned, statements: looked }).result).toBe('adequate');
  });
  it('when it is old, not yet made, read by somebody else, or for a principle without a standard', () => {
    expect(missing(dossier(), standard(), '2027-03-20')).toEqual(['out_of_date']);
    expect(missing(dossier(), standard(), '2026-12-19')).toEqual(['out_of_date']);
    expect(missing(dossier([say(), FINE], { reader: 'collected/1' }))).toContain(
      'reader_not_accepted',
    );
    expect(missing(dossier(), standard({ requirements: [] }))).toEqual(['no_requirement']);
  });
  it('and says what is missing beside a doubt, so that nobody is asked too early', () => {
    const a = go(without('s2', dossier([say(), NO_SALE, { ...FINE, standing: 'alleged' }])));
    expect(a.result).toBe('ambiguous');
    expect(codes(a.missing)).toContain('not_covered');
  });
});

it('a standard says which pages settle silence, and each category once', () => {
  const silent = { subject: 'record', by: 'reading', from: 'anyone', pages: [] };
  expect(Standard.safeParse(standard()).success).toBe(true);
  expect(
    Standard.safeParse({ ...standard(), requirements: [{ ...requirement(), needs: [silent] }] })
      .success,
  ).toBe(false);
  expect(
    Standard.safeParse(standard({ requirements: [requirement(), requirement()] })).success,
  ).toBe(false);
});
