import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  claimsOf,
  confirmed,
  demandedBy,
  headingOver,
  passagesOf,
  pointed,
  readForms,
  readReply,
  semanticHolds,
  together,
  type Extraction,
} from '../../src/evaluation';
import { toCapture } from '../../src/evaluation/capture';
import { evaluateLead, type EvaluateInput } from '../../src/evaluation/engine';
import { bareSkill, competencyKey } from '../../src/owner-profile/competency';
import { build, input, profile, why } from './post';

/** Ways a reading once went wrong, each in made-up words. No model is involved. */
type Said = [string, object];
const skill = (competency: string, strength = 'required', level = 'proficient') => ({
  kind: 'requirement',
  strength,
  needs: { test: 'skill', competency, level },
});
const wish = (competency: string, strength = 'required') => ({
  kind: 'requirement',
  strength,
  needs: { test: 'interest', competency },
});
const text = (...lines: string[]) =>
  ['Backend Engineer', 'Company: Juniper Example', ...lines].join('\n');
/** What a model says of the lines named. A null stands for a claim about words that are not there. */
function reply(t: string, said: [string, (Said | null)[]][], alternatives: unknown[] = []) {
  return {
    passages: said.map(([line, facts]) => ({
      n: passagesOf(t).findIndex((p) => p.words === line) + 1,
      facts: facts.map((f) =>
        f ? pointed(line, { quote: f[0], fact: f[1] })! : { from: 900, to: 901, fact: '{}' },
      ),
      rest: 'all_cited',
    })),
    alternatives,
  };
}
const read = (t: string, said: [string, (Said | null)[]][], alternatives: unknown[] = []) => {
  const r = readReply(t, reply(t, said, alternatives))!;
  const claims = claimsOf(t, r);
  const x = confirmed(
    r,
    claims,
    claims.map(() => true),
  );
  const names = (ids: string[]) =>
    ids.map((id) => {
      const a = r.annotations.find((q) => q.id === id)!;
      return a.kind === 'requirement' && 'competency' in a.needs ? a.needs.competency : a.kind;
    });
  return { r, claims, x, groups: r.groups.map((g) => [g.strength, names(g.members)]) };
};

describe('whether a line demands something', () => {
  const under = (heading: string, line: string, name: string) => {
    const t = text(heading, `- ${line}`, '- Something else');
    const p = passagesOf(t).find((q) => q.words.includes(line))!;
    return demandedBy(t, p.at, p.words.indexOf(name) + name.length);
  };
  it.each([
    'The ideal candidate for this job:',
    'You could be a great fit if you',
    'Who you are',
    'What we’re looking for:',
    'Requirements',
    '✨ What you’ll bring',
  ])('a friendly heading demands all the same: %s', (h) => {
    expect(under(h, 'Knowledge of Erlang', 'Erlang')).toBe(true);
  });
  it.each([
    'Nice to have',
    'Preferred qualifications',
    'Bonus points if you have',
    'Benefits',
    'This might not be a great fit if you want',
  ])('another heading does not: %s', (h) => {
    expect(under(h, 'Knowledge of Erlang', 'Erlang')).toBe(false);
  });
  it('a wish on the line itself is left to the model, on the side it stands', () => {
    const h = 'Requirements';
    expect(under(h, 'Erlang is a plus', 'Erlang')).toBe(false);
    expect(under(h, 'Erlang, OTP and Mnesia preferred', 'Erlang')).toBe(false);
    expect(under(h, 'Ideally you know Erlang', 'Erlang')).toBe(false);
    expect(under(h, 'Erlang, preferably in a mill', 'Erlang')).toBe(true);
    expect(under(h, 'Erlang, preferably in a mill', 'mill')).toBe(false);
  });
  it('holds for the list under the heading and not for what follows it', () => {
    const t = text('Requirements', '- Erlang', '- OTP', 'We like tea.', '- Mugs');
    const over = (w: string) => headingOver(t, passagesOf(t).find((p) => p.words.includes(w))!.at);
    expect([over('OTP'), over('We like'), over('Mugs')]).toEqual(['Requirements', null, null]);
  });
  it('a demand that was called a wish is asked about as a demand', () => {
    const line = '- Knowledge of how mills work';
    const t = text('The ideal candidate:', line);
    const { claims } = read(t, [[line, [[line.slice(2), skill('mills', 'preferred')]]]]);
    expect(claims.map((c) => c.says)).toEqual([expect.stringContaining('"strength":"required"')]);
  });
});

describe('what "or" joins', () => {
  const choice = (line: string, ...facts: (Said | null)[]) =>
    read(text(line), [[line, facts]]).groups;
  it.each([
    ['Erlang or another BEAM language.', ['Erlang', 'another BEAM language']],
    ['Erlang, Elixir, or Gleam.', ['Erlang', 'Elixir', 'Gleam']],
    ['Erlang and/or Elixir.', ['Erlang', 'Elixir']],
  ])('is one choice, though the reply lists it one by one: %s', (line, names) => {
    expect(choice(line, ...names.map((n): Said => [n, skill(n)]))).toEqual([['required', names]]);
  });
  it('knowing a thing or being ready to learn it is one, beside what is always asked for', () => {
    const line = 'Knowledge of or readiness to learn Erlang, and skill in SQL.';
    const one = 'Knowledge of or readiness to learn Erlang';
    expect(
      choice(line, [one, skill('Erlang')], [one, wish('Erlang')], ['skill in SQL', skill('SQL')]),
    ).toEqual([['required', ['Erlang', 'Erlang']]]);
  });
  it.each([
    'Erlang and Elixir.',
    'Erlang, Elixir and Gleam.',
    'Erlang for mills or tea in Elixir.',
  ])('is nothing where the words do not say so: %s', (line) => {
    expect(choice(line, ['Erlang', skill('Erlang')], ['Elixir', skill('Elixir')])).toEqual([]);
  });
  const both = [{ strength: 'required', members: [1, 2].map((fact) => ({ n: 3, fact })) }];
  it.each([
    'Erlang, Elixir, or another BEAM language.',
    'Erlang or Elixir (other languages also considered).',
  ])('falls when a member is missing: %s', (line) => {
    const { r, x } = read(
      text(line),
      [
        [
          line,
          [
            ['Erlang', skill('Erlang')],
            ['Elixir', skill('Elixir')],
          ],
        ],
      ],
      both,
    );
    expect([x.annotations, x.groups]).toEqual([[], []]);
    expect(r.refused).toMatchObject({ alternatives_incomplete: 1 });
    expect(x.unread?.length).toBeGreaterThan(0);
  });
  it('falls when anything on its line was lost', () => {
    const line = 'Erlang or Elixir.';
    const facts: (Said | null)[] = [['Erlang', skill('Erlang')], ['Elixir', skill('Elixir')], null];
    expect(read(text(line), [[line, facts]], both).x.annotations).toEqual([]);
    expect(read(text(line), [[line, facts.slice(0, 2)]], both).x.groups).toHaveLength(1);
  });
});

describe('what a length of time is said of', () => {
  const need = (competency: string) => ({
    kind: 'requirement',
    strength: 'required',
    needs: { test: 'experience', competency, months: 84, wording: 'at_least' },
  });
  const said = (line: string, name: string) =>
    read(text(line), [[line, [[line, need(name)]]]]).x.annotations.map((a) =>
      a.kind === 'requirement' && 'competency' in a.needs ? [a.needs.test, a.needs.competency] : [],
    );
  it('is the work and not what was built in it, and what was built is asked for beside it', () => {
    const line = '7+ years of professional software engineering experience building tea mills.';
    expect(said(line, 'tea mills')).toEqual([
      ['experience', 'software engineering'],
      ['skill', 'tea mills'],
    ]);
    const t = text(line);
    const { x } = read(t, [[line, [[line, need('tea mills')]]]]);
    const r = evaluateLead(lead(t, x));
    expect([r.action, why(r)]).toEqual(['reject', expect.arrayContaining(['time_short'])]);
  });
  it('and is left alone where it is said of something else', () => {
    expect(said('7+ years building tea mills.', 'tea mills')).toEqual([
      ['experience', 'tea mills'],
    ]);
    expect(said('7+ years of software engineering experience.', 'software engineering')).toEqual([
      ['experience', 'software engineering'],
    ]);
  });
});

it('a word that names no skill is refused, and its line stays unread', () => {
  const line = 'Experience with code in Erlang.';
  const { r } = read(text(line), [[line, [[line, skill('code')]]]]);
  expect([r.annotations, r.refused]).toEqual([[], { name_says_nothing: 1 }]);
});

// ---------------------------------------------------------------------------------------------
const known = { state: 'stated', confidence: 'documented', sources: [] };
const OWNER = profile({
  preferences: [
    ...(profile().preferences as { id: string }[]).map((p) =>
      p.id === 'home' ? { ...p, fully_remote: false } : p,
    ),
    {
      ...known,
      id: 'where',
      kind: 'workplace',
      order: ['remote', 'hybrid', 'onsite'],
      cities: [{ city: 'Dayton', state: 'OH' }],
      relocation_help: 'improves_rank',
    },
  ],
});
const lead = (t: string, model: Extraction): EvaluateInput => {
  const x = readForms(t);
  const sha256 = createHash('sha256').update(t).digest('hex');
  const supplied = { ...build({ lines: ['x'] }).supplied, method: 'api' as const, text: t, sha256 };
  const i = input({ lines: ['x'] }, { items: OWNER });
  i.sources[0]!.observations = [toCapture(supplied, x, new Map())];
  i.extractions = { [supplied.snapshot_id]: x };
  i.semantic = { [supplied.snapshot_id]: model };
  return i;
};
const office = (mode: string, offices: [string, string | null][]) => ({
  kind: 'location',
  mode,
  residence: { rule: 'unspecified' },
  offices: offices.map(([city, state]) => ({ city, state })),
});

describe('where an office is', () => {
  // The rules take the way of working from this line and cannot tell which office is meant.
  const line = 'Location: Greater Tulsa, hybrid (2x/ week in our Tulsa office)';
  const at = (city: [string, string | null], mode = 'hybrid') => {
    const t = text(line.replaceAll('Tulsa', city[0]));
    const said = line.replaceAll('Tulsa', city[0]);
    const { x } = read(t, [[said, [[said, office(mode, [city])]]]]);
    expect(semanticHolds(t, x)).toBe(true);
    return { t, x, r: evaluateLead(lead(t, x)), old: evaluateLead(lead(t, x), 'evaluation/10') };
  };
  it('named by the model in the words of the same field, it counts', () => {
    const { r, old, t, x } = at(['Tulsa', 'OK']);
    expect([old.action, why(old)]).toEqual([
      'review',
      expect.arrayContaining(['office_not_named']),
    ]);
    expect([r.action, why(r)]).toEqual(['reject', expect.arrayContaining(['office_elsewhere'])]);
    expect(together(t, readForms(t), x).annotations.filter((a) => a.kind === 'location')).toEqual([
      expect.objectContaining({ mode: 'hybrid', offices: [{ city: 'Tulsa', state: 'OK' }] }),
    ]);
  });
  it('another way of working than the rules found stands against it', () => {
    expect(at(['Tulsa', 'OK'], 'onsite').r.action).toBe('review');
  });
  it('a city of the owner is no reason to reject', () => {
    expect(why(at(['Dayton', 'OH']).r)).not.toContain('office_elsewhere');
  });

  describe('in one line, and the way of working in another', () => {
    const two = (cities: [string, string | null][], ways: [string, object][]) => {
      const named = `Location: ${cities.map((c) => c[0]).join(', ')}`;
      const t = text(named, ...ways.map((w) => w[0]));
      const said = ways.map(([w, f]): [string, Said[]] => [w, [[w, f]]]);
      return evaluateLead(
        lead(t, read(t, [[named, [[named, office('unspecified', cities)]]], ...said]).x),
      );
    };
    const bare = (mode: string, more = {}) => ({
      kind: 'location',
      mode,
      residence: { rule: 'unspecified' },
      ...more,
    });
    it('are one statement', () => {
      const r = two([['Tulsa', 'OK']], [['We work hybrid.', bare('hybrid')]]);
      const f = r.sources[0]!.findings.find((x) => x.code === 'office_elsewhere')!;
      expect([r.action, f.effect, f.evidence.length]).toEqual(['reject', 'reject', 2]);
    });
    it('and one city of the owner among them is enough', () => {
      const r = two(
        [
          ['Tulsa', 'OK'],
          ['Dayton', 'OH'],
        ],
        [['We work hybrid.', bare('hybrid')]],
      );
      expect(r.action).not.toBe('reject');
      expect(why(r)).not.toContain('office_not_named');
    });
    it('and say nothing against remote work that is offered beside it', () => {
      const r = two(
        [['Tulsa', 'OK']],
        [
          ['You may work hybrid,', bare('hybrid', { option: true })],
          ['or fully remote.', bare('remote', { option: true })],
        ],
      );
      expect(r.action).toBe('review');
    });
  });

  const only = (where: string, offices: [string, string | null][], ...more: string[]) => {
    const said = `Location: ${where}`;
    const t = text(said, ...more);
    return evaluateLead(lead(t, read(t, [[said, [[said, office('unspecified', offices)]]]]).x));
  };
  it('abroad, it is one to come to, also when no way of working is named', () => {
    const r = only('Lisbon', [['Lisbon', null]]);
    expect([r.action, why(r)]).toEqual(['reject', expect.arrayContaining(['office_elsewhere'])]);
  });
  it.each([
    ['in this country', () => only('Tulsa', [['Tulsa', 'OK']])],
    [
      'one of them unknown',
      () =>
        only('Lisbon, Avonlea', [
          ['Lisbon', null],
          ['Avonlea', null],
        ]),
    ],
    ['remote after all', () => only('Lisbon', [['Lisbon', null]], 'This role can be remote.')],
    [
      'open to people here',
      () => only('Lisbon', [['Lisbon', null]], 'Candidates based in the United States may apply.'),
    ],
  ])('and otherwise it stays open: %s', (_n, r) => {
    expect(why(r())).not.toContain('office_elsewhere');
    expect(r().action).toBe('review');
  });
});

describe('a skill behind other words', () => {
  const met = (competency: string, level = 'proficient') => {
    const line = `Experience with ${competency}.`;
    const t = text(line);
    const { x } = read(t, [[line, [[line, skill(competency, 'required', level)]]]]);
    const [l] = evaluateLead(lead(t, x)).sources[0]!.requirements!.leaves;
    return [l!.status, l!.code, l!.fact_ids];
  };
  it('is the same skill with praise and examples around it', () => {
    for (const n of ['modern Haskell', 'building Haskell', 'Haskell (e.g. Yesod, Servant'])
      expect(met(n), n).toEqual(['met', 'skill_recorded', ['haskell']]);
  });
  it('is not shown at a size, or in a role, that no entry speaks of', () => {
    for (const n of ['large-scale Haskell', 'Haskell at scale', 'operating Haskell'])
      expect(met(n), n).toEqual(['unknown', 'skill_shown_in_part', ['haskell']]);
  });
  it('goes by the longer names that postings use', () => {
    const same: [string, string][] = [
      ['Haskell fundamentals', 'haskell'],
      ['server-side development', 'backend development'],
      ['relational database systems such as PostgreSQL or MySQL', 'relational databases'],
      ['strongly-typed languages', 'statically typed languages'],
      ['Docker containers', 'docker'],
    ];
    for (const [n, key] of same) expect([n, competencyKey(bareSkill(n).skill)]).toEqual([n, key]);
    expect(bareSkill('fault-tolerant distributed systems')).toEqual({
      skill: 'distributed systems',
      more: true,
    });
    for (const n of ['Postgres internals', 'container orchestration', 'Linux kernel networking'])
      expect(bareSkill(n)).toEqual({ skill: n.toLowerCase(), more: false });
  });
  it('is no other skill that only holds its name', () => {
    for (const n of ['Haskell compilers', 'Haskell (or Idris)', 'WebKit', 'core banking'])
      expect(met(n)[0], n).toBe('unknown');
  });
});
