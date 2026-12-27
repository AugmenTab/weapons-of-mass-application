import { describe, expect, it } from 'vitest';
import type { PrincipleItem } from '../../src/owner-profile';
import type { Check } from '../../src/verification';
import { verifyLead, type RecordedCheck, type VerifyInput } from '../../src/verification/engine';
import { BOARD, burden, FULL, listing, OPEN, ORG, rec, repost, world } from './world';

// Two records of one source from one moment: either may be the last word. So whatever is decided
// without a new look has to come out the same with the one last and with the other last.

type Make = () => RecordedCheck;
const FRESH = {};
/** What makes a record count for less, today or from tomorrow on. */
const WEAK = [
  { confidence: 'low' as const },
  { expires_on: '2026-12-21' },
  { expires_on: '2026-12-22' },
];
const TEST = { what: 'test', obligation: 'required', minutes: null, paid: 'no' } as const;

const principle = (stance: 'exclude' | 'accept') =>
  ({
    id: 'glass',
    kind: 'principle',
    state: 'stated',
    confidence: 'documented',
    sources: [{ source_id: '00000000-0000-4000-8000-000000000999' }],
    label: 'Glass trade',
    category: 'glass_trade',
    rules: (['own_activity', 'material_support', 'incidental_customer'] as const).map(
      (relation) => ({ relation, stance }),
    ),
  }) as PrincipleItem;

const conduct = (over: object, from: string, mod: object) =>
  rec(
    'conduct',
    from,
    {
      organization_id: ORG,
      division: null,
      category: 'glass_trade',
      relation: 'own_activity',
      period: 'current',
      role_contributes: 'yes',
      role_opening_id: OPEN,
      ...over,
    },
    mod,
  );
const CONDUCT = [
  { relation: 'none_found' },
  {},
  { period: 'historical' },
  { relation: 'material_support' },
  { relation: 'material_support', role_contributes: 'unknown' },
  { relation: 'unclear' },
  { relation: 'incidental_customer' },
  { relation: 'geography' },
];
const TERMS = [
  'upfront_payment',
  'fees',
  'approval_discretion',
  'disputes',
  'automation',
  'confidentiality',
  'ip_assignment',
  'data_destination',
  'account_restrictions',
  'sample_authorization',
] as const;
const says = (values: string[]) => values.map((x) => ({ says: x }));
const paid = (skip: string) => [
  rec('payer', 'register', { organization_id: ORG, says: 'verified' }),
  ...TERMS.filter((t) => t !== skip).map((term) =>
    rec('term', 'listing', { opening_id: OPEN, term, says: 'acceptable' }),
  ),
];

interface Case {
  topic: Check['topic'];
  from: string;
  other: string;
  bodies: object[];
  make: (body: object, from: string, mod: object) => RecordedCheck;
  more?: () => RecordedCheck[];
  over?: Partial<VerifyInput>;
  strategy?: VerifyInput['evaluation']['strategy'];
}
const about = (topic: 'vacancy' | 'remote' | 'identity' | 'board' | 'route' | 'payer' | 'term') => {
  const scope = {
    vacancy: { opening_id: OPEN },
    remote: { opening_id: OPEN },
    identity: { organization_id: ORG },
    board: { organization_id: ORG, tenant: 'greenhouse:juniper' },
    route: { opening_id: OPEN, url: BOARD },
    payer: { organization_id: ORG },
    term: { opening_id: OPEN, term: 'automation' },
  }[topic];
  return (body: object, from: string, mod: object) =>
    rec(topic, from, { ...scope, ...body } as never, {
      ...(topic === 'board' ? { quote: 'Apply at https://boards.greenhouse.io/juniper.' } : {}),
      ...mod,
    });
};
const CASES: [string, Case][] = [
  [
    'identity',
    {
      topic: 'identity',
      from: 'register',
      other: 'press',
      bodies: says(['confirmed', 'doubtful']),
      make: about('identity'),
    },
  ],
  [
    'board',
    {
      topic: 'board',
      from: 'site',
      other: 'site',
      bodies: says(['endorsed', 'denied']),
      make: about('board'),
    },
  ],
  [
    'vacancy',
    {
      topic: 'vacancy',
      from: 'listing',
      other: 'site',
      bodies: says(['open', 'closed', 'unclear']),
      make: about('vacancy'),
    },
  ],
  [
    'remote',
    {
      topic: 'remote',
      from: 'listing',
      other: 'site',
      bodies: says(['confirmed', 'refuted', 'unclear']),
      make: about('remote'),
    },
  ],
  [
    'route',
    {
      topic: 'route',
      from: 'listing',
      other: 'site',
      bodies: [
        ...says(['available', 'temporarily_down', 'disabled']),
        { says: 'available', url: 'https://juniper.example/apply' },
      ],
      make: about('route'),
    },
  ],
  [
    'burden',
    {
      topic: 'burden',
      from: 'listing',
      other: 'site',
      bodies: [{ items: [] }, { items: [TEST] }, { items: [{ ...TEST, obligation: 'optional' }] }],
      make: (body, from, mod) =>
        rec('burden', from, { opening_id: OPEN, later_stages: 'known', items: [], ...body }, mod),
    },
  ],
  ...(['exclude', 'accept'] as const).map((stance): [string, Case] => [
    `conduct, with a rule to ${stance}`,
    {
      topic: 'conduct',
      from: 'press',
      other: 'register',
      bodies: CONDUCT,
      make: conduct,
      over: { principles: [principle(stance)] },
    },
  ]),
  [
    'payer',
    {
      topic: 'payer',
      from: 'register',
      other: 'press',
      bodies: says(['verified', 'unverifiable']),
      make: about('payer'),
      more: () => paid('').slice(1),
      strategy: 'deliverable',
    },
  ],
  [
    'term',
    {
      topic: 'term',
      from: 'listing',
      other: 'site',
      bodies: says(['acceptable', 'restrictive', 'forbidden', 'unclear', 'not_applicable']),
      make: about('term'),
      more: () => paid('automation'),
      strategy: 'deliverable',
    },
  ],
  [
    'authority',
    {
      topic: 'authority',
      from: 'site',
      other: 'site',
      bodies: says(['authorized', 'refused', 'unclear']),
      make: (body, from, mod) =>
        rec('authority', from, { source_id: repost().source_id, ...body } as never, mod),
      over: { sources: [repost()] },
      more: () => [rec('remote', 'site', { opening_id: OPEN, says: 'confirmed' })],
    },
  ],
];

describe('two records nobody can put in order', () => {
  it.each(CASES)(
    'decide nothing that depends on which came last: %s',
    (_name, c) => {
      const rest = [...FULL().filter((r) => r.check.topic !== c.topic), ...(c.more?.() ?? [])];
      const decide = (checks: RecordedCheck[], as_of: string) => {
        const w = world([...rest, ...checks], { sources: [listing()], ...c.over, as_of });
        const d = verifyLead({
          ...w,
          evaluation: { ...w.evaluation, strategy: c.strategy ?? 'primary' },
        });
        return { said: [d.outcome, d.destination], d };
      };
      const variants: Make[] = c.bodies.flatMap((body) =>
        [FRESH, ...WEAK].map((mod) => () => c.make(body, c.from, mod)),
      );
      const beside: (() => RecordedCheck[])[] = [
        () => [],
        ...c.bodies.flatMap((body) => [
          // An earlier word of the same source, and a word of another one.
          () => [{ ...c.make(body, c.from, FRESH), order: 1 }],
          () => (c.other === c.from ? [] : [{ ...c.make(body, c.other, FRESH), order: 1 }]),
        ]),
      ];
      let [settled, open] = [0, 0];
      // Each pair once: both orders of it are compared below.
      for (const [i, x] of variants.entries())
        for (const y of variants.slice(i))
          for (const more of beside) {
            const [a, b, m] = [x(), y(), more()];
            const placed = (p: number, q: number, day: string) =>
              decide([...m, { ...a, order: p }, { ...b, order: q }], day);
            for (const day of ['2026-12-21', '2026-12-22']) {
              const tied = placed(9000, 9000, day);
              if (tied.said[0] === 'review') {
                open += 1;
                continue;
              }
              settled += 1;
              for (const [p, q] of [
                [9000, 9001],
                [9001, 9000],
              ] as const) {
                const { said } = placed(p, q, day);
                if (said.join() !== tied.said.join())
                  expect.fail(
                    `${tied.said.join()} when tied, ${said.join()} in order ${p}, ${q}: ` +
                      JSON.stringify([day, a.check, b.check, m.map((r) => r.check)]),
                  );
              }
            }
          }
      // Both happen, so neither half of this proves nothing.
      expect([settled > 0, open > 0]).toEqual([true, true]);
    },
    30_000,
  );

  it('a weak or expired unpaid test is not lost beside a listing without one', () => {
    const none = { ...burden(), order: 9000 };
    for (const mod of WEAK.slice(0, 2)) {
      const test = {
        ...rec(
          'burden',
          'listing',
          { opening_id: OPEN, items: [TEST], later_stages: 'known' },
          mod,
        ),
        order: 9000,
      };
      const go = (...more: RecordedCheck[]) =>
        verifyLead(world([...FULL().slice(0, 4), none, test, ...more]));
      expect([go().outcome, go().sources[0]!.findings.map((f) => f.code)]).toEqual([
        'review',
        ['burden_conflicting'],
      ]);
      // A fresh look afterwards settles it. One from before does not.
      expect(go({ ...burden(), order: 9001 }).outcome).toBe('verified');
      expect(go({ ...burden(), order: 1 }).outcome).toBe('review');
    }
  });

  it('what came after only one of them does not make the other certain', () => {
    const [act, clean] = [
      conduct({}, 'press', {}),
      conduct({ relation: 'none_found' }, 'press', {}),
    ];
    const later = conduct({ relation: 'incidental_customer' }, 'press', {});
    const d = verifyLead(
      world(
        [...FULL(), { ...act, order: 9000 }, { ...clean, order: 9000 }, { ...later, order: 9001 }],
        { principles: [principle('exclude')] },
      ),
    );
    expect(d.outcome).toBe('review');
    expect(d.sources[0]!.findings.map((f) => f.code)).toContain('conduct_conflicting');
  });
});

describe('the last answer', () => {
  const act = conduct({ period: 'historical' }, 'press', {});
  const decide = (as_of: string, answers: VerifyInput['answers']) =>
    verifyLead(world([...FULL(), act], { principles: [principle('exclude')], as_of, answers }));
  const question_key = decide('2026-12-21', []).sources[0]!.findings.find(
    (f) => f.question_key,
  )!.question_key!;
  const says = (
    answer: 'accept' | 'exclude',
    order: number,
    expires_on: string | null = null,
    decided_on = '2026-12-21',
  ) => ({ question_key, answer, order, expires_on, decided_on });
  const both = (answers: VerifyInput['answers']) =>
    ['2026-12-21', '2026-12-22'].map((day) => decide(day, answers).outcome);

  it('ends without bringing an earlier one back', () => {
    const until = '2026-12-22';
    expect(both([says('accept', 1), says('exclude', 2, until)])).toEqual(['reject', 'review']);
    expect(both([says('exclude', 1), says('accept', 2, until)])).toEqual(['verified', 'review']);
    // Nobody knows which came last: open today, and the end of one does not decide it either.
    expect(both([says('accept', 1), says('exclude', 1, until)])).toEqual(['review', 'review']);
    expect(both([says('accept', 1), says('accept', 1, until)])).toEqual(['verified', 'review']);
    // Until the owner says something new.
    const later = says('accept', 3, null, '2026-12-22');
    for (const first of [1, 2])
      expect(both([says('accept', 1), says('exclude', first, until), later])[1]).toBe('verified');
  });
});
