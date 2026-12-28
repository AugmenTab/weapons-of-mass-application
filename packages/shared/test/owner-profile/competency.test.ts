import { describe, expect, it } from 'vitest';
import {
  competencyTenure,
  independentProficiency,
  isAbout,
  isKindOf,
  parseItems,
  sameCompetency,
} from '../../src/owner-profile';
import { checkRequirements } from '../../src/evaluation/requirements';
import { fact, profile } from '../evaluation/post';

const paid = (competency: string, over = {}) => ({
  state: 'stated',
  confidence: 'documented',
  sources: [],
  id: competency.toLowerCase().replace(/[^a-z]+/g, '-'),
  kind: 'experience',
  competency,
  basis: 'paid_production',
  authorship: 'independent',
  periods: [{ start: '2020-01-01', end: '2024-01-01' }],
  ...over,
});
const facts = (...items: object[]) => parseItems('facts', items);
const AS_OF = '2026-01-01';

describe('other names of the same skill', () => {
  it.each([
    ['backend engineering', 'backend development'],
    ['Back-end engineer', 'backend development'],
    ['production backend systems', 'backend development'],
    ['backend development (Python)', 'backend development (python)'],
    ['full-stack software development', 'full stack engineering'],
    ['front end engineering', 'frontend development'],
    ['software engineering', 'software development'],
    ['Golang', 'Go'],
    ['Postgres', 'PostgreSQL'],
    ['K8s', 'Kubernetes'],
    ['AWS-related services', 'Amazon Web Services'],
    ['Haskell programming', 'Haskell'],
    ['production Haskell experience', 'haskell'],
    ['RESTful APIs', 'REST API'],
    ['React.js', 'React'],
    ['agentic workflows', 'agent workflows'],
  ])('%s is %s', (a, b) => expect(sameCompetency(a, b)).toBe(true));

  it.each([
    ['Java', 'JavaScript'],
    ['React', 'React Native'],
    ['C', 'C#'],
    ['C', 'C++'],
    ['backend infrastructure', 'backend development'],
    ['backend and distributed systems', 'backend development'],
    ['data engineering', 'data'],
    ['data engineering', 'software engineering'],
    ['security engineering', 'software engineering'],
    ['platform engineering', 'backend engineering'],
    ['SQL', 'PostgreSQL'],
    ['Postgres internals', 'PostgreSQL'],
    ['distributed systems', 'backend systems'],
    ['LLM integration', 'machine learning'],
    ['full-stack development', 'backend development'],
    ['Mercury', 'Go'],
    ['Lean manufacturing', 'Lean 4'],
  ])('%s is not %s', (a, b) => expect(sameCompetency(a, b)).toBe(false));

  it('one entry may name two, and each counts', () => {
    expect(['HTML', 'css3', 'HTML/CSS'].map((s) => isAbout('HTML/CSS', s))).toEqual([
      true,
      true,
      true,
    ]);
    expect(isAbout('CI/CD', 'CD')).toBe(false);
    expect(isAbout('HTML', 'HTML/CSS')).toBe(false);
  });

  it('counts dates and authorship, and never adds the same time twice', () => {
    const f = facts(paid('Backend development'), paid('Back-end engineering', { id: 'b2' }));
    const t = competencyTenure(f, 'backend engineering', AS_OF);
    expect([t.proven_months, t.fact_ids]).toEqual([48, ['backend-development', 'b2']]);
    expect(independentProficiency(f, 'backend systems')).toBe('evidenced');
    expect(competencyTenure(f, 'distributed systems', AS_OF).known).toBe('none');
  });
});

describe('one kind of something broader', () => {
  it('goes one way only, and only where it is written down', () => {
    expect(isKindOf('PostgreSQL', 'relational databases')).toBe(true);
    expect(isKindOf('PostgreSQL', 'RDBMS')).toBe(true);
    expect(isKindOf('Haskell', 'backend language')).toBe(true);
    expect(isKindOf('Git', 'version control systems')).toBe(true);
    expect(isKindOf('relational databases', 'PostgreSQL')).toBe(false);
    expect(isKindOf('Docker', 'Kubernetes')).toBe(false);
    expect(isKindOf('REST APIs', 'API design')).toBe(false);
    expect(isKindOf('backend development', 'distributed systems')).toBe(false);
    expect(isKindOf('HTML/CSS', 'programming languages')).toBe(false);
  });

  const check = (needs: Parameters<typeof fact.need>[0], ...items: object[]) => {
    const a = { ...fact.need(needs), id: 'r', evidence: [{ start: 0, end: 1 }] } as never;
    const r = checkRequirements(
      { annotations: [a], groups: [] },
      { as_of: AS_OF, facts: facts(...items), answers: [] },
    );
    return [r.leaves[0]!.status, r.leaves[0]!.code];
  };
  const skill = (competency: string, level: 'familiar' | 'proficient' | 'independent') =>
    ({ test: 'skill', competency, level }) as const;

  it('shows that it was done, and neither how long nor how well without help', () => {
    const pg = paid('PostgreSQL');
    expect(check(skill('relational databases', 'proficient'), pg)).toEqual([
      'met',
      'skill_of_that_kind',
    ]);
    expect(check(fact.years('relational databases', 12), pg)).toEqual([
      'unknown',
      'time_not_recorded',
    ]);
    expect(check(skill('relational databases', 'independent'), pg)[0]).toBe('unknown');
  });
  it('keeps the kind of evidence: training is no paid work, and an agent’s work is no skill', () => {
    const course = paid('PostgreSQL', { basis: 'training', periods: [] });
    expect(check(skill('databases', 'familiar'), course)[0]).toBe('met');
    expect(check(skill('databases', 'proficient'), course)[0]).toBe('unknown');
    const byAgent = paid('Rust', { basis: 'unknown', authorship: 'agent_assisted', periods: [] });
    expect(check(skill('backend language', 'familiar'), byAgent)[0]).toBe('unknown');
    expect(check(skill('Rust', 'proficient'), byAgent)[0]).toBe('unknown');
  });
  it('two skills asked for in one breath both have to be there', () => {
    const both = paid('HTML/CSS');
    expect(check(skill('HTML and CSS', 'proficient'), both)[0]).toBe('met');
    expect(check(skill('Haskell and PostgreSQL', 'familiar'), paid('Haskell'))[0]).toBe('unknown');
    expect(check(skill('Kafka/SQL', 'familiar'), paid('SQL'))[0]).toBe('unknown');
  });
  it('an agent’s work in something is no wish to learn it', () => {
    const byAgent = paid('Rust', { basis: 'unknown', authorship: 'agent_assisted', periods: [] });
    const asked = {
      ...fact.need({ test: 'interest', competency: 'Rust' }),
      id: 'r',
      evidence: [{ start: 0, end: 1 }],
    } as never;
    const by = (not_learning: string[]) =>
      checkRequirements(
        { annotations: [asked], groups: [] },
        { as_of: AS_OF, facts: facts(byAgent), answers: [], not_learning },
      ).leaves[0]!.code;
    expect([by(['Rust']), by([])]).toEqual(['vetoed_learning', 'skill_recorded']);
  });
  it('gives way to the owner saying they lack it', () => {
    const lacks = paid('databases', { state: 'absent', periods: [] });
    expect(check(skill('databases', 'familiar'), paid('PostgreSQL'), lacks)).toEqual([
      'unmet',
      'skill_absent',
    ]);
  });
  it('software engineering as such is all paid engineering, not one entry', () => {
    const p = { as_of: AS_OF, facts: profile().facts, answers: [] };
    const a = (n: string | null) =>
      ({ ...fact.need(fact.years(n, 48)), id: 'r', evidence: [{ start: 0, end: 1 }] }) as never;
    const [named, whole] = ['software engineering', null].map(
      (n) => checkRequirements({ annotations: [a(n)], groups: [] }, p).leaves[0],
    );
    expect(named).toEqual(whole);
    expect(named!.code).toBe('time_proven');
    const asked = {
      ...fact.need(skill('software engineering', 'proficient')),
      id: 'r',
      evidence: [{ start: 0, end: 1 }],
    } as never;
    const of = (facts: typeof p.facts) =>
      checkRequirements({ annotations: [asked], groups: [] }, { ...p, facts }).leaves[0]!.status;
    expect([of(p.facts), of(p.facts.filter((f) => f.kind !== 'employment'))]).toEqual([
      'met',
      'unknown',
    ]);
  });
});
