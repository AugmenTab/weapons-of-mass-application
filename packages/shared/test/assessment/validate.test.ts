import { describe, expect, it } from 'vitest';
import {
  ASSESSMENT_INSTRUCTIONS,
  checkAssessment,
  ExclusionPolicy,
  type Ground,
  type Recommendation,
} from '../../src/assessment';

/** An invented applicant. Nothing here is a default of WoMA. */
const policy = ExclusionPolicy.parse({
  home: { state: 'Ohio', code: 'OH' },
  offices: ['Dayton, OH'],
  minimum_base: 90_000,
  most_hours: 45,
  refuses_on_call: true,
  refuses_unrelated_labor: true,
  is_veteran: false,
  by_hand: ['Haskell', 'Elm'],
  refuses_to_learn: ['React', 'Go'],
  other_languages: ['Go', 'Java', 'TypeScript', 'JavaScript', 'Python', 'React', 'Rust'],
  ai_ban_accepted_in: ['Haskell'],
  refuses_ai_ban: true,
  refuses_unnamed_employer: true,
  employers: ['Initech'],
  conduct: [{ id: 'gambling', terms: ['casino', 'sportsbook'] }],
  experience: {
    tolerance_months: 12,
    engineering_months: 57,
    fields: [{ names: ['Haskell', 'backend development'], months: 57 }],
  },
});
const BACKGROUND = 'Built backend services in Haskell and SQL for almost five years.';

interface Proposed {
  ground: Ground;
  quote: string | string[];
  more?: object;
}
function judge(
  posting: string,
  proposed: Proposed[] = [],
  o: { recommendation?: Recommendation; match?: string } = {},
) {
  const output = {
    match: o.match ?? 'stretch',
    strengths: [],
    gaps: [],
    preferences: [],
    exclusions: proposed.map((p) => ({
      ground: p.ground,
      posting_quotes: [p.quote].flat(),
      speaks_of: 'this_job',
      force: 'required',
      otherwise: null,
      exception: 'none',
      why: 'Because.',
      ...p.more,
    })),
    uncertainties: [],
    research: [],
    owner_questions: [],
    ai_assistance: null,
    recommendation: o.recommendation ?? 'reject',
    explanation: 'Because.',
  };
  return checkAssessment(output, { posting, background: BACKGROUND }, policy);
}
/** Whether one sentence, quoted whole, establishes the ground in a posting that holds it. */
const holds = (ground: Ground, quote: string, rest = 'Stack: TypeScript.', more?: object) =>
  judge(`${quote}\n${rest}`, [{ ground, quote, more }]).established.includes(ground);

describe('writing code by hand, and AI', () => {
  it.each([
    'There is no ban on AI tools.',
    'No AI experience is necessary.',
    'AI tools are prohibited during interviews.',
    'We do not prohibit AI assistants.',
    'We never restrict or ban Copilot in our code.',
    'Do not use AI tools in your application.',
    'We build AI tools that are never used to replace people.',
    'AI-generated content is not allowed in cover letters.',
  ])('no ban on AI at work: %s', (s) => {
    expect(holds('ai_forbidden_in_work', s)).toBe(false);
    expect(holds('hand_coding_required', s)).toBe(false);
  });
  it.each([
    'AI-generated production code is prohibited.',
    'The use of AI coding assistants is strictly forbidden in our codebase.',
    'We do not allow Copilot on this team.',
    'All code is written without AI.',
  ])('a ban on AI at work: %s', (s) => expect(holds('ai_forbidden_in_work', s)).toBe(true));
  it('accepts a ban where the policy accepts it', () =>
    expect(
      holds(
        'ai_forbidden_in_work',
        'AI-generated production code is prohibited.',
        'We use Haskell.',
      ),
    ).toBe(false));
  it('takes the heading into account', () =>
    expect(
      judge('Our interview process:\nAI tools are prohibited.\nStack: Python.', [
        { ground: 'ai_forbidden_in_work', quote: 'AI tools are prohibited.' },
      ]).final,
    ).toBe('investigate'));

  it.each([
    'Developers must write all code manually.',
    'You will write every line of code by hand.',
    'Hand-written code is required.',
  ])('code by hand: %s', (s) => expect(holds('hand_coding_required', s)).toBe(true));
  it.each([
    'Strong TypeScript and Python programming skills.',
    'Experience writing production-quality Go, Java, or another applicable backend language.',
    'Highly skilled in React/React Native, iOS/Android app development',
    'You will write production software in Go.',
    'Must be enthusiastic about learning Go.',
    'You do not have to write code by hand.',
    'You will test releases manually.',
    'Automate what people do manually.',
    'Bonus points for hand-written parsers.',
  ])('not a demand for code by hand: %s', (s) =>
    expect(holds('hand_coding_required', s)).toBe(false),
  );
  it('leaves alone a language that the policy accepts by hand', () =>
    expect(
      holds('hand_coding_required', 'Developers must write all code manually.', 'We use Elm.'),
    ).toBe(false));

  it('keeps the refusal to learn a technology apart', () => {
    expect(holds('must_learn_refused', 'Must be enthusiastic about learning Go.')).toBe(true);
    expect(holds('must_learn_refused', 'A passion for React is required.')).toBe(true);
    expect(holds('must_learn_refused', 'Eager to learn Go or Rust.')).toBe(false);
    expect(holds('must_learn_refused', 'You need not be excited about React.')).toBe(false);
    expect(holds('must_learn_refused', 'Strong Go skills.')).toBe(false);
    expect(holds('must_learn_refused', 'You are eager to go and learn.')).toBe(false);
    expect(holds('must_learn_refused', 'Passionate about teaching, with some React.')).toBe(false);
  });
});

describe('years of experience', () => {
  it.each([
    '7+ years of professional software engineering experience building distributed systems',
    '8 or more years of experience',
    'At least eight years of backend development',
    '6-8 years of full stack software development',
    '10+ years building web applications',
  ])('a documented shortfall: %s', (s) => expect(holds('experience_shortfall', s)).toBe(true));
  it.each([
    ['within the tolerance', '5+ years of software engineering experience'],
    ['a field that is not on record', '6+ years in data engineering, with strong Python and SQL'],
    ['a field that is not on record', '5+ years of experience in abuse prevention'],
    ['another field that sounds alike', '8+ years of security engineering'],
    ['typical', 'Typically 8 years of software engineering experience'],
    ['wished for', '8+ years of software engineering preferred'],
    ['another way in', '8+ years of software engineering, or equivalent experience'],
    ['another way in', "8+ years of experience, or a Master's degree and 4 years"],
    ['no length', 'Deep experience with distributed systems'],
  ])('%s: %s', (_, s) => expect(holds('experience_shortfall', s)).toBe(false));
  it('reads each line under a friendly heading for itself', () => {
    const quote = '7+ years of professional software engineering experience';
    const under = (h: string) =>
      judge(`${h}\n- ${quote}\n`, [{ ground: 'experience_shortfall', quote }]).established.length;
    expect(under('The ideal candidate for the role:')).toBe(1);
    expect(under('Nice to have:')).toBe(0);
  });
});

describe('where the work is done', () => {
  const place = (posting: string, quote: string) =>
    judge(posting, [{ ground: 'office_elsewhere', quote }]).final;
  it('rules out an office elsewhere', () => {
    expect(
      place(
        'Location: San Francisco Bay Area\nHybrid role (2x/ week in downtown SF office)',
        'Hybrid role (2x/ week in downtown SF office)',
      ),
    ).toBe('reject');
    expect(place('Location: Paris\nWe build tools.', 'Location: Paris')).toBe('reject');
    expect(
      place('Role\nYou will work on-site in our Tulsa office.', 'on-site in our Tulsa office'),
    ).toBe('reject');
  });
  it('some days at home do not take away the office', () =>
    expect(
      place('Location: Boston\nIn person, with remote work on some days.', 'Location: Boston'),
    ).toBe('reject'));
  it.each([
    [
      'Location: Remote\nWe want people in person in New York (open to hybrid or remote).',
      'in person in New York',
    ],
    ['Location: Tulsa or Dayton\nHybrid.', 'Location: Tulsa or Dayton'],
    [
      'Location: Remote - United States\nPeople near our Boston office come in three days a week.',
      'People near our Boston office come in three days a week.',
    ],
    ['Location: Boston\nOther locations: United States (Remote)', 'Location: Boston'],
    ['Location: Boston\nWe meet in person once a year.', 'We build tools.'],
    [
      'Location: Remote - US\nOptional yearly gathering in person in Lisbon.',
      'Optional yearly gathering in person in Lisbon.',
    ],
  ])('does not: %s', (posting, quote) => expect(place(posting, quote)).not.toBe('reject'));
  it('does not take the headquarters or a title for a place of work', () =>
    expect(
      place('Senior Engineer, Boston Team\nLocation: Boston', 'Senior Engineer, Boston Team'),
    ).not.toBe('reject'));

  it('lets nothing pass for an office or a limit that only lists places beside remote work', () => {
    const posting =
      'Location: United States (Remote)\nOther locations: Seattle, Washington\nWorkplace type: Remote\nWe build.';
    const r = judge(posting, [], { recommendation: 'pursue', match: 'reasonable_match' });
    expect(r).toMatchObject({ final: 'pursue', notes: [] });
    for (const ground of ['office_elsewhere', 'residence_excluded'] as const)
      expect(
        judge(posting, [{ ground, quote: 'Other locations: Seattle, Washington' }]).final,
      ).toBe('investigate');
  });
  it('tells remote work from abroad from an office there', () => {
    const at = (posting: string) =>
      (['office_elsewhere', 'residence_excluded'] as const).map(
        (ground) => judge(posting, [{ ground, quote: posting.split('\n')[0]! }]).final,
      );
    expect(at('Location: Paris\nWorkplace type: Remote')).toEqual(['investigate', 'reject']);
    expect(at('Location: North America\nWorkplace type: Remote')).toEqual([
      'investigate',
      'investigate',
    ]);
    expect(
      at('Location: Boston, MA\nOther locations: Remote - Europe\nWorkplace type: OnSite')[0],
    ).toBe('reject');
  });
  it('does not take the address for letters for a place to live', () =>
    expect(
      judge('If you require an accommodation to apply, write to 1 Main St., Boston, MA.', [], {
        recommendation: 'pursue',
      }).final,
    ).toBe('pursue'));

  const lives = (posting: string, quote: string) =>
    judge(posting, [{ ground: 'residence_excluded', quote }]).final;
  it('rules out a place to live that leaves out home', () => {
    expect(lives('Location: Remote (Germany)\nWe build.', 'Location: Remote (Germany)')).toBe(
      'reject',
    );
    expect(
      lives(
        'Location: Remote\nYou must live in California or Oregon.',
        'You must live in California or Oregon.',
      ),
    ).toBe('reject');
    expect(lives('Remote in the US, except Ohio.', 'Remote in the US, except Ohio.')).toBe(
      'reject',
    );
  });
  it.each([
    ['Location: Remote - United States\nMust live in the U.S.', 'Must live in the U.S.'],
    ['You must live in Ohio or Indiana.', 'You must live in Ohio or Indiana.'],
    [
      'Location: Remote, Canada\nOther locations: Remote, United States',
      'Location: Remote, Canada',
    ],
    ['Location: Remote\nPeople in California preferred.', 'People in California preferred.'],
    ['Location: Remote\nOur customers are in Germany.', 'Our customers are in Germany.'],
  ])('does not: %s', (posting, quote) => expect(lives(posting, quote)).not.toBe('reject'));
});

describe('pay, on-call duty and hours', () => {
  it('compares the highest base salary', () => {
    expect(holds('base_pay_too_low', 'Base salary: $70,000 - $85,000')).toBe(true);
    expect(holds('base_pay_too_low', 'Base salary: $70K to $90K')).toBe(false);
    expect(holds('base_pay_too_low', 'Bonus of up to $20,000')).toBe(false);
    expect(holds('base_pay_too_low', 'Salary: €60,000')).toBe(false);
    expect(holds('base_pay_too_low', 'Salary: $80,000', 'Salary in other places: $95,000')).toBe(
      false,
    );
    expect(holds('base_pay_too_low', 'Competitive salary')).toBe(false);
  });
  it.each([
    'Comfortable participating in on-call rotations for large-scale production systems.',
    'You will share on-call duty with the team.',
    'Participation in a paid on-call rotation is required.',
  ])('on-call duty: %s', (s) => expect(holds('on_call_required', s)).toBe(true));
  it.each([
    'There is no on-call rotation.',
    'You may join our optional on-call program.',
    'We build on-call tools for engineers who take shifts.',
    'An operational mindset (logging, on-call empathy) is a plus.',
    'You may be part of an on-call rotation later.',
    'You will handle incidents.',
    'Experience participating in an on-call rotation',
  ])('no on-call duty: %s', (s) => expect(holds('on_call_required', s)).toBe(false));
  it('compares hours a week', () => {
    expect(holds('too_many_hours', 'We expect 60 hours a week.')).toBe(true);
    expect(holds('too_many_hours', 'We work 40 hours a week.')).toBe(false);
    expect(holds('too_many_hours', 'Nobody works 60 hours a week, and we do not expect it.')).toBe(
      false,
    );
    expect(holds('too_many_hours', 'A fast-paced team.')).toBe(false);
  });
  it('rejects explicit on-call duty even when nobody named it', () => {
    const r = judge('You will share on-call duty with the team.', [], {
      recommendation: 'pursue',
      match: 'strong_match',
    });
    expect(r.final).toBe('reject');
    expect(r.notes[0]).toContain('on_call_required');
  });
});

describe('who the employer is', () => {
  it('needs words that say it', () => {
    expect(holds('excluded_employer', 'Join Initech as an engineer.')).toBe(true);
    expect(holds('excluded_employer', 'Trusted by customers like Initech.')).toBe(false);
    expect(holds('employer_not_named', 'Our client is looking for an engineer.')).toBe(true);
    expect(holds('employer_not_named', 'We deliver software to our clients.')).toBe(false);
    expect(
      holds('conduct', 'We run an online casino.', '', { speaks_of: 'employer_or_product' }),
    ).toBe(true);
    expect(holds('conduct', 'We are a family business.')).toBe(false);
    expect(holds('veterans_only', 'Only veterans may apply.')).toBe(true);
    expect(holds('veterans_only', 'Veterans are encouraged to apply.')).toBe(false);
    expect(holds('unrelated_labor', 'You will also work warehouse shifts.')).toBe(true);
    expect(holds('unrelated_labor', 'We make software for warehouse workers.')).toBe(false);
  });
});

describe('what a quote is worth', () => {
  const posting =
    'Senior Engineer\nLocation: Remote - United States\nStack: Go.\nYou will share on-call duty.';
  it('proves nothing when it is about something else', () => {
    for (const ground of [
      'office_elsewhere',
      'residence_excluded',
      'base_pay_too_low',
      'on_call_required',
      'too_many_hours',
      'unrelated_labor',
      'experience_shortfall',
      'veterans_only',
      'hand_coding_required',
      'must_learn_refused',
      'ai_forbidden_in_work',
      'employer_not_named',
      'excluded_employer',
      'conduct',
    ] as const)
      expect(judge('Senior Engineer', [{ ground, quote: 'Senior Engineer' }]).final, ground).toBe(
        'investigate',
      );
    const checked = judge(posting, [{ ground: 'too_many_hours', quote: 'Senior Engineer' }]);
    expect(checked.established).toEqual(['on_call_required']);
    expect(checked.refused[0]?.ground).toBe('too_many_hours');
  });
  it('reads the sentence and not the snippet', () =>
    expect(
      judge('We do not require on-call duty in shifts.', [
        { ground: 'on_call_required', quote: 'require on-call duty in shifts' },
      ]).final,
    ).toBe('investigate'));
  it('has to be there', () =>
    expect(
      judge(posting, [{ ground: 'on_call_required', quote: 'On-call duty is required' }]),
    ).toMatchObject({ final: 'investigate', quotes: { posting: { missing: 1 } } }));
  it('does not help against what the model says of it itself', () => {
    for (const more of [
      { speaks_of: 'other_jobs_or_people' },
      { force: 'optional_or_preferred' },
      { exception: 'applies' },
    ])
      expect(
        judge(posting, [
          { ground: 'on_call_required', quote: 'You will share on-call duty.', more },
        ]).final,
      ).toBe('investigate');
  });
  it('one ground that holds is enough beside one that does not', () => {
    const r = judge(posting, [
      { ground: 'hand_coding_required', quote: 'Stack: Go.' },
      { ground: 'on_call_required', quote: 'You will share on-call duty.' },
    ]);
    expect(r).toMatchObject({ final: 'reject', established: ['on_call_required'] });
    expect(r.refused).toHaveLength(1);
  });
});

describe('the final recommendation', () => {
  const posting = 'Strong programming skills in JavaScript/TypeScript and Python.';
  const wrong = [{ ground: 'hand_coding_required' as const, quote: posting }];
  it('a poor match goes to the end of the list and is not ruled out', () => {
    expect(judge(posting, wrong, { match: 'poor_match' }).final).toBe('deprioritize');
    expect(judge(posting, [], { match: 'poor_match' }).final).toBe('deprioritize');
  });
  it('losing its exclusion makes nothing worth pursuing', () => {
    expect(judge(posting, wrong).final).toBe('investigate');
    expect(judge(posting, wrong, { recommendation: 'pursue' }).final).toBe('investigate');
  });
  it('leaves the others as they are', () => {
    for (const r of ['pursue', 'investigate', 'deprioritize'] as const)
      expect(judge(posting, [], { recommendation: r }).final).toBe(r);
  });
  it('one faulty field costs that field', () => {
    const r = checkAssessment(
      { recommendation: 'investigate', match: 'stretch', gaps: [null], research: 'x' },
      { posting, background: BACKGROUND },
      policy,
    );
    expect(r).toMatchObject({ final: 'investigate', kept: { match: 'stretch', gaps: [] } });
    expect(r.faults.length).toBeGreaterThan(1);
  });
  it('without a recommendation there is none', () => {
    for (const x of [null, 'hello', {}, { recommendation: 'apply' }])
      expect(checkAssessment(x, { posting, background: BACKGROUND }, policy)).toMatchObject({
        final: null,
        permits: 'nothing',
      });
  });
});

it('the instructions reject on an exclusion only, and name every ground', () => {
  expect(ASSESSMENT_INSTRUCTIONS).toContain('Nothing else leads here.');
  expect(ASSESSMENT_INSTRUCTIONS).not.toMatch(/not a sensible match/);
  expect(ASSESSMENT_INSTRUCTIONS).toContain('- experience_shortfall:');
});

describe('independent policy checks', () => {
  const run = (s: string) => judge(s, [], { recommendation: 'pursue', match: 'strong_match' });
  it.each([
    ['Location: Brazil - Remote\nWorkplace type: Remote', 'residence_excluded'],
    ['Location: Mumbai, Maharashtra', 'office_elsewhere'],
    ['Location: Boston\nWorkplace type: Hybrid', 'office_elsewhere'],
    [
      'The ideal candidate\n- Has 7 or more years of software engineering experience',
      'experience_shortfall',
    ],
    ['Requirements\n- 6+ years of backend development', 'experience_shortfall'],
    ['You must work 55 hours per week.', 'too_many_hours'],
    ['Base salary: $60K - $75K', 'base_pay_too_low'],
    [
      'Required skills\n- Experience with Java or Python, with a willingness to learn Go.',
      'must_learn_refused',
    ],
    ['Must be enthusiastic about learning React.', 'must_learn_refused'],
  ])('records the actual evidence for %s', (posting, ground) => {
    const r = run(posting);
    expect(r).toMatchObject({ final: 'reject', established: [ground], permits: 'nothing' });
    expect(r.independent[0]?.ground).toBe(ground);
    expect(posting).toContain(r.independent[0]!.words);
  });
  it.each([
    'Location: Mumbai, Maharashtra\nOther locations: Dayton, OH',
    'Location: Chicago\nWorkplace type: Hybrid\nAvailable Locations: Dayton, OH',
    'Location: Brazil - Remote\nYou may work remotely from the United States.',
    'Base salary: $50K - $70K\nFigures in CAD.',
    '7+ years of software engineering experience if you have no degree.',
    '7+ years of software engineering experience\nOur AI agents generate production code.',
    'You must work 60 hours per week if you choose the advanced track.',
    'Location: Mumbai, Maharashtra\nOther locations: Remote - United States',
    'Location: Brazil - Remote\nOther locations: USA - Remote',
    'Location: Remote - US\nOffices in Chicago.',
    'Location: Dayton, OH\nWorkplace type: Hybrid',
    'Location: United States\nWorkplace type: Hybrid',
    '7+ years of software engineering preferred',
    '5+ years of software engineering experience',
    '8+ years of software engineering experience or equivalent work',
    '7+ years of software engineering experience\nAgents write production code.',
    '8+ years of data engineering',
    'We expect 40 hours per week.',
    'Base salary: $60K - $95K',
    'Our product costs $45,000 annually.',
    'You will join the on-call rotation if you choose.',
    'You will share on-call duty. On-call is voluntary.',
    'Must be willing to learn Go or Rust.',
    'Must have PHP expertise. Learning Go is optional.',
    'Requirements\n- Experience with Go or Python, with a willingness to learn Java.',
    'Preferred skills:\n- Willingness to learn React.',
    'Experience with Go or Java is required.',
  ])('does not exclude from %s', (posting) => expect(run(posting).final).not.toBe('reject'));

  it('requires a configured policy and direct work, not incidental customers', () => {
    const quote = 'Our engineers will collaborate directly with governments in multiple countries.';
    const rules = { ...policy, conduct: [{ id: 'example', terms: ['foreign government'] }] };
    const assess = (s: string, config = rules) =>
      checkAssessment(
        {
          recommendation: 'reject',
          match: 'poor_match',
          exclusions: [
            {
              ground: 'conduct',
              posting_quotes: [s],
              force: 'required',
              speaks_of: 'this_job',
              exception: 'none',
              otherwise: null,
              why: 'Direct work.',
            },
          ],
        },
        { posting: s, background: BACKGROUND },
        config,
      );
    expect(assess(quote).final).toBe('reject');
    expect(assess(quote, policy).final).toBe('investigate');
    expect(assess('Customers include governments across multiple countries.').final).toBe(
      'investigate',
    );
    expect(assess('We will not work directly with governments in several countries.').final).toBe(
      'investigate',
    );
    expect(assess(quote + ' We work on the American side.').final).toBe('investigate');
  });
  it('keeps the original questions but routes speculative interview logistics to research', () => {
    const question = 'Would you travel if an interview is required?';
    const output = {
      explanation: 'Reason',
      recommendation: 'pursue',
      match: 'strong_match',
      exclusions: [],
      owner_questions: [
        { question, why: 'Travel' },
        { question: 'Have you maintained a compiler?', why: 'Experience' },
      ],
    };
    const assess = (posting: string) =>
      checkAssessment(output, { posting, background: BACKGROUND }, policy);
    expect(assess('Developer').originalQuestions).toHaveLength(2);
    expect(assess('Developer').kept.owner_questions).toHaveLength(1);
    expect(assess('You will share on-call duty.').kept.owner_questions).toEqual([]);
  });
  it('routes contradictory ranking to internal investigation', () => {
    expect(
      judge('Developer', [], { recommendation: 'deprioritize', match: 'reasonable_match' }).final,
    ).toBe('investigate');
    const posting = 'Desirable experience\n- Database tooling';
    const result = checkAssessment(
      {
        recommendation: 'deprioritize',
        match: 'stretch',
        exclusions: [],
        gaps: [
          {
            gap: 'Tools',
            demand: 'unclear',
            posting_quote: 'Database tooling',
            significance: 'Unclear',
          },
        ],
      },
      { posting, background: BACKGROUND },
      policy,
    );
    expect(result.final).toBe('investigate');
  });
});
