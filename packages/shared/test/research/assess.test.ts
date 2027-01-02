import { describe, expect, it } from 'vitest';
import { assess, Dossier, faultsOf, hollow, identified, LINKS, Standard } from '../../src/research';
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

it('a page that adds next to nothing of its own is hollow, however many links it has', () => {
  const menu = 'Products Pricing Docs';
  const long = 'It is about the tools they mend and sell. '.repeat(9);
  const texts = new Map([
    ['s1', `${menu}\n\n${long}`],
    ['s2', `${menu}\n\n${LINKS}${'a.example '.repeat(99)}]`],
    ['s3', `${menu}\n\n${long}`],
    ['s4', `${menu}\n\n${long} More.`],
  ]);
  expect([...hollow(dossier(), texts)]).toEqual(['s2', 's3']);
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
  it('violation: two others show it, and only the employer denies it', () => {
    const second = { ...FINE, source: 's4', quote: 'Juniper raised money from Birch Partners' };
    expect(go(dossier([say(), NO_SALE, FINE, second])).result).toBe('violation');
    // Twice on one page is one witness, and somebody else's denial counts.
    expect(go(dossier([say(), NO_SALE, FINE, FINE])).result).toBe('contradictory');
    const other = { ...NO_SALE, source: 's4' };
    expect(go(dossier([say(), other, FINE, second])).result).toBe('contradictory');
  });
  it('violation: a denial of one thing leaves another standing', () => {
    const s = standard({ requirements: [requirement({ by_itself: ['direct_services'] })] });
    const other = { ...FINE, connection: 'direct_services' as const };
    expect(go(dossier([say(), NO_SALE, FINE, other]), s)).toMatchObject({
      result: 'violation',
      reasons: [{ code: 'shown', statements: [3] }],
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
  it.each<[string, Partial<Statement>, string]>([
    ['a regulator', { connection: 'regulation' }, 'incidental'],
    [
      'a side matter in a field to ask about',
      { field: 'tracking_of_people', weight: 'minor', connection: 'material_support' },
      'side_matter',
    ],
    ['what most do a little of', { field: 'advertising' }, 'side_matter'],
    [
      'a field to ask about, in the past',
      { field: 'tracking_of_people', period: 'historical', connection: 'material_support' },
      'in_the_past',
    ],
  ])('asks nobody about %s, and says it was seen', (_n, over, code) => {
    const a = go(dossier([say(), NO_SALE, { ...FINE, ...over }]));
    expect([a.result, codes(a.noted)]).toEqual(['adequate', ['denied', code]]);
  });
  it('asks about what the employer lives by, and about a side matter of unknown size', () => {
    const lives = go(
      dossier([say(), NO_SALE, { ...FINE, field: 'advertising', weight: 'central' }]),
    );
    expect(codes(lives.reasons)).toEqual(['field_asks']);
    const size = go(
      dossier([say(), NO_SALE, { ...FINE, field: 'tracking_of_people', weight: 'unclear' }]),
    );
    expect(codes(size.reasons)).toEqual(['extent_unclear']);
  });
  it('asks about a small or past act of a kind that is always worth a question', () => {
    const s = standard({ requirements: [requirement({ always_asks: ['material_support'] })] });
    for (const over of [{ weight: 'minor' as const }, { period: 'historical' as const }]) {
      const gift = { ...FINE, ...over, field: 'tracking_of_people' as const };
      const at = (connection: Statement['connection']) =>
        go(dossier([say(), NO_SALE, { ...gift, connection }]), s).result;
      expect([at('material_support'), at('own_activity')]).toEqual(['ambiguous', 'adequate']);
    }
  });
  it('shows nothing by a lesser part where the standard wants a central one', () => {
    const s = standard({ requirements: [requirement({ shown_at: 'central' })] });
    const d = (weight: Statement['weight']) => go(dossier([say(), { ...FINE, weight }]), s);
    expect(codes(d('material').reasons)).toEqual(['extent_unclear']);
    expect(d('central').result).toBe('violation');
  });
  it('asks whether the job takes part, unless the connection shows it by itself', () => {
    const s = standard({ requirements: [requirement({ by_itself: ['direct_services'] })] });
    const d = dossier([say(), { ...FINE, connection: 'direct_services' }]);
    expect(go(d).result).toBe('ambiguous');
    expect(go(d, s).result).toBe('violation');
    expect(go(dossier([say(), { ...FINE, connection: 'institutional_purpose' }])).result).not.toBe(
      'violation',
    );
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
    // It shows nothing about this unit, and does not clear it either.
    expect([other.result, codes(other.reasons)]).toEqual(['ambiguous', ['other_division']]);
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
  it('when a required page answered in part, or another page is the one that answered', () => {
    const d = dossier();
    const record = (
      ...looks: [result: 'described' | 'partly' | 'silent' | 'not_reached', ids?: string[]][]
    ) => ({
      ...d,
      looks: [
        ...d.looks.filter((l) => l.subject !== 'record'),
        ...looks.map(([result, sources]) => ({
          subject: 'record' as const,
          result,
          note: '',
          ...(sources ? { sources } : {}),
        })),
      ],
    });
    const open = ['not_covered:record'];
    expect(missing(record(['partly', ['s3', 's4']]))).toEqual(open);
    expect(missing(record(['silent', ['s3']], ['partly', ['s4']]))).toEqual(open);
    // The employer's own pages are not where such a record would stand.
    expect(missing(record(['described', ['s1', 's2']]))).toEqual(open);
    expect(missing(record(['described', ['s1']], ['not_reached', ['s3', 's4']]))).toEqual(open);
    // A dossier from before this was kept does not say which pages it means.
    expect(missing(record(['silent']))).toEqual(open);
    expect(go(record(['silent', ['s3']], ['not_reached', ['s4']])).result).toBe('adequate');
  });
  it('when the page that shows who it is was not read to its end', () => {
    const d = without('s3');
    d.sources.push(
      { ...d.sources[3]!, id: 's5', final_url: 'https://works.example/other' },
      { ...d.sources[3]!, id: 's6', final_url: 'https://third.example/other' },
    );
    d.looks[2] = { ...d.looks[2]!, sources: ['s4', 's5', 's6'] };
    expect(identified(d)).toBe(false);
    expect(missing(d)).toEqual(['identity_not_shown']);
  });
  it('when two pages come from one publisher', () => {
    const d = dossier();
    d.sources[2] = { ...d.sources[2]!, final_url: 'https://en.works.example/juniper' };
    d.sources[3] = { ...d.sources[3]!, final_url: 'https://de.works.example/juniper' };
    expect(missing(d)).toEqual(['few_independent_pages']);
    d.sources[2] = { ...d.sources[2]!, final_url: 'https://www.first.co.uk/juniper' };
    d.sources[3] = { ...d.sources[3]!, final_url: 'https://www.second.co.uk/juniper' };
    expect(go(d).result).toBe('adequate');
  });
  it('when what is stated is over, or hardly matters', () => {
    for (const over of [{ period: 'discontinued' }, { weight: 'minor' }] as const)
      expect(missing(dossier([say(over), NO_SALE]))).toEqual(['not_covered:business']);
    const minor = dossier([say(), { ...NO_SALE, weight: 'minor' }]);
    expect(go(minor).result).toBe('adequate');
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
    const parent = (over: Partial<Statement> = {}) => ({
      ...owned,
      statements: [...owned.statements, say({ entity: 'parent', field: 'investment', ...over })],
    });
    expect(go(parent()).result).toBe('adequate');
    for (const over of [
      { period: 'historical' },
      { period: 'unresolved' },
      { says: 'unclear' },
      { standing: 'alleged' },
      { weight: 'unclear' },
      { period: 'historical', says: 'unclear' },
    ] as const) {
      expect(missing(parent(over))).toEqual(['parent_not_read:ownership']);
      // What was found is named, and does not vanish because it settles nothing.
      expect(go(parent(over)).missing[0]!.statements).toEqual([2]);
    }
    const cut = parent({ source: 's5' });
    cut.sources = [...cut.sources, { ...cut.sources[0]!, id: 's5' }];
    expect(go(cut).result).toBe('adequate');
    expect(missing(without('s5', cut))).toEqual(['parent_not_read:ownership']);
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
