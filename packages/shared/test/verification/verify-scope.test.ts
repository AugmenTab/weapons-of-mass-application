import { describe, expect, it } from 'vitest';
import type { PrincipleItem } from '../../src/owner-profile';
import {
  boardAddress,
  Check,
  cleanUrl,
  otherPosting,
  redact,
  samePage,
  standing,
  tenantOf,
} from '../../src/verification';
import { verifyLead, type RecordedCheck, type VerifyInput } from '../../src/verification/engine';
import {
  BOARD,
  board,
  burden,
  DOCS,
  FULL,
  listing,
  LISTING,
  OPEN,
  ORG,
  rec,
  REPOST,
  repost,
  route,
  u,
  vacancy,
  world,
} from './world';

const run = (checks = FULL(), over: Partial<VerifyInput> = {}) => verifyLead(world(checks, over));
const codes = (d: ReturnType<typeof run>, i = 0) =>
  d.sources[i]!.findings.filter((f) => f.effect !== 'note').map((f) => f.code);
const without = (topic: string) => FULL().filter((r) => r.check.topic !== topic);

describe('eligibility belongs to the lead', () => {
  const pair = (edit: (e: VerifyInput['evaluation']) => void) => {
    const w = world(FULL(), { sources: [listing({ source_id: REPOST }), listing()] });
    edit(w.evaluation);
    return verifyLead(w);
  };
  it('an owner skip holds for every copy', () => {
    const d = pair((e) => (e.lead = { action: 'skipped', review: null }));
    expect([d.outcome, d.destination, d.sources.map((s) => s.outcome)]).toEqual([
      'reject',
      null,
      ['reject', 'reject'],
    ]);
    // Even when it is only noted on the copy the evaluation picked.
    expect(pair((e) => (e.sources[0]!.action = 'skipped')).outcome).toBe('reject');
  });
  it.each(['investigate', 'owner_choice'] as const)(
    'an open point about the job (%s) survives a better copy',
    (review) => {
      const d = pair((e) => {
        e.lead = { action: 'review', review };
        e.sources[0]!.action = 'review';
        e.sources[0]!.review = review;
      });
      expect([d.outcome, d.destination]).toEqual(['review', null]);
      expect(codes(d, 1)).toEqual(['lead_not_settled']);
    },
  );
  it('a rejection of one copy only leaves an independent original usable', () => {
    const d = pair((e) => (e.sources[0]!.action = 'reject'));
    expect([d.outcome, d.source_id, d.destination]).toEqual(['verified', LISTING, BOARD]);
  });
});

describe('what the employer says about remote work counts for every route', () => {
  const says = (what: 'confirmed' | 'refuted' | 'unclear', from = 'site') =>
    rec('remote', from, { opening_id: OPEN, says: what });
  it.each([
    ['direct', [listing()]],
    ['recruiter', [repost()]],
    ['mixed', [listing(), repost()]],
  ] as const)('a refutation reopens a %s listing', (_n, sources) => {
    const d = run([...FULL(), says('refuted')], { sources: [...sources] });
    expect([d.outcome, d.destination]).toEqual(['review', null]);
    for (let i = 0; i < sources.length; i++) expect(codes(d, i)).toContain('remote_refuted');
  });
  it('a direct listing needs no second confirmation, and a stranger cannot refute it', () => {
    expect(run().outcome).toBe('verified');
    expect(run([...FULL(), says('refuted', 'press')]).outcome).toBe('verified');
    expect(codes(run([...FULL(), says('unclear')]))).toEqual(['remote_unclear']);
    expect(codes(run([...FULL(), says('refuted'), says('confirmed', 'listing')]))).toEqual([
      'remote_conflicting',
    ]);
  });
});

/** Two records in both orders of their ids and of the list. */
const two = (a: RecordedCheck, b: RecordedCheck, orders: [number, number]) =>
  [
    ['0', 'f'],
    ['f', '0'],
  ].flatMap((ids) => {
    const [x, y] = [a, b].map((r, i) => ({
      ...r,
      id: ids[i]!.repeat(8) + '-0000-4000-8000-000000000000',
      order: orders[i]!,
    })) as [RecordedCheck, RecordedCheck];
    return [
      [x, y],
      [y, x],
    ];
  });

describe('identity and boards', () => {
  it('a listing on the employer’s own domain still cannot vouch for the employer', () => {
    const own = 'https://juniper.example/jobs/42';
    const at = (from: string) => {
      const w = world(
        [
          rec('identity', from, { organization_id: ORG, says: 'confirmed' }),
          vacancy(),
          route('available', own),
          burden(),
        ],
        { sources: [listing({ url: own })] },
      );
      w.evidence = w.evidence.map((d) => (d.source_id === LISTING ? { ...d, url: own } : d));
      return verifyLead(w);
    };
    expect(codes(at('listing'))).toEqual(['identity_unverified']);
    // Another page of the same site is the same voice.
    expect(codes(at('site'))).toEqual(['identity_unverified']);
    expect(at('register').outcome).toBe('verified');
  });
  it('nor can a second copy of the listing, or the recruiter who posted it', () => {
    const w = world(
      [
        ...without('identity'),
        rec('identity', 'repost', { organization_id: ORG, says: 'confirmed' }),
      ],
      { sources: [listing(), repost()] },
    );
    expect(codes(verifyLead(w))).toEqual(['identity_unverified']);
    w.evidence = w.evidence.map((d) =>
      d.source_id === REPOST ? { ...d, purpose: 'evidence' } : d,
    );
    expect(codes(verifyLead(w))).toEqual(['identity_unverified']);
  });

  const id = '00000000-0000-4000-8000-000000000001';
  it.each([
    ['https://boards.greenhouse.io/juniper/jobs/42', 'greenhouse:juniper', '42'],
    ['https://job-boards.greenhouse.io/juniper/jobs/42', 'greenhouse:juniper', '42'],
    ['https://job-boards.eu.greenhouse.io/juniper/jobs/42', 'greenhouse-eu:juniper', '42'],
    ['https://boards.greenhouse.io/embed/job_app?for=Juniper&token=42', 'greenhouse:juniper', '42'],
    ['https://boards.greenhouse.io/embed/job_board?for=juniper', 'greenhouse:juniper', null],
    ['https://boards.greenhouse.io/juniper/jobs/42?for=juniper', 'greenhouse:juniper', '42'],
    [`https://jobs.lever.co/juniper/${id}/apply`, 'lever:juniper', id],
    [`https://jobs.eu.lever.co/juniper/${id}`, 'lever-eu:juniper', id],
    [`https://jobs.ashbyhq.com/Juniper%20Co/${id}/application`, 'ashby:juniper co', id],
  ])('reads %s', (url, tenant, posting) => {
    expect(boardAddress(url)).toEqual({ tenant, posting });
  });
  it.each([
    'https://boards.greenhouse.io/other/jobs/45?for=juniper',
    `https://jobs.lever.co/other/${id}?for=juniper`,
    `https://jobs.ashbyhq.com/other/${id}?for=juniper`,
    'https://boards.greenhouse.io/embed/job_app?for=juniper&for=other&token=1',
    'https://boards.greenhouse.io/embed/job_app?token=1',
    'https://boards.greenhouse.io/embed/other?for=juniper',
    'https://boards.greenhouse.io:8443/juniper/jobs/1',
    'https://boards.greenhouse.io/juniper%2Fother/jobs/1',
    'https://evil.greenhouse.io/juniper/jobs/1',
    'https://jobs.lever.co/',
  ])('names no tenant for %s', (url) => {
    expect(tenantOf(url)).toBeNull();
  });
  it('an address that names two tenants is never a destination', () => {
    const d = run([
      ...without('route'),
      route('available', 'https://boards.greenhouse.io/other/jobs/45?for=juniper'),
    ]);
    expect([d.outcome, d.destination, codes(d)]).toEqual([
      'review',
      null,
      ['destination_unverified'],
    ]);
    // Right board, other job.
    const other = run([
      ...without('route'),
      route('available', 'https://boards.greenhouse.io/juniper/jobs/43'),
    ]);
    expect([other.destination, codes(other)]).toEqual([null, ['destination_other_posting']]);
    const embed = 'https://boards.greenhouse.io/embed/job_app?for=juniper&token=42';
    expect(run([...without('route'), route('available', embed)]).destination).toBe(embed);
  });
  it.each([
    `${BOARD}/jobs/43`,
    'https://boards.greenhouse.io/juniper/jobs//42',
    'https://boards.greenhouse.io/juniper//jobs/42',
    'https://boards.greenhouse.io//juniper/jobs/42',
    `${BOARD}//`,
    'https://boards.greenhouse.io/embed//job_app?for=juniper&token=42',
    `https://jobs.lever.co/juniper/${id}//apply`,
    `https://jobs.ashbyhq.com/juniper/${id}//application`,
    `${BOARD}/43`,
    `${BOARD}/about`,
    `${BOARD}%2Fjobs%2F43`,
    `${BOARD}x`,
    `${BOARD}?job_id=43`,
    'https://boards.greenhouse.io/juniper/other/42',
    'https://boards.greenhouse.io/embed/job_app/43?for=juniper&token=42',
    `https://jobs.lever.co/juniper/${id}/other`,
    `https://jobs.lever.co/juniper/${id}/apply/${id}`,
    `https://jobs.lever.co/juniper/${id}/application`,
    `https://jobs.ashbyhq.com/juniper/${id}/apply`,
  ])('an unknown path of a board is no posting of it: %s', (url) => {
    expect([boardAddress(url), tenantOf(url)]).toEqual([null, null]);
    const known = url.includes('greenhouse') ? BOARD : `https://${new URL(url).host}/juniper/${id}`;
    expect(boardAddress(known)).not.toBeNull();
    expect([samePage(known, url), samePage(url, known), samePage(url, url)]).toEqual([
      false,
      false,
      false,
    ]);
    const d = run([...without('route'), route('available', url)]);
    expect([d.outcome, d.destination]).toEqual(['review', null]);
  });
  it('the form of a posting is that posting', () => {
    const lever = `https://jobs.lever.co/juniper/${id}`;
    const ashby = `https://jobs.ashbyhq.com/juniper/${id}`;
    expect(samePage(lever, `${lever}/apply`)).toBe(true);
    expect(samePage(ashby, `${ashby}/application/`)).toBe(true);
    expect(samePage(BOARD, `${BOARD}/?gh_jid=42`)).toBe(true);
  });
  it('a redirect is the same page only for the same tenant and posting', () => {
    expect(samePage(BOARD, 'https://job-boards.greenhouse.io/juniper/jobs/42')).toBe(true);
    expect(samePage(BOARD, 'https://boards.greenhouse.io/juniper?error=true')).toBe(false);
    expect(samePage(BOARD, 'https://boards.greenhouse.io/juniper/jobs/43')).toBe(false);
    // Neither names a tenant, which does not make them the same one.
    expect(samePage('https://jobs.lever.co/', 'https://boards.greenhouse.io/')).toBe(false);
  });
  it.each<[string, string, boolean]>([
    ['/jobs/42', '/jobs/43', false],
    ['/jobs/42', '/careers', false],
    ['/jobs/42', '/', false],
    ['/jobs?gh_jid=42', '/jobs?gh_jid=43', false],
    ['/jobs?gh_jid=42', '/jobs', false],
    ['/jobs?id=42', '/jobs?id=42&id=43', false],
    ['/jobs/42', '/jobs/42?error=gone', false],
    ['/jobs', '/jobs#/43', false],
    ['/jobs/42', '/jobs/42/?utm_source=x', true],
    ['/jobs?a=1&id=42', '/jobs?id=42&a=1#top', true],
  ])('on the employer’s own site, %s answered by %s: %s', (a, b, same) => {
    const at = (path: string) => `https://juniper.example${path}`;
    expect(samePage(at(a), at(b))).toBe(same);
    expect(samePage(at(a), at(b).replace('https://', 'http://www.'))).toBe(same);
  });
  it('a route has to agree with every official copy of the opening', () => {
    const wrong = 'https://boards.greenhouse.io/juniper/jobs/43';
    const plain = listing({ source_id: REPOST, url: 'https://juniper.example/careers' });
    const to = (url: string, sources: VerifyInput['sources']) =>
      run([...without('route'), route('available', url)], { sources });
    for (const sources of [
      [listing(), plain],
      [plain, listing()],
    ]) {
      const d = to(wrong, sources);
      expect([d.outcome, d.destination]).toEqual(['review', null]);
      for (const i of [0, 1]) expect(codes(d, i)).toContain('destination_other_posting');
      expect(to(BOARD, sources).destination).toBe(BOARD);
    }
    // A recruiter's own number is no number of the employer's.
    const recruiter = repost({ url: 'https://jobs.example.net/ad?gh_jid=7' });
    expect(to(BOARD, [listing(), recruiter]).destination).toBe(BOARD);
    // A copy that belongs to another opening says nothing about this one.
    expect(to(wrong, [{ ...listing(), opening_id: null }, plain]).destination).toBe(wrong);
  });
  describe('two records of one source', () => {
    it('count in the order they were recorded, whatever their ids and places in the list', () => {
      const go = (orders: [number, number]) =>
        two(route('available', BOARD), route('disabled', BOARD), orders).map(
          (list) => run([...without('route'), ...list]).destination,
        );
      expect(go([9001, 9002])).toEqual([null, null, null, null]);
      expect(go([9002, 9001])).toEqual([BOARD, BOARD, BOARD, BOARD]);
    });
    it('have to agree when nobody knows which came last', () => {
      for (const list of two(route('available', BOARD), route('disabled', BOARD), [9001, 9001])) {
        const d = run([...without('route'), ...list]);
        expect([d.outcome, d.destination, codes(d)]).toEqual([
          'review',
          null,
          ['route_conflicting'],
        ]);
        // Whatever is recorded after them settles it.
        const later = { ...route('available', BOARD), order: 9002 };
        expect(run([...without('route'), later, ...list]).destination).toBe(BOARD);
      }
      for (const list of two(route('available', BOARD), route('available', BOARD), [9001, 9001]))
        expect(run([...without('route'), ...list]).destination).toBe(BOARD);
    });
  });
  it.each([
    ['/jobs/42', '/jobs/43', '/apply'],
    ['/jobs/42?gh_jid=1', '/jobs/43?gh_jid=1', '/jobs/42?gh_jid=1'],
    ['/jobs/42?gh_jid=1', '/jobs/43?gh_jid=1', '/apply'],
    ['/jobs?id=42', '/jobs?id=43', '/apply'],
    ['/jobs?gh_jid=42', BOARD.replace('42', '43'), '/apply'],
    [BOARD, BOARD.replace('42', '43'), '/apply'],
  ])('official listings %s and %s contradict each other, even for a route to %s', (a, b, to) => {
    const at = (path: string) => (path.startsWith('/') ? `https://juniper.example${path}` : path);
    const [x, y] = [listing({ url: at(a) }), listing({ source_id: REPOST, url: at(b) })];
    const go = (sources: VerifyInput['sources']) =>
      run([...without('route'), route('available', at(to))], { sources });
    for (const sources of [
      [x, y],
      [y, x],
    ]) {
      const d = go(sources);
      expect([d.outcome, d.destination]).toEqual(['review', null]);
      for (const i of [0, 1]) expect(codes(d, i)).toContain('postings_conflict');
    }
    // Neither a recruiter's copy nor one of another opening is the employer's own listing.
    const generic = 'https://juniper.example/apply';
    for (const other of [
      { ...y, role: 'recruiting_firm' as const },
      { ...y, opening_id: null },
    ])
      expect(
        run([...without('route'), route('available', generic)], { sources: [x, other] })
          .destination,
      ).toBe(generic);
  });
  it('an excluded repost with another number leaves the original usable', () => {
    const w = world(FULL(), {
      sources: [repost({ url: 'https://jobs.example.net/ad?gh_jid=7' }), listing()],
    });
    w.evaluation.sources[0]!.action = 'reject';
    expect(verifyLead(w)).toMatchObject({ outcome: 'verified', destination: BOARD });
  });
  it('an address that gives two numbers names no posting', () => {
    const two = 'https://juniper.example/jobs?gh_jid=42&gh_jid=43';
    const plain = listing({ url: 'https://juniper.example/careers' });
    for (const sources of [[listing()], [plain]]) {
      const d = run([...without('route'), route('available', two)], { sources });
      expect([d.destination, codes(d)]).toEqual([null, ['destination_other_posting']]);
    }
    expect(tenantOf(`${BOARD}?gh_jid=43`)).toBeNull();
    expect(tenantOf(`${BOARD}?gh_jid=42`)).toBe('greenhouse:juniper');
    expect(otherPosting('https://juniper.example/j?id=42', 'https://juniper.example/j?id=43')).toBe(
      true,
    );
  });
});

describe('conduct keeps its scope', () => {
  const p = (relation: 'own_activity' | 'material_support' = 'own_activity') =>
    ({
      id: 'p1',
      kind: 'principle',
      state: 'stated',
      confidence: 'documented',
      sources: [],
      last_reviewed: null,
      private_note: null,
      approved_wording: null,
      disclosure: 'private',
      label: 'SENTINEL',
      category: 'glass_trade',
      rules: [{ relation, stance: 'exclude' }],
    }) as PrincipleItem;
  type C = Extract<Check, { topic: 'conduct' }>;
  const said = (over: Partial<C>, from = 'press') =>
    rec('conduct', from, {
      organization_id: ORG,
      division: null,
      category: 'glass_trade',
      relation: 'own_activity',
      period: 'current',
      role_contributes: 'yes',
      role_opening_id: OPEN,
      ...over,
    });
  const judge = (
    records: ReturnType<typeof said>[],
    division: string | null = null,
    over: Partial<VerifyInput> = {},
  ) =>
    run([...FULL(), ...records], {
      principles: [p()],
      openings: [{ id: OPEN, organization_id: ORG, division }],
      ...over,
    });
  const a = () => said({ division: 'A' });
  const clean = (division: string | null, from = 'press') =>
    said({ division, relation: 'none_found' }, from);

  it('a later finding about B erases nothing about A', () => {
    expect(codes(judge([a(), clean('B')]))).toEqual(['division_unknown']);
    expect(codes(judge([a(), clean('B')], 'A'))).toEqual(['excluded_by_rule']);
    expect(judge([a(), clean('B')], 'B').outcome).toBe('verified');
  });
  it('a clean unit clears itself only', () => {
    expect(codes(judge([clean('B')]))).toEqual(['conduct_other_division']);
    expect(judge([clean(null)], 'A').outcome).toBe('verified');
    expect(judge([clean('a')], 'A').outcome).toBe('verified');
  });
  it('the same source corrects itself on the same unit and connection', () => {
    expect(judge([a(), clean('A')], 'A').outcome).toBe('verified');
    expect(codes(judge([a(), said({ division: 'A', relation: 'partnership' })], 'A'))).toContain(
      'excluded_by_rule',
    );
    const weak = clean('A');
    weak.check.confidence = 'low';
    expect(codes(judge([a(), weak], 'A'))).toEqual(['excluded_by_rule']);
    expect(codes(judge([a(), clean('A', 'register')], 'A'))).toEqual(['evidence_disagrees']);
  });
  it('a listing that does not mention it clears nobody', () => {
    expect(codes(judge([clean(null, 'listing')]))).toEqual(['conduct_unverified']);
  });
  it('a judgment about another role is none about this one', () => {
    const support = (role_opening_id: string | null) =>
      judge([said({ relation: 'material_support', role_opening_id })], null, {
        principles: [p('material_support')],
      });
    expect(support(OPEN).outcome).toBe('reject');
    expect(codes(support(u(4)))).toEqual(['role_contribution']);
    expect(codes(support(null))).toEqual(['role_contribution']);
  });
  it('two whose order nobody knows neither clear nor reject where the order would matter', () => {
    const act = (over: Partial<Parameters<typeof said>[0]> = {}) => said(over);
    const exclude = [p('own_activity'), p('material_support')];
    for (const [a, b] of [
      [act(), act({ relation: 'none_found' })],
      [act(), act({ period: 'historical' })],
      [act(), act({ relation: 'unclear' })],
    ] as const)
      for (const list of two(a, b, [9001, 9001])) {
        const d = judge(list, null, { principles: [exclude[0]!] });
        expect([d.outcome, codes(d)]).toEqual(['review', ['conduct_conflicting']]);
      }
    const helps = (role_contributes: 'yes' | 'no' | 'unknown') =>
      act({ relation: 'material_support', role_contributes });
    for (const other of ['no', 'unknown'] as const)
      for (const list of two(helps('yes'), helps(other), [9001, 9001]))
        expect(judge(list, null, { principles: [exclude[1]!] }).outcome).toBe('review');
    // Nor may such a yes complete what another source says.
    const elsewhere = said(
      { relation: 'material_support', role_contributes: 'unknown' },
      'register',
    );
    for (const list of two(helps('yes'), helps('unknown'), [9001, 9001]))
      expect(judge([...list, elsewhere], null, { principles: [exclude[1]!] }).outcome).toBe(
        'review',
      );
    // The same said twice needs no order.
    for (const list of two(act(), act(), [9001, 9001]))
      expect(judge(list, null, { principles: [exclude[0]!] }).outcome).toBe('reject');
  });
  describe('contribution to the role', () => {
    const support = (
      division: string | null,
      role_contributes: 'yes' | 'no' | 'unknown',
      from = 'press',
      confidence: 'high' | 'low' = 'high',
    ) => {
      const r = said({ relation: 'material_support', division, role_contributes }, from);
      r.check.confidence = confidence;
      return r;
    };
    const inA = (...records: ReturnType<typeof said>[]) =>
      judge(records, 'A', { principles: [p('material_support')] });
    it('another division never decides it, in either order', () => {
      const [no, yes] = [support('A', 'no'), support('B', 'yes')];
      for (const records of [
        [no, yes],
        [yes, no],
      ])
        expect(codes(inA(...records))).toEqual(['role_contribution']);
    });
    it('sources that disagree are asked about, in either order', () => {
      const [no, yes] = [support('A', 'no'), support('A', 'yes', 'register')];
      for (const records of [
        [no, yes],
        [yes, no],
      ])
        expect(new Set(codes(inA(...records)))).toEqual(new Set(['role_contribution']));
    });
    it('a weak claim, or a listing’s, does not decide it', () => {
      expect(inA(support('A', 'no'), support('A', 'yes', 'register', 'low')).outcome).toBe(
        'review',
      );
      expect(inA(support('A', 'unknown'), support('A', 'yes', 'repost')).outcome).toBe('review');
    });
    it.each(['historical', 'discontinued', 'unresolved'] as const)(
      'an act that is %s makes no role contribute today',
      (period) => {
        const past = support('A', 'yes', 'register');
        past.check = { ...past.check, period } as Check;
        for (const records of [
          [support('A', 'unknown'), past],
          [past, support('A', 'unknown')],
        ]) {
          const d = inA(...records);
          expect([d.outcome, codes(d).includes('role_contribution')]).toEqual(['review', true]);
        }
      },
    );
    it('one source that says no for the division and yes for the whole is asked about', () => {
      for (const records of [
        [support('A', 'no'), support(null, 'yes')],
        [support(null, 'yes'), support('A', 'no')],
        [support('A', 'yes'), support(null, 'no')],
      ])
        expect(new Set(codes(inA(...records)))).toEqual(new Set(['role_contribution']));
      // Its own correction on the same unit still counts.
      expect(inA(support('A', 'no'), support('a', 'yes')).outcome).toBe('reject');
    });
    it('names the record that decided', () => {
      const [unknown, yes] = [support('A', 'unknown'), support(null, 'yes', 'register')];
      const f = inA(unknown, yes).sources[0]!.findings.filter((x) => x.effect === 'reject');
      expect(f.map((x) => x.code)).toEqual(['excluded_by_rule', 'excluded_by_rule']);
      for (const x of f) expect(x.check_ids).toContain(yes.id);
    });
  });
  it('an answer about one opening asks again for the next', () => {
    const past = said({ period: 'historical' });
    const ask = (opening: string, answers: VerifyInput['answers'] = []) =>
      run(
        [
          ...FULL().map((r) =>
            'opening_id' in r.check ? { ...r, check: { ...r.check, opening_id: opening } } : r,
          ),
          past,
        ],
        {
          principles: [p()],
          answers,
          sources: [listing({ opening_id: opening })],
          openings: [{ id: opening, organization_id: ORG, division: null }],
        },
      );
    const key = ask(OPEN).sources[0]!.findings.find((f) => f.question_key)!.question_key!;
    const yes = [
      {
        question_key: key,
        answer: 'accept' as const,
        decided_on: '2026-12-21',
        expires_on: null,
        order: 1,
      },
    ];
    expect(ask(OPEN, yes).outcome).toBe('verified');
    expect(codes(ask(u(4), yes))).toEqual(['no_longer_current']);
  });
});

describe('a decision ends with the next scheduled change', () => {
  it('a closure that starts tomorrow ends it tomorrow', () => {
    const closing = rec(
      'vacancy',
      'site',
      { opening_id: OPEN, says: 'closed' },
      { effective_from: '2026-12-22' },
    );
    const d = run([...FULL(), closing]);
    expect([
      d.outcome,
      d.valid_until,
      standing(d, '2026-12-21'),
      standing(d, '2026-12-22'),
    ]).toEqual(['verified', '2026-12-22', 'verified', 'recheck']);
  });
  it('so does a waiver that runs out, and any change says so at once', () => {
    const w = world(FULL());
    w.evaluation.next_change = '2026-12-22';
    const d = verifyLead(w);
    expect(d.valid_until).toBe('2026-12-22');
    expect(standing(d, '2026-12-21', true)).toBe('recheck');
    for (const ruleset of [
      'verification/1',
      'verification/2',
      'verification/3',
      'verification/4',
      'verification/5',
      'verification/6',
    ])
      expect(standing({ ...d, ruleset: ruleset as never }, '2026-12-21')).toBe('recheck');
  });
});

describe('who may collect is not where to send', () => {
  it.each([
    ['closed', () => [...without('vacancy'), vacancy('closed')]],
    ['review', () => [...without('route'), route('disabled')]],
    ['hold', () => [...without('route'), route('temporarily_down')]],
    ['review', () => without('identity')],
  ] as const)('%s keeps the publisher and names no destination', (outcome, checks) => {
    const d = run(checks());
    expect([d.outcome, d.destination, d.sources[0]!.may_collect, d.permission_to_contact]).toEqual([
      outcome,
      null,
      true,
      false,
    ]);
  });
  it('stale, excluded and already applied to: nowhere to send either', () => {
    expect(run(FULL(), { as_of: '2026-12-29' }).destination).toBeNull();
    const w = world(FULL());
    w.evaluation.duplicate = { kind: 'submitted', reference: 'history' };
    expect(verifyLead(w)).toMatchObject({ outcome: 'verified', destination: null });
  });
});

describe('damaged text', () => {
  const broken = (name: keyof typeof DOCS, checks = FULL()) => {
    const w = world(checks);
    w.evidence = w.evidence.map((d) => ({
      ...d,
      damaged: d.observation_id === DOCS[name]!.observation_id,
    }));
    return verifyLead(w);
  };
  it('counts for nothing, and what it said against the job is not forgotten', () => {
    expect(codes(broken('register'))).toEqual(['evidence_damaged', 'identity_unverified']);
    const closed = broken('site', [...FULL(), board(), vacancy('closed', 'site')]);
    expect([closed.outcome, codes(closed)]).toEqual([
      'review',
      expect.arrayContaining(['evidence_damaged']),
    ]);
    expect(codes(run(FULL(), { sources: [listing({ damaged: true })] }))).toEqual(['text_damaged']);
  });
});

describe('paid work', () => {
  const TERMS = [
    'fees',
    'upfront_payment',
    'approval_discretion',
    'disputes',
    'automation',
    'confidentiality',
    'ip_assignment',
    'data_destination',
    'account_restrictions',
    'sample_authorization',
  ] as const;
  type Says = Extract<Check, { topic: 'term' }>['says'];
  const deal = (
    over: Partial<Record<(typeof TERMS)[number], Says | null>> = {},
    from = 'listing',
  ) => {
    const w = world(
      [
        ...FULL(),
        rec('payer', 'register', { organization_id: ORG, says: 'verified' }),
        ...TERMS.flatMap((term) => {
          const says = over[term] === undefined ? 'acceptable' : over[term];
          return says ? [rec('term', from, { opening_id: OPEN, term, says })] : [];
        }),
      ],
      { sources: [listing(), repost()] },
    );
    return verifyLead({ ...w, evaluation: { ...w.evaluation, strategy: 'deliverable' } });
  };
  it('names account restrictions and sample authorization even when nobody mentions them', () => {
    const d = deal({ account_restrictions: null, sample_authorization: null });
    expect(d.sources[0]!.findings.filter((f) => f.effect === 'investigate')).toMatchObject([
      { code: 'term_unverified', subject: 'account_restrictions' },
      { code: 'term_unverified', subject: 'sample_authorization' },
    ]);
  });
  it('takes an explicit “does not apply”, and asks about a restriction', () => {
    expect(deal({ sample_authorization: 'not_applicable' }).outcome).toBe('verified');
    expect(codes(deal({ account_restrictions: 'restrictive' }))).toEqual(['term_restrictive']);
  });
  it('a broker cannot settle the client’s terms', () => {
    expect(codes(deal({}, 'repost')).filter((c) => c === 'term_unverified')).toHaveLength(
      TERMS.length,
    );
  });
});

describe('one policy for what is never kept', () => {
  const url = 'https://example.org/path?code=SAMPLE&key=EXAMPLE&token=123456&access-token=ABC&id=2';
  it('treats an address and the same address inside text alike', () => {
    expect(cleanUrl(url)).toBe('https://example.org/path?id=2');
    const r = redact(`See ${url} now`);
    expect(r.removed).toBe(4);
    expect(r.text).not.toMatch(/SAMPLE|EXAMPLE|123456|ABC/);
    expect(r.text).toMatch(/&id=2 now$/);
    expect(redact(r.text)).toEqual({ text: r.text, removed: 0 });
  });
  it('keeps the numeric token of an embedded posting, and no other', () => {
    const embed = 'https://boards.greenhouse.io/embed/job_app?for=juniper&token=42';
    expect(cleanUrl(embed)).toBe(embed);
    expect(redact(`Apply: ${embed}.`)).toEqual({ text: `Apply: ${embed}.`, removed: 0 });
    for (const other of [
      'https://boards.greenhouse.io/juniper/jobs/1?token=42',
      'https://greenhouse.example/embed/job_app?for=juniper&token=42',
      'https://boards.greenhouse.io/embed/job_app?for=juniper&token=4x2',
    ]) {
      expect(cleanUrl(other)).not.toContain('token');
      expect(redact(other).removed).toBe(1);
    }
  });
  it.each([
    'https://x.example/a?Access-Token=SECRETV',
    'https://x.example/a?x=1&amp;id_token=SECRETV',
    'https://x.example/#access_token=SECRETV',
    'https://x.example/r?to=https%3A%2F%2Fy.example%2F%3Fcode%3DSECRETV',
    '"api_key": "SECRETV"',
    'Cookie: sid=SECRETV; theme=dark',
    'client-secret = SECRETV',
  ])('cuts it from %s', (text) => {
    expect(redact(text).text).not.toContain('SECRETV');
  });
});

describe('an official no counts whatever else is quoted, and does not fade', () => {
  const also = (r: ReturnType<typeof vacancy>, from: string) => {
    r.check.evidence.push({ observation_id: DOCS[from]!.observation_id, quote: 'Exact words.' });
    return r;
  };
  const older = (from: string) => ({
    evidence: Object.values(DOCS).map((d) =>
      d.observation_id === DOCS[from]!.observation_id
        ? { ...d, observed_at: '2026-11-20T12:00:00.000Z' }
        : d,
    ),
  });
  const refuted = (over = {}) => rec('remote', 'site', { opening_id: OPEN, says: 'refuted' }, over);
  it.each([
    ['closure', () => vacancy('closed', 'site')],
    ['remote', () => refuted()],
    [
      'disabled route',
      () => rec('route', 'site', { opening_id: OPEN, url: BOARD, says: 'disabled' }),
    ],
    [
      'denied board',
      () =>
        rec('board', 'site', {
          organization_id: ORG,
          tenant: 'greenhouse:juniper',
          says: 'denied',
        }),
    ],
  ] as const)('%s, quoted beside a news page or a repost', (_n, no) => {
    for (const from of ['press', 'repost']) {
      const d = run([...FULL(), also(no(), from)]);
      expect([d.outcome, d.destination]).not.toContain('verified');
      expect(d.destination).toBeNull();
    }
    // The same mix still clears nothing.
    expect(run([...without('vacancy'), also(vacancy('open', 'site'), 'press')]).outcome).toBe(
      'review',
    );
  });
  it('a refused recruiter stays refused', () => {
    const says = (what: 'authorized' | 'refused') =>
      rec('authority', 'site', { source_id: REPOST, says: what });
    const d = run([...FULL(), says('authorized'), also(says('refused'), 'press')], {
      sources: [repost()],
    });
    expect([d.outcome, d.sources[0]!.may_collect]).toEqual(['review', false]);
  });
  it('an expired or weak one stays open until something newer clears it', () => {
    expect(codes(run([...FULL(), refuted()], older('site')))).toContain('remote_stale');
    expect(codes(run([...FULL(), refuted({ confidence: 'low' })]))).toEqual(['remote_unverified']);
    expect(
      codes(
        run(
          [...FULL(), vacancy('closed', 'site')].map((r) => {
            if (r.check.topic === 'vacancy' && r.check.says === 'closed')
              r.check.confidence = 'low';
            return r;
          }),
        ),
      ),
    ).toEqual(['vacancy_unverified']);
    const newer = rec('remote', 'listing', { opening_id: OPEN, says: 'confirmed' });
    // The site was read long ago; the board says otherwise since.
    const w = run([...FULL(), refuted({ expires_on: '2026-12-01' }), newer], {
      evidence: Object.values(DOCS).map((d) =>
        d.observation_id === DOCS.listing!.observation_id
          ? { ...d, observed_at: '2026-12-20T13:00:00.000Z' }
          : d,
      ),
    });
    expect(w.outcome).toBe('verified');
  });
  it('an employer cannot vouch for itself from its site or a second board', () => {
    const by = (from: string) => rec('identity', from, { organization_id: ORG, says: 'confirmed' });
    for (const from of ['site', 'forged'])
      expect(codes(run([...without('identity'), by(from)]))).toEqual(['identity_unverified']);
  });
  it.each([
    ['https://juniper.example/jobs/42', 'https://juniper.example/jobs/43', true],
    ['https://juniper.example/jobs/42-tools', 'https://juniper.example/jobs/42/apply', false],
    [
      'https://juniper.example/jobs?gh_jid=42',
      'https://boards.greenhouse.io/juniper/jobs/43',
      true,
    ],
    ['https://juniper.example/jobs?gh_jid=42', BOARD, false],
    ['https://juniper.example/jobs/tools', BOARD, false],
    [BOARD, 'https://boards.greenhouse.io/juniper', true],
  ])('%s and %s name different postings: %s', (a, b, other) => {
    expect(otherPosting(a, b)).toBe(other);
  });
});

describe('addresses and text lose the same things', () => {
  it.each([
    'https://x.example/a;jsessionid=SECRET?x=1',
    'https://SECRET@github.com/x',
    'https://x.example/?code[]=SECRET',
    'https://x.example/?access_key=SECRET',
    'https://x.example/?pwd=SECRET&pass=SECRET&tok=SECRET',
    'https://x.example/?api+key=SECRET',
    'https://x.example/?api%20key=SECRET&api%252Bkey=SECRET',
    'https://x.example/?next=https%3A%2F%2Fuser%3ASECRET%40y.example',
    'https://x.example/?next=https%253A%252F%252Fuser%253ASECRET%2540y.example%252Fa',
    'https://x.example/?next=https://user:SECRET@y.example/a',
    'https://x.example/r/https%3A%2F%2Fuser%3ASECRET%40y.example%2Fa',
    'https://x.example/r/https://user:SECRET@y.example/a',
  ])('%s', (url) => {
    const clean = cleanUrl(url)!;
    expect(clean).not.toContain('SECRET');
    expect(cleanUrl(clean)).toBe(clean);
    const r = redact(`See ${url} now`);
    expect(r.text).not.toContain('SECRET');
    expect(redact(r.text)).toEqual({ text: r.text, removed: 0 });
  });
  it.each([
    'https://x.example/?access_token=one)SECRET',
    "https://x.example/?access_token=one'SECRET",
    'https://x.example/?access_token=one"SECRET&id=2',
    'https://x.example/?access_token=one]SECRET>SECRET<SECRET',
    'https://x.example/?access_token=one&#39;SECRET',
    'https://x.example/?access_token=one),SECRET',
    'https://x.example/?next=https://y.example/?code=one)SECRET',
    'https://user:one@SECRET@y.example/',
    'https://x.example/?next=https%3A%2F%2Fuser%3Aone%40SECRET%40y.example',
    'client_secret=one,SECRET',
    "access_token: one'SECRET",
    ...[
      '&#39;',
      '&apos;',
      '&#x27;',
      '&quot;',
      '&#34;',
      '&#X22;',
      '&rsquo;',
      '&#8217;',
      '&gt;',
      '&lt;',
      '&rpar;',
      '&#41;',
      '&amp;#39;',
      '"',
      "'",
      '>',
      ')',
      '&vert;',
      '&CounterClockwiseContourIntegral;',
      '&frac12;',
      '&unheardof;',
      '&#x0000027;',
      '&#000000039;',
      '&#99999999999;',
      '&#38;',
      '&amp;',
      '&#39',
      '&',
      '<x>',
      '&lt;x&gt;',
      '\\"',
    ].flatMap((e) =>
      ['-', '.', '/', ')', ',-', ';', '', `${e}-`, ',[', ':{', '}]"', '>', '&gt;', ',&quot;'].map(
        (then) => `https://x.example/?access_token=one${e}${then}SECRET`,
      ),
    ),
    'https://user:one&#39;-SECRET@y.example/',
    'client_secret=one&#39;-SECRET',
    "client_secret=one',-SECRET",
    'client_secret=one&vert;-SECRET',
    'client_secret=one&#x0000027;)-SECRET',
    'client_secret&#x3D;one-SECRET',
    'https://x.example/?access_token&#x3D;one-SECRET',
    'https://x.example/?next=https%3A%2F%2Fuser%3Aone&#39;-SECRET%40y.example',
    'https://x.example/?next=y&#63;code&#61;SECRET',
  ])('to the end of the value: %s', (text) => {
    for (const [before, after] of [
      ['See ', ' now'],
      ['(see ', '), then'],
      ['“', '”.'],
      ["'", "', next"],
      ['[link](', ').'],
    ] as const) {
      // Inside single quotes that same quote before a list or a tag does close: `<a href='…'>`.
      if (before === "'" && /'(?:[,:}\]]+["{[&]|>|&gt;)/.test(text)) continue;
      const r = redact(before + text + after);
      expect(r.text).not.toContain('SECRET');
      // Around an address the sentence stays as it was.
      if (text.startsWith('http'))
        expect([r.text.startsWith(before), r.text.endsWith(after)]).toEqual([true, true]);
      expect(redact(r.text)).toEqual({ text: r.text, removed: 0 });
    }
    if (text.startsWith('http')) expect(cleanUrl(text) ?? '').not.toContain('SECRET');
  });
  it.each([
    ['parameters', '?a=b'.repeat(50_000)],
    ['brackets', `https://x.example/?token=${')'.repeat(200_000)}x`],
    ['tags', `https://x.example/?q=${'<a'.repeat(50_000)}`],
    ['entities', `https://x.example/?q=${'&#39;'.repeat(50_000)}`],
    ['quotes', `https://x.example/?token=${'">'.repeat(50_000)}x`],
    ['references', `https://x.example/?q=${'&#107;'.repeat(50_000)}`],
    ['quoted fields', `password='a' password="b" `.repeat(10_000)],
    ['fields with open quotes', `password='a' ${'n=“ '.repeat(50_000)}`],
    ['fields with apostrophes', `password='a' ${"n=' it's n=“ we’re ".repeat(20_000)}`],
    ['fields that never close', `password='a' ${'n="*x '.repeat(50_000)}`],
    ['fields before an opening quote', `password='a' ${'n="*x '.repeat(50_000)} "b`],
    ['open quotes', `password='${"a' 'b ".repeat(30_000)}`],
    ['closed quotes', `"https://x.example/${'?a=b",['.repeat(30_000)}`],
    ['curly quotes', `password=‘${'a’ '.repeat(20_000)}${'a’a'.repeat(20_000)}`],
    ['separators', `https://x.example/?token=${'&a'.repeat(50_000)}`],
    ['fields', 'password='.repeat(30_000)],
    ['nested sign-ins', `https%3A%2F%2F${'a%40'.repeat(50_000)}`],
  ])('takes no long time over many %s', (_n, text) => {
    const start = performance.now();
    redact(text);
    expect(performance.now() - start).toBeLessThan(process.env.CI ? 6000 : 2000);
  });
  it.each([
    ['?token=!!!&id=2', '?token=[removed]&id=2'],
    ['?access_token=abc!!&id=2', '?access_token=[removed]&id=2'],
    ['?access_token=abc!!&amp;id=2', '?access_token=[removed]&amp;id=2'],
    ['?access_token=).&#38;id=2', '?access_token=[removed]&#38;id=2'],
    ['?access_token=!!&token=??&id=2', '?access_token=[removed]&token=[removed]&id=2'],
    ['?token=&id=2', '?token=&id=2'],
    ['?access_token=[removed]!!&id=2', '?access_token=[removed]&id=2'],
    ['?access_token=[removed]-SAMPLE&id=2', '?access_token=[removed]&id=2'],
    ['?access_to&#107;en=SAMPLE', '?access_to&#107;en=[removed]'],
    ['?access_to&#x6B;en=SAMPLE&id=2', '?access_to&#x6B;en=[removed]&id=2'],
    ['?id=2&access_to&#107;en=SAMPLE', '?id=2&access_to&#107;en=[removed]'],
    ['?id=2&amp;access_to&#x06b;en=!!&amp;n=1', '?id=2&amp;access_to&#x06b;en=[removed]&amp;n=1'],
    ['?id=2&amp;&#97;ccess&lowbar;token=SAMPLE', '?id=2&amp;&#97;ccess&lowbar;token=[removed]'],
    ['?acc&shy;ess_co&#100;e=1&co&shy;de=SAMPLE', '?acc&shy;ess_co&#100;e=1&co&shy;de=[removed]'],
    ['?to&amp;#107;en=SAMPLE', '?to&amp;#107;en=[removed]'],
    ['?access_to&#107en=SAMPLE', '?access_to&#107en=[removed]'],
    ['?i&#100;=2&#38;n=&#49;', '?i&#100;=2&#38;n=&#49;'],
  ])('an address that goes on, or a name written with references: %s', (query, kept) => {
    const [text, want] = [query, kept].map((q) => `(See https://x.example/${q}), then &#107;.`);
    expect(redact(text!).text).toBe(want);
    expect(redact(want!)).toEqual({ text: want, removed: 0 });
  });
  it('a quote right around the address also ends the punctuation in it', () => {
    expect(redact('<a href="https://x.example/?token=a!!">Apply</a>').text).toBe(
      '<a href="https://x.example/?token=[removed]">Apply</a>',
    );
  });
  it('reads the name of a field and a sign-in as they are shown', () => {
    expect(redact('client_secr&#101;t=SAMPLE and pass&#x77;ord&colon; SAMPLE one').text).toBe(
      'client_secr&#101;t=[removed] and pass&#x77;ord&colon; [removed]',
    );
    expect(redact('client_sec&shy;ret=SAMPLE and more').text).toBe(
      'client_sec&shy;ret=[removed] and more',
    );
    expect(redact('https:&#x2F;&#x2F;me:SAMPLE@x.example&#x2F;a').text).toBe(
      'https:&#x2F;&#x2F;[removed]@x.example&#x2F;a',
    );
  });
  it('nor does one that was closed before the address', () => {
    expect(redact('They say "yes": https://x.example/?token=one",[SECRET now').text).toBe(
      'They say "yes": https://x.example/?token=[removed] now',
    );
  });
  it.each([`one'>SECRET`, 'one">SECRET', 'one&#39;&gt;SECRET', 'one&quot;&gt;SECRET'])(
    'a quote that nothing opened closes nothing: %s',
    (value) => {
      expect(redact(`See https://x.example/?token=${value} now`).text).toBe(
        'See https://x.example/?token=[removed] now',
      );
    },
  );
  it.each([
    ['password=‘two words’ and travel', 'password=‘[removed]’ and travel'],
    ['password=‘two words’, and travel', 'password=‘[removed]’, and travel'],
    ['(password=‘two words’). The job’s travel', '(password=‘[removed]’). The job’s travel'],
    ['password=‘two words’ and ‘some’ travel', 'password=‘[removed]’ and ‘some’ travel'],
    ['password=‘it’s two words’ and travel', 'password=‘[removed]’ and travel'],
    ['password=‘the dogs’ words’ and travel', 'password=‘[removed]’ and travel'],
    ['password=‘one’-two’ and travel', 'password=‘[removed]’ and travel'],
    ['password=‘two words and travel', 'password=‘[removed]'],
    ['password=“two words” and travel', 'password=“[removed]” and travel'],
    ["password='it's two words' and travel", "password='[removed]' and travel"],
    ["password='the dogs' words' and travel", "password='[removed]' and travel"],
    [
      'password=&#39;the dogs&#39; words&#39; and travel',
      'password=&#39;[removed]&#39; and travel',
    ],
    ['password="the 5" words" and travel', 'password="[removed]" and travel'],
    ["password='one'-two' and travel", "password='[removed]' and travel"],
    ["password='two words' and 'some' travel", "password='[removed]' and 'some' travel"],
    ["password='two words' and the job's travel", "password='[removed]' and the job's travel"],
    ["{'password':'two words','n':'it is'}", "{'password':'[removed]','n':'it is'}"],
    ['{"password": "two words ", "n": ""}', '{"password": "[removed]", "n": ""}'],
    ['<x password="two words" n="1"/>', '<x password="[removed]" n="1"/>'],
    ...[
      '<x password="two words" hours="≥50 hours a week"/>',
      '<x password="two words" hours=">50 hours a week"/>',
      '<x password="two words" hours=" 50 hours a week"/>',
      '<x password="two words" hours="&ge;50 hours a week"/>',
      '<x password="two words" hours="*50 hours" note=""/>',
      '&lt;x password=&quot;two words&quot; hours=&quot;≥50 hours a week&quot;/&gt;',
      'password="two words" note="⚠ On-call required"',
      'password="two words" note = " On-call required"',
      'password="two words". Note: "! On-call required"',
      "password='two words' note='≥ 50 hours' and travel",
      'password=&#39;two words&#39; note&#x3D;&#39; 50 hours&#39; and travel',
      'password="two words" screen=\'5" wide\' and travel',
      'password=‘two words’ note=“the dogs’ walk” and travel',
      '{"password":"two words","⚠ note":"≥50 hours"}',
      '{"password": "two words", "note": ", 50 hours"}',
    ].map((text) => [text, text.replace('two words', '[removed]')]),
    ["password='the dogs' words=' and travel", "password='[removed]' and travel"],
    [`password="two n='x' words" and travel`, 'password="[removed]" and travel'],
    ["password='the dogs' words=' and we're remote", "password='[removed]' and we're remote"],
    [
      'password=&#39;the dogs&#39; words=&#39; and we&#39;re remote',
      'password=&#39;[removed]&#39; and we&#39;re remote',
    ],
    ["password='two' words=' and it\\' remote", "password='[removed]' and it\\' remote"],
    ["password='two' words=' and 'some' travel", "password='[removed]' and 'some' travel"],
    ['password="the 5" words=" and 5"x7 travel', 'password="[removed]" and 5"x7 travel'],
    [
      "password='two words' note=' we're remote' and travel",
      "password='[removed]' note=' we're remote' and travel",
    ],
    [
      'password="two words" note=" a \\" b" and travel',
      'password="[removed]" note=" a \\" b" and travel',
    ],
    ['client_secret="two words=" and travel', 'client_secret="[removed]" and travel'],
    ['{"client_secret":"two words==","n":"≥5"}', '{"client_secret":"[removed]","n":"≥5"}'],
    [
      '{&quot;password&quot;:&quot;two words&quot;,&quot;n&quot;:&quot;1&quot;}',
      '{&quot;password&quot;:&quot;[removed]&quot;,&quot;n&quot;:&quot;1&quot;}',
    ],
    ['password=&#39;it&#39;s two words&#39; and travel', 'password=&#39;[removed]&#39; and travel'],
  ])('a quoted value ends at its own quote: %s', (text, kept) => {
    expect(redact(`${text}\nRemote`)).toEqual({ text: `${kept}\nRemote`, removed: 1 });
    expect(redact(kept)).toEqual({ text: kept, removed: 0 });
  });
  it('ends at the markup around an address', () => {
    const at = 'https://x.example/?token=SECRET';
    for (const [before, after] of [
      ['<a href="', '">Apply here</a>'],
      ['<b>', '</b> and more'],
      ['<', '> and more'],
      ['{"url":"', '","n":1}'],
      ['{"note":"See ', '","title":"Engineer"}'],
      ["<a href='", "'>Apply here</a>"],
      ['<a href="', '"/>Apply here'],
      ['&lt;a href=&quot;', '&quot;&gt;Apply here&lt;/a&gt;'],
      ['{&quot;url&quot;:&quot;', '&quot;,&quot;n&quot;:1}'],
      ['&lt;b&gt;', '&lt;/b&gt; and more'],
      ['See ', '&nbsp;and more'],
      ['&ldquo;', '&rdquo;, they say'],
      ['', '&amp;id=2'],
      ['', '&id=2'],
      ['', '&#38;id&#61;2'],
      ['{"html":"<a href=\\"', '\\">Apply</a>"}'],
      ['{\\"url\\":\\"', '\\",\\"n\\":1}'],
      ['["', '",["x"]]'],
      ['See ', '<br>Remote'],
    ] as const)
      expect(redact(before + at + after).text).toBe(
        `${before}https://x.example/?token=[removed]${after}`,
      );
  });
  it.each([
    'Authorization: Basic SECRET',
    '{"token":"SECRET","n":1}',
    'Token: SECRET',
    'aws_secret_access_key=SECRET',
    'Password: my SECRET phrase',
    '{"password": "my SECRET phrase"}',
    'DB_PASSWORD=SECRET',
    'password="my SECRET phrase"',
    "password = 'my SECRET phrase' and more",
    'password="my \\" SECRET phrase"',
    'password=“it’s my SECRET phrase”',
    'client_secret="my SECRET phrase"',
    'api key: `my SECRET phrase`',
    'password=&quot;my SECRET phrase&quot;',
    '{&quot;access_token&quot;:&quot;my SECRET&quot;,&quot;n&quot;:1}',
    'password=&#39;my &quot;SECRET&quot; phrase&#39;',
  ])('%s', (text) => {
    const r = redact(text);
    expect([r.text.includes('SECRET'), r.removed]).toEqual([false, 1]);
    expect(redact(r.text)).toEqual({ text: r.text, removed: 0 });
  });
  it.each([
    'Work authorization: basic checks apply. Ohio only.',
    'Experience with token economics: required.',
    'https://x.example/?author=ann&authority=city&sessions=2',
    'https://x.example/?to=https%3A%2F%2Fmedium.example%2F%40ann&x=a%40b',
  ])('keeps %s', (text) => {
    expect(redact(text)).toEqual({ text, removed: 0 });
  });
});
