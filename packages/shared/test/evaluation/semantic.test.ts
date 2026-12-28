import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  bears,
  claimsOf,
  confirmed,
  passagesOf,
  readForms,
  readReply,
  SEMANTIC_READER,
  semanticHolds,
  together,
  uncoveredPassages,
  type Annotation,
  type Extraction,
} from '../../src/evaluation';
import { toCapture } from '../../src/evaluation/capture';
import { evaluateLead } from '../../src/evaluation/engine';
import { build, input, profile, why } from './post';

/** Everything here is made up. Each reply is written in this file; no model is involved. */
const text = (...lines: string[]) => ['Backend Engineer', ...lines].join('\n');
type Entry = [string, { quote?: string; fact: object }[], string?];
/** A reply for a text: what it says of the passages named, and nothing of the others. */
function reply(t: string, entries: Entry[], alternatives: unknown[] = []) {
  const passages = passagesOf(t);
  return {
    passages: entries.map(([words, facts, rest = 'all_cited']) => {
      const n = passages.findIndex((p) => p.words === words) + 1;
      if (!n) throw new Error(words);
      return {
        n,
        facts: facts.map((f) => ({ quote: f.quote ?? words, fact: JSON.stringify(f.fact) })),
        rest,
      };
    }),
    alternatives,
  };
}
const read = (t: string, entries: Entry[], hold = (_says: string, _words: string) => true) => {
  const r = readReply(t, reply(t, entries))!;
  const claims = claimsOf(t, r);
  return {
    r,
    claims,
    x: confirmed(
      r,
      claims,
      claims.map((c) => hold(c.says, c.words)),
    ),
  };
};
const known = { state: 'stated', confidence: 'documented', sources: [] };
/** An owner who takes no on-call work. */
const OWNER = profile({
  preferences: [
    ...(profile().preferences as object[]),
    { ...known, id: 'oc', kind: 'workload', what: 'on_call', limit: null, beyond: 'exclude' },
  ],
});
const judge = (t: string, model?: Extraction, over: Partial<Extraction> = {}) => {
  const made = build({ lines: ['x'] });
  const x = { ...readForms(t), ...over };
  const sha256 = createHash('sha256').update(t).digest('hex');
  const supplied = { ...made.supplied, method: 'api' as const, text: t, sha256 };
  const i = input({ lines: ['x'] }, { items: OWNER });
  i.sources[0]!.observations = [toCapture(supplied, x, new Map())];
  i.extractions = { [supplied.snapshot_id]: x };
  if (model) i.semantic = { [supplied.snapshot_id]: model };
  return evaluateLead(i);
};
const onCall = (value: number | null = null, obligation = 'required') => ({
  fact: { kind: 'workload', what: 'on_call', value, obligation },
});
const REMOTE = 'Fully remote. Open to residents of any state.';
const PAGER = 'Every other week the pager is yours.';

describe('what a claim needs from its own words', () => {
  const load = (what: string, value: number | null, obligation = 'required') =>
    ({ kind: 'workload', what, value, obligation }) as unknown as Annotation;
  const need = (needs: object, strength = 'required') =>
    ({ kind: 'requirement', strength, needs }) as unknown as Annotation;
  const years = (competency: string | null, months: number) =>
    need({ test: 'experience', competency, months, wording: 'at_least' });
  const pay = (min: string | null, max: string | null) =>
    ({ kind: 'pay', min, max }) as unknown as Annotation;
  it.each<[string, Annotation, boolean]>([
    ['You carry the pager.', load('on_call', null), true],
    ['You own what you build.', load('on_call', null), false],
    ['There is no on-call.', load('on_call', null), false],
    ['There is no on-call.', load('on_call', 0), true],
    ['You are on call.', load('on_call', 0), false],
    ['Expect 50 hours a week.', load('typical_hours', 50), true],
    ['Expect 50 hours a week.', load('typical_hours', 5), false],
    ['Expect 50 hours a week.', load('typical_hours', 55), false],
    ['5+ years of Haskell', years('Haskell', 60), true],
    ['five years of Haskell', years('Haskell', 60), true],
    ['5+ years of Haskell', years('Haskell', 72), false],
    ['5+ years of Haskell', years('Rust', 60), false],
    ['Our company is 5 years old', years('Haskell', 60), false],
    ['A degree is not required', need({ test: 'education', level: 'bachelor' }), false],
    ['$90,000 to $145,000', pay('90000', '145000'), true],
    ['$90k - $145k', pay('90000', '145000'), true],
    ['$90,000 to $145,000', pay('90000', '155000'), false],
    ['We use C++ and Go', { kind: 'technology', name: 'C++' } as Annotation, true],
    ['We use C++ and Go', { kind: 'technology', name: 'C' } as Annotation, false],
    [
      'Do not use AI tools',
      { kind: 'workflow', fact: 'ai_forbidden', value: 'yes' } as Annotation,
      true,
    ],
    [
      'We build AI tools',
      { kind: 'workflow', fact: 'ai_forbidden', value: 'yes' } as Annotation,
      false,
    ],
    [
      'You work with great people',
      { kind: 'workflow', fact: 'delegation_permitted', value: 'yes' } as Annotation,
      false,
    ],
    ['See https://a.example', { kind: 'original_link' } as Annotation, false],
  ])('%s', (quote, a, ok) => expect(bears(quote, a)).toBe(ok));
});

describe('a reply about a text', () => {
  const t = text(REMOTE, PAGER, 'We like tea.');
  it('gives facts with their places in the stored text', () => {
    const { x } = read(t, [[PAGER, [onCall()]]]);
    expect(x).toMatchObject({ method: 'model', producer: SEMANTIC_READER, reviewed: false });
    const [at] = x.annotations[0]!.evidence;
    expect(t.slice(at!.start, at!.end)).toBe(PAGER);
    expect(semanticHolds(t, x)).toBe(true);
  });
  it.each<[string, unknown, string]>([
    ['words that are not there', { quote: 'You are on call.', ...onCall() }, 'unsupported_claim'],
    ['words of another passage', { quote: 'We like tea.', ...onCall() }, 'unsupported_claim'],
    ['no words', { quote: ' ', ...onCall() }, 'unsupported_claim'],
    ['words said twice', { quote: 'e', ...onCall() }, 'quote_repeated'],
    ['a fact nobody knows', { fact: { kind: 'approve' } }, 'invalid_fact'],
    ['a verdict', { fact: { ...onCall().fact, reviewed: true } }, 'invalid_fact'],
    ['another number', onCall(12), 'words_do_not_say_it'],
  ])('%s: the claim is dropped and the passage stays unread', (_n, f, why) => {
    const { r, x } = read(t, [[PAGER, [f as { fact: object }], 'tasks']]);
    expect(r.refused).toEqual({ [why]: 1 });
    expect([x.annotations, x.ignored]).toEqual([[], []]);
  });
  it('knows a city by its usual short form, and no city by anything less', () => {
    const at = (words: string, city: string) => {
      const text = `Tools Engineer\n\n${words}`;
      const fact = {
        kind: 'location',
        mode: 'onsite',
        residence: { rule: 'unspecified' },
        offices: [{ city, state: null }],
      };
      return read(text, [[words, [{ quote: words, fact }], 'all_cited']]).x.annotations.length;
    };
    expect(at('This is an in-person role based in NYC.', 'New York City')).toBe(1);
    expect(at('This is an in-person role based in NYC.', 'New York')).toBe(1);
    expect(at('You work in our downtown SF office.', 'San Francisco')).toBe(1);
    expect(at('This is an in-person role based in NYC.', 'Austin')).toBe(0);
    expect(at('You work in our office on sf pages.', 'San Francisco')).toBe(0);
  });
  it('refuses one of several ways to work when it names no other way', () => {
    const line = 'You work in our Fargo office, or fully remote.';
    const u = text(line, 'We like tea.');
    const way = (quote: string, mode: string) => ({
      quote,
      fact: { kind: 'location', mode, option: true, residence: { rule: 'unspecified' } },
    });
    const office = way('You work in our Fargo office', 'onsite');
    const alone = read(u, [[line, [office]]]);
    expect([alone.r.refused, alone.x.annotations]).toEqual([{ option_alone: 1 }, []]);
    expect(alone.x.unread).toHaveLength(1);
    const both = read(u, [[line, [office, way('or fully remote', 'remote')]]]);
    expect([both.r.refused, both.x.annotations.length]).toEqual([{}, 2]);
  });
  it('shows the second look the heading above', () => {
    const u = text('Nice to have', 'Haskell.');
    const fact = {
      kind: 'requirement',
      strength: 'preferred',
      needs: { test: 'skill', competency: 'Haskell', level: 'proficient' },
    };
    const { claims } = read(u, [
      ['Nice to have', [], 'heading'],
      ['Haskell.', [{ quote: 'Haskell', fact }]],
    ]);
    expect(claims).toMatchObject([{ under: 'Nice to have' }]);
  });
  it('settles a guess of the rules that a job may be remote, and no guess the other way', () => {
    const line = 'This is an in-person role based in NYC, with remote work on some days as needed.';
    const text = `Tools Engineer\nLocation: New York City\nWorkplace type: OnSite\n\n${line}`;
    const rules = readForms(text);
    const remote = (x: Extraction) =>
      x.annotations.filter((a) => a.kind === 'location' && a.mode === 'remote').length;
    expect(remote(rules)).toBe(1);
    const says = (mode: string, over = {}) => {
      const offices = [{ city: 'New York City', state: 'NY' }];
      const fact = { kind: 'location', mode, residence: { rule: 'unspecified' }, offices, ...over };
      const { x } = read(text, [[line, [{ quote: line, fact }], 'all_cited']]);
      return remote(together(text, rules, x));
    };
    expect(says('onsite')).toBe(0);
    // A choice with nothing to choose from is refused, so the guess stays and nothing is settled.
    expect(says('onsite', { option: true })).toBe(1);
    // A field of the board is no guess, and neither is a quote that does not say remote.
    const board = `Tools Engineer\nLocation: New York, NY (Hybrid) or Remote (US)\n\nWe mend.`;
    const here = 'Location: New York, NY (Hybrid) or Remote (US)';
    const fact = {
      kind: 'location',
      mode: 'hybrid',
      residence: { rule: 'unspecified' },
      offices: [{ city: 'New York City', state: 'NY' }],
    };
    const field = read(board, [[here, [{ quote: here, fact }], 'all_cited']]).x;
    expect(field.annotations).toHaveLength(1);
    expect(remote(together(board, readForms(board), field))).toBe(remote(readForms(board)));
    expect(remote(readForms(board))).toBe(1);
    // A model that reads remote work takes nothing of the rules away.
    expect(says('remote', { offices: undefined })).toBe(2);
  });
  it('one field given twice is refused, and so is what is no reply', () => {
    const twice = reply(t, [[PAGER, [onCall()]]]);
    twice.passages[0]!.facts[0]!.fact =
      '{"kind":"workload","what":"on_call","value":null,"obligation":"optional","obligation":"required"}';
    expect(readReply(t, twice)!.refused).toEqual({ invalid_fact: 1 });
    for (const bad of [null, 'ok', {}, { passages: 'all' }]) expect(readReply(t, bad)).toBeNull();
  });
  it('a passage that does not exist counts for nothing, and one spoken of twice stays unread', () => {
    const good = reply(t, [[PAGER, [], 'tasks']]);
    good.passages.push({ n: 99, facts: [], rest: 'tasks' }, { ...good.passages[0]! });
    const r = readReply(t, good)!;
    expect([r.refused, r.asides.length]).toEqual([{ no_such_passage: 1, passage_malformed: 1 }, 0]);
  });
  it('a lost half of "A or B" takes the other half with it', () => {
    const line = 'Haskell or Rust.';
    const u = text(line);
    const skill = (c: string) => ({
      quote: c,
      fact: {
        kind: 'requirement',
        strength: 'required',
        needs: { test: 'skill', competency: c, level: 'proficient' },
      },
    });
    const both = [
      {
        strength: 'required',
        members: [
          { n: 2, fact: 1 },
          { n: 2, fact: 2 },
        ],
      },
    ];
    const r = readReply(u, reply(u, [[line, [skill('Haskell'), skill('Rust')]]], both))!;
    const claims = claimsOf(u, r);
    // Asked about as one, since each alone would be a demand that nobody made.
    expect(claims).toMatchObject([{ of: 'group', words: 'Haskell \u2026 Rust', passage: line }]);
    expect(claims[0]!.says).toMatch(
      /^any one of these is enough \(required\): .*Haskell.* \| .*Rust/,
    );
    expect(confirmed(r, claims, [true]).groups).toHaveLength(1);
    expect(confirmed(r, claims, [false]).annotations).toEqual([]);
    const lost = [
      {
        strength: 'required',
        members: [
          { n: 2, fact: 1 },
          { n: 2, fact: 7 },
        ],
      },
    ];
    // It names a place that is not there, so either fact may be the other half.
    const gone = readReply(u, reply(u, [[line, [skill('Haskell'), skill('Rust')]]], lost))!;
    expect([gone.annotations, gone.groups]).toEqual([[], []]);
    expect(gone.unread.map((r) => u.slice(r.start, r.end))).toEqual(['Haskell', 'Rust']);
  });

  describe('malformed alternatives', () => {
    const line = 'Haskell or Rust.';
    const place = 'You work in our office in Fargo, or from home.';
    const other = 'Bachelor degree.';
    const u = text(line, place, other);
    const need = (needs: object) => ({ kind: 'requirement', strength: 'required', needs });
    const skill = (c: string) => ({
      quote: c,
      fact: need({ test: 'skill', competency: c, level: 'proficient' }),
    });
    const degree = need({ test: 'education', level: 'bachelor', field: null });
    const office = {
      kind: 'location',
      mode: 'onsite',
      residence: { rule: 'unspecified' },
      offices: [{ city: 'Fargo', state: 'ND' }],
    };
    const at = (n: unknown, fact: unknown) => ({ n, fact });
    const got = (alternatives: unknown) => {
      const r = reply(u, [
        [line, [skill('Haskell'), skill('Rust')]],
        [place, [{ quote: 'You work in our office in Fargo', fact: office }]],
        [other, [{ quote: 'Bachelor degree', fact: degree }]],
      ]);
      const x = readReply(u, { ...r, alternatives })!;
      return {
        kept: x.annotations.map((a) => u.slice(a.evidence[0]!.start, a.evidence[0]!.end)),
        groups: x.groups.length,
        unread: x.unread.map((r) => u.slice(r.start, r.end)),
      };
    };
    const group = (...members: unknown[]) => ({ strength: 'required', members });
    it.each<[string, unknown, string[]]>([
      [
        'one member',
        [group(at(2, 1))],
        ['Rust', 'You work in our office in Fargo', 'Bachelor degree'],
      ],
      [
        'a strength of no known kind',
        [{ strength: 'maybe', members: [at(2, 1), at(2, 2)] }],
        ['You work in our office in Fargo', 'Bachelor degree'],
      ],
      [
        'a member without its place',
        [group(at(2, 1), { n: 2 })],
        ['You work in our office in Fargo', 'Bachelor degree'],
      ],
      ['a place to work', [group(at(3, 1), at(3, 1))], ['Haskell', 'Rust', 'Bachelor degree']],
      [
        'too many members',
        [group(...Array(21).fill(at(2, 1)))],
        ['Rust', 'You work in our office in Fargo', 'Bachelor degree'],
      ],
      // Nobody can tell what these joined, so no requirement is left standing alone.
      ['no members', [group()], ['You work in our office in Fargo']],
      [
        'members that are no list',
        [{ strength: 'required', members: 'both' }],
        ['You work in our office in Fargo'],
      ],
      ['no list of groups', null, ['You work in our office in Fargo']],
    ])('%s: what it joined is dropped and stays unread', (_n, alternatives, kept) => {
      const r = got(alternatives);
      expect([r.kept, r.groups]).toEqual([kept, 0]);
      const all = ['Haskell', 'Rust', 'You work in our office in Fargo', 'Bachelor degree'];
      expect(r.unread.sort()).toEqual(all.filter((q) => !kept.includes(q)).sort());
    });
    it('a sound group beside a broken one stays', () => {
      const r = got([group(at(2, 1), at(2, 2)), group(at(4, 1))]);
      expect([r.kept, r.groups]).toEqual([
        ['Haskell', 'Rust', 'You work in our office in Fargo'],
        1,
      ]);
    });
  });
  it('words of a lost claim stay unread even where another fact cites them', () => {
    const r = read(t, [
      [PAGER, [onCall(), { quote: PAGER.slice(0, 12), fact: { kind: 'approve' } }]],
    ]);
    expect(r.x.annotations).toHaveLength(1);
    expect(r.x.unread).toHaveLength(1);
    const left = uncoveredPassages(t, together(t, readForms(t), r.x));
    expect(left.map((q) => t.slice(q.start, q.end))).toContain(PAGER);
  });
});

describe('what a passage set aside needs', () => {
  const left = (t: string, x: Extraction) =>
    uncoveredPassages(t, together(t, readForms(t), x)).map((r) => t.slice(r.start, r.end));
  it('one that nobody mentions, or that is unclear, stays unread', () => {
    const t = text(REMOTE, 'We like tea.', 'We dance.');
    const { x } = read(t, [['We dance.', [], 'unclear']]);
    expect(left(t, x)).toEqual(['We like tea.', 'We dance.']);
  });
  it('one with a word that often carries a condition is asked about again', () => {
    const travel = 'Our team meets for a week of travel twice a year.';
    const t = text(REMOTE, 'We like tea.', travel);
    const entries: Entry[] = [
      ['We like tea.', [], 'about_company'],
      [travel, [], 'about_company'],
    ];
    const { claims, x } = read(t, entries, () => false);
    expect(claims.map((c) => c.words)).toEqual([travel]);
    expect(left(t, x)).toEqual([travel]);
  });
  it('words left over beside a fact are not covered by it', () => {
    const line = 'Bachelor degree, and you live within 30 miles of Fargo.';
    const t = text(REMOTE, line);
    const degree = {
      quote: 'Bachelor degree',
      fact: {
        kind: 'requirement',
        strength: 'required',
        needs: { test: 'education', level: 'bachelor', field: null },
      },
    };
    expect(left(t, read(t, [[line, [degree]]]).x)).toEqual([
      ', and you live within 30 miles of Fargo.',
    ]);
  });
});

describe('what it does to an evaluation', () => {
  const t = text('Company: Juniper Example', REMOTE, PAGER, 'We like tea.');
  const all: Entry[] = [
    [PAGER, [onCall()]],
    ['We like tea.', [], 'about_company'],
  ];
  it('a duty that the rules cannot read rules the job out, with its words', () => {
    expect(judge(t).action).toBe('review');
    const r = judge(t, read(t, all).x);
    expect(r.action).toBe('reject');
    const f = r.sources[0]!.findings.find((q) => q.effect === 'reject')!;
    expect(t.slice(f.evidence[0]!.start, f.evidence[0]!.end)).toBe(PAGER);
    expect(r.sources[0]!.findings.map((q) => q.code)).toContain('read_by_model');
  });
  const harmless = text(
    'Company: Juniper Example',
    REMOTE,
    'Terms',
    '- No on-call',
    'We like tea.',
  );
  it('clears a job only when nothing is left unread', () => {
    expect(judge(harmless).action).toBe('review');
    const whole = read(harmless, [['We like tea.', [], 'about_company']]);
    expect([judge(harmless, whole.x).action, why(judge(harmless, whole.x))]).toEqual([
      'continue',
      [],
    ]);
    expect(judge(harmless, read(harmless, [['We like tea.', [], 'unclear']]).x).action).toBe(
      'review',
    );
  });
  it('the title of another trade is not cleared because no line warns of it', () => {
    // An accounting manager was once cleared, since none of the words looked for were there.
    const other = 'You run the monthly close and the books of three entities.';
    const a = ['Accounting Manager', 'Company: Juniper Example', REMOTE, other].join('\n');
    expect(judge(a).action).not.toBe('continue');
    const silent = read(a, []);
    expect(judge(a, silent.x).action).not.toBe('continue');
  });
  it('an office with some remote days is no choice, and an office elsewhere rules the job out', () => {
    const line = 'This is an in-person role based in NYC, with remote work on some days as needed.';
    const u = text(
      'Company: Juniper Example',
      'Location: New York City',
      'Workplace type: OnSite',
      line,
    );
    const at = (over = {}) => ({
      kind: 'location',
      mode: 'hybrid',
      residence: { rule: 'unspecified' },
      offices: [{ city: 'NYC', state: 'NY' }],
      ...over,
    });
    const said = (fact: object) => judge(u, read(u, [[line, [{ fact }]]]).x);
    expect(judge(u).action).toBe('review');
    // Said wrongly it settles nothing. It must not clear the job, nor look read.
    expect(said(at({ option: true })).action).toBe('review');
    const r = said(at());
    expect(r.action).toBe('reject');
    const [f] = r.sources[0]!.screening!.reasons;
    const cited = f!.evidence.flatMap((e) => ('start' in e ? [u.slice(e.start, e.end)] : []));
    expect([f!.code, cited.at(-1)]).toEqual(['remote', line]);
  });
  it.each([
    [
      'Tulsa',
      'OK',
      'You join us at our Tulsa office four days a week and work from home on Fridays.',
    ],
    ['Boise', 'ID', 'Hybrid: Tuesdays to Thursdays in Boise, remote on the other days.'],
  ])('holds for other words too: %s', (city, state, line) => {
    const u = text('Company: Juniper Example', line);
    const n = passagesOf(u).filter((p) => line.includes(p.words));
    const said = (option: boolean) => {
      const entries = n.map((p, k): Entry => {
        const fact = {
          kind: 'location',
          mode: 'hybrid',
          residence: { rule: 'unspecified' },
          offices: [{ city, state }],
          ...(option ? { option } : {}),
        };
        return k ? [p.words, [], 'unclear'] : [p.words, [{ fact }]];
      });
      return judge(u, read(u, entries).x).action;
    };
    expect([said(true), said(false)]).toEqual(['review', 'reject']);
  });
  it('an office in one sentence rules it out, with a remark on remote days in the next', () => {
    const office = 'The team sits together in the Omaha office.';
    const u = text('Company: Juniper Example', `${office} Occasional remote days are fine.`);
    const fact = {
      kind: 'location',
      mode: 'onsite',
      residence: { rule: 'unspecified' },
      offices: [{ city: 'Omaha', state: 'NE' }],
    };
    expect(judge(u, read(u, [[office, [{ fact }]]]).x).action).toBe('reject');
  });
  it('disagreement with the rules is not settled in favour of either', () => {
    const u = text(
      'Location: Hybrid - Fargo, ND',
      'You can do this job from your kitchen in any state.',
    );
    const line = 'You can do this job from your kitchen in any state.';
    const place = {
      fact: { kind: 'location', mode: 'unspecified', residence: { rule: 'anywhere_us' } },
    };
    expect(judge(u, read(u, [[line, [place]]]).x).action).not.toBe('continue');
  });
  it('changed words, a changed reading or an owner who read it leave it out', () => {
    const { x } = read(t, all);
    const moved = {
      ...x,
      annotations: x.annotations.map((a) => ({ ...a, evidence: [{ start: 0, end: 7 }] })),
    };
    for (const bad of [
      moved as Extraction,
      { ...x, producer: 'posting-model/0' },
      { ...x, completeness: 'complete' as const },
      { ...x, method: 'manual' as const },
    ])
      expect(judge(t, bad).action).toBe('review');
    expect(judge(t, x, { reviewed: true }).action).not.toBe('reject');
  });
  it('two statements against each other are looked into, whoever read them', () => {
    const u = text('Company: Juniper Example', REMOTE, 'Terms', '- No on-call', PAGER);
    const r = judge(u, read(u, [[PAGER, [onCall()]]]).x);
    expect([r.action, why(r)]).toEqual([
      'review',
      ['workload_contradictory', 'workload_contradictory'],
    ]);
  });
  it('but not against a duty that the owner recorded', () => {
    const u = text('Company: Juniper Example', REMOTE, 'Terms', '- No on-call', PAGER);
    const both = together(u, readForms(u), read(u, [[PAGER, [onCall()]]]).x);
    expect(judge(u, undefined, { ...both, reviewed: true }).action).toBe('reject');
  });
  it('a text that was read in full does not stand against the newer one', () => {
    const [bad, good] = [PAGER, 'We like tea.'].map((l) =>
      text('Company: Juniper Example', REMOTE, l),
    ) as [string, string];
    const readings = {
      [bad]: read(bad, [[PAGER, [onCall()]]]).x,
      [good]: read(good, [['We like tea.', [], 'about_company']]).x,
    };
    const at = (texts: string[], known: string[]) => {
      const i = input({ lines: ['x'] }, { items: OWNER });
      const made = build({ lines: ['x'] }).supplied;
      i.extractions = {};
      i.semantic = {};
      i.sources[0]!.observations = texts.map((t, n) => {
        const id = `snap-${n}`;
        const x = readForms(t);
        i.extractions = { ...i.extractions, [id]: x };
        if (known.includes(t)) i.semantic = { ...i.semantic, [id]: readings[t]! };
        const sha256 = createHash('sha256').update(t).digest('hex');
        const o = { ...made, method: 'api' as const, text: t, sha256, snapshot_id: id };
        return toCapture({ ...o, sequence: n + 1 }, x, new Map());
      });
      return evaluateLead(i).action;
    };
    expect(at([bad], [bad])).toBe('reject');
    expect(at([bad, good], [bad])).toBe('review');
    expect(at([good, bad], [good])).toBe('review');
    expect(at([bad, good], [bad, good])).toBe('continue');
    expect(at([good, bad], [bad, good])).toBe('reject');
  });
  it('a fact both found in the same words counts once', () => {
    const u = text(REMOTE, 'Participate in our on-call rotation.');
    const { x } = read(u, [['Participate in our on-call rotation.', [onCall()]]]);
    const both = together(u, readForms(u), x);
    expect(both.annotations.filter((a) => a.kind === 'workload')).toHaveLength(1);
  });
});
