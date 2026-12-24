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
  const suggested = (lines: Line[], more: string[], who = items) => {
    const p: Post = { lines: [...lines, ...more] };
    const { supplied, extraction } = build(p);
    const facts = parsePosting(supplied.text)
      .annotations.filter((a) => a.kind === 'pay' || (a.kind === 'location' && !lines[2]))
      .map((a, i) => ({ ...a, id: `s-${i}` }));
    expect(facts.length).toBeGreaterThan(0);
    const annotations = [...extraction.annotations, ...facts];
    const ignored = extraction.ignored.filter((r) => r.end > r.start);
    return judge({ ...p, over: { annotations, ignored } }, { items: who });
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
    ['Remote nationwide. Max PAY outside Ohio.', 'anywhere_us'],
    ['Remote only in Ohio. No work outside Ohio.', 'only'],
    ['Remote in Ohio, up to PAY.', 'including'],
    ['Remote nationwide, max PAY outside Ohio', 'anywhere_us'],
    ['Outside Ohio, max PAY. Fully remote.', 'unspecified'],
    ['Remote, including outside Ohio', 'unspecified'],
    ['Remote. Work outside Ohio is permitted.', 'unspecified'],
    ['Remote, not in Ohio office', 'unspecified'],
    ['Remote in Ohio, not in Texas', 'unspecified'],
    ['Remote but Ohio residents only', 'only'],
    ['Remote, no hybrid. Ohio residents are eligible.', 'including'],
  ])('an eligible resident is never excluded: %s', (line, rule) => {
    const text = line.replace('PAY', '$200,000');
    // Where the place is open, the way of working may be left open with it.
    expect(place(text)?.[1]).toBe(rule);
    expect(place(text)?.[0]).toMatch(
      rule === 'unspecified' ? /^(remote|unspecified)$/ : /^remote$/,
    );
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

  const verdict = (...lines: string[]) => {
    const r = suggested(alone, lines);
    return [r.action, ...r.sources[0]!.screening!.reasons.map((q) => q.code)].join(' ');
  };
  it.each([
    'Remote nationwide. Except Ohio.',
    'Remote nationwide. Ohio is excluded.',
    'Remote nationwide; except Ohio',
    'Ohio is excluded. Remote nationwide.',
    'Remote nationwide. Excluding Texas and Ohio.',
  ])('an exclusion in its own sentence still rejects: %s', (line) => {
    expect(place(line)).toEqual(['remote', 'except']);
    expect(verdict(line)).toBe('reject remote');
  });
  it.each([
    [['Remote nationwide. Max PAY. Except Ohio.']],
    [['Remote nationwide, max PAY, except Ohio']],
    [['Remote nationwide. Some states are excluded.']],
    [['Remote nationwide. Not Ohio.']],
    [['Remote nationwide', 'Except Ohio.']],
    [['Ohio is excluded.', 'Remote nationwide']],
    [['Remote nationwide', 'Certain states are excluded.']],
    [['Remote nationwide', 'Remote. Not Ohio.']],
    [['Remote nationwide', 'Max PAY. Ohio residents are not eligible.']],
  ])('a restriction of uncertain scope never clears: %j', (lines) => {
    const r = verdict(...lines.map((l) => l.replace('PAY', '$200,000')));
    expect(r).toBe('review remote_unconfirmed');
  });
  it('a restriction on pay alone, or on something else, does not touch residence', () => {
    expect(verdict('Remote nationwide. Max $200,000 outside Ohio.')).toBe('continue');
    expect(verdict('Remote nationwide', 'Outside Ohio: max $200,000')).toBe('continue');
    expect(verdict('Remote nationwide. No visa sponsorship.')).toBe('continue');
    expect(
      verdict('Remote nationwide', 'Must be authorized to work in the United States, no sponsor'),
    ).toBe('continue');
  });

  it.each(
    [
      (n: string) => `Remote in Ohio, max ${n} in California`,
      (n: string) => `Remote in Ohio, max ${n} in Canada`,
      (n: string) => `Remote in Ohio, Canada max ${n}`,
      (n: string) => `Max ${n} in Canada, remote in Ohio`,
      (n: string) => `Remote in Ohio and Texas, max ${n} in Texas`,
      (n: string) => `Remote in Ohio. Max ${n}. Applies in California.`,
    ].map((of) => [of('N'), of] as const),
  )('the place of work is not the place of the pay: %s', (_n, of) => {
    expect(pay(of('$100,000'))).toBe('continue pay_location_unclear');
    expect(pay(of('$200,000'))).toBe('continue pay_location_unclear');
  });
  it('one place for both, or none, still settles the pay', () => {
    for (const of of [
      (n: string) => `Remote in Ohio, max ${n}`,
      (n: string) => `Remote in Ohio, max ${n} in Ohio`,
      (n: string) => `Ohio and California: max ${n}`,
      (n: string) => `Ohio residents only: max ${n}`,
      (n: string) => `Remote, max ${n}`,
    ]) {
      expect(pay(of('$100,000'))).toBe('reject below_minimum');
      expect(pay(of('$200,000'))).toBe('continue reaches_minimum');
    }
  });

  it.each([
    'This role is not remote.',
    'Remote is not available.',
    'Remote work is not an option.',
    "Remote work isn't possible.",
    'We do not offer remote work.',
    'You cannot work remotely.',
    'Not remote or hybrid.',
    'Remote or hybrid is not available.',
    'Remote and hybrid are not available.',
    'Non-remote.',
    'Remote: no.',
    'Remote? No.',
    'Remote work is no longer offered.',
    'Remote work is off the table.',
    'Zero remote work.',
    'Is this remote? Unfortunately not.',
  ])('a denied remote option never clears: %s', (denied) => {
    for (const lines of [
      [`${denied} Ohio residents are eligible.`],
      [`Remote in Ohio. ${denied}`],
      ['Remote in Ohio', denied],
    ]) {
      expect(verdict(...lines), lines.join(' / ')).toBe('review remote_unconfirmed');
    }
  });
  it.each([
    'Hybrid is not available.',
    "Hybrid isn't offered.",
    'Hybrid work is not an option.',
    'On-site work is not required.',
    'No on-site work.',
    'Not hybrid or on-site.',
    'This is not a hybrid role.',
    'You are not required to work on-site.',
  ])('a denied hybrid or on-site option leaves a remote offer alone: %s', (denied) => {
    expect(verdict(`Remote in Ohio. ${denied}`)).toBe('continue');
    expect(verdict(`${denied} Remote in Ohio.`)).toBe('continue');
    expect(verdict('Remote in Ohio', denied)).toBe('continue');
  });
  it.each([
    'No on-site work for the first 90 days.',
    'Not hybrid until March.',
    'Hybrid schedule is not flexible.',
    'Hybrid is optional.',
    'Hybrid was considered.',
  ])('a denial with conditions is left to the reader: %s', (denied) => {
    expect(verdict(`Remote in Ohio. ${denied}`)).toBe('review remote_unconfirmed');
    expect(verdict('Remote in Ohio', denied)).toBe('review remote_unconfirmed');
  });
  it.each([
    'Remote work is available in Ohio.',
    'This remote role is open to Ohio residents.',
    'Remote positions are available. Ohio residents are eligible.',
    'Fully remote and not hybrid. Ohio residents are eligible.',
  ])('a plain remote offer still clears: %s', (line) => {
    expect(verdict(line)).toBe('continue');
  });
  it('a very long line is left to the reader, without a long wait', () => {
    const started = performance.now();
    expect(place(`Remote in Ohio ${'remote '.repeat(70_000)}`)?.[0]).toBe('unspecified');
    expect(performance.now() - started).toBeLessThan(5000);
  });
  it('a role that is hybrid or on-site still rejects', () => {
    for (const line of [
      'Hybrid in Ohio',
      'Hybrid, not remote',
      'This role is not remote. It is hybrid in Ohio.',
      'Not remote; on-site in Ohio.',
    ]) {
      expect(verdict(line), line).toBe('reject remote');
    }
  });

  /** The same sentences on one line, on two, and with a blank line between. */
  const joins = [' ', '\n', '\n\n'];
  const each = (parts: string[], of: (lines: string[]) => string) => [
    ...new Set(joins.map((j) => of(parts.join(j).split('\n')))),
  ];

  it.each([
    'Must reside in California.',
    'Must live in Texas.',
    'Candidates must be located in California.',
    'You need to be in California.',
    'California.',
    'Must reside in Canada.',
  ])('a required place conflicts with nationwide, however it is separated: %s', (must) => {
    expect(each(['Remote nationwide.', must], (l) => verdict(...l))).toEqual([
      'review remote_unconfirmed',
    ]);
    expect(verdict('Remote nationwide', 'Company: Juniper Example', must)).toBe(
      'review remote_unconfirmed',
    );
  });

  it.each([
    'Hybrid or fully remote in Ohio',
    'Remote or hybrid in Ohio',
    'Remote in Ohio. Hybrid cloud experience required.',
    'Remote in Ohio. Some hybrid roles exist.',
    'Hybrid cloud experience required.',
    'Hybrid available in Ohio',
  ])('attendance that is not plainly required is left to the reader: %s', (line) => {
    expect(each(line.split(/(?<=\.) /), (l) => verdict(...l))).toEqual([
      'review remote_unconfirmed',
    ]);
  });
  it('a hybrid role with a remote option on another line is left to the reader', () => {
    expect(verdict('Hybrid in Ohio', 'Fully remote is also an option.')).toBe(
      'review remote_unconfirmed',
    );
  });

  it.each([
    ['Remote in Ohio for the first 90 days.'],
    ['Remote in Ohio until March.'],
    ['Remote in Ohio during probation'],
    ['Remote in Ohio, then we will see'],
    ['Remote in Ohio.', 'Until March.'],
    ['Remote in Ohio.', 'This ends in March.'],
    ['For the first 90 days:', 'Remote in Ohio.'],
  ])('remote work with anything unread around it is not confirmed: %s %s', (...parts) => {
    expect(each(parts.filter(Boolean), (l) => verdict(...l))).toEqual([
      'review remote_unconfirmed',
    ]);
  });
  it('an unconditional remote offer still clears', () => {
    for (const line of ['Remote in Ohio', 'Fully remote in Ohio.', 'Location: Remote in Ohio']) {
      expect(verdict(line), line).toBe('continue');
      expect(verdict(line, 'Requirements', '5+ years of Haskell'), line).toBe('continue');
      expect(verdict(line, '$160,000 - $180,000'), line).toBe('continue');
    }
  });

  const paid = (...lines: string[]) =>
    suggested(GOOD, lines)
      .sources[0]!.findings.filter((f) => f.dimension === 'compensation')
      .map((f) => f.code)
      .join();
  it.each([
    [['Max N.', 'Applies in Canada.']],
    [['Max N.', 'Applies in California.']],
    [['California:', 'Max N']],
    [['Canada', 'Max N']],
    [['California', 'Compensation', 'Max N']],
    [['Max N.', 'Full time.', 'Canada only.']],
    [['Max N.', 'We are in Canada.']],
    [['Max N in Ohio.', 'Applies in Canada.']],
    [['Max N', 'Company: Alder Example', 'Pay shown is for Canada.']],
  ])('text beside a figure may limit it, on its line or not: %j', (parts) => {
    for (const n of ['$100,000', '$200,000']) {
      expect(
        each(
          parts.map((l) => l.replace('N', n)),
          (l) => paid(...l),
        ),
        n,
      ).toEqual(['pay_location_unclear']);
    }
  });
  it('a figure with nothing unread beside it still settles the pay', () => {
    for (const lines of [
      ['Max N'],
      ['Compensation', 'Max N', 'Requirements', '5+ years of Haskell'],
      ['Base salary:', 'Max N', '', 'Full time'],
      ['Remote in Ohio', 'Max N'],
    ]) {
      const of = (n: string) => paid(...lines.map((l) => l.replace('N', n)));
      expect(of('$100,000')).toBe('below_minimum');
      expect(of('$200,000')).toBe('reaches_minimum');
    }
  });

  /** The whole decision, with every location and pay fact as suggested. */
  const whole = (...lines: string[]) => {
    const r = suggested(alone, lines);
    const pays = r.sources[0]!.findings.filter((f) => f.dimension === 'compensation');
    return [verdict(...lines), ...pays.map((f) => f.code)].join(' + ');
  };
  const everyJoin = (parts: string[]) => each(parts, (l) => whole(...l));

  it.each(
    [
      [['Max $100,000.', 'Ohio: max $200,000.'], 'continue + reaches_minimum'],
      [['Ohio: max $200,000.', 'Max $100,000.'], 'continue + reaches_minimum'],
      [['Max $200,000.', 'Ohio: max $100,000.'], 'continue + pay_location_unclear'],
      [['Max $100,000.', 'California: max $200,000.'], 'reject + below_minimum'],
      [['Up to $100,000 or $200,000.'], 'continue + pay_location_unclear'],
      [['Max $100,000.', 'Up to 200,000.'], 'continue + pay_location_unclear'],
      [['$160,000 - $200,000'], 'continue + reaches_minimum'],
    ].map(
      ([p, e]) =>
        [(p as string[]).join(' ').replaceAll('$', 'USD '), p as string[], e as string] as const,
    ),
  )('every figure counts, however they are separated: %s', (_n, parts, expected) => {
    const got = each(parts, (l) => whole('Remote in Ohio', ...l));
    expect(got).toEqual([expected]);
  });
  it('words that say how pay is counted are not lost at a line break', () => {
    for (const label of ['Total compensation:', 'Hourly:', 'OTE:']) {
      for (const got of everyJoin(['Remote in Ohio.', label, '$200,000'])) {
        expect(got).toMatch(/^continue \+ pay_(location_unclear|not_comparable)$/);
      }
    }
  });
  it('two figures on one line are two facts, each citing its own words', () => {
    const line = 'Max $100,000. Ohio: max $200,000.';
    const text = `Engineer\n${line}`;
    const found = parsePosting(text).annotations.filter((a) => a.kind === 'pay');
    expect(found.map((a) => [a.location, a.max])).toEqual([
      [null, '100000'],
      ['OH', '200000'],
    ]);
    expect(found.map((a) => a.evidence.map((r) => text.slice(r.start, r.end)))).toEqual([
      ['Max $100,000.'],
      ['Ohio: max $200,000.'],
    ]);
  });

  it.each([
    'Must be based in California, max $200,000.',
    'Must be based in California; max $200,000.',
    'Max $200,000, must be based in California.',
    'Must be in Canada, max $200,000',
    'California residents only: max $200,000',
    'Max $200,000 - California only',
    'Relocation to Texas, max $200,000',
    'Max $200,000 for candidates based in Texas',
  ])('pay on the same line does not hide where one must live: %s', (line) => {
    expect(each(['Remote nationwide.', line], (l) => verdict(...l))).toEqual([
      'review remote_unconfirmed',
    ]);
  });
  it.each([
    [['California: max $200,000']],
    [['California:', 'Max $200,000']],
    [['Canada:', 'Max $200,000']],
    [['In Canada, max $200,000']],
    [['Max $200,000 in California']],
    [['Max $200,000 in California, based on experience']],
    [['Max $200,000.', 'Applies in Canada.']],
  ])('where pay applies says nothing about who may live where: %j', (parts) => {
    for (const offer of ['Remote in Ohio', 'Remote nationwide']) {
      expect(everyJoin([`${offer}.`, ...parts]), offer).toEqual([
        'continue + pay_location_unclear',
      ]);
    }
  });

  it.each([
    ['Location: Remote in Ohio.', 'Fully remote.'],
    ['Fully remote.', 'Location: Remote in Ohio.'],
    ['Remote in Ohio.', 'Full time.', 'Fully remote.'],
  ])('a limit on one offer holds for every other: %s %s', (...offers) => {
    const parts = offers.filter((o) => typeof o === 'string');
    expect(everyJoin(parts)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^continue/)]) as string[],
    );
    expect(everyJoin([...parts, 'This ends in March.'])).toEqual([
      expect.stringMatching(/^review remote_unconfirmed/),
    ]);
    expect(everyJoin(['For the first 90 days:', ...parts])).toEqual([
      expect.stringMatching(/^review remote_unconfirmed/),
    ]);
  });

  it.each(['This is optional.', 'Only for some teams.', 'Remote is fine too.'])(
    'attendance with anything unread beside it is not mandatory: %s',
    (after) => {
      for (const offer of ['Hybrid in Ohio.', 'On-site in Ohio.']) {
        expect(each([offer, after], (l) => verdict(...l))).toEqual(['review remote_unconfirmed']);
      }
    },
  );
  it('plain attendance still rejects', () => {
    for (const parts of [
      ['Hybrid in Ohio.'],
      ['Hybrid in Ohio.', 'We make paper.'],
      ['On-site in Ohio.', 'Max $200,000.'],
      ['Not remote.', 'Hybrid in Ohio.'],
      ['Hybrid is required.', '5+ years of Haskell'],
    ]) {
      expect(
        each(parts, (l) => verdict(...l)),
        parts.join(),
      ).toEqual(['reject remote']);
    }
  });

  it('a heading names a pay area only when a figure under it has no place of its own', () => {
    expect(verdict('California:', 'Remote nationwide.', 'Ohio: max $200,000.')).toBe(
      'review remote_unconfirmed',
    );
    expect(whole('Remote in Ohio', 'California:', 'We make paper.', 'Max $100,000')).toMatch(
      /pay_location_unclear$/,
    );
    expect(whole('Remote in Ohio', 'California:', 'Max $100,000')).toBe(
      'continue + pay_location_unclear',
    );
  });
  it('no line break decides anything, in any order of these sentences', () => {
    const said = [
      'Remote in Ohio.',
      'Remote nationwide.',
      'Fully remote.',
      'Hybrid in Ohio.',
      'Hybrid is not available.',
      'Not remote.',
      'Except Ohio.',
      'Must be based in California.',
      'Ohio residents are eligible.',
      'Max $100,000.',
      'Ohio: max $200,000.',
      'Must live in Texas, max $200,000.',
      'Applies in Canada.',
      'This ends in March.',
      'We make paper.',
      'Full time.',
    ];
    const unread = ['This ends in March.', 'Must be based in California.', 'Not remote.'];
    const wrong: string[] = [];
    /** What is decided about the work, and about the pay once the work is not turned down. */
    const decided = (l: string[]) => {
      const { supplied } = build({ lines: [...alone, ...l] });
      const kinds = parsePosting(supplied.text).annotations.map((a) => a.kind);
      if (!kinds.includes('pay') && !kinds.includes('location')) return null;
      const source = suggested(alone, l).sources[0]!;
      const work = source.screening!.reasons.map((q) => q.code).join() || 'clear';
      const pays = source.findings.filter((f) => f.dimension === 'compensation');
      return [work, pays.map((f) => f.code).join()];
    };
    const open = ['remote_unconfirmed', 'pay_location_unclear'];
    for (const a of said) {
      for (const b of said) {
        for (const c of said) {
          if (a === b || b === c || a === c) continue;
          const joined = decided([[a, b, c].join(' ')]);
          const split = decided([a, b, c]);
          if (!joined || !split) continue;
          [0, 1].forEach((i) => {
            if (joined[i] && split[i] && split[i] !== joined[i] && split[i] !== open[i]) {
              wrong.push(`${a} | ${b} | ${c}: ${joined[i]} became ${split[i]}`);
            }
          });
          // Next to the only offer, any of these leaves the work open however it is written.
          if (a.startsWith('Remote') && unread.includes(b)) {
            for (const d of [joined, split]) {
              if (d[0] === 'clear') wrong.push(`${a} | ${b} | ${c}: cleared`);
            }
          }
        }
      }
    }
    expect(wrong).toEqual([]);
    // Thousands of orderings, on a machine that may be busy with the other suites.
  }, 60_000);

  const named = <T extends string | readonly string[]>(cases: T[]) =>
    cases.map((c) => [[c].flat().join(' ').replaceAll('$', 'USD '), c] as const);
  const reads = (parts: string[]) => everyJoin(['Remote in Ohio.', ...parts]);

  it('a hiring exclusion beside pay is never lost, whatever joins them', () => {
    for (const rule of [
      'Not hiring in Ohio',
      'Not available in Ohio',
      'We are not hiring in Ohio',
      'No hiring in Ohio',
      'New hires not in Ohio',
      'Position not offered in Ohio',
      'Employees in California',
      'Hiring in Canada',
    ]) {
      for (const pay of ['max $200,000', 'base salary $200,000']) {
        for (const line of [
          `${rule}, ${pay}.`,
          `${rule}; ${pay}.`,
          `${rule} - ${pay}.`,
          `${rule}: ${pay}.`,
          `${rule}. ${pay}.`,
          `${pay}, ${rule}.`,
          `${pay} (${rule}).`,
        ]) {
          for (const got of each(['Remote nationwide.', line], (l) => verdict(...l))) {
            expect(got, line).not.toBe('continue');
          }
        }
      }
    }
    expect(verdict('Remote nationwide. Not hiring in Ohio; max $200,000.')).toBe('reject remote');
    for (const line of ['Max $200,000 outside Ohio', 'Salary outside Ohio: $200,000']) {
      expect(whole('Remote nationwide', line)).toBe('continue + pay_location_unclear');
    }
  });

  it.each(
    named([
      'Equity: $200,000.',
      'Equity up to $200,000.',
      'Signing bonus up to $10,000.',
      '$10,000 signing bonus.',
      'Annual bonus target $200,000.',
      'Stock: $200,000 per year.',
      'Benefits up to $5,000.',
      'Additional $200,000 in stock.',
      'Health insurance up to $10,000.',
      'Discretionary budget max $5,000.',
      'Total bonus up to $10,000.',
    ]),
  )('an award is not base pay, alone or beside it: %s', (_n, award) => {
    // On its own there is no base pay to compare.
    expect(reads([award])).toEqual(['continue + pay_not_comparable']);
    for (const [base, expected] of [
      ['Base salary max $100,000.', 'reject + below_minimum'],
      ['Base salary $160,000 - $200,000.', 'continue + reaches_minimum'],
    ] as const) {
      expect(reads([base, award])).toEqual([expected]);
      expect(reads([award, base])).toEqual([expected]);
    }
  });
  it.each(
    named([
      ['Equity:', '$200,000'],
      ['Signing bonus.', 'Up to $10,000.'],
      ['Up to $10,000.', 'Signing bonus.'],
      ['Bonus', '$200,000'],
      ['$200,000 including bonus.'],
      ['Base salary plus bonus: $200,000.'],
      ['Compensation package up to $100,000.'],
      ['$200,000, bonus included.'],
      ['Total compensation up to $200,000.'],
    ]),
  )('a figure that may hold more than base pay settles nothing: %s', (_n, parts) => {
    for (const got of reads([...parts])) {
      expect(got).toMatch(/^continue \+ pay_(not_comparable|location_unclear)$/);
    }
  });
  it.each(
    named([
      '$200,000 plus equity and benefits.',
      'Base salary $200,000, plus a signing bonus.',
      '$200,000 base, bonus and stock.',
      '$160,000 to $200,000 plus 401(k).',
    ]),
  )('base pay with awards named beside it is still base pay: %s', (_n, line) => {
    expect(reads([line])).toEqual(['continue + reaches_minimum']);
  });

  it('a second amount is seen however it is written', () => {
    for (const second of ['200,000', '200000', '200k', '200 k', '200,000.00', '9000']) {
      for (const parts of [
        ['Max $100,000.', `Up to ${second} USD.`],
        [`Up to ${second} USD.`, 'Max $100,000.'],
        [`Max $100,000 or ${second} USD.`],
        [`${second} USD or max $100,000.`],
        ['Max $100,000.', second],
      ]) {
        expect(reads(parts), parts.join(' ')).toEqual(['continue + pay_location_unclear']);
      }
    }
    expect(reads(['$50 per hour or 60 per hour.'])[0]).not.toMatch(/minimum/);
    for (const range of ['$160,000 - 200,000', '$160000-$200000', '$160k to 200k']) {
      expect(reads([range]), range).toEqual(['continue + reaches_minimum']);
    }
  });

  it('a figure is yearly only when it says so or could be', () => {
    for (const line of ['Max $65.', 'Pay up to $2,000.', '$500 daily.', 'Max $500 per day.']) {
      expect(reads([line])[0], line).toMatch(/^continue \+ pay_(not_comparable|location_unclear)$/);
    }
    expect(reads(['Max $2,000 per year.'])).toEqual(['reject + below_minimum']);
    expect(reads(['Max $100,000.'])).toEqual(['reject + below_minimum']);
  });

  it('a label says what an amount is, wherever it stands', () => {
    const base = 'Base salary max $100,000.';
    for (const kind of ['equity', 'stock', 'signing bonus', 'annual bonus']) {
      for (const label of [
        `(${kind})`,
        `[${kind}]`,
        `- ${kind}`,
        `– ${kind}`,
        `/ ${kind}`,
        `in ${kind}`,
        `per year (${kind})`,
        `(target ${kind})`,
      ]) {
        const [high, low] = [`$200,000 ${label}.`, `Up to $25,000 ${label}.`];
        expect(reads([base, high]), high).toEqual(['reject + below_minimum']);
        expect(reads([high, base]), high).toEqual(['reject + below_minimum']);
        expect(reads([high]), high).toEqual(['continue + pay_not_comparable']);
        expect(reads([low]), low).toEqual(['continue + pay_not_comparable']);
      }
      // Not plainly a label, and not plainly something extra.
      for (const line of [`Max $100,000, ${kind}.`, `Max $200,000+ ${kind}.`]) {
        expect(reads([line])[0], line).toMatch(
          /^continue \+ pay_(not_comparable|location_unclear)$/,
        );
      }
      for (const extra of [
        `(plus ${kind})`,
        `plus ${kind}`,
        `+ ${kind}`,
        `and ${kind}`,
        `(and ${kind})`,
        `plus 401(k) and ${kind}`,
      ]) {
        const line = `Base salary up to $100,000 ${extra}.`;
        expect(reads([line]), line).toEqual(['reject + below_minimum']);
        expect(reads([`Up to $200,000 ${extra}.`]), extra).toEqual(['continue + reaches_minimum']);
      }
    }
  });
  it('a yearly award is suggested as what it is, and one of no stated period is not', () => {
    const pays = (line: string) =>
      parsePosting(`Engineer\n${line}`).annotations.flatMap((a) =>
        a.kind === 'pay' ? [[a.basis, a.period, a.max ?? a.min]] : [],
      );
    expect(pays('Annual bonus up to $20,000.')).toEqual([['variable', 'year', '20000']]);
    expect(pays('$200,000 per year (equity).')).toEqual([['equity', 'year', '200000']]);
    expect(pays('Signing bonus up to $20,000.')).toEqual([]);
    expect(pays('$200,000 (stock).')).toEqual([]);
    expect(pays('Bonus and equity up to $50,000 per year.')).toEqual([]);
  });
  it('401k is a plan only where it can be nothing else', () => {
    for (const parts of [
      ['Max $100,000.', 'Up to 401k USD.'],
      ['Max $100,000 or 401k USD.'],
      ['Max $100,000.', 'USD 401k.'],
      ['Max $100,000, 401k USD.'],
      ['Max $100,000.', 'Max 401k.'],
      ['Max $100,000 or 401k.'],
      ['Max $100,000.', '401k per year.'],
    ]) {
      expect(reads(parts), parts.join(' ')).toEqual(['continue + pay_location_unclear']);
    }
    for (const plan of ['plus 401(k)', 'plus 401k', 'and 401(k)', 'plus dental, 401k']) {
      expect(reads([`Max $100,000 ${plan}.`]), plan).toEqual(['reject + below_minimum']);
      expect(reads([`Max $200,000 ${plan}.`]), plan).toEqual(['continue + reaches_minimum']);
    }
  });

  const facts = (line: string) =>
    parsePosting(`Engineer\n${line}`).annotations.flatMap((a) =>
      a.kind === 'pay' ? [`${a.basis} ${a.max ?? a.min} ${a.period}`] : [],
    );
  it('how often pay is paid out is not the period it covers', () => {
    for (const often of [
      'paid monthly',
      'paid weekly',
      'paid out monthly',
      'paid biweekly',
      'paid twice a month',
      'paid twice monthly',
      'paid every month',
      'payable in monthly installments',
      'with monthly payments',
    ]) {
      for (const line of [
        `Base salary up to $100,000 per year, ${often}.`,
        `Base salary up to $100,000 per year ${often}.`,
        `Base salary up to $100,000 per year (${often}).`,
        `Annual base salary up to $100,000, ${often}.`,
        `Base salary up to $100,000 per annum, ${often}.`,
      ]) {
        expect(facts(line), line).toEqual(['base 100000 year']);
        expect(reads([line]), line).toEqual(['reject + below_minimum']);
      }
      for (const line of [
        `Annual bonus: $20,000 per year, ${often}.`,
        `Annual bonus up to $20,000 ${often}.`,
      ]) {
        expect(facts(line), line).toEqual(['variable 20000 year']);
      }
      // Without a rate, the payout may be all there is, so no period is made up.
      expect(facts(`Base salary up to $100,000, ${often}.`), often).toEqual([]);
    }
  });
  it('a yearly bonus never meets a monthly minimum, and a monthly one does', () => {
    const monthly = profile({
      preferences: [
        ...profile().preferences,
        {
          ...known,
          id: 'min',
          kind: 'compensation',
          channel: 'any',
          arrangement: 'any',
          employer: null,
          minimum: { amount: '3000', currency: 'USD' },
          basis: 'variable',
          period: 'month',
        },
      ],
    });
    const codes = (line: string) =>
      suggested(alone, ['Remote in Ohio', line], monthly)
        .sources[0]!.findings.filter((f) => f.dimension === 'compensation')
        .map((f) => f.code);
    expect(codes('Annual bonus: $20,000 per year, paid monthly.')).toEqual(['pay_not_comparable']);
    expect(codes('Annual bonus up to $20,000 paid monthly.')).toEqual(['pay_not_comparable']);
    expect(facts('Monthly bonus of $4,000.')).toEqual(['variable 4000 month']);
    expect(codes('Monthly bonus of $4,000.')).toEqual(['reaches_minimum']);
    expect(codes('Bonus up to $2,000 per month.')).toEqual(['below_minimum']);
  });
  it('the rate a figure states is kept', () => {
    expect(facts('Base salary $10,000 per month.')).toEqual(['base 10000 month']);
    expect(facts('$2,000 weekly.')).toEqual(['base 2000 week']);
    expect(facts('$75 per hour, paid weekly.')).toEqual(['base 75 hour']);
    expect(facts('Paid hourly at $75 per hour.')).toEqual(['base 75 hour']);
    expect(facts('$160,000 - $200,000')).toEqual(['base 200000 year']);
  });
  it('an amount over several years, or of no clear period, is not suggested', () => {
    for (const line of [
      'Equity: $200,000 over 4 years.',
      'Equity: $200,000 over four years.',
      'Equity: $200,000 vesting annually over 4 years.',
      '$200,000 four-year equity grant.',
      'Annual equity: $200,000 over 4 years.',
      'Base salary $200,000 over 2 years.',
      'Base salary $200,000 every two years.',
      'Max $65.',
      '$2,000 per week or month.',
      'Quarterly bonus of $5,000.',
    ]) {
      expect(facts(line), line).toEqual([]);
      // The work is as clear as it is without the pay line.
      expect(reads([line]), line).toEqual(['continue + pay_not_comparable']);
    }
    // It is not forgotten either: another base figure settles nothing beside it.
    for (const parts of [
      ['Max $100,000.', 'Base salary $400,000 over 2 years.'],
      ['Base salary $400,000 over 2 years.', 'Max $100,000.'],
      ['Max $200,000.', 'Max $65.'],
    ]) {
      for (const got of reads(parts)) expect(got).toMatch(/ \+ pay_location_unclear$/);
    }
    for (const got of reads(['Max $100,000.', 'Equity: $200,000 over 4 years.'])) {
      expect(got).toMatch(/ \+ below_minimum$/);
    }
    // One for another place leaves a figure that names its own place alone.
    expect(reads(['Ohio: max $200,000.', 'Canada: max $65.'])).toEqual([
      'continue + reaches_minimum',
    ]);
  });
  const both = (a: string, b: string, expected: string) => {
    expect(reads([a, b]), `${a} ${b}`).toEqual([expected]);
    expect(reads([b, a]), `${b} ${a}`).toEqual([expected]);
  };
  const unclear = 'continue + pay_location_unclear';
  const rejects = 'reject + below_minimum';
  const reaches = 'continue + reaches_minimum';

  it('a skipped figure counts wherever its places overlap', () => {
    for (const [here, there] of [
      ['Ohio', 'Ohio'],
      ['Ohio', 'Ohio and Texas'],
      ['Ohio and Texas', 'Ohio'],
      ['Ohio and Texas', 'Iowa, Ohio'],
      ['Ohio', 'All states except Texas'],
      ['Ohio', 'Outside Texas'],
    ]) {
      both(`${here}: max $100,000.`, `${there}: max $200,000 paid monthly.`, unclear);
    }
    both('Ohio: max $100,000.', 'Max $200,000 paid monthly.', unclear);
    both('Ohio: max $100,000.', 'Base salary $400,000 over 2 years.', unclear);
    for (const there of ['Texas', 'Texas and Iowa', 'Outside Ohio', 'Canada']) {
      both('Ohio: max $100,000.', `${there}: max $200,000 paid monthly.`, rejects);
      both('Ohio: max $200,000.', `${there}: max $100,000 paid monthly.`, reaches);
    }
    both('Ohio: max $100,000.', 'Texas: max $400,000 over 2 years.', rejects);
  });
  it('a skipped figure counts only against pay it could be compared with', () => {
    const cap = 'Max $100,000.';
    for (const other of [
      'Total compensation $200,000 per year.',
      'Total compensation $200,000 paid monthly.',
      'Total compensation $400,000 over 2 years.',
      'Compensation package $200,000 paid monthly.',
      'Contract rate $200,000 paid monthly.',
      '€65.',
      '€200,000 paid monthly.',
      'Equity: $200,000 over 4 years.',
    ]) {
      both(cap, other, rejects);
    }
    for (const other of [
      '$65.',
      '$200,000 paid monthly.',
      'Base salary $200,000 paid monthly.',
      // A second amount in the sentence may be in either currency, or of either kind.
      '€65 or $200,000.',
      '€65 or 200,000.',
      'Total $300,000, base $200,000 paid monthly.',
      'Max $90,000 or $200,000.',
      'Bonus $10,000, base $200,000.',
    ]) {
      both(cap, other, unclear);
    }
  });
  it('the time an award is spread over does not hide what limits the work', () => {
    expect(
      verdict('Remote in Ohio.', 'Equity: $200,000 over 4 years.', 'Not hiring in Ohio.'),
    ).toMatch(/^(review|reject)/);
    expect(verdict('Remote in Ohio.', 'Equity: $200,000 over 4 years, in the office.')).toBe(
      'review remote_unconfirmed',
    );
  });
  it('a sentence that only says how often pay is paid out leaves a stated rate alone', () => {
    for (const payout of [
      'Paid weekly',
      'Paid twice a month',
      'Payable in monthly installments',
      'Salary is paid monthly',
      'You will be paid biweekly',
    ]) {
      for (const [n, expected] of [
        ['100,000', rejects],
        ['200,000', reaches],
      ] as const) {
        both(`Annual salary max $${n}.`, `${payout}.`, expected);
        expect(reads([`Annual salary max $${n}; ${payout}.`])).toEqual([expected]);
        // With no stated rate it may be the period itself.
        for (const got of reads([`Max $${n}.`, `${payout}.`])) {
          expect(got, payout).toMatch(/pay_(not_comparable|location_unclear)$/);
        }
      }
    }
    for (const more of [
      'Paid weekly in Canada.',
      'Paid weekly for Tier 2.',
      'Or paid weekly.',
      'Paid weekly outside Ohio.',
      'Bonus paid monthly.',
    ]) {
      for (const got of reads(['Annual salary max $100,000.', more])) {
        expect(got, more).toMatch(/ \+ pay_location_unclear$/);
      }
    }
  });
  it('a plus sign on the figure is unclear with or without a space after it', () => {
    for (const kind of ['equity', 'bonus', '(equity)']) {
      for (const line of [`$200,000+ ${kind}.`, `$200,000+${kind}.`, `$200k+${kind}.`]) {
        expect(reads(['Base salary max $100,000.', line]), line).toEqual([
          'reject + below_minimum',
        ]);
        expect(reads([line])[0], line).not.toMatch(/minimum/);
      }
    }
    for (const line of ['$200,000 + equity.', '$200,000 +equity.', '$200,000 plus equity.']) {
      expect(reads([line]), line).toEqual(['continue + reaches_minimum']);
    }
  });
});
