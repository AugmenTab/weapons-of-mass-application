import { describe, expect, it } from 'vitest';
import { compareImport, parseItems, previewImport, type FactItem } from '../../src/owner-profile';

const SRC = '11111111-1111-4111-8111-111111111111';
const read = (text: string) => previewImport(text, SRC);
type Any = Record<string, unknown>;
const of = (text: string, kind: FactItem['kind']) =>
  read(text)
    .suggestions.map((s) => s.item as unknown as Any)
    .filter((i) => i.kind === kind);
const names = (text: string) => of(text, 'project').map((i) => i.name);
const skills = (list: string) =>
  of(`Skills\n${list}`, 'experience').map((i) => [i.competency, i.authorship]);

/** An invented person, laid out the way text comes out of a PDF. */
const CV = `                         Robin Placeholder
      Software Engineer | Tools • Parsers
      Ohio | robin@example.test | robin.example | code.example/robin

SUMMARY
Engineer with nearly four years of Erlang.

SKILLS
Languages: Erlang, SQL; AI-assisted: Zig, Nim, Crystal
Backend: HTTP APIs, Erlang, property-based
testing

EXPERIENCE
Alder Academy — Tools Fellow
March 2024 - May 2024
 • Studied testing across ten weeks: tools, agents, and evaluation of
   retrieval — with review.
 • Built Larch Checker, an AI-assisted claims auditor: Erlang gateway and
   a small front end.
Example Mill, Inc. — Erlang Developer
September 2020 - February 2024
 • Owned features including rating, and customs-
   entry work.
 • Worked with code review and training.

SELECTED PROJECTS
Up / Down — A Small Language & Compiler
 • Designing a language where tools reason with the compiler rather than guess from
   source: types, effects, and changes.
 • Building its toolchain.
Willow — Task Runner
 • Runs tasks.`;

describe('a résumé laid out over several lines', () => {
  const { suggestions, unmapped } = read(CV);
  it('finds a job whose dates stand on the next line, and which side is the title', () => {
    expect(of(CV, 'employment')).toMatchObject([
      {
        organization: 'Alder Academy',
        title: 'Tools Fellow',
        arrangement: 'fellowship',
        employed: { start: '2024-03', end: '2024-05' },
      },
      {
        organization: 'Example Mill, Inc.',
        title: 'Erlang Developer',
        arrangement: 'unknown',
        employed: { start: '2020-09', end: '2024-02' },
        active: null,
      },
    ]);
  });
  it('finds projects without a date or an employer, and one named under a fellowship', () => {
    expect(of(CV, 'project')).toMatchObject([
      { name: 'Larch Checker', description: 'AI-assisted claims auditor', basis: 'training' },
      { name: 'Up / Down', description: 'A Small Language & Compiler', period: null },
      { name: 'Willow', description: 'Task Runner', basis: 'personal_project' },
    ]);
    expect(of(CV, 'project').every((x) => x.authorship === 'unknown')).toBe(true);
  });
  it('keeps who did the work for every skill the label covers', () => {
    const got = of(CV, 'experience').map((i) => [i.competency, i.authorship]);
    expect(got).toEqual([
      ['Erlang', 'unknown'],
      ['SQL', 'unknown'],
      ['Zig', 'agent_assisted'],
      ['Nim', 'agent_assisted'],
      ['Crystal', 'agent_assisted'],
      ['HTTP APIs', 'unknown'],
      ['property-based testing', 'unknown'],
    ]);
    // Never a length of time, and never paid work, from a list of words.
    expect(of(CV, 'experience').every((i) => i.basis === 'unknown')).toBe(true);
  });
  it('reads contact details that share a line', () => {
    expect(of(CV, 'identity').map((i) => i.value)).toEqual([
      'robin@example.test',
      'https://robin.example',
      'https://code.example/robin',
    ]);
  });
  it('accounts for every line: it is in a suggestion or it is shown', () => {
    const seen = new Set(unmapped.map((u) => u.line));
    for (const s of suggestions)
      for (const r of s.item.sources) {
        const at = (n: number) => CV.slice(0, n).split('\n').length;
        for (let l = at(r.start!); l <= at(r.end!); l++) seen.add(l);
      }
    const missing = CV.split('\n').flatMap((l, i) => (l.trim() && !seen.has(i + 1) ? [l] : []));
    expect(missing).toEqual(['SUMMARY', 'SKILLS', 'EXPERIENCE', 'SELECTED PROJECTS']);
  });
  it('gives items the profile accepts, and every source holds what it is cited for', () => {
    const items = suggestions.map((s) => s.item);
    expect(() => parseItems('facts', items)).not.toThrow();
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    for (const i of of(CV, 'employment')) {
      const { start, end } = (i.sources as { start: number; end: number }[])[0]!;
      expect(CV.slice(start, end)).toContain(i.organization);
    }
  });
});

describe('who did the work', () => {
  const [me, ai] = ['unknown', 'agent_assisted'];
  it.each([
    [
      'AI-assisted: Zig, Nim; Erlang',
      [
        ['Zig', ai],
        ['Nim', ai],
        ['Erlang', me],
      ],
    ],
    [
      'AI-assisted: Zig, Other: Erlang',
      [
        ['Zig', ai],
        ['Erlang', me],
      ],
    ],
    [
      'Erlang, AI-assisted: Zig, Nim',
      [
        ['Erlang', me],
        ['Zig', ai],
        ['Nim', ai],
      ],
    ],
    [
      'Zig (AI-assisted), Erlang',
      [
        ['Zig', ai],
        ['Erlang', me],
      ],
    ],
    [
      'AI-assisted: Zig,\nNim\nTools: Erlang',
      [
        ['Zig', ai],
        ['Nim', ai],
        ['Erlang', me],
      ],
    ],
    ['AI-written: Zig', [['Zig', 'agent_written']]],
    [
      'AI Engineering: agents, prompts',
      [
        ['agents', me],
        ['prompts', me],
      ],
    ],
    [
      'Erlang (OTP, Cowboy), SQL',
      [
        ['Erlang (OTP, Cowboy)', me],
        ['SQL', me],
      ],
    ],
  ])('%s', (list, want) => expect(skills(list)).toEqual(want));

  describe('a note about AI is never lost', () => {
    const list = (lines: string) => {
      const r = read(`Skills\n${lines}`);
      return {
        skills: r.suggestions.map((s) =>
          s.item.kind === 'experience' ? [s.item.competency, s.item.authorship] : [],
        ),
        shown: r.unmapped.map((u) => u.text),
      };
    };
    const three = ['Zig', 'Nim', 'Crystal'].map((n) => [n, 'agent_assisted']);
    it.each([
      ['a label behind another', 'Languages: AI-assisted: Zig, Nim, Crystal'],
      ['a label in front of another', 'AI-assisted: Languages: Zig, Nim, Crystal'],
      ['a line of its own', 'AI-assisted:\nZig, Nim, Crystal'],
      ['a line of its own, without a colon', 'AI-assisted\nZig, Nim, Crystal'],
      ['a line of its own, and a list that goes on', 'AI-assisted:\nZig, Nim,\nCrystal'],
      ['a line of its own, and two full lines', 'AI-assisted:\nZig, Nim\nCrystal'],
      ['a bullet of its own', '• AI-assisted:\n  Zig, Nim, Crystal'],
      ['points below it', 'AI-assisted:\n- Zig\n- Nim\n- Crystal'],
      ['deeper points below a bullet', '- AI-assisted:\n  - Zig, Nim\n  - Crystal'],
      ['in brackets behind a label', 'Languages (AI-assisted): Zig, Nim, Crystal'],
    ])('read: %s', (_n, lines) => expect(list(lines)).toEqual({ skills: three, shown: [] }));
    it('it ends where its list ends', () => {
      const me = ['Erlang', 'unknown'];
      expect(list('Languages: AI-assisted: Zig, Nim, Crystal; Erlang').skills).toEqual([
        ...three,
        me,
      ]);
      expect(list('AI-assisted:\nZig, Nim, Crystal\nOther: Erlang').skills).toEqual([...three, me]);
      expect(list('AI-assisted:\n- Zig, Nim, Crystal\n\nErlang').skills).toEqual([...three, me]);
    });
    it.each([
      ['another wording', 'With help from AI: Zig, Nim'],
      ['made with it', 'Zig, Nim (built with Claude)'],
      ['all of them', 'Zig, Nim (all AI-assisted)'],
      ['some of it', 'Partly AI-assisted: Zig, Nim'],
      ['the opposite', 'Not AI-assisted: Zig, Nim'],
      ['a list after an empty line', 'AI-assisted:\n\nZig, Nim'],
      ['lists with labels of their own', 'AI-assisted:\nLanguages: Zig\nTools: Nim'],
      ['points beside it', '- AI-assisted:\n- Zig\n- Nim'],
      ['nothing after it', 'AI-assisted:'],
    ])('left to the owner in its own words: %s', (_n, lines) => {
      const words = lines.split('\n').filter(Boolean);
      expect(list(lines)).toEqual({ skills: [], shown: words.map((w) => w.replace(/^- /, '')) });
    });
    it('one in brackets at the end of a list counts for its skill, and the list is shown', () => {
      expect(list('Erlang, Zig (AI-assisted)')).toEqual({
        skills: [
          ['Erlang', 'unknown'],
          ['Zig', 'agent_assisted'],
        ],
        shown: ['Erlang, Zig (AI-assisted)'],
      });
    });
    it('AI as a skill is no note about who did the work', () => {
      expect(list('AI: LLM integration, AI agents, Claude Code')).toEqual({
        skills: [
          ['LLM integration', 'unknown'],
          ['AI agents', 'unknown'],
          ['Claude Code', 'unknown'],
        ],
        shown: [],
      });
    });
  });
  it('says it once when a skill is listed twice, and keeps the label', () => {
    const twice = 'Languages: Zig; AI-assisted: Zig';
    expect(skills(twice)).toEqual([['Zig', ai]]);
    expect(of(`Skills\n${twice}`, 'experience')[0]!.sources).toHaveLength(2);
  });
  it('leaves skills that are only being learned to the owner', () => {
    const r = read('Skills\nLanguages: Erlang; Learning: Zig');
    expect(r.suggestions.map((s) => (s.item as unknown as Any).competency)).toEqual(['Erlang']);
    expect(r.unmapped).toEqual([{ line: 2, text: 'Learning: Zig' }]);
  });
});

describe('what the text does not settle', () => {
  it.each([
    ['neither side is a title', 'Alder — Birch\n2020 - 2021'],
    ['both sides are', 'Lead Engineer — Fellow Engineer\n2020 - 2021'],
    ['three parts', 'Alder — Tools Engineer — Remote\n2020 - 2021'],
    ['an empty line between', 'Alder — Tools Engineer\n\n2020 - 2021'],
    ['a list of duties between', 'Alder — Tools Engineer\n • Did things\n2020 - 2021'],
  ])('is shown and not paired: %s', (_n, lines) => {
    const r = read(`Experience\n${lines}`);
    expect(r.suggestions).toEqual([]);
    expect(r.unmapped).toHaveLength(lines.split('\n').filter(Boolean).length);
  });
  it('reads the side that names a role as the title, also on one line', () => {
    expect(
      of('Experience\nExample Mill, Erlang Developer (2020 - 2021)', 'employment'),
    ).toMatchObject([{ title: 'Erlang Developer', organization: 'Example Mill' }]);
  });
  it('the rest of a wrapped line is no project', () => {
    const wrapped = 'Projects\nWillow — Runner\n • Runs tasks for\n   Birch — fast\n • And more.';
    expect(names(wrapped)).toEqual(['Willow']);
    expect(names('Projects\nWillow — Runner\n • Runs tasks for\nother tools\n • More.')).toEqual([
      'Willow',
    ]);
  });
  it('a thing made in an ordinary job is not called personal work or paid work', () => {
    const made = 'Experience\nMill — Tools Engineer\n2020 - 2021\n • Built Larch, a parser.';
    expect(of(made, 'project')).toMatchObject([{ name: 'Larch', basis: 'unknown' }]);
  });
});

describe('compared with what is there', () => {
  const read1 = (text: string) => read(text).suggestions[0]!;
  const s = read1('Skills\nAI-assisted: Zig');
  const mine = (over: Any) =>
    parseItems('facts', [
      { ...s.item, id: 'mine', basis: 'paid_production', authorship: 'unknown', ...over },
    ]);
  const against = (over: Any, x = s) => {
    const c = compareImport(x.item, mine(over), x.says);
    return [c.status, c.changes.map((y) => [y.field, y.outcome])];
  };
  it('a list of skills matches a skill whatever its basis', () => {
    expect(against({ authorship: 'agent_assisted' })).toEqual(['duplicate', []]);
    expect(against({})).toEqual(['amend', [['authorship', 'add']]]);
    expect(against({ authorship: 'independent' })).toEqual([
      'conflict',
      [['authorship', 'conflict']],
    ]);
  });
  it('what the text does not mention is kept', () => {
    const plain = read1('Skills\nZig');
    expect(against({ authorship: 'independent' }, plain)).toEqual([
      'duplicate',
      [['authorship', 'retain']],
    ]);
  });
  it('an address is the same with and without https', () => {
    const link = read1('robin@example.test | code.example/robin').item;
    const there = read('x | https://www.code.example/robin/').suggestions[0]!.item;
    expect(link.kind).toBe('identity');
    expect(compareImport(read('x | code.example/robin').suggestions[0]!.item, [there]).status).toBe(
      'duplicate',
    );
  });
});
