import { describe, expect, it } from 'vitest';
import {
  ASSESSMENT_INSTRUCTIONS,
  checkAssessment,
  ExclusionPolicy,
  rankOf,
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
/** An opening without a word on pay is held back. Most tests are about something else. */
const paid = (s: string) => (/\$/.test(s) ? s : `${s}\nSalary: $150,000 a year.`);
const line = (s: string) => s.split('\n').find((l) => l.trim().length > 1)!;
function judge(
  posting: string,
  proposed: Proposed[] = [],
  o: { recommendation?: Recommendation; match?: string; place?: string } = {},
) {
  const output = {
    // Everything a good opening shows, so that a test turns on what it is about.
    rules: [{ rule: 'place', standing: o.place ?? 'fits', posting_quote: line(posting), note: '' }],
    central: [
      {
        need: 'Backend',
        posting_quote: line(posting),
        standing: 'shown',
        background_quote: 'Haskell',
      },
    ],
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
  return checkAssessment(output, { posting: paid(posting), background: BACKGROUND }, policy);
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
  it.each([
    ['Location: San Francisco', 'Location: San Francisco'],
    ['Location: San Francisco\nOther locations: New York City; Seattle', 'Location: San Francisco'],
    ['Location: Melbourne, FL', 'Location: Melbourne, FL'],
    ['Location: Boston\nThe final interview is on-site.', 'Location: Boston'],
    ['Location: Boston\nYou will build distributed systems.', 'Location: Boston'],
  ])('takes silence about remote work for an office: %s', (posting, words) =>
    expect(judge(posting, [], { recommendation: 'pursue' })).toMatchObject({
      final: 'reject',
      independent: [{ ground: 'office_elsewhere', words }],
    }),
  );
  it.each([
    'Location: San Francisco\nOther locations: US - Remote',
    'Location: San Francisco\nOther locations: Dayton, OH',
    'Location: San Francisco\nOther locations: United States',
    'Location: San Francisco\nThis role is open to remote employees.',
    'Location: Boston\nWe meet in person twice a year.',
  ])('keeps one that may be done from home: %s', (posting) =>
    expect(judge(posting, [], { recommendation: 'pursue' }).final).not.toBe('reject'),
  );
  const conflict = (posting: string, standing = 'conflicts') =>
    judge(posting, [], {
      recommendation: 'investigate',
      match: 'reasonable_match',
      place: standing,
    }).final;
  it.each([
    'Location: Tokyo\nWorkplace type: Hybrid\nAbility to work remotely.',
    'Location: Thailand\nWorkplace type: Remote',
    'Location: Remote (Canada)\nWe are a remote company.',
    'Location: San Francisco\nFamiliarity with remote attestation.',
  ])('believes a conflict that the places bear out: %s', (posting) =>
    expect(conflict(posting)).toBe('reject'),
  );
  it.each([
    'Location: San Francisco\nOther locations: Remote; Toronto',
    'Location: United States\nWorkplace type: Hybrid',
    'Location: Spain\nWorkplace type: Remote\nThis role can be executed globally.',
    'Location: Dayton, OH\nWorkplace type: on-site',
  ])('does not when they leave a way: %s', (posting) =>
    expect(conflict(posting)).toBe('deprioritize'),
  );
  it('puts one that lists only places abroad at the end when it is not clear', () => {
    expect(conflict('Location: Paris\nWorkplace type: Remote', 'unclear')).toBe('deprioritize');
    expect(conflict('Location: Remote\nWe build.', 'unclear')).toBe('investigate');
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
      place(
        'Senior Engineer, Boston Team\nLocation: United States',
        'Senior Engineer, Boston Team',
      ),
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
    ).toMatchObject({
      refused: [{ ground: 'on_call_required' }],
      quotes: { posting: { missing: 1 } },
    }));
  it('does not help against what the model says of it itself', () => {
    // The words need the reader here: by themselves they state no duty.
    const loose = 'Senior Engineer\nThe rotation includes shared on-call shifts.';
    const quote = 'The rotation includes shared on-call shifts.';
    expect(judge(loose, [{ ground: 'on_call_required', quote }]).final).toBe('reject');
    for (const more of [
      { speaks_of: 'other_jobs_or_people' },
      { force: 'optional_or_preferred' },
      { exception: 'applies' },
    ])
      expect(judge(loose, [{ ground: 'on_call_required', quote, more }]).final).toBe('investigate');
  });
  it('is not needed for what the posting says plainly, and a doubt takes nothing away', () => {
    const quote = 'You will share on-call duty.';
    for (const [q, more] of [
      ['On-call duty is required', {}],
      ['Stack: Go.', {}],
      [quote, { force: 'unclear' }],
    ] as const)
      expect(judge(posting, [{ ground: 'on_call_required', quote: q, more }])).toMatchObject({
        final: 'reject',
        independent: [{ ground: 'on_call_required', words: quote }],
      });
    // A reader who says that it is about others, or optional, contradicts it: then it is looked into.
    for (const more of [{ speaks_of: 'other_jobs_or_people' }, { force: 'optional_or_preferred' }])
      expect(judge(posting, [{ ground: 'on_call_required', quote, more }]).final).toBe(
        'investigate',
      );
    // So does an exception of the policy that the reader saw.
    expect(
      judge(posting, [{ ground: 'on_call_required', quote, more: { exception: 'applies' } }]).final,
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
      expect(judge('We build tools for hospitals.', [], { recommendation: r }).final).toBe(r);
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

describe('what makes an opening worth an evening', () => {
  const text =
    'Location: Remote, US\nSalary: $150,000 a year.\nWe build freight software in Go.\nMeet clients every day.';
  const run = (over: object, posting = text) =>
    checkAssessment(
      {
        rules: [
          { rule: 'place', standing: 'fits', posting_quote: 'Location: Remote, US', note: '' },
        ],
        central: [need('shown')],
        match: 'strong_match',
        strengths: [],
        gaps: [],
        preferences: [],
        exclusions: [],
        uncertainties: [],
        research: [],
        owner_questions: [],
        ai_assistance: null,
        recommendation: 'pursue',
        explanation: 'Because.',
        ...over,
      },
      { posting, background: BACKGROUND },
      policy,
    );
  const need = (standing: string, background_quote: string | null = 'Haskell') => ({
    need: 'x',
    posting_quote: 'We build freight software in Go.',
    standing,
    background_quote,
  });
  const agents = `${text}\nWe all work with Claude Code.`;

  it('gives a whole number to every kind of match, since only such a one can be kept', () => {
    for (const match of [
      'strong_match',
      'reasonable_match',
      'insufficient_evidence',
      'stretch',
      'poor_match',
      null,
    ])
      for (const standing of ['shown', 'agents_do_it', 'closely_related', 'not_shown'])
        expect(rankOf(run({ match, central: [need(standing)] }))).toSatisfy(Number.isInteger);
  });

  it('is held back by doubt about on-call duty, by many missing things and by a refused tool', () => {
    const gap = { gap: 'x', demand: 'mandatory', posting_quote: 'Go', significance: 'y' };
    const place = {
      rule: 'place',
      standing: 'fits',
      posting_quote: 'Location: Remote, US',
      note: '',
    };
    const duty = `${text}\nThe role may bring on-call duty.`;
    const doubt = {
      rule: 'on_call',
      standing: 'unclear',
      posting_quote: 'The role may bring on-call duty.',
      note: '',
    };
    for (const recommendation of ['pursue', 'investigate']) {
      expect(run({ recommendation, gaps: [gap, gap] }).final).toBe('pursue');
      expect(run({ recommendation, gaps: [gap, gap, gap] }).final).toBe('investigate');
      expect(run({ recommendation, rules: [place, doubt] }, duty).final).toBe('investigate');
      const asks = (line: string) =>
        run({ recommendation }, `${text}\nRequirements:\n- ${line}`).final;
      expect(asks('Deep experience with React')).toBe('investigate');
      expect(asks('Experience with Go, Java or another language')).toBe('pursue');
      expect(asks('Experience with React\n- Daily use of Claude Code')).toBe('pursue');
      // Command of it is another matter, whoever writes the code.
      expect(asks('Deep experience with React\n- Daily use of Claude Code')).toBe('investigate');
    }
  });

  it('says why it holds back what the owner would skip', () => {
    const why = (more: string, t = text) => {
      const r = run({}, `${t}\n${more}`);
      return r.final === 'pursue' ? 'pursue' : `${r.final}: ${r.notes.at(-1)!.split(':')[0]}`;
    };
    const unpaid = text.replace(/\nSalary.*/, '');
    const pay = 'investigate: no pay is listed';
    expect(why('We raised $781M and offer a $400 monthly allowance and a 401k.', unpaid)).toBe(pay);
    expect(why('The salary range is $125,000 to $145,000, with 401k and bonus.', unpaid)).toBe(
      'pursue',
    );
    const strain = 'investigate: it hints at long hours or regular production support';
    expect(why('We want people who work for their passion, not counting hours.')).toBe(strain);
    expect(why('Not for candidates who avoid production support.')).toBe(strain);
    expect(why('Debug and solve critical production issues.')).toBe(strain);
    expect(why('We never require long hours.')).toBe('pursue');
    expect(why('It processes thousands of hours of video.')).toBe('pursue');
    expect(why('When something breaks, the team that owns the code helps fix it.')).toBe('pursue');
    const leads = 'investigate: it is about leading or mentoring others';
    expect(why('Mentor engineers to help them grow')).toBe(leads);
    expect(why('Lead technical work for your pod')).toBe(leads);
    expect(why('Experience leading a development team.')).toBe(leads);
    expect(why('We are the leading platform.')).toBe('pursue');
    expect(why('You will learn from senior engineers.')).toBe('pursue');
    const language = 'investigate: its main language is one that you do not have';
    expect(why('Hands-on experience with Go.', agents)).toBe(language);
    expect(why('Work primarily with Python and TypeScript.')).toBe(language);
    expect(why('Strong experience in Java or another language.')).toBe('pursue');
    expect(why('Strong experience in Haskell or Java.')).toBe('pursue');
    expect(
      why('We mostly use Python, but value reading many languages over fluency in any one.'),
    ).toBe('pursue');
    const central = [need('shown'), need('closely_related'), need('not_shown')];
    expect(run({ central }).notes.at(-1)).toMatch(/^a main part of the job/);
  });

  it('needs a place that fits, and the words that say so', () => {
    expect(run({}).final).toBe('pursue');
    for (const rules of [
      [],
      [{ rule: 'place', standing: 'unclear', posting_quote: 'Location: Remote, US', note: '' }],
      [{ rule: 'place', standing: 'fits', posting_quote: 'Work from anywhere', note: '' }],
    ])
      expect(run({ rules }).final).toBe('investigate');
  });
  it('is not one that a rule speaks against', () => {
    const place = {
      rule: 'place',
      standing: 'fits',
      posting_quote: 'Location: Remote, US',
      note: '',
    };
    const met = {
      rule: 'client_contact',
      standing: 'conflicts',
      posting_quote: 'Meet clients every day.',
      note: '',
    };
    expect(run({ rules: [place, met] }).final).toBe('investigate');
    expect(run({ rules: [{ ...place, standing: 'conflicts' }] }).final).toBe('deprioritize');
  });
  it('decides by the words, and not by a caution about coworkers', () => {
    const place = {
      rule: 'place',
      standing: 'fits',
      posting_quote: 'Location: Remote, US',
      note: '',
    };
    const met = (posting_quote: string) => ({
      rule: 'client_contact',
      standing: 'conflicts',
      posting_quote,
      note: '',
    });
    const inside = `${text}\nWork with our account teams.`;
    const o = { recommendation: 'investigate' };
    const rules = [place, met('Work with our account teams.')];
    expect(run({ ...o, rules }, inside).final).toBe('pursue');
    expect(run({ ...o, rules: [place, met('Meet clients every day.')] }).final).toBe('investigate');
    expect(run({ ...o, match: 'stretch' }).final).toBe('investigate');
    const near = need('closely_related');
    expect(run({ ...o, central: [near] }).final).toBe('investigate');
    expect(run({ ...o, central: [near, near, near] }).final).toBe('pursue');
    expect(run({ ...o, central: [near, near, need('not_shown')] }).final).toBe('investigate');
  });
  it('needs a background that shows most of the work, in words that are there', () => {
    expect(run({ central: [need('shown'), need('not_shown')] }).final).toBe('investigate');
    expect(run({ central: [need('shown', 'Ten years of Go')] }).final).toBe('investigate');
  });
  it('lets agents write the code only where the posting has them', () => {
    const central = [need('shown'), need('agents_do_it', null)];
    expect(run({ central }).final).toBe('investigate');
    expect(run({ central }, agents).final).toBe('pursue');
    // Writing code alone is no reason to choose the applicant.
    expect(run({ central: [need('agents_do_it', null)] }, agents).final).toBe('investigate');
  });
  it('does not hold years against an opening where agents write the code', () => {
    const years = '\nRequirements\n- 7+ years of professional software engineering experience.';
    expect(run({}, text + years).final).toBe('reject');
    expect(run({}, agents + years).final).toBe('pursue');
    // Selling agents is something else than working with them.
    expect(run({}, `${text}\nWe sell AI agents to banks.${years}`).final).toBe('reject');
  });
  it('takes no demand for far more years than there are, in any field', () => {
    const asks = (n: string, t = text) =>
      run({}, `${t}\nRequirements\n- ${n} years of experience with Amazon S3.`).final;
    expect(asks('3+')).toBe('pursue');
    expect(asks('6+')).toBe('investigate');
    expect(asks('10+')).toBe('deprioritize');
    // Where agents write the code a few years are forgiven, and not ten.
    expect(asks('7+', agents)).toBe('pursue');
    expect(asks('10+', agents)).toBe('deprioritize');
    expect(run({}, `${text}\nWe have over 40 years of experience in freight.`).final).toBe(
      'pursue',
    );
    expect(run({}, `${text}\nNice to have\n- 10+ years of experience with S3.`).final).toBe(
      'pursue',
    );
  });
  it('does not take a copy with bare headings for the whole posting', () => {
    const part = 'What you will do\n- Data Quality\n- Governance\n\nRequirements\n- SQL\n';
    const read = 'Read through a web search on 2026-12-29: https://x.example';
    expect(run({}, `${text}\n${part}\n${read}`).final).toBe('investigate');
  });
  it('rules out what our reader found no employer for, and nothing that lists an accepted city', () => {
    expect(run({}, `The posting does not name the employer.\n${text}`).established).toEqual([
      'employer_not_named',
    ]);
    const l = 'Location: Remote - APAC (Singapore); Dayton; Remote - EMEA (UK)';
    expect(run({}, `${l}\nWorkplace type: remote`).established).toEqual([]);
  });
});

describe('independent policy checks', () => {
  const run = (s: string) => judge(s, [], { recommendation: 'pursue', match: 'strong_match' });
  it.each([
    ['Location: Brazil - Remote\nWorkplace type: Remote', 'residence_excluded'],
    ['Location: Mumbai, Maharashtra', 'office_elsewhere'],
    // An equivalent role is no other way to qualify.
    [
      'Requirements\n- 9+ years of professional experience in a software engineering or equivalent position.',
      'experience_shortfall',
    ],
    [
      'This role requires participation in an on-call rotation, which may fall on a weekend.',
      'on_call_required',
    ],
    [
      'Location: Remote - Brazil\nWork from anywhere in Brazil, close to our customers.',
      'residence_excluded',
    ],
    [
      'Location: Mumbai, Maharashtra\nWe bring distributed Python to every developer.',
      'office_elsewhere',
    ],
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

describe('what the posting says by itself', () => {
  const run = (s: string) => judge(s, [], { recommendation: 'pursue', match: 'strong_match' });
  const must = (line: string) => `Requirements\n- ${line}`;
  it.each([
    ['Location: Boston (Hybrid)', 'office_elsewhere'],
    ['Location: Hybrid - Chicago, IL', 'office_elsewhere'],
    ['Location: Boston, MA\nWorkplace type: In-office', 'office_elsewhere'],
    ['Location: Boston, MA\nWe work from our office three days a week.', 'office_elsewhere'],
    // The accepted cities are meant exactly, and not their state.
    ['Location: Columbus, OH\nWorkplace type: Hybrid', 'office_elsewhere'],
    ['Location: Remote (Canada)', 'residence_excluded'],
    ['Location: Europe\nWorkplace type: Remote', 'residence_excluded'],
    ['Location: Remote\nYou must reside in California.', 'residence_excluded'],
    [
      'Location: Remote - US\nCandidates must be located in New York or California only.',
      'residence_excluded',
    ],
    [must('7+ years building backend systems'), 'experience_shortfall'],
    [must('10+ years of industry experience in software engineering'), 'experience_shortfall'],
    [must('Minimum 8 years of experience in software development'), 'experience_shortfall'],
    [must('8+ years of experience as a backend or full-stack engineer'), 'experience_shortfall'],
    [must('8+ years building software in Go, Java, or similar languages'), 'experience_shortfall'],
    [
      must('8+ years of software engineering experience\n- A degree in CS or equivalent'),
      'experience_shortfall',
    ],
    // An anecdote about years and "instead" is no other way to qualify.
    [
      'He chose 4 digits instead of 6, over 60 years ago.\n' +
        must('7+ years of software engineering experience'),
      'experience_shortfall',
    ],
    ['Participate in the on-call rotation.', 'on_call_required'],
    ['- Participating in on-call rotations and responding to incidents', 'on_call_required'],
    ['Every engineer participates in on-call rotations.', 'on_call_required'],
    ['Join the on-call rotation once you have ramped up', 'on_call_required'],
    ['On-call participation is mandatory.', 'on_call_required'],
    ['Pay: $60K - $80K', 'base_pay_too_low'],
    ['Base salary: $60,000 - $80,000\nOTE: $150,000', 'base_pay_too_low'],
    ['This role requires working 60+ hours per week.', 'too_many_hours'],
    ['You will need to learn Go.', 'must_learn_refused'],
    [must('Willingness to learn Go'), 'must_learn_refused'],
    [must('Proficiency in Python or Ruby and eagerness to learn Go'), 'must_learn_refused'],
    [must('Strong in Java, Python, or Ruby; must learn Go early on'), 'must_learn_refused'],
    ['The use of AI tools to write code is prohibited.\nStack: Java.', 'ai_forbidden_in_work'],
  ])('rejects %s', (posting, ground) => {
    const r = run(posting);
    expect(r).toMatchObject({ final: 'reject', established: [ground] });
    expect(posting).toContain(r.independent[0]!.words);
  });

  it.each([
    // Place
    'Location: Boston\nWorkplace type: Hybrid\nWe are open to fully remote candidates in the US.',
    'Location: Boston\nWorkplace type: Hybrid\nEmployees outside the area work from their homes.',
    'Location: Boston\nWorkplace type: Hybrid\nAvailable Locations: Chicago; Dayton',
    'Location: Boston\nOther locations: Remote; Toronto; New York\nWorkplace type: Hybrid',
    'Location: Ohio\nWorkplace type: Hybrid',
    'Location: Distributed; Hybrid',
    'Location: In-Office',
    'Location: Remote, Americas',
    'Location: Canada - Remote\nCandidates in the US are welcome.',
    'Location: Remote, APAC\nWe hire globally: you can work from anywhere.',
    // On-call duty
    'You will not join the on-call rotation.',
    'You will join the on-call product team, which builds software for doctors.',
    'Join the team that builds our on-call and incident tooling.',
    'Refining project plans and improving on-call rotations.',
    'Past roles: actively participated in the on-call rotation.',
    'Experience operating systems in production, including some on-call responsibility',
    'Exposure to operations (root cause analysis, on-call rotations)',
    'Our SRE team will participate in the on-call rotation.',
    'In other roles you will participate in the on-call rotation.',
    'Some teams participate in an on-call rotation.',
    'Example duties of a past role\n- Participate in the on-call rotation',
    'Engineers in Dublin join the on-call rotation. US engineers have no on-call duty.',
    // Years
    must('3-7 years of software engineering experience'),
    must('10+ years of professional software engineering experience as a guideline'),
    must('8+ years of professional work experience'),
    must('8+ years of coding experience in any language'),
    must('8+ years of experience leading sales teams'),
    must('8+ years of software engineering experience; we happily consider less'),
    must('7+ years of software engineering experience, or 4+ years with a PhD'),
    must(
      '7+ years of software engineering experience\n- 3+ years of engineering experience with a degree',
    ),
    'Our founders have 20+ years of software engineering experience.',
    'About our CTO\n- 8+ years of software engineering experience',
    'What would make you stand out\n- 8+ years of software engineering experience',
    // Pay and hours
    'Base salary: $45K - $60K per half-year',
    'Base salary: from $70,000',
    'Location: Toronto; Remote - US\nPay: $60K - $80K',
    'We expect 60 hours per week from the servers.',
    'We work 40 hours per week.',
    // Learning
    must('Willingness to learn Go-to-market basics'),
    must('Willingness to learn. Go beyond the call of duty.'),
    must('Eager to learn, React to customer feedback'),
    must('Eager to learn React to feedback'),
    must('Help customers learn React'),
    must('Passion for helping others learn React'),
    must('Willingness to learn Rust, Go or Elm'),
    must('Experience with Haskell or a willingness to learn Go'),
    must('Know Python or be willing to learn Go'),
    must('A willingness to learn Go is a plus'),
    must('Willingness to work in Go'),
    'Our customers learn Go with us.',
    'You will interview in Go and must be keen on Go trivia.',
    // AI
    'You must not use AI tools with customer data.\nStack: Java.',
    'Interviews: the use of AI tools is prohibited.\nStack: Java.',
    // Notices, visits and places that are left out say nothing about where one has to live.
    ...[
      'We are unable to hire in Alaska, Hawaii, or Puerto Rico.',
      'We cannot employ people residing in Delaware or Mississippi.',
      'Colorado residents only: base salary range $140,000 - $175,000.',
      'For candidates based in Los Angeles, California, we are required to consider qualified applicants with arrest records.',
      'Applicants in California are required to be told how we use personal information.',
      'You will need to overlap with colleagues based in Germany for two hours.',
      'You need to work with engineers based in India.',
      'Travel required to our offices located in Chicago, Illinois twice a year.',
      'Employees located in New York are required to work from the office twice a week.',
      'We are unable to sponsor visas for candidates in Canada or India.',
      'You must live in the continental United States (excludes Hawaii and Alaska).',
    ].map((x) => `Location: Remote - US\n${x}`),
    // An office only for those who live near it, or no office at all
    ...[
      'Employees within 50 miles of Boston come to the office 3 days per week.',
      'Boston hires work from our office two days a week. Others are remote.',
      'Boston employees come into the office two days a week. Everyone else works from home.',
    ].map((x) => `Location: Boston, MA\n${x}`),
    ...[
      'This is a telecommute position.',
      'We have remote team members throughout the US and UK.',
      'You will work across teams in a distributed company.',
      'Outside the area? You can telework full time.',
      'We are a small company; where you work is up to you.',
    ].map((x) => `Location: Boston\nWorkplace type: Hybrid\n${x}`),
    'Location: UK or US',
    'Location: London, UK\nWe hire in the US as well as the UK, and everyone works from home.',
    'Location: Canada\nWorkplace type: Remote\nWe employ people in the US and Canada.',
    // Pay: another band, another person, another kind of money
    'Base salary, Tier 3 locations: $62,000 - $78,000\nTier 1 locations: $120,000 - $150,000 plus equity',
    'Salary range: $70,000 - 125,000',
    'Pay range: $70K-130K',
    'Compensation: $50,000 sign-on and a competitive base salary',
    'Our drivers earn a base salary of $62,000.',
    'The base salary range for our support team is $50,000 - $60,000.',
    // Years: another way in, another level, another person, agents
    must('7+ years of software engineering experience, or a portfolio that shows the same skill'),
    must('8+ years of software engineering experience or a proven track record of shipping'),
    must('8+ years of software engineering experience\nAlternatively, 4 years at a startup.'),
    must('8+ years of software engineering experience, or equivalent experience'),
    must('Between 3 and 7 years of software engineering experience'),
    'Level L5: 8+ years of software engineering experience\nLevel L4: 4+ years of software engineering experience',
    must('Learn from staff engineers with 12+ years of software engineering experience'),
    must('You will report to Jane, who has 15 years of software engineering experience'),
    'Modernize a platform with 12 years of software development behind it',
    ...['Pluses', 'Even better', 'It would be great if you have', 'You might also have'].map(
      (x) => `${x}\n- 8+ years of software engineering experience`,
    ),
    `${must('8+ years of software engineering experience')}\nMost of our code is written by agents.`,
    // On-call duty: of others, or by choice
    'Work with the SREs who share the on-call rotation.',
    'Engineers based in Europe cover on-call.',
    'Hospitals use our app to share on-call shifts.',
    'Engineers who choose to join the on-call rotation receive $500 a week.',
    'Engineers are encouraged to join the on-call rotation.',
    'After your first year you can join the on-call rotation.',
    'Join the on-call rotation.\nOn-call is entirely up to you.',
    'Participate in the on-call rotation.\nThis position is exempt from on-call.',
    // AI: rules about hiring, data and the product
    'Please do not use AI to answer the questions below.',
    'The use of ChatGPT during live coding sessions is not permitted.',
    'Use of AI tools that train on our code is prohibited.',
    'Use of unapproved AI tools is prohibited.',
    'We do not allow AI to merge code by itself.',
    'Many banks prohibit AI coding tools. We encourage them.',
    // By hand
    'You will replace hand-written Java code with generated code.',
    'You will write specs and tests yourself and let agents write the code.',
    'You will write code in Python that replaces work now done by hand.',
    // Hours of others and of other periods
    'Full-time employees work 80 hours per two-week pay period.',
    'Brokers work 60-hour weeks; we want to end that.',
    'Our software automates work that required 60 hours a week.',
    // Learning by others, or as a benefit
    must('Mentor juniors who must learn Go'),
    'Skills you can gain\n- Learn React from our frontend guild',
    must('Able to pick up React tickets and hand them to agents'),
    must('Eager to learn Go and/or Haskell'),
  ])('does not reject %s', (posting) => {
    const r = run(posting);
    expect(r.independent).toEqual([]);
    expect(r.final).not.toBe('reject');
  });
});

describe('governments abroad', () => {
  const rules = { ...policy, conduct: [{ id: 'abroad', terms: ['foreign government'] }] };
  const run = (posting: string, proposed: boolean, recommendation = 'reject') =>
    checkAssessment(
      {
        recommendation,
        rules: [{ rule: 'place', standing: 'fits', posting_quote: line(posting), note: '' }],
        central: [
          {
            need: 'Backend',
            posting_quote: line(posting),
            standing: 'shown',
            background_quote: 'Haskell',
          },
        ],
        match: 'reasonable_match',
        explanation: 'Because.',
        exclusions: proposed
          ? [
              {
                ground: 'conduct',
                posting_quotes: [posting.split('\n')[0]],
                force: 'required',
                speaks_of: 'this_job',
                exception: 'none',
                otherwise: null,
                why: 'Direct work.',
              },
            ]
          : [],
      },
      { posting: paid(posting), background: BACKGROUND },
      rules,
    ).final;
  it.each([
    'Our team partners with ministries in Kenya and Peru to run their tax systems.',
    'You will embed with the Government of Kenya to deploy the platform.',
    'We deliver software to foreign ministries of health.',
    'This role supports our contracts with the UK Ministry of Defence.',
    'Forward Deployed Engineer - Japan Government',
  ])('is a relationship: %s', (s) => {
    expect(run(s, true)).toBe('reject');
    // Seen by the program alone it is looked into, neither pursued nor thrown away.
    expect(run(s, false, 'pursue')).toBe('investigate');
  });
  it.each([
    'Our customers include governments and banks in 40 countries.',
    'We comply with the regulations of governments in many countries.',
    'You previously worked with governments in several countries.',
    'Experience working with foreign governments.',
    'Our staff live in 12 countries.',
    'You will work directly with state and local governments.',
    'The platform is used by foreign governments.',
    'We work with the Government of Kenya.\nYou support the American side as a US contractor.',
  ])('is only a circumstance: %s', (s) => {
    expect(run(s, true)).toBe('investigate');
    expect(run(s, false, 'pursue')).toBe('pursue');
  });
  it('rules it out by itself when the employer serves them and the job deals with them', () => {
    const employer = 'We help ministries in Kenya and Peru to run their tax systems.';
    const duty = 'Work directly with government teams to turn their problems into software.';
    expect(run(`${employer}\n${duty}`, false, 'pursue')).toBe('reject');
    expect(run(`${employer}\nWork directly with product teams.`, false, 'pursue')).toBe(
      'investigate',
    );
    expect(run(`We build tax software.\n${duty}`, false, 'pursue')).toBe('pursue');
    expect(run(`${employer}\nOther roles work directly with governments.`, false, 'pursue')).toBe(
      'investigate',
    );
    expect(run(`${employer}\n${duty}\nYou serve state governments.`, false, 'pursue')).toBe(
      'investigate',
    );
  });
  it('does not lift a weak opening because of a mention that proves nothing', () =>
    expect(run('Our customers include foreign governments.', true, 'deprioritize')).toBe(
      'investigate',
    ));
});

describe('questions for the owner', () => {
  const ask = (question: string, posting = 'Developer') =>
    checkAssessment(
      {
        recommendation: 'pursue',
        match: 'strong_match',
        explanation: 'Because.',
        exclusions: [],
        owner_questions: [{ question, why: 'Because.' }],
      },
      { posting, background: BACKGROUND },
      policy,
    );
  it.each([
    'Are you willing to learn Go if the role requires it?',
    'Would you write TypeScript by hand?',
    'Do you accept on-call duty?',
    'Are you willing to relocate to Seattle?',
    'What salary do you expect?',
    'How many years of professional software engineering experience do you have?',
    'Would you travel to an in-person interview?',
    'Does the company allow AI agents?',
    'If the role involves travel, how much of it would you accept?',
  ])('does not pass on %s', (q) => {
    const r = ask(q);
    expect(r.kept.owner_questions).toEqual([]);
    // It stays on record, with the reason.
    expect(r.originalQuestions).toHaveLength(1);
    expect(r.suppressed).toEqual([{ question: q, because: expect.any(String) }]);
  });
  it.each([
    'Have you led a team before?',
    'Would you accept a contract role paying $90 per hour rather than a base salary?',
    'Are you willing to travel to on-site customer visits 25% of the time?',
    'Are you open to an optional on-call program?',
    'Has the company contacted you before?',
    'Do you have at least three years of professional backend development experience on AWS?',
    'Do you hold an active security clearance?',
    'Have you run load tests, or written for developers, beyond what is recorded?',
    'How many years of professional software development with Kafka do you have?',
    'Do you have a personal connection to this employer?',
    'How much travel to customers would you accept?',
    'Would you be willing to learn Kubernetes?',
  ])('passes on %s', (q) => {
    expect(ask(q).kept.owner_questions).toHaveLength(1);
    expect(ask(q).suppressed).toEqual([]);
  });
  it('asks nothing about an opening that is ruled out', () =>
    expect(ask('Have you led a team before?', 'You will share on-call duty.')).toMatchObject({
      final: 'reject',
      kept: { owner_questions: [] },
      suppressed: [{ because: 'the opening is ruled out' }],
    }));
});
