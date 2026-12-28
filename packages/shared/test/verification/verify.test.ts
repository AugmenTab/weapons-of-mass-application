import { describe, expect, it } from 'vitest';
import type { PrincipleItem } from '../../src/owner-profile';
import {
  Check,
  cleanUrl,
  namesTenant,
  OrganizationInput,
  redact,
  standing,
  suggestMatches,
  tenantOf,
} from '../../src/verification';
import { verifyLead, type VerifyInput } from '../../src/verification/engine';
import {
  BOARD,
  burden,
  FULL,
  LISTING,
  listing,
  OPEN,
  ORG,
  OTHER,
  rec,
  REPOST,
  repost,
  route,
  SITE,
  vacancy,
  world,
} from './world';

const run = (checks = FULL(), over: Partial<VerifyInput> = {}) => verifyLead(world(checks, over));
const codes = (d: ReturnType<typeof run>, i = 0) =>
  d.sources[i]!.findings.filter((f) => f.effect !== 'note').map((f) => f.code);
const without = (topic: string) => FULL().filter((r) => r.check.topic !== topic);

describe('a verified opening', () => {
  it('needs every check, says where an application would go, and permits no contact', () => {
    const d = run();
    expect(d).toMatchObject({
      outcome: 'verified',
      destination: BOARD,
      permission_to_contact: false,
      opening_id: OPEN,
    });
    for (const t of ['identity', 'board', 'vacancy', 'route', 'burden']) {
      const one = run(without(t));
      expect([t, one.outcome, one.review]).toEqual([t, 'review', 'investigate']);
    }
    expect(run([])).toMatchObject({ outcome: 'review', destination: null });
  });

  it('builds on eligibility and never improves it', () => {
    const w = world(FULL());
    const as = (action: 'reject' | 'review' | 'skipped') =>
      verifyLead({
        ...w,
        evaluation: {
          ...w.evaluation,
          lead: { action, review: action === 'review' ? 'owner_choice' : null },
          sources: [
            { source_id: LISTING, action, review: action === 'review' ? 'owner_choice' : null },
          ],
        },
      });
    expect(as('reject')).toMatchObject({ outcome: 'reject' });
    expect(as('reject').sources[0]!.skipped).toHaveLength(4);
    expect(as('reject').sources[0]!.states).toEqual({});
    expect(as('skipped').outcome).toBe('reject');
    expect(as('review')).toMatchObject({ outcome: 'review', review: 'owner_choice' });
  });

  it('holds only for a route that is down, not for a listing that cannot be opened', () => {
    const down = [...without('route'), route('temporarily_down')];
    expect(run(down)).toMatchObject({ outcome: 'hold', review: null });
    expect(run(down, { sources: [listing({ failed: 'error' })] }).outcome).toBe('review');
    expect(run(down.filter((r) => r.check.topic !== 'identity')).outcome).toBe('review');
    expect(run([...without('route'), route('disabled')]).outcome).toBe('review');
    expect(codes(run(FULL(), { sources: [listing({ failed: 'blocked' })] }))).toEqual([
      'listing_unavailable',
    ]);
  });

  it('a confirmed closure is closed; two official sources that disagree are a question', () => {
    expect(run([...without('vacancy'), vacancy('closed')]).outcome).toBe('closed');
    const both = run([...FULL(), vacancy('closed', 'site')]);
    expect([both.outcome, codes(both)]).toEqual(['review', ['vacancy_conflicting']]);
    expect(both.sources[0]!.findings[0]!.check_ids).toHaveLength(2);
    // The same source corrects itself.
    expect(run([...FULL(), vacancy('closed')]).outcome).toBe('closed');
  });

  it('expires: old evidence cannot vouch for anything, and a decision ends with its first check', () => {
    const d = run();
    // The route was seen on Dec 20 and may be relied on for three days.
    expect(d.valid_until).toBe('2026-12-23');
    expect([
      standing(d, '2026-12-22'),
      standing(d, '2026-12-23'),
      standing(d, '2026-12-20'),
    ]).toEqual(['verified', 'recheck', 'recheck']);
    const later = run(FULL(), { as_of: '2026-12-29' });
    expect(codes(later)).toEqual(expect.arrayContaining(['vacancy_stale', 'route_stale']));
    expect(later.outcome).toBe('review');
  });
});

describe('who may speak for the employer', () => {
  it('a shared board counts only when the employer’s own site links to that tenant', () => {
    const forged = 'https://boards.greenhouse.io/juniper-jobs/jobs/7';
    const claim = (from: string, quote: string) =>
      rec(
        'board',
        from,
        { organization_id: ORG, tenant: 'greenhouse:juniper-jobs', says: 'endorsed' },
        { quote },
      );
    const at = (c: ReturnType<typeof claim>) =>
      codes(run([...without('board'), c], { sources: [listing({ url: forged })] }));
    // Vouched for by itself; then with a quote that names the real tenant and not this one.
    expect(at(claim('forged', 'https://boards.greenhouse.io/juniper-jobs'))).toContain(
      'board_unverified',
    );
    expect(at(claim('site', 'Apply at https://boards.greenhouse.io/juniper.'))).toContain(
      'board_unverified',
    );
    expect(
      run([
        ...without('board'),
        rec('board', 'site', {
          organization_id: ORG,
          tenant: 'greenhouse:juniper',
          says: 'denied',
        }),
      ]).outcome,
    ).toBe('review');
  });

  describe('a link on its own site to one job', () => {
    const JOB = 'greenhouse:juniper/42';
    const URL42 = 'https://boards.greenhouse.io/juniper/jobs/42';
    const job = (
      body: Partial<{ opening_id: string; posting: string; says: 'listed' | 'denied' }> = {},
      quote = `Job link: <${URL42}> “Engineer”`,
      from = 'site',
      over = {},
    ) =>
      rec(
        'job',
        from,
        { opening_id: OPEN, posting: JOB, says: 'listed', ...body },
        { quote, ...over },
      );
    const boardSays = (says: 'endorsed' | 'denied') =>
      rec(
        'board',
        'site',
        { organization_id: ORG, tenant: 'greenhouse:juniper', says },
        { quote: 'Apply at https://boards.greenhouse.io/juniper.' },
      );
    const alone = (...c: ReturnType<typeof rec>[]) => run([...without('board'), ...c]);

    it('vouches for that job, and everything else is still needed', () => {
      const d = alone(job());
      expect([d.outcome, d.destination]).toEqual(['verified', BOARD]);
      expect(d.sources[0]!.states).toMatchObject({ job: 'verified', board: 'not_needed' });
      for (const t of ['identity', 'vacancy', 'route', 'burden'])
        expect(
          run([...without('board').filter((r) => r.check.topic !== t), job()]).outcome,
          t,
        ).toBe('review');
      const shut = without('board').filter((r) => r.check.topic !== 'vacancy');
      expect(run([...shut, job(), vacancy('closed')]).outcome).toBe('closed');
    });
    it.each<[string, ReturnType<typeof job>]>([
      [
        'another number',
        job({ posting: 'greenhouse:juniper/43' }, 'https://boards.greenhouse.io/juniper/jobs/43'),
      ],
      [
        'words that link to another number',
        job({}, 'https://boards.greenhouse.io/juniper/jobs/43'),
      ],
      [
        'words that link to two',
        job({}, `${URL42} and https://boards.greenhouse.io/juniper/jobs/43`),
      ],
      ['another board', job({}, 'https://boards.greenhouse.io/juniper-jobs/jobs/42')],
      ['another provider', job({}, 'https://jobs.lever.co/juniper/42')],
      ['another region', job({}, 'https://boards.eu.greenhouse.io/juniper/jobs/42')],
      ['the front page of the board', job({}, 'https://boards.greenhouse.io/juniper')],
      ['a number alone', job({}, 'https://juniper.example/jobs?gh_jid=42')],
      ['another opening', job({ opening_id: OTHER })],
      ['a page somebody else put up', job({}, undefined, 'press')],
      ['the posting itself', job({}, undefined, 'listing')],
      ['little confidence', job({}, undefined, 'site', { confidence: 'low' })],
      ['a record that is over', job({}, undefined, 'site', { expires_on: '2026-12-21' })],
    ])('is not one with %s', (_n, c) => {
      const d = alone(c);
      expect([d.outcome, d.destination]).toEqual(['review', null]);
      expect(codes(d)).toContain('board_unverified');
    });
    it('says nothing about another job on that board', () => {
      const other = 'https://boards.greenhouse.io/juniper/jobs/43';
      const d = run([...without('board'), job()], { sources: [listing({ url: other })] });
      expect(d.outcome).toBe('review');
      const away = run([
        ...without('board').filter((r) => r.check.topic !== 'route'),
        job(),
        route('available', other),
      ]);
      expect([away.outcome, away.destination]).toEqual(['review', null]);
    });
    it('is worth nothing once its own site speaks against the board or the job', () => {
      expect(alone(job(), boardSays('denied')).outcome).toBe('review');
      const d = alone(boardSays('endorsed'), job({ says: 'denied' }));
      expect([d.outcome, codes(d).includes('job_denied')]).toEqual(['review', true]);
    });
    it('is worth nothing for conduct or for who the employer is', () => {
      const self = rec('identity', 'site', { organization_id: ORG, says: 'confirmed' });
      expect(
        run([...without('board').filter((r) => r.check.topic !== 'identity'), self, job()]).outcome,
      ).toBe('review');
    });
    it('the board speaks for the job only where the words link to it', () => {
      const front = { ...world([]).evidence.find((d) => d.url === BOARD)! };
      const doc = {
        ...front,
        observation_id: '00000000-0000-4000-8000-000000000900',
        source_id: '00000000-0000-4000-8000-000000000901',
        url: 'https://boards.greenhouse.io/juniper',
        purpose: 'evidence' as const,
      };
      const open = (quote: string) => {
        const v = vacancy();
        return {
          ...v,
          check: { ...v.check, evidence: [{ observation_id: doc.observation_id, quote }] },
        } as typeof v;
      };
      const at = (quote: string) =>
        run([...without('board').filter((r) => r.check.topic !== 'vacancy'), job(), open(quote)], {
          evidence: [...world([]).evidence, doc],
        }).outcome;
      expect(at(`Posting 42: Engineer <${URL42}>`)).toBe('verified');
      expect(at('Posting 42: Engineer')).toBe('review');
      expect(at('Posting 43 <https://boards.greenhouse.io/juniper/jobs/43>')).toBe('review');
    });
  });

  it('two endorsed boards are both fine', () => {
    const lever = 'https://jobs.lever.co/juniper/00000000-0000-4000-8000-000000000001';
    const second = rec(
      'board',
      'site',
      { organization_id: ORG, tenant: 'lever:juniper', says: 'endorsed' },
      { quote: `See ${lever}` },
    );
    const d = run([...FULL(), second], {
      sources: [listing(), listing({ source_id: REPOST, url: lever })],
    });
    expect(d.sources.map((s) => [s.outcome, s.may_collect])).toEqual([
      ['verified', true],
      ['verified', true],
    ]);
  });

  it('a listing cannot confirm its own employer', () => {
    const self = rec('identity', 'listing', { organization_id: ORG, says: 'confirmed' });
    expect(codes(run([...without('identity'), self]))).toEqual(['identity_unverified']);
  });

  it('keeps the original open and blocks an unverified recruiter', () => {
    const d = run(FULL(), { sources: [repost(), listing()] });
    expect(d).toMatchObject({ outcome: 'verified', source_id: LISTING });
    expect(d.sources[0]).toMatchObject({ outcome: 'review', may_collect: false });
    expect(codes(d, 0)).toEqual(['authority_unverified', 'remote_unverified']);
    const by = (from: string, says: 'authorized' | 'refused' = 'authorized') =>
      rec('authority', from, { source_id: REPOST, says });
    const alone = (c: ReturnType<typeof by>) =>
      run([...FULL(), c, rec('remote', 'site', { opening_id: OPEN, says: 'confirmed' })], {
        sources: [repost()],
      });
    expect(alone(by('repost')).outcome).toBe('review');
    expect(alone(by('site', 'refused')).outcome).toBe('review');
    expect(alone(by('site'))).toMatchObject({ outcome: 'verified' });
    expect(alone(by('site')).sources[0]!.may_collect).toBe(true);
  });

  it('sends nobody to an address the employer does not control', () => {
    const d = run([
      ...without('route'),
      route('available', 'https://boards.greenhouse.io/evil/jobs/42'),
    ]);
    expect([d.outcome, d.destination, codes(d)]).toEqual([
      'review',
      null,
      ['destination_unverified'],
    ]);
  });

  it('an anonymous listing that was excluded is not looked into, and does not stop another source', () => {
    const w = world(FULL(), { sources: [repost({ opening_id: null }), listing()] });
    w.evaluation.sources[0]!.action = 'reject';
    const d = verifyLead(w);
    expect([d.outcome, d.sources[0]!.outcome, d.sources[0]!.states]).toEqual([
      'verified',
      'reject',
      {},
    ]);
  });
});

describe('conduct against private rules (invented categories)', () => {
  const rule = (
    relation: PrincipleItem['rules'][number]['relation'],
    stance: 'exclude' | 'review' | 'accept' = 'exclude',
  ): PrincipleItem =>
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
      rules: [{ relation, stance }],
    }) as PrincipleItem;
  type C = Extract<Check, { topic: 'conduct' }>;
  const found = (over: Partial<C> = {}, from = 'press') =>
    rec('conduct', from, {
      organization_id: ORG,
      division: null,
      category: 'glass_trade',
      relation: 'own_activity',
      period: 'current',
      role_contributes: 'yes',
      role_opening_id: OPEN,
      ...over,
    } as never);
  const judge = (
    records: ReturnType<typeof found>[],
    principles = [rule('own_activity')],
    over: Partial<VerifyInput> = {},
  ) => run([...FULL(), ...records], { principles, ...over });
  const says = (d: ReturnType<typeof run>) => [
    d.outcome,
    codes(d).filter((c) => !c.startsWith('eligib')),
  ];

  it('a dedicated activity fails, incidental inventory passes, silence is not a pass', () => {
    expect(says(judge([found()]))).toEqual(['reject', ['excluded_by_rule']]);
    expect(judge([found({ relation: 'incidental_customer' })]).outcome).toBe('verified');
    expect(judge([found({ relation: 'none_found' })]).outcome).toBe('verified');
    expect(says(judge([]))).toEqual(['review', ['conduct_not_checked']]);
  });

  it('a weak impression of nothing, or no approved principles, does not clear anybody', () => {
    const weak = found({ relation: 'none_found' });
    weak.check.confidence = 'low';
    expect(says(judge([weak]))).toEqual(['review', ['conduct_unverified']]);
    expect(says(run(FULL(), { principles: null }))).toEqual([
      'review',
      ['principles_not_approved'],
    ]);
  });

  it('where employees are is never a finding, even with a rule for it', () => {
    expect(judge([found({ relation: 'geography' })], [rule('geography')]).outcome).toBe('verified');
    expect(Check.safeParse({ ...found().check, relation: 'employee_religion' }).success).toBe(
      false,
    );
  });

  it.each<[string, Partial<C>, PrincipleItem, string]>([
    ['past conduct', { period: 'historical' }, rule('own_activity'), 'no_longer_current'],
    ['an unclear period', { period: 'unresolved' }, rule('own_activity'), 'period_unclear'],
    ['an unclear connection', { relation: 'unclear' }, rule('own_activity'), 'connection_unclear'],
    [
      'one division, unknown for this job',
      { division: 'Panes' },
      rule('own_activity'),
      'division_unknown',
    ],
    [
      'support the role may not touch',
      { relation: 'material_support', role_contributes: 'unknown' },
      rule('material_support'),
      'role_contribution',
    ],
    [
      'a relation without a rule',
      { relation: 'partnership' },
      rule('own_activity'),
      'no_rule_for_relation',
    ],
  ])('%s asks the owner', (_n, over, principle, code) => {
    const d = judge([found(over)], [principle]);
    expect([d.outcome, d.review, codes(d)]).toEqual(['review', 'owner_choice', [code]]);
  });

  it('another division, and an intermediary’s word alone, do not exclude', () => {
    const openings = [{ id: OPEN, organization_id: ORG, division: 'Paper' }];
    expect(codes(judge([found({ division: 'Panes' })], undefined, { openings }))).toEqual([
      'conduct_not_checked',
    ]);
    const d = judge([found({}, 'repost')], undefined, { sources: [listing(), repost()] });
    expect(codes(d)).toEqual(['needs_independent_evidence']);
  });

  it('a former parent’s conduct is shown for review and never carried over', () => {
    const relations = [
      { from_id: OTHER, to_id: ORG, kind: 'spun_off', starts: '2019', ends: 'unknown' },
    ];
    const d = judge(
      [found({ organization_id: OTHER }), found({ relation: 'none_found' })],
      undefined,
      { relations },
    );
    expect(says(d)).toEqual(['review', ['continuity_unclear']]);
    expect(
      judge([found({ organization_id: OTHER }), found({ relation: 'none_found' })]).outcome,
    ).toBe('verified');
  });

  it('asks once per rule, scope and evidence; new evidence or an expired answer asks again', () => {
    const past = found({ period: 'historical' });
    const key = (d: ReturnType<typeof run>) =>
      d.sources[0]!.findings.find((f) => f.question_key)!.question_key!;
    const question = key(judge([past]));
    const answers = (expires_on: string | null) => [
      {
        question_key: question,
        answer: 'accept' as const,
        decided_on: '2026-12-21',
        expires_on,
        order: 1,
      },
    ];
    expect(judge([past], undefined, { answers: answers('2026-12-22') })).toMatchObject({
      outcome: 'verified',
      valid_until: '2026-12-22',
    });
    expect(judge([past], undefined, { answers: answers('2026-12-21') }).outcome).toBe('review');
    // Recording the same evidence again is not a new question; a different quote or rule is.
    expect(key(judge([{ ...past, id: found().id }]))).toBe(question);
    const moved = {
      ...past,
      check: { ...past.check, evidence: [{ ...past.check.evidence[0]!, quote: 'Other words.' }] },
    };
    expect(judge([moved], undefined, { answers: answers(null) }).outcome).toBe('review');
    expect(key(judge([past], [{ ...rule('own_activity'), rules: [] }]))).not.toBe(question);
    expect(
      judge([past], undefined, { answers: [{ ...answers(null)[0]!, answer: 'exclude' }] }).outcome,
    ).toBe('reject');
    // The later answer counts, wherever it stands. Two nobody can put in order settle nothing.
    const [yes, no] = [answers(null)[0]!, { ...answers(null)[0]!, answer: 'exclude' as const }];
    const both = (a: number, b: number) =>
      [
        [
          { ...yes, order: a },
          { ...no, order: b },
        ],
        [
          { ...no, order: b },
          { ...yes, order: a },
        ],
      ].map((list) => judge([past], undefined, { answers: list }).outcome);
    expect([both(1, 2), both(2, 1), both(1, 1)]).toEqual([
      ['reject', 'reject'],
      ['verified', 'verified'],
      ['review', 'review'],
    ]);
    expect(judge([past], undefined, { answers: [yes, yes] }).outcome).toBe('verified');
  });
});

describe('what applying would take', () => {
  it('asks about unpaid tests and unclear items, and only lists the rest', () => {
    const w = (i: Partial<Extract<Check, { topic: 'burden' }>['items'][number]>) =>
      run([
        ...without('burden'),
        burden([{ what: 'test', obligation: 'required', minutes: null, paid: 'no', ...i }]),
      ]);
    expect(codes(w({}))).toEqual(['unbounded_unpaid_test']);
    expect(codes(w({ minutes: 60 }))).toEqual(['unpaid_test']);
    expect(codes(w({ obligation: 'unclear' }))).toEqual(['obligation_unclear']);
    expect(w({ obligation: 'optional' }).outcome).toBe('verified');
    expect(w({ what: 'essay' }).outcome).toBe('verified');
  });

  describe('paid work', () => {
    const NEEDED = [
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
    const term = (
      t: (typeof NEEDED)[number],
      says: 'acceptable' | 'restrictive' | 'forbidden' = 'acceptable',
    ) => rec('term', 'listing', { opening_id: OPEN, term: t, says });
    const deal = (
      checks: ReturnType<typeof rec>[],
      strategy: VerifyInput['evaluation']['strategy'] = 'deliverable',
    ) => {
      const w = world([...FULL(), ...checks]);
      return verifyLead({ ...w, evaluation: { ...w.evaluation, strategy } });
    };
    const payer = (from = 'register') =>
      rec('payer', from, { organization_id: ORG, says: 'verified' });
    const terms = (
      over: Partial<Record<(typeof NEEDED)[number], 'restrictive' | 'forbidden'>> = {},
    ) => NEEDED.map((t) => term(t, over[t]));

    it('needs a payer checked apart from the listing, and every material term', () => {
      expect(deal([payer(), ...terms()]).outcome).toBe('verified');
      expect(codes(deal([payer('listing'), ...terms()]))).toEqual(['payer_unverified']);
      expect(codes(deal([payer()]))).toHaveLength(NEEDED.length);
      expect(deal([payer(), ...terms({ upfront_payment: 'restrictive' })])).toMatchObject({
        outcome: 'review',
        review: 'owner_choice',
      });
    });
    it('a ban on automation ends automated delivery and leaves a job there alone', () => {
      expect(deal([payer(), ...terms({ automation: 'forbidden' })]).outcome).toBe('reject');
      expect(deal([payer(), ...terms({ automation: 'forbidden' })], 'consulting').outcome).toBe(
        'review',
      );
      expect(deal([...terms({ automation: 'forbidden' })], 'primary').outcome).toBe('verified');
    });
  });
});

it('order of records changes nothing, and the same input gives the same decision', () => {
  const checks = [...FULL(), vacancy('closed', 'site')];
  const w = world(checks, { sources: [listing(), repost()] });
  expect(
    verifyLead({ ...w, checks: [...checks].reverse(), evidence: [...w.evidence].reverse() }),
  ).toEqual(verifyLead(w));
  expect(verifyLead(structuredClone(w))).toEqual(verifyLead(w));
});

describe('addresses and text', () => {
  it('names the tenant of a shared board, not the host', () => {
    expect(
      [
        BOARD,
        'https://boards.eu.greenhouse.io/juniper/jobs/1',
        'https://boards.greenhouse.io/embed/job_app?for=Juniper&token=5',
        'https://boards.greenhouse.io/',
        SITE,
        'nope',
      ].map(tenantOf),
    ).toEqual([
      'greenhouse:juniper',
      'greenhouse-eu:juniper',
      'greenhouse:juniper',
      null,
      'juniper.example',
      null,
    ]);
    expect(namesTenant('see boards.greenhouse.io/juniper-jobs', 'greenhouse:juniper')).toBe(false);
    expect(namesTenant('see boards.greenhouse.io/juniper.', 'greenhouse:juniper')).toBe(true);
    expect(OrganizationInput.safeParse({ name: 'X', domain: 'boards.greenhouse.io' }).success).toBe(
      false,
    );
  });
  it('removes credentials and keeps everything else', () => {
    expect(cleanUrl('https://u:p@x.example/a?access_token=1&id=2&utm_source=z#q')).toBe(
      'https://x.example/a?id=2',
    );
    expect(cleanUrl('https://boards.greenhouse.io/embed/job_app?for=a&token=55')).toContain(
      'token=55',
    );
    expect(cleanUrl('javascript:alert(1)')).toBeNull();
    const text =
      'Go to https://u:hunter2@x.example/a?token=abc123&id=2 now.\r\nPassword: hunter2\nBearer abcdefghijklmnopqrstuv\nTokens and secret sauce 😀';
    const r = redact(text);
    expect(r.removed).toBe(4);
    expect(r.text).not.toMatch(/hunter2|abc123|abcdefghij/);
    expect(r.text).toContain('&id=2 now.\r\n');
    expect(r.text).toContain('Tokens and secret sauce 😀');
    expect(redact(r.text)).toEqual({ text: r.text, removed: 0 });
  });
});

it('suggests matches by number, then address, then words; never for an unnamed employer', () => {
  const l = (source_id: string, over: object = {}) => ({
    source_id,
    url: null,
    organization: 'Juniper Example',
    title: 'Engineer',
    requisition: null,
    ...over,
  });
  const why = (a: object, b: object) =>
    suggestMatches([l('a', a), l('b', b)]).map((m) => [m.strength, m.because]);
  expect(why({ requisition: 'R-1' }, { requisition: 'r-1' })).toEqual([['same', 'requisition']]);
  expect(why({ requisition: 'R-1', url: BOARD }, { requisition: 'R-2', url: BOARD })).toEqual([]);
  expect(why({ url: BOARD }, { url: `${BOARD}?utm_source=x` })).toEqual([['same', 'address']]);
  expect(why({}, {})).toEqual([['possible', 'title']]);
  expect(why({ organization: null, url: BOARD }, { url: BOARD })).toEqual([]);
  expect(why({}, { organization: 'Juniper Example Holdings' })).toEqual([]);
});
