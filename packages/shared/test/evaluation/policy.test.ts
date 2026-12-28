import { describe, expect, it } from 'vitest';
import { evaluateLead } from '../../src/evaluation/engine';
import { checkItems, parseItems } from '../../src/owner-profile';
import type { Annotation } from '../../src/evaluation';
import { fact, input, profile, run, why, type Fact, type Line } from './post';

/** An invented owner who lives in Ohio and accepts offices in two invented choices of city. */
const known = { state: 'stated', confidence: 'documented', sources: [] };
const RULES = [
  { ...known, id: 'home', kind: 'location', fully_remote: false, home: 'OH', portability: [] },
  { ...known, id: 'out', kind: 'exclusions', undisclosed_party: true, unrelated_labor: true },
  {
    ...known,
    id: 'where',
    kind: 'workplace',
    order: ['remote', 'hybrid', 'onsite'],
    cities: [
      { city: 'Dayton', state: 'OH' },
      { city: 'Boise', state: 'ID' },
    ],
    relocation_help: 'improves_rank',
  },
  {
    ...known,
    id: 'hand',
    kind: 'hand_coding',
    willing: ['Haskell', 'Erlang'],
    ask: ['SQL'],
    others: 'exclude',
  },
  {
    ...known,
    id: 'noai',
    kind: 'ai_forbidden',
    when_forbidden: 'exclude',
    except: ['Haskell'],
  },
  { ...known, id: 'gap', kind: 'gaps', years: 'accept', skills: 'accept' },
  { ...known, id: 'who', kind: 'eligibility', can_obtain_clearance: true, veteran: false },
  { ...known, id: 'f1', kind: 'focus', what: 'backend', interest: 'preferred' },
  { ...known, id: 'f2', kind: 'focus', what: 'management', interest: 'unwanted' },
];
const owner = (preferences: unknown[] = RULES) => profile({ preferences });
type Loc = Extract<Annotation, { kind: 'location' }>;
const place = (
  mode: Loc['mode'],
  offices?: [string, string | null][],
  residence: Loc['residence'] = { rule: 'unspecified' },
  option?: true,
): Fact =>
  ({
    kind: 'location',
    mode,
    residence,
    ...(offices ? { offices: offices.map(([city, state]) => ({ city, state })) } : {}),
    ...(option ? { option } : {}),
  }) as Fact;
const OHIO: Loc['residence'] = { rule: 'including', states: ['OH'] };
const TITLE: Line = ['Backend Engineer', fact.title()];
const WHO: Line = ['Company: Juniper Example', fact.employer('Juniper Example')];
const HOME: Line = ['Remote, Ohio is fine.', place('remote', undefined, OHIO)];

const judge = (lines: Line[], items = owner(), title = TITLE) =>
  run({ lines: [title, WHO, ...lines] }, { items });
/** The outcome, what decided it, and the place it was given for. */
const outcome = (...lines: Line[]) => {
  const r = judge(lines);
  return [r.action, why(r)];
};
const codes = (r: ReturnType<typeof judge>) => r.sources[0]!.findings.map((f) => f.code);

describe('ways of working and cities, in the order the owner gave', () => {
  const at = (r: ReturnType<typeof judge>) => r.priority.place;
  it('ranks remote, then hybrid, then on site, and cities within each', () => {
    const all = [
      judge([HOME]),
      judge([['Hybrid in Dayton', place('hybrid', [['Dayton', 'OH']])]]),
      judge([['Hybrid in Boise', place('hybrid', [['Boise', 'ID']])]]),
      judge([['On site in Dayton', place('onsite', [['Dayton', 'OH']])]]),
    ];
    expect(all.map((r) => [r.action, at(r)])).toEqual([
      ['continue', { mode: 'remote', city: null, order: 0 }],
      ['continue', { mode: 'hybrid', city: 'Dayton, OH', order: 100 }],
      ['continue', { mode: 'hybrid', city: 'Boise, ID', order: 101 }],
      ['continue', { mode: 'onsite', city: 'Dayton, OH', order: 200 }],
    ]);
  });
  it('rejects an office elsewhere, and a home state that is left out', () => {
    expect(outcome(['On site in Fargo', place('onsite', [['Fargo', 'ND']])])).toEqual([
      'reject',
      ['office_elsewhere'],
    ]);
    // Another town of the same name is another town, and a state is not a city.
    expect(outcome(['Hybrid, Dayton', place('hybrid', [['Dayton', 'TN']])])[0]).toBe('reject');
    expect(outcome(['Hybrid, Columbus', place('hybrid', [['Columbus', 'OH']])])[0]).toBe('reject');
    expect(
      outcome(['Remote in Utah', place('remote', undefined, { rule: 'only', states: ['UT'] })]),
    ).toEqual(['reject', ['home_excluded']]);
    expect(
      outcome([
        'Only Utah residents',
        place('unspecified', undefined, { rule: 'only', states: ['UT'] }),
      ]),
    ).toEqual(['reject', ['home_excluded']]);
  });
  it('looks further where the state, the city or the place is not certain', () => {
    expect(outcome(['Remote', place('remote')])).toEqual(['review', ['home_not_confirmed']]);
    expect(outcome(['Hybrid', place('hybrid')])).toEqual(['review', ['office_not_named']]);
    expect(outcome(['Hybrid, Dayton', place('hybrid', [['Dayton', null]])])).toEqual([
      'review',
      ['office_not_named'],
    ]);
    expect(outcome()).toEqual(['review', ['place_not_stated']]);
  });
  it('one of several offices is enough', () => {
    const r = judge([
      [
        'Hybrid in Fargo or Boise',
        place('hybrid', [
          ['Fargo', 'ND'],
          ['Boise', 'ID'],
        ]),
      ],
    ]);
    expect([r.action, at(r)?.city]).toEqual(['continue', 'Boise, ID']);
  });
  it('keeps the best of several ways the text offers, and does not choose in a contradiction', () => {
    const or = judge([
      ['Hybrid in Fargo', place('hybrid', [['Fargo', 'ND']], undefined, true)],
      ['or remote from Ohio', place('remote', undefined, OHIO, true)],
    ]);
    expect([or.action, at(or)?.mode]).toEqual(['continue', 'remote']);
    expect(
      outcome(HOME, ['This role is hybrid in Dayton', place('hybrid', [['Dayton', 'OH']])]),
    ).toEqual(['review', ['place_contradictory']]);
  });
  describe('two rules about where one may live', () => {
    const UTAH: Loc['residence'] = { rule: 'only', states: ['UT'] };
    const only = (mode: Loc['mode'], option?: true): Line => [
      'Only for residents of Utah.',
      place(mode, undefined, UTAH, option),
    ];
    const none = (r: ReturnType<typeof judge>) => {
      expect(r.action).toBe('review');
      expect(codes(r)).not.toContain('place_accepted');
      expect(at(r)).toBeUndefined();
      return why(r);
    };
    it.each(['before', 'after'])('a second remote statement that leaves the state out, %s', (o) => {
      const lines = [HOME, only('remote')];
      expect(none(judge(o === 'before' ? lines.reverse() : lines))).toEqual([
        'place_contradictory',
      ]);
    });
    it.each(['before', 'after'])('a rule that names no way of working, %s', (o) => {
      const lines = [HOME, only('unspecified')];
      expect(none(judge(o === 'before' ? lines.reverse() : lines))).toEqual(['home_not_confirmed']);
    });
    it('a general yes is no way around a rule either', () => {
      const us: Line = ['Remote in the US.', place('remote', undefined, { rule: 'anywhere_us' })];
      expect(none(judge([us, only('unspecified')]))).toEqual(['home_not_confirmed']);
      expect(none(judge([us, only('remote')]))).toEqual(['place_contradictory']);
    });
    it('a rule about homes holds for an office in another state too', () => {
      const boise: Line = ['Hybrid in Boise', place('hybrid', [['Boise', 'ID']])];
      expect(none(judge([boise, only('unspecified')]))).toEqual(['home_not_confirmed']);
      // Living where the office is meets it.
      const idaho = { rule: 'only', states: ['ID'] } as const;
      const there: Line = [
        'Only for residents of Idaho.',
        place('unspecified', undefined, { ...idaho, states: ['ID'] }),
      ];
      expect(judge([boise, there]).action).toBe('continue');
      expect(none(judge([boise, ['Hybrid in Fargo', place('hybrid', [['Fargo', 'ND']])]]))).toEqual(
        ['place_contradictory'],
      );
    });
    it('what agrees is still accepted, and a real choice stays one', () => {
      const ohio: Line = ['Ohio residents.', place('unspecified', undefined, OHIO)];
      expect(judge([HOME, ohio]).action).toBe('continue');
      const or = place('remote', undefined, OHIO, true);
      expect(judge([['Remote from Ohio', or], only('remote', true)]).action).toBe('continue');
      expect(outcome(only('remote'), only('unspecified'))).toEqual(['reject', ['home_excluded']]);
    });
  });
  it('a badge that says remote decides nothing against what the text says', () => {
    const r = judge([
      ['Remote', { kind: 'location_badge', mode: 'remote' }],
      ['Hybrid in Dayton', place('hybrid', [['Dayton', 'OH']])],
    ]);
    expect(at(r)?.mode).toBe('hybrid');
    expect(outcome(['Remote', { kind: 'location_badge', mode: 'remote' }])[0]).toBe('review');
  });
  it('a way of working that is left out is rejected', () => {
    const items = owner(
      RULES.map((x) => (x.kind === 'workplace' ? { ...x, order: ['remote'] } : x)),
    );
    const r = judge([['Hybrid in Dayton', place('hybrid', [['Dayton', 'OH']])]], items);
    expect([r.action, why(r)]).toEqual(['reject', ['workplace_not_accepted']]);
  });
  it('help with moving counts only where moving is needed', () => {
    const help: Line = ['We pay for your move', { kind: 'relocation_help' }];
    const because = (...l: Line[]) => judge(l).priority.because;
    expect(because(['Hybrid in Boise', place('hybrid', [['Boise', 'ID']])], help)).toContain(
      'relocation_help',
    );
    expect(because(HOME, help)).not.toContain('relocation_help');
    expect(because(['Hybrid', place('hybrid', [['Dayton', 'OH']])], help)).not.toContain(
      'relocation_help',
    );
  });
});

describe('who writes the code', () => {
  const tech = (name: string, strength?: 'required' | 'preferred' | 'unclear') =>
    outcome(HOME, [`Write ${name} by hand`, fact.tech(name, 'hand_coding', strength)]);
  it('by hand only in what the owner named; what is open is asked about', () => {
    expect(tech('Go')).toEqual(['reject', ['vetoed_hand_coding']]);
    expect(tech('Erlang')).toEqual(['continue', []]);
    expect(tech('SQL')).toEqual(['review', ['hand_coding_unsettled']]);
    expect(tech('Go', 'preferred')).toEqual(['continue', []]);
    expect(tech('Go', 'unclear')).toEqual(['review', ['vetoed_hand_coding']]);
  });
  it('a language that is only in use is no demand to write it', () => {
    expect(outcome(HOME, ['We use Go', fact.tech('Go', 'in_use')])).toEqual([
      'review',
      ['who_implements_unknown'],
    ]);
  });
  it('being willing is never shown as being able', () => {
    const r = judge([HOME, ['Erlang', fact.tech('Erlang', 'in_use')]]);
    expect(codes(r)).toContain('willing_by_hand');
    expect(codes(r)).not.toContain('skill_recorded');
  });
  const ban: Line = ['No AI tools may be used', fact.ai('ai_forbidden')];
  it('a ban on AI tools rejects, except for work in the named languages', () => {
    expect(outcome(HOME, ban, ['Rust', fact.tech('Rust', 'in_use')])).toEqual([
      'reject',
      ['ai_forbidden', 'who_implements_unknown'],
    ]);
    expect(outcome(HOME, ban, ['Haskell', fact.tech('Haskell', 'in_use')])).toEqual([
      'continue',
      [],
    ]);
    // The exception lifts this one point and nothing else.
    expect(
      outcome(['On site in Fargo', place('onsite', [['Fargo', 'ND']])], ban, [
        'Haskell',
        fact.tech('Haskell', 'in_use'),
      ])[0],
    ).toBe('reject');
  });
  it('asks what the work is when a ban does not say, or covers both', () => {
    expect(outcome(HOME, ban)).toEqual(['review', ['ai_forbidden']]);
    const both = outcome(
      HOME,
      ban,
      ['Haskell', fact.tech('Haskell', 'in_use')],
      ['Rust', fact.tech('Rust', 'in_use')],
    );
    expect(both[0]).toBe('review');
  });
});

describe('gaps, clearance and service', () => {
  const years = fact.need(fact.years('Java', 60));
  it('shows a gap, goes on, and never calls it met', () => {
    const r = judge([HOME, ['5 years of Java', years]]);
    expect(r.action).toBe('continue');
    const leaf = r.sources[0]!.requirements!.leaves[0]!;
    expect([leaf.status, leaf.code]).toEqual(['unknown', 'time_not_recorded']);
    expect(codes(r)).toContain('time_not_recorded');
  });
  describe('years that are firmly demanded and clearly not there', () => {
    // The fictional owner has sixty months of paid engineering, all of them in Haskell.
    const need = (competency: string | null, months: number, strength?: 'preferred' | 'unclear') =>
      fact.need(fact.years(competency, months), strength ?? 'required');
    const of = (...lines: Line[]) => outcome(HOME, ...lines);
    it('reject, though ordinary gaps are accepted', () => {
      expect(of(['7+ years of software engineering', need(null, 84)])).toEqual([
        'reject',
        ['time_short'],
      ]);
      expect(of(['8 years of Haskell', need('Haskell', 96)])[0]).toBe('reject');
      expect(of(['7+ years as a software engineer', need('software engineering', 84)])[0]).toBe(
        'reject',
      );
    });
    it('under a year short is an ordinary gap, and so is what is preferred, typical or unclear', () => {
      expect(of(['71 months', need(null, 71)])[0]).toBe('continue');
      expect(of(['73 months', need(null, 73)])[0]).toBe('reject');
      expect(of(['8 years, ideally', need(null, 96, 'preferred')])[0]).toBe('continue');
      expect(of(['8 years', need(null, 96, 'unclear')])[0]).toBe('continue');
      expect(of(['Typically 8', fact.need(fact.years(null, 96, 'typical'))])[0]).toBe('continue');
    });
    it('a profile that says nothing about a skill proves no lack of it', () => {
      expect(of(['10 years of Java', need('Java', 120)])).toEqual(['continue', []]);
      expect(of(['10 years of data engineering', need('data engineering', 120)])[0]).toBe(
        'continue',
      );
    });
    it('another way in keeps the job open, and a second demand does not', () => {
      const by = (op: 'any' | 'all', other: Fact) =>
        run(
          {
            lines: [
              TITLE,
              WHO,
              HOME,
              ['8 years', { ...need(null, 96), id: 'y' }],
              ['or', { ...other, id: 'o' }],
            ],
            groups: [{ id: 'g', op, strength: 'required', members: ['y', 'o'] }],
          },
          { items: owner() },
        ).action;
      expect(by('any', need('Haskell', 36))).toBe('continue');
      expect(by('any', need('Java', 36))).toBe('continue');
      expect(by('any', need('Haskell', 96))).toBe('reject');
      expect(by('all', need('Haskell', 36))).toBe('reject');
    });
    it('are an accepted gap where agents do the work and may, and only there', () => {
      const line: Line = ['8 years', need(null, 96)];
      const led: Line = ['Agents implement', fact.ai('agent_implementation')];
      const may: Line = ['You delegate to them', fact.ai('delegation_permitted')];
      expect(of(line, led, may)[0]).toBe('continue');
      expect(of(line, led)[0]).toBe('reject');
      expect(of(line, ['We build AI products', fact.ai('ai_product')])[0]).toBe('reject');
      expect(of(line, led, may, ['You repair it by hand', fact.ai('independent_repair')])[0]).toBe(
        'reject',
      );
    });
    it('are cited with what the same line demands besides', () => {
      const text = '7+ years of software engineering building distributed systems at scale';
      const dist = fact.need({
        test: 'skill',
        competency: 'distributed systems',
        level: 'proficient',
      });
      const both = judge([HOME, [text, need(null, 84), dist]]);
      const f = both.sources[0]!.findings.find((q) => q.effect === 'reject')!;
      expect([f.code, f.evidence.length]).toEqual(['time_short', 2]);
      const apart = judge([HOME, ['7+ years', need(null, 84)], ['Distributed systems', dist]]);
      expect(apart.sources[0]!.findings.find((q) => q.effect === 'reject')!.evidence).toHaveLength(
        1,
      );
      // The same demand for systems, without the years, is an ordinary gap.
      expect(judge([HOME, [text, dist]]).action).toBe('continue');
    });
  });
  it('knows a skill, and a veto on it, by its other names', () => {
    const by = (name: string) => outcome(HOME, [`${name} by hand`, fact.tech(name, 'hand_coding')]);
    const veto = [
      ...RULES,
      {
        ...known,
        id: 'nogo',
        kind: 'stack',
        technology: 'Go',
        interest: 'unwanted',
        veto_hand_coding: true,
        veto_required_learning: true,
      },
    ];
    const r = run(
      { lines: [TITLE, WHO, HOME, ['Golang by hand', fact.tech('Golang', 'hand_coding')]] },
      { items: owner(veto) },
    );
    const f = r.sources[0]!.findings.find((q) => q.code === 'vetoed_hand_coding')!;
    expect([r.action, f.profile_ids]).toEqual(['reject', ['nogo']]);
    expect(by('Haskell development')[0]).toBe('continue');
  });
  it('leaves licenses, degrees and people who served apart from gaps', () => {
    const need = (needs: Parameters<typeof fact.need>[0]) =>
      outcome(HOME, ['Needed', fact.need(needs)]);
    expect(need({ test: 'credential', name: 'Pilot', type: 'license' })[0]).toBe('review');
    expect(need({ test: 'credential', name: 'Secret', type: 'clearance' })[0]).toBe('review');
    expect(need({ test: 'education', level: 'master', field: null })[0]).toBe('review');
    expect(need({ test: 'education', level: 'bachelor', field: null })[0]).toBe('continue');
    expect(need({ test: 'status', what: 'clearance_obtainable' })).toEqual(['continue', []]);
    expect(need({ test: 'status', what: 'veteran' })).toEqual(['reject', ['status_conflicts']]);
  });
  it('one acceptable alternative is enough, and all together is not one', () => {
    const lines: Line[] = [
      HOME,
      ['5 years of Java', { ...years, id: 'j' }],
      ['a master', { ...fact.need({ test: 'education', level: 'master', field: null }), id: 'm' }],
    ];
    const by = (op: 'any' | 'all') => {
      const groups = [{ id: 'g', op, strength: 'required' as const, members: ['j', 'm'] }];
      return run({ lines: [TITLE, WHO, ...lines], groups }, { items: owner() }).action;
    };
    expect([by('any'), by('all')]).toEqual(['continue', 'review']);
  });
  it('puts a preferred field of work first and an unwanted one last', () => {
    const level = (t: string) => judge([HOME], owner(), [t, fact.title()]).priority.level;
    expect(['Backend Engineer', 'Tools Engineer', 'Director'].map(level)).toEqual([
      'higher',
      'normal',
      'lower',
    ]);
  });
});

describe('rules that are not there, or are only a draft', () => {
  const lines: Line[] = [
    TITLE,
    WHO,
    ['On site in Fargo', place('onsite', [['Fargo', 'ND']])],
    ['Write Go by hand', fact.tech('Go', 'hand_coding')],
    ['No AI tools', fact.ai('ai_forbidden')],
    ['5 years of Go', fact.need(fact.years('Go', 60))],
  ];
  const old = owner(RULES.filter((x) => ['location', 'exclusions'].includes(x.kind)));
  const strip = (r: unknown) =>
    JSON.parse(JSON.stringify(r).replaceAll('evaluation/10', 'evaluation/6'));
  it('without one, an older profile is judged exactly as before', () => {
    const now = evaluateLead(input({ lines: lines.filter((_, i) => i !== 4) }, { items: old }));
    const then = evaluateLead(
      input({ lines: lines.filter((_, i) => i !== 4) }, { items: old }),
      'evaluation/6',
    );
    delete now.sources[0]!.workflow!.ai_forbidden;
    expect(strip(now)).toEqual(strip(then));
  });
  it('the earlier rules do not see the new ones', () => {
    const r = evaluateLead(input({ lines }, { items: owner() }), 'evaluation/6');
    expect(why(r)).not.toContain('office_elsewhere');
    expect(why(r)).not.toContain('ai_forbidden');
  });
  it('one that is not stated counts for nothing', () => {
    const items = owner(
      RULES.map((x) => (x.kind === 'workplace' ? { ...x, state: 'unknown' } : x)),
    );
    expect(why(run({ lines }, { items }))).not.toContain('office_elsewhere');
  });
});

describe('rules that contradict each other', () => {
  const issues = (preferences: unknown[]) =>
    checkItems('preferences', parseItems('preferences', preferences)).map((i) => i.code);
  const with_ = (kind: string, over: object) =>
    RULES.map((x) => (x.kind === kind ? { ...x, ...over } : x));
  it('are refused and not settled by a guess', () => {
    expect(issues(RULES)).toEqual([]);
    expect(issues(with_('location', { fully_remote: true }))).toEqual(['contradicts']);
    expect(issues(with_('workplace', { order: ['remote', 'remote'] }))).toEqual(['repeated']);
    expect(issues(with_('workplace', { cities: [] }))).toEqual(['cities_required']);
    expect(issues(with_('hand_coding', { ask: ['haskell'] }))).toEqual(['contradicts']);
    expect(issues([...RULES, { ...RULES[2]!, id: 'again' }])).toContain('only_one');
    const veto = {
      ...known,
      id: 'v',
      kind: 'stack',
      technology: 'erlang',
      interest: 'unwanted',
      veto_hand_coding: true,
      veto_required_learning: false,
    };
    expect(issues([...RULES, veto])).toEqual(['contradicts']);
  });
});
