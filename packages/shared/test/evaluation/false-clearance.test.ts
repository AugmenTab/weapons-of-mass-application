import { describe, expect, it } from 'vitest';
import {
  checkExtraction,
  effective,
  Extraction,
  parsePosting,
  pointOf,
  type DatedDecision,
} from '../../src/evaluation';
import { build, fact, GOOD, profile, run, why, type Line, type Post } from './post';

/** Ways a lead could once be cleared, or a fact claimed, without the evidence for it. */

const known = { state: 'stated', confidence: 'documented', sources: [] };
const post = (...lines: Line[]): Post => ({ lines: [...GOOD, ...lines] });
const judge = (p: Post | Post[], over: Parameters<typeof run>[1] = {}) => {
  for (const one of Array.isArray(p) ? p : [p]) {
    const { extraction, supplied } = build(one);
    expect(checkExtraction(supplied.text, Extraction.parse(extraction))).toEqual([]);
  }
  return run(p, over);
};
const waive = (...points: string[]): DatedDecision => ({
  decision: 'waive',
  points,
  rationale: 'x',
  expires_on: null,
  decided_on: '2026-12-01',
});
const on = '2026-12-21';
const found = (r: ReturnType<typeof run>, code: string, source = 0) =>
  r.sources[source]!.findings.find((f) => f.code === code);

describe('a waiver covers one listing, not what another one proved', () => {
  const vue: Line = ['VueKit.', fact.tech('VueKit', 'in_use')];
  const python: Line = ['5+ years of Python.', fact.need(fact.years('Python', 60))];
  const webkit: Line = ['WebKitUI by hand.', fact.tech('WebKitUI', 'hand_coding')];
  const stack = 'who_implements_unknown:VueKit';
  const veto = 'vetoed_hand_coding:WebKitUI';
  const pair = (a: Post, b: Post) => [
    [
      { ...a, source_id: 'src-1' },
      { ...b, source_id: 'src-2' },
    ],
    [
      { ...b, source_id: 'src-1' },
      { ...a, source_id: 'src-2' },
    ],
  ];

  it('an open point waived on one listing leaves the role blocker on the other, in either order', () => {
    for (const posts of pair(post(vue), post(python))) {
      const r = judge(posts);
      expect([r.action, r.review]).toEqual(['review', 'investigate']);
      const chosen = r.sources.find((s) => s.source_id === r.source_id)!;
      expect(chosen.findings.map((f) => f.code)).toContain('sources_disagree');
      expect(effective(r, [waive(stack)], on)).toEqual({
        action: 'review',
        review: 'investigate',
        waived: [stack],
      });
    }
  });

  it('so does a veto waived on one rejected listing, unless the other only repeats that veto', () => {
    for (const posts of pair(post(webkit), post(python))) {
      const r = judge(posts);
      expect(r.action).toBe('reject');
      expect(effective(r, [waive(veto)], on).action).not.toBe('continue');
    }
    const both = judge([
      { ...post(webkit), source_id: 'src-1' },
      { ...post(webkit, ['Again.']), source_id: 'src-2' },
    ]);
    expect(effective(both, [waive(veto)], on).action).toBe('continue');
  });

  it('a limit waived at one figure does not cover a worse figure elsewhere', () => {
    const items = profile({
      preferences: [
        ...profile().preferences,
        { ...known, id: 'h', kind: 'workload', what: 'peak_hours', limit: 50, beyond: 'exclude' },
      ],
    });
    const hours = (n: number, source_id: string): Post => ({
      ...post([`${n} hours.`, fact.load('peak_hours', n)]),
      source_id,
    });
    const r = judge([hours(55, 'src-1'), hours(100, 'src-2')], { items });
    const chosen = r.sources.findIndex((s) => s.source_id === r.source_id);
    const over = pointOf(found(r, 'over_limit', chosen)!);
    expect(effective(r, [waive(over)], on)).toMatchObject({
      waived: [over],
      action: 'review',
      review: 'investigate',
    });
  });

  it('a listing that only hides the client still does not hold the original', () => {
    const hidden: Post = {
      role: 'staffing_supplier',
      lines: [
        GOOD[0]!,
        ['Client confidential.', { kind: 'party_withheld', role: 'end_client' }],
        GOOD[2]!,
      ],
    };
    const original = { ...post(vue), url: 'https://juniper.example/jobs/1' };
    for (const posts of pair(original, hidden)) {
      const r = judge(posts);
      expect(r.sources.map((s) => s.action).sort()).toEqual(['reject', 'review']);
      expect(effective(r, [waive(stack)], on).action).toBe('continue');
    }
  });
});

describe('only the credential asked for is reported as held', () => {
  const degree = (level: string, field: string | null) => ({
    ...known,
    id: `${level}-${(field ?? 'none').replace(/\s+/g, '-')}`,
    kind: 'education',
    institution: null,
    level,
    field,
    completed: true,
    completed_on: '2015',
  });
  const paper = (type: string, over = {}) => ({
    ...known,
    id: `x-${type}`,
    kind: 'credential',
    name: 'X',
    type,
    expires_on: null,
    ...over,
  });
  const check = (needs: Parameters<typeof fact.need>[0], ...facts: object[]) => {
    const r = judge(post(['Needed.', fact.need(needs)]), {
      items: profile({ facts: [...profile().facts, ...facts] }),
    });
    const l = r.sources[0]!.requirements!.leaves[0]!;
    return [r.action, r.review, l.status, l.code];
  };
  const cs = (level: 'bachelor' | 'master') =>
    ({ test: 'education', level, field: 'Computer Science' }) as const;

  it('a graduate degree in another or an unrecorded subject is the owner’s call', () => {
    const ask = ['review', 'owner_choice', 'unknown', 'degree_field_unconfirmed'];
    expect(check(cs('master'), degree('master', 'History'))).toEqual(ask);
    expect(check(cs('master'), degree('master', null))).toEqual(ask);
    const held = ['continue', null, 'met', 'education_held'];
    expect(check(cs('master'), degree('master', 'computer  science'))).toEqual(held);
    expect(check(cs('master'), degree('doctorate', 'Computer Science'))).toEqual(held);
    expect(
      check(cs('master'), degree('master', 'History'), degree('master', 'Computer Science')),
    ).toEqual(held);
    expect(
      check({ test: 'education', level: 'master', field: null }, degree('master', 'History')),
    ).toEqual(held);
    expect(check(cs('master'), degree('bachelor', 'Computer Science'))[3]).toBe(
      'graduate_degree_not_held',
    );
  });

  it('an ordinary degree in another subject still does not block and is not claimed', () => {
    expect(check(cs('bachelor'), degree('bachelor', 'History'))).toEqual([
      'continue',
      null,
      'not_blocking',
      'ordinary_degree_other_field',
    ]);
  });

  it('a certification is not a license of the same name', () => {
    const license = { test: 'credential', name: 'X', type: 'license' } as const;
    const ask = ['review', 'owner_choice', 'unknown', 'credential_type_unconfirmed'];
    expect(check(license, paper('certification'))).toEqual(ask);
    expect(check(license, paper('other'))).toEqual(ask);
    expect(check(license, paper('license'))).toEqual(['continue', null, 'met', 'credential_held']);
    expect(check(license, paper('certification'), paper('license'))[2]).toBe('met');
    // Lacking or having let lapse another kind proves nothing about this one.
    expect(check(license, paper('certification', { state: 'absent' }))[3]).toBe(
      'credential_not_recorded',
    );
    expect(check(license, paper('license', { state: 'absent' }), paper('certification'))[0]).toBe(
      'reject',
    );
  });

  it('a proven alternative still clears it', () => {
    const p: Post = {
      ...post([
        "Master's in Computer Science or five years of Haskell.",
        fact.need(cs('master'), 'required', 'deg'),
        fact.need(fact.years('Haskell', 60), 'required', 'exp'),
      ]),
      groups: [{ id: 'g', op: 'any', strength: 'required', members: ['deg', 'exp'] }],
    };
    const items = profile({ facts: [...profile().facts, degree('master', 'History')] });
    expect(judge(p, { items }).action).toBe('continue');
  });
});

describe('contradictory words about repair', () => {
  const base: Line[] = [
    ['VueKit.', fact.tech('VueKit', 'in_use')],
    [
      'Agents implement and you may delegate.',
      fact.ai('agent_implementation'),
      fact.ai('delegation_permitted'),
    ],
  ];
  const mustFix: Line = ['You repair it yourself.', fact.ai('independent_repair')];
  const never: Line = ['You never repair by hand.', fact.ai('independent_repair', 'no')];
  const vague: Line = ['Repair varies.', fact.ai('independent_repair', 'unclear')];

  it('hold an unfamiliar stack and cite every statement', () => {
    for (const lines of [[mustFix, never], [never, mustFix], [vague]]) {
      const p = post(...base, ...lines);
      const r = judge(p);
      expect([r.action, r.review, why(r)]).toEqual(['review', 'investigate', ['repair_unclear']]);
      expect(found(r, 'delegated_stack')).toBeUndefined();
      const { text } = build(p).supplied;
      const cited = found(r, 'repair_unclear')!.evidence.map((e) => text.slice(e.start, e.end));
      expect(cited).toEqual(expect.arrayContaining(lines.map((l) => l[0])));
      expect(r.question).toEqual({ code: 'repair_unclear', subject: 'VueKit' });
    }
  });

  it('saying nothing about repair, or ruling it out, still allows delegation', () => {
    expect(judge(post(...base)).action).toBe('continue');
    const r = judge(post(...base, never));
    expect([r.action, found(r, 'delegated_stack')?.effect]).toEqual(['continue', 'note']);
  });
});

describe('pay for another place', () => {
  const items = profile({
    preferences: [
      ...profile().preferences,
      {
        ...known,
        id: 'min',
        kind: 'compensation',
        channel: 'any',
        arrangement: 'any',
        employer: null,
        minimum: { amount: '150000', currency: 'USD' },
        basis: 'base',
        period: 'year',
      },
    ],
  });
  type Band = [string | null, string, ('maximum' | 'target')?];
  const pay = (bands: Band[], who = items) =>
    [bands, [...bands].reverse()].map((list) => {
      const r = judge(
        post(
          ...list.map(([location, max, top = 'maximum'], i): Line => [
            `Band ${i}.`,
            { ...fact.pay(null, max, top), location } as ReturnType<typeof fact.pay>,
          ]),
        ),
        { items: who },
      );
      const f = r.sources[0]!.findings.filter((x) => x.dimension === 'compensation');
      return [r.action, ...f.map((x) => x.code)].join(' ');
    });
  const both = (s: string) => [s, s];

  it.each<[string, Band[], string]>([
    [
      'home too low, elsewhere enough',
      [
        ['Ohio', '100000'],
        ['California', '200000'],
      ],
      'reject below_minimum',
    ],
    [
      'home enough, elsewhere too low',
      [
        ['Columbus, OH', '200000'],
        ['CA', '100000'],
      ],
      'continue reaches_minimum',
    ],
    [
      'one band for several states',
      [
        ['Ohio and Texas', '200000'],
        ['California', '100000'],
      ],
      'continue reaches_minimum',
    ],
    [
      'two bands for home',
      [
        ['Ohio', '100000'],
        ['OH', '200000'],
      ],
      'continue reaches_minimum',
    ],
    [
      'an equal cap and target',
      [
        ['Ohio', '100000'],
        ['Ohio', '100000', 'target'],
      ],
      'review below_minimum',
    ],
    [
      'home too low, unscoped enough',
      [
        ['Ohio', '100000'],
        [null, '200000'],
      ],
      'continue pay_location_unclear',
    ],
    [
      'home enough, unscoped too low',
      [
        ['Ohio', '200000'],
        [null, '100000'],
      ],
      'continue reaches_minimum',
    ],
    [
      'nationwide too low, elsewhere enough',
      [
        ['Remote - US', '100000'],
        ['California', '200000'],
      ],
      'reject below_minimum',
    ],
    [
      'unscoped enough, elsewhere too low',
      [
        [null, '200000'],
        ['California', '100000'],
      ],
      'continue reaches_minimum',
    ],
    ['only elsewhere', [['California', '200000']], 'continue pay_location_unclear'],
    ['only elsewhere, too low', [['California', '100000']], 'continue pay_location_unclear'],
    ['a tier nobody explains', [['Tier 1', '200000']], 'continue pay_location_unclear'],
    [
      'a tier next to a nationwide figure',
      [
        ['US', '200000'],
        ['Tier 2', '100000'],
      ],
      'continue pay_location_unclear',
    ],
    [
      'everywhere but home',
      [['All states except Ohio', '200000']],
      'continue pay_location_unclear',
    ],
    [
      'the rest of the country',
      [
        ['California', '200000'],
        ['All other US locations', '100000'],
      ],
      'continue pay_location_unclear',
    ],
    [
      'no places at all',
      [
        [null, '100000'],
        [null, '200000'],
      ],
      'continue reaches_minimum',
    ],
  ])('%s, in either order', (_n, bands, expected) => {
    expect(pay(bands)).toEqual(both(expected));
  });

  it('without a known home state no band for a place is claimed', () => {
    const who = profile({ preferences: items.preferences.filter((p) => p.kind !== 'location') });
    expect(pay([['Ohio', '200000']], who)).toEqual(both('review pay_location_unclear'));
  });
});

describe('preferences approved only in part', () => {
  const without = (kind: string) =>
    profile({ preferences: profile().preferences.filter((p) => p.kind !== kind) });
  const hidden: Post = {
    role: 'staffing_supplier',
    lines: [
      GOOD[0]!,
      ['Client confidential.', { kind: 'party_withheld', role: 'end_client' }],
      GOOD[2]!,
    ],
  };
  const office: Post = {
    lines: [
      GOOD[0]!,
      GOOD[1]!,
      [
        'Three days in the office.',
        { kind: 'location', mode: 'hybrid', residence: { rule: 'unspecified' } },
      ],
    ],
  };
  const early = (r: ReturnType<typeof run>) => r.sources[0]!.screening!.reasons.map((q) => q.code);

  it('an approved exclusion holds without a location, and the location stays open', () => {
    const r = judge(hidden, { items: without('location') });
    expect([r.action, early(r)]).toEqual(['reject', ['undisclosed']]);
    expect(r.sources[0]!.skipped.map((s) => s.check)).toContain('remote_and_location');
  });

  it('an approved remote rule holds without exclusions, and invents none', () => {
    const r = judge(office, { items: without('exclusions') });
    expect([r.action, early(r)]).toEqual(['reject', ['remote']]);
    expect(r.sources[0]!.skipped.map((s) => s.check)).toContain('exclusions');
    const open = judge(hidden, { items: without('exclusions') });
    expect(early(open)).not.toContain('undisclosed');
    expect(open.action).toBe('review');
  });

  it('a listing nothing speaks against is never cleared, whatever is waived', () => {
    for (const kind of ['location', 'exclusions']) {
      const r = judge(post(), { items: without(kind) });
      expect([r.action, r.review, why(r)]).toEqual([
        'review',
        'owner_choice',
        ['preferences_not_approved'],
      ]);
      const all = r.sources[0]!.findings.map(pointOf);
      expect(effective(r, [waive(...all)], on).action).toBe('review');
    }
  });
});

describe('suggested facts keep what the checks need', () => {
  const of = (line: string, kind: string) =>
    parsePosting(`Engineer\n${line}`).annotations.find((a) => a.kind === kind);
  it.each([
    ["Master's degree in Computer Science or related field", 'Computer Science'],
    ["Bachelor's in computer engineering, required", 'computer engineering'],
    ["Master's degree required", null],
  ])('the subject of a degree: %s', (line, field) => {
    expect(of(line, 'requirement')).toMatchObject({ needs: { test: 'education', field } });
  });
  it('the states a pay line names', () => {
    expect(of('California: $180,000 - $200,000', 'pay')).toMatchObject({ location: 'CA' });
    expect(of('Pay: $180,000 - $200,000', 'pay')).toMatchObject({ location: null });
  });
});

describe('a waiver covers one requirement, not another of the same kind', () => {
  const cert = (name: string) => ({
    ...known,
    id: `cert-${name.toLowerCase()}`,
    kind: 'credential',
    name,
    type: 'certification',
    expires_on: null,
  });
  const license = (name: string) =>
    fact.need({ test: 'credential', name, type: 'license' }, 'required', `need-${name}`);
  const items = profile({ facts: [...profile().facts, cert('X'), cert('Y')] });
  const open = (r: ReturnType<typeof run>) =>
    r.sources[0]!.findings.filter((f) => f.code === 'credential_type_unconfirmed');
  const apart = post(['License X.', license('X')], ['License Y.', license('Y')]);
  const together = post(['Licenses X and Y.', license('X'), license('Y')]);

  it.each([
    ['on two lines', apart],
    ['on one line', together],
  ])('either license waived alone leaves the other open, %s', (_n, p) => {
    const reversed: Post = {
      ...p,
      over: { annotations: [...build(p).extraction.annotations].reverse() },
    };
    const [r, back] = [judge(p, { items }), judge(reversed, { items })];
    const points = open(r).map(pointOf);
    expect(new Set(points).size).toBe(2);
    // The same requirement keeps its point however the facts are ordered.
    expect(open(back).map(pointOf).sort()).toEqual([...points].sort());
    for (const one of [r, back]) {
      expect([one.action, one.review]).toEqual(['review', 'owner_choice']);
      for (const point of points) {
        expect(effective(one, [waive(point)], on)).toEqual({
          action: 'review',
          review: 'owner_choice',
          waived: [point],
        });
      }
      expect(effective(one, [waive(...points)], on).action).toBe('continue');
    }
  });

  it('names the requirement, and does not carry a waiver to another listing', () => {
    const r = judge(together, { items });
    expect(open(r).map((f) => f.subject)).toEqual(['X', 'Y']);
    const [a, b] = ['src-1', 'src-2'].map((source_id) => judge({ ...apart, source_id }, { items }));
    const points = open(a!).map(pointOf);
    expect(effective(b!, [waive(...points)], on)).toMatchObject({ action: 'review', waived: [] });
  });

  it('two groups of alternatives are two points', () => {
    const degree = (id: string) =>
      fact.need({ test: 'education', level: 'master', field: id }, 'required', id);
    const p: Post = {
      ...post(['A or B, and C or D.', degree('A'), degree('B'), degree('C'), degree('D')]),
      groups: [
        { id: 'g1', op: 'any', strength: 'required', members: ['A', 'B'] },
        { id: 'g2', op: 'any', strength: 'required', members: ['C', 'D'] },
      ],
    };
    const r = judge(p);
    const points = r.sources[0]!.findings.filter((f) => f.code === 'no_alternative_met').map(
      pointOf,
    );
    expect(new Set(points).size).toBe(2);
    expect(effective(r, [waive(points[0]!)], on).action).toBe('review');
  });

  it('two figures over one limit, or two duties of one kind, are two points', () => {
    const who = profile({
      preferences: [
        ...profile().preferences,
        { ...known, id: 'h', kind: 'workload', what: 'peak_hours', limit: 50, beyond: 'review' },
        { ...known, id: 'o', kind: 'presence', what: 'office', when_required: 'review' },
      ],
    });
    const visit = {
      kind: 'presence',
      what: 'offsite',
      obligation: 'required',
      cadence: 'once',
    } as const;
    const offsite = profile({
      preferences: [
        ...profile().preferences,
        { ...known, id: 'v', kind: 'presence', what: 'offsite', when_required: 'review' },
      ],
    });
    for (const [p, items] of [
      [
        post(
          ['55 hours.', fact.load('peak_hours', 55)],
          ['90 hours.', fact.load('peak_hours', 90)],
        ),
        who,
      ],
      [post(['Offsite in spring.', visit], ['Offsite in fall.', visit]), offsite],
    ] as const) {
      const r = judge(p, { items });
      const points = r.sources[0]!.findings.filter((f) => f.effect === 'owner_choice').map(pointOf);
      expect(new Set(points).size).toBe(2);
      expect(effective(r, [waive(points[0]!)], on).action).toBe('review');
      expect(effective(r, [waive(...points)], on).action).toBe('continue');
    }
  });

  it('decisions about two organizations are two points', () => {
    const hold = (id: string, organization: string) => ({
      ...known,
      id,
      kind: 'precedent',
      organization,
      division: null,
      decision: 'hold',
      topic: 'conduct',
      rationale: 'x',
      effective_from: '2026-01-01',
      expires_on: null,
    });
    const who = profile({
      employers: [hold('e1', 'Juniper Example'), hold('e2', 'Alder Example')],
    });
    const r = judge(
      post(['Client: Alder Example', { kind: 'party', role: 'end_client', name: 'Alder Example' }]),
      { items: who },
    );
    const points = r.sources[0]!.findings.filter((f) => f.dimension === 'principles').map(pointOf);
    expect(new Set(points).size).toBe(2);
    expect(effective(r, [waive(points[0]!)], on).action).toBe('review');
  });
});

describe('suggested pay for everywhere but a place', () => {
  const items = profile({
    preferences: [
      ...profile().preferences,
      {
        ...known,
        id: 'min',
        kind: 'compensation',
        channel: 'any',
        arrangement: 'any',
        employer: null,
        minimum: { amount: '150000', currency: 'USD' },
        basis: 'base',
        period: 'year',
      },
    ],
  });
  /** Accepts the parser's pay facts unchanged, as the owner could. */
  const accepted = (...lines: string[]) => {
    const p = post(...lines);
    const { supplied, extraction } = build(p);
    const pay = parsePosting(supplied.text)
      .annotations.filter((a) => a.kind === 'pay')
      .map((a, i) => ({ ...a, id: `pay-${i}` }));
    expect(pay).toHaveLength(lines.length);
    const r = judge(
      { ...p, over: { annotations: [...extraction.annotations, ...pay] } },
      { items },
    );
    return r.sources[0]!.findings.filter((f) => f.dimension === 'compensation').map((f) => f.code);
  };

  it.each(
    [
      'Outside Ohio: max $200,000',
      'All states except Ohio: max $200,000',
      'US excluding Ohio: max $200,000',
      'Not in Ohio: max $200,000',
      'Max $200,000 outside Ohio',
      'Max $200,000 (all states but Ohio)',
      'All other states: max $200,000',
      'Tier 1: max $200,000',
      'Canada: max $200,000',
      'California max $200,000, Ohio max $100,000',
    ].map((l) => [l.replaceAll('$', 'USD '), l]),
  )('never meets the minimum at home: %s', (_n, elsewhere) => {
    const home = 'Ohio: max $100,000';
    for (const lines of [[elsewhere], [home, elsewhere], [elsewhere, home]]) {
      expect(accepted(...lines)).not.toContain('reaches_minimum');
    }
  });

  it.each(
    [
      'Ohio: max $200,000',
      'Max $200,000 in Ohio',
      'Base salary range: up to $200,000',
      'Up to $200,000, not negotiable',
      'The base salary for this role is $200,000 plus equity and benefits.',
      'Max $200,000 nationwide',
      'Max $200,000 in the U.S.',
      'Fully remote in Ohio. Max $200,000.',
    ].map((l) => [l.replaceAll('$', 'USD '), l]),
  )('a figure that does apply still does: %s', (_n, line) => {
    expect(accepted(line)).toEqual(['reaches_minimum']);
  });

  it('keeps the words that limit it, however long', () => {
    const place = (line: string) => {
      const a = parsePosting(`Engineer\n${line}`).annotations.find((q) => q.kind === 'pay');
      return a?.kind === 'pay' ? a.location : undefined;
    };
    expect(place('Outside Ohio: max $200,000')).toBe('Outside Ohio');
    expect(place(`Ohio ${'x '.repeat(150)} excluded: max $200,000`)).toBe('Not clear: OH');
  });

  it('remote work outside a state is not remote work in it', () => {
    const rule = (line: string) => {
      const a = parsePosting(`Engineer\n${line}`).annotations.find((q) => q.kind === 'location');
      return a?.kind === 'location' ? a.residence : undefined;
    };
    expect(rule('Remote, outside Ohio')).toEqual({ rule: 'except', states: ['OH'] });
    expect(rule('Remote everywhere but Ohio')).toEqual({ rule: 'except', states: ['OH'] });
    expect(rule('Fully remote in Ohio')).toEqual({ rule: 'including', states: ['OH'] });
  });
});

describe('a suggested place counts only where the line says so plainly', () => {
  const items = profile({
    preferences: [
      ...profile().preferences,
      {
        ...known,
        id: 'min',
        kind: 'compensation',
        channel: 'any',
        arrangement: 'any',
        employer: null,
        minimum: { amount: '150000', currency: 'USD' },
        basis: 'base',
        period: 'year',
      },
    ],
  });
  /** Judges a listing with every location and pay fact as the parser suggested it. */
  const suggested = (lines: Line[], more: string[]) => {
    const p: Post = { lines: [...lines, ...more] };
    const { supplied, extraction } = build(p);
    const facts = parsePosting(supplied.text)
      .annotations.filter((a) => a.kind === 'pay' || (a.kind === 'location' && !lines[2]))
      .map((a, i) => ({ ...a, id: `s-${i}` }));
    expect(facts.length).toBeGreaterThan(0);
    const annotations = [...extraction.annotations, ...facts];
    return judge({ ...p, over: { annotations } }, { items });
  };
  const alone = GOOD.slice(0, 2);
  const pay = (line: string) => {
    const r = suggested(GOOD, [line]);
    return [
      r.action,
      ...r.sources[0]!.findings.filter((f) => f.dimension === 'compensation').map((f) => f.code),
    ].join(' ');
  };

  const cases: ((n: string) => string)[] = [
    (n) => `Canada: max ${n}`,
    (n) => `Max ${n} in Canada`,
    (n) => `Max ${n} (Canada)`,
    (n) => `Max ${n}, Toronto`,
    (n) => `In Canada, max ${n}`,
    (n) => `Max ${n} for Tier 2`,
    (n) => `Max ${n} for San Francisco hires`,
    (n) => `Max ${n}. This applies in Canada.`,
    (n) => `Max ${n} in Canada. Remote in Ohio.`,
    (n) => `Max ${n} in California`,
    (n) => `Max ${n} outside Ohio`,
    (n) => `OR: max ${n}`,
  ];
  it.each(cases.map((of) => [of('N'), of] as const))(
    'pay for elsewhere settles nothing, below or above the minimum: %s',
    (_n, of) => {
      expect(pay(of('$100,000'))).toBe('continue pay_location_unclear');
      expect(pay(of('$200,000'))).toBe('continue pay_location_unclear');
    },
  );
  it('pay without a place, or at home, still settles it', () => {
    for (const of of [
      (n: string) => `Max ${n}`,
      (n: string) => `Max ${n} in Ohio`,
      (n: string) => `Ohio: max ${n}`,
      (n: string) => `Max ${n} in Columbus, OH. Canada: max $1.`,
    ]) {
      expect(pay(of('$100,000'))).toBe('reject below_minimum');
      expect(pay(of('$200,000'))).toBe('continue reaches_minimum');
    }
  });

  const place = (line: string) => {
    const a = parsePosting(`Engineer\n${line}`).annotations.find((q) => q.kind === 'location');
    return a?.kind === 'location' ? [a.mode, a.residence.rule] : undefined;
  };
  it.each([
    ['Remote nationwide. Max N outside Ohio.', 'anywhere_us'],
    ['Remote only in Ohio. No work outside Ohio.', 'only'],
    ['Remote in Ohio, up to N.', 'including'],
    ['Remote nationwide, max N outside Ohio', 'anywhere_us'],
    ['Outside Ohio, max N. Fully remote.', 'unspecified'],
    ['Remote, including outside Ohio', 'unspecified'],
    ['Remote. Work outside Ohio is permitted.', 'unspecified'],
    ['Remote, not in Ohio office', 'unspecified'],
    ['Remote in Ohio, not in Texas', 'unspecified'],
    ['Remote but Ohio residents only', 'unspecified'],
    ['Remote, no hybrid. Ohio residents are eligible.', 'including'],
  ])('an eligible resident is never excluded: %s', (line, rule) => {
    const text = line.replace('N', '$200,000');
    expect(place(text)).toEqual(['remote', rule]);
    expect(suggested(alone, [text]).action).not.toBe('reject');
  });
  it.each([
    'Remote except Ohio',
    'Remote nationwide except Ohio.',
    'Remote nationwide. Not available in Ohio.',
    'Fully remote. Ohio residents are not eligible.',
    'Remote, excluding Texas and Ohio',
    'Remote in the U.S. except Ohio, Texas, and New York',
    'Remote, not available in Ohio at this time',
    'Remote, outside Ohio',
  ])('a real exclusion still rejects: %s', (line) => {
    expect(place(line)).toEqual(['remote', 'except']);
    const r = suggested(alone, [line]);
    expect([r.action, r.sources[0]!.screening!.reasons.map((q) => q.code)]).toEqual([
      'reject',
      ['remote'],
    ]);
  });
  it('a mode is not read from words that rule it out', () => {
    expect(place('Fully remote, no on-site work')?.[0]).toBe('remote');
    expect(place('Remote, on-site twice a year')?.[0]).toBe('unspecified');
    expect(place('Hybrid, two days remote')?.[0]).toBe('hybrid');
    expect(place('On-site in Ohio')?.[0]).toBe('onsite');
  });
});
