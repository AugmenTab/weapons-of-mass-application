import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { Annotation } from '../../src/evaluation';
import { provenanceOf, readForms, uncoveredPassages } from '../../src/evaluation';
import { evaluateLead } from '../../src/evaluation/engine';
import { toCapture } from '../../src/evaluation/capture';
import { build, input, profile, why } from './post';

const post = (...lines: string[]) => ['Backend Engineer', ...lines].join('\n');
type Of<K> = Extract<Annotation, { kind: K }>;
const read = <K extends Annotation['kind']>(kind: K, ...lines: string[]) =>
  readForms(post(...lines)).annotations.filter((a): a is Of<K> => a.kind === kind);
const KNOWN = { state: 'stated', confidence: 'documented', sources: [] };
/** Where the work is, in short: mode, who may live where, offices, and whether it is a choice. */
const places = (...lines: string[]) =>
  read('location', ...lines).map((a) =>
    [
      a.mode,
      a.residence.rule === 'unspecified' ? '' : a.residence.rule,
      (a.offices ?? []).map((o) => `${o.city}${o.state ? ` ${o.state}` : ''}`).join('+'),
      a.option ? 'option' : '',
    ]
      .filter(Boolean)
      .join(' '),
  );

describe('the fields an employer fills in on its board', () => {
  it.each<[string, string[], string[]]>([
    [
      'an office with a type and a city',
      ['Location: Fargo, ND', 'Workplace type: onsite'],
      ['onsite Fargo ND'],
    ],
    [
      'several offices',
      ['Location: Hybrid - San Francisco, New York City'],
      ['hybrid San Francisco CA+New York City NY'],
    ],
    [
      'cities and states in one row',
      ['Location: Hybrid', 'Available Locations: Austin, TX, Lisbon, Portugal, or London, UK'],
      ['hybrid Austin TX+Lisbon+London'],
    ],
    [
      'a city that is also the name of a state',
      ['Location: Hybrid', 'Available Locations: Austin, New York, San Francisco'],
      ['hybrid Austin TX+New York NY+San Francisco CA'],
    ],
    [
      'a city with its state in words',
      ['Location: Hybrid - Seattle, Washington'],
      ['hybrid Seattle WA'],
    ],
    [
      'a city nobody knows before such a name',
      ['Location: Hybrid - Fernville, New York'],
      ['hybrid'],
    ],
    [
      'a capital',
      ['Location: Washington, D.C.', 'Workplace type: hybrid'],
      ['hybrid Washington DC'],
    ],
    ['an office that is not named', ['Location: Hybrid'], ['hybrid']],
    ['remote in the country', ['Location: United States (Remote)'], ['remote anywhere_us']],
    ['remote in another', ['Location: Remote - Canada'], ['remote outside_us']],
    ['remote with nothing said', ['Location: Remote, Global'], ['remote']],
    [
      'an office or remote',
      ['Location: Hybrid - San Francisco, or Remote within Canada or United States'],
      ['remote anywhere_us option', 'hybrid San Francisco CA option'],
    ],
  ])('%s', (_n, lines, want) => expect(places(...lines).sort()).toEqual([...want].sort()));

  it('a city alone, or the flag of a board, says nothing about how the work is done', () => {
    expect(places('Location: San Francisco, CA')).toEqual([]);
    expect(places('Location: San Francisco, CA', 'Remote: yes')).toEqual([]);
  });
  it('does not settle it when the text may offer remote work or takes people here', () => {
    const office = ['Location: Fargo, ND', 'Workplace type: onsite'];
    expect(places(...office, 'This position can also be done fully remote.')).toEqual([
      'onsite Fargo ND option',
      'remote option',
    ]);
    // Some other roles, or a remote team, are not this job.
    expect(places(...office, 'There are a few roles that allow for remote work.')).toEqual([
      'onsite Fargo ND',
    ]);
    const abroad = 'Location: Canada (Remote)';
    expect(places(abroad)).toEqual(['remote outside_us']);
    expect(places(abroad, 'We welcome applicants located in the US or Canada.')).toEqual([
      'remote',
    ]);
  });
});

describe('sentences', () => {
  const load = (s: string, ...before: string[]) =>
    read('workload', ...before, s).map((a) => [a.what, a.value, a.obligation]);
  it.each([
    'Participate in our on-call rotation.',
    '- Participate in on-call rotations for your team and respond to incidents',
    'Our team owns its services. This role requires participation in an on-call rotation, which may include weekends.',
    'You will take part in the on-call schedule.',
    'Share on-call with the rest of the team.',
    'Participate in oncall rotations and write postmortems.',
    'Participate in on-call rotation while you improve the internal user experience.',
    'Participate in on-call rotation, and find the cause of a problem, not just its symptom.',
    'You’ll also be on-call and will improve our operations.',
    '- Operate services at scale, including scheduled on-call rotations',
    '- Provide on-call support to field teams',
    '- Carry the pager as part of the on-call rotation',
  ])('a duty: %s', (s) => expect(load(s)).toEqual([['on_call', null, 'required']]));
  it.each([
    'Experience participating in an on-call rotation.',
    'You’ve owned services and participated in on-call.',
    'There is no need to participate in an on-call rotation.',
    'You will never join an on-call rotation.',
    'Joining the on-call rotation is optional.',
    'You cannot take part in the oncall rotation.',
    'Participate in on-call rotations, though this is not mandatory.',
    'Participate in on-call rotations, a voluntary programme.',
    '5+ years operating infrastructure, including on-call support',
    'Proven ability to operate systems, including on-call rotations',
    'Comfort with incident response and improving on-call quality',
    'Your choices show up in on-call pages.',
    'Additional compensation is provided under the on-call policy.',
    'We build tools that on-call engineers love.',
  ])('no duty, and left unread: %s', (s) => {
    expect(load(s)).toEqual([]);
    const text = post(s);
    expect(uncoveredPassages(text, readForms(text)).length).toBeGreaterThan(0);
  });
  it('an uncertain duty is kept as uncertain', () => {
    expect(load('This role may require participation in on-call.')).toEqual([
      ['on_call', null, 'unclear'],
    ]);
  });
  it('a heading can turn what stands below it', () => {
    const line = '- Participate in on-call rotations';
    expect(load(line, 'What you will not do')).toEqual([]);
    expect(load(line, 'Nice to have')).toEqual([]);
    expect(load(line, 'What you will not do', '- Sales', 'What you will do')).toHaveLength(1);
  });
  it('hours that are expected', () => {
    expect(load('We expect 55 hours per week.')).toEqual([['typical_hours', 55, 'required']]);
    expect(load('We do not expect 55 hours per week.')).toEqual([]);
    expect(load('Our support is open 55 hours per week.')).toEqual([]);
  });
  const need = (s: string, ...before: string[]) =>
    read('requirement', ...before, s).map((a) => [
      a.strength,
      a.needs.test === 'status' ? a.needs.what : a.needs.test,
    ]);
  it('a clearance one can still get is apart from one that has to be held', () => {
    const get =
      'Active US Security clearance, or eligibility and willingness to obtain a US Security clearance';
    expect(need(`${get}.`)).toEqual([['required', 'clearance_obtainable']]);
    expect(need(`${get} is beneficial, but not necessary.`)).toEqual([
      ['preferred', 'clearance_obtainable'],
    ]);
    expect(need('- Must hold an active security clearance')).toEqual([['required', 'credential']]);
    expect(need('Active UK Security clearance')).toEqual([]);
    expect(need('For USG: An active U.S. security clearance is required')).toEqual([]);
  });
  it('one range of pay is read, and several are not', () => {
    const pay = (...l: string[]) =>
      read('pay', ...l).map((a) => [a.min, a.max, a.top, a.scope?.applies]);
    const one = 'The salary range for this role is $85,000 - $95,000.';
    expect(pay(one)).toEqual([['85000', '95000', 'maximum', 'general']]);
    expect(pay('In the US, the base salary range is $150k - $170k.')).toEqual([
      ['150000', '170000', 'maximum', 'unknown'],
    ]);
    expect(pay(one, 'Elsewhere the salary range is $100,000 - $120,000.')).toEqual([]);
    expect(pay('On-target earnings: annual $85,000 - $95,000.')).toEqual([]);
    expect(pay('The estimated salary range is $85,000 - $95,000.')[0]![2]).toBe('target');
    expect(pay('Pay: $85K - $95.5K')).toEqual([['85000', '95500', 'target', 'general']]);
    expect(pay('Pay: CA$85K - CA$95K')).toEqual([]);
    expect(pay('Pay: 85000 to 95000 USD per-year-salary')[0]![2]).toBe('maximum');
  });
  it('cites the sentence itself, and the rest of its line stays unread', () => {
    const text = post('We like tea. Participate in our on-call rotation. We dance.');
    const [duty] = readForms(text).annotations.filter((a) => a.kind === 'workload');
    const { start, end } = duty!.evidence[0]!;
    expect(text.slice(start, end)).toBe('Participate in our on-call rotation.');
    expect(uncoveredPassages(text, readForms(text)).map((r) => text.slice(r.start, r.end))).toEqual(
      ['We like tea.', 'We dance.'],
    );
  });
});

describe('what a reading is worth', () => {
  const judge = (
    text: string,
    over: Partial<ReturnType<typeof readForms>> = {},
    items = profile(),
  ) => {
    const made = build({ lines: ['x'] });
    const x = { ...readForms(text), ...over };
    const sha256 = createHash('sha256').update(text).digest('hex');
    const supplied = { ...made.supplied, method: 'api' as const, text, sha256 };
    const i = input({ lines: ['x'] }, { items });
    i.sources[0]!.observations = [toCapture(supplied, x, new Map())];
    i.extractions = { [supplied.snapshot_id]: x };
    return evaluateLead(i);
  };
  const office = post('Location: Fargo, ND', 'Workplace type: onsite', 'We make things.');
  it('part of a text can rule a job out, and never clears one', () => {
    // This owner only takes fully remote work.
    expect(judge(office).action).toBe('reject');
    const good = judge(post('Location: United States (Remote)', 'We make things.'));
    expect([good.action, why(good)]).toEqual([
      'review',
      expect.arrayContaining(['passages_not_read']),
    ]);
  });
  it('a field of the board ranks a job, and never clears one', () => {
    const items = profile({
      preferences: [
        ...(profile().preferences.filter((p) => p.kind === 'exclusions') as object[]),
        { ...KNOWN, id: 'h', kind: 'location', fully_remote: false, home: 'TX', portability: [] },
        {
          ...KNOWN,
          id: 'w',
          kind: 'workplace',
          order: ['remote', 'hybrid'],
          cities: [{ city: 'Austin', state: 'TX' }],
          relocation_help: 'no_effect',
        },
      ],
    });
    const text = post('Company: Juniper Example', 'Location: Hybrid - Austin, TX');
    const board = judge(text, {}, items);
    expect([board.action, why(board)]).toEqual(['review', ['place_only_on_board']]);
    expect(board.priority.place).toMatchObject({ mode: 'hybrid', city: 'Austin, TX' });
    const own = judge(`${text}\nThis is a hybrid role based in Austin, TX.`, {}, items);
    expect([own.action, why(own)]).toEqual(['continue', []]);
    const remote = post('Company: Juniper Example', 'Location: Remote, US');
    expect(judge(remote, {}, items).action).toBe('review');
    expect(judge(remote).action).toBe('review');
  });
  it('a reading that these rules do not give again decides nothing', () => {
    const x = readForms(office);
    expect(provenanceOf(office, x)).toBe('machine_validated');
    const other = { annotations: x.annotations.slice(0, -1) };
    expect(provenanceOf(office, { ...x, ...other })).toBe('draft');
    expect(judge(office, other).action).toBe('review');
    expect(judge(office, { producer: 'posting-forms/2' }).action).toBe('review');
  });
});
