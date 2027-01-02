import { z } from 'zod';

/**
 * One posting judged as a whole by a model: what it says about the match, what it holds against
 * the opening, and what it would do. It decides nothing. See `validate.ts`.
 */
export const RECOMMENDATIONS = ['pursue', 'investigate', 'deprioritize', 'reject'] as const;
export type Recommendation = (typeof RECOMMENDATIONS)[number];
export const MATCHES = [
  'strong_match',
  'reasonable_match',
  'stretch',
  'poor_match',
  'insufficient_evidence',
] as const;

/** Every ground on which an opening can be ruled out. The owner's policy says which of them hold. */
export const GROUNDS = {
  office_elsewhere: 'the job has to be done from an office in a place the policy does not accept',
  residence_excluded: 'only people who live somewhere that leaves out the applicant may do the job',
  base_pay_too_low: 'the highest base salary stated is below the minimum of the policy',
  on_call_required: 'on-call duty is required',
  too_many_hours: 'more hours a week are explicitly expected than the policy accepts',
  unrelated_labor: 'the job requires labor or shifts that have nothing to do with engineering',
  experience_shortfall:
    'a minimum length of experience exceeds the documented one by a year or more',
  veterans_only: 'only veterans may apply',
  hand_coding_required: 'code has to be written by hand, in a language the policy does not accept',
  must_learn_refused: 'the applicant has to learn, or be enthusiastic about, a refused technology',
  ai_forbidden_in_work: 'the employer forbids AI assistance in the work itself',
  employer_not_named: 'an intermediary offers the job and does not name the employer',
  excluded_employer: 'the employer is one that the policy excludes by name',
  conduct: 'what the employer does, or the work itself, is excluded by the policy',
} as const;
export type Ground = keyof typeof GROUNDS;
const GROUND_NAMES = Object.keys(GROUNDS) as [Ground, ...Ground[]];

/** The owner's rules that are shown beside every opening, each with the words that answer it. */
export const RULES = {
  place: 'where the work is done, and whether somebody at the applicant’s home may do it',
  pay: 'the base salary',
  on_call: 'on-call duty',
  code: 'how the code gets written, by hand or by agents, and in what; and what has to be learned',
  client_contact: 'contact with clients or customers of the employer, and selling to them',
  leadership: 'leading people or projects',
  employer: 'who the employer is',
} as const;
export type Rule = keyof typeof RULES;
const RULE_NAMES = Object.keys(RULES) as [Rule, ...Rule[]];

const words = (what: string) => z.string().describe(`Exact words of the ${what}.`);
export const ProposedExclusion = z.strictObject({
  ground: z.enum(GROUND_NAMES),
  posting_quotes: z
    .array(z.string())
    .min(1)
    .max(4)
    .describe('Exact words of the posting that state the condition itself.'),
  speaks_of: z
    .enum(['this_job', 'employer_or_product', 'hiring_process', 'other_jobs_or_people'])
    .describe('What the quoted words are about.'),
  force: z.enum(['required', 'optional_or_preferred', 'unclear']),
  otherwise: z
    .string()
    .nullable()
    .describe(
      'Whatever else in the posting softens, permits or contradicts this: an alternative, an exception, another location. Null when there is nothing.',
    ),
  exception: z
    .enum(['none', 'applies', 'unclear'])
    .describe('Whether an exception of the policy applies.'),
  why: z.string(),
});
export type ProposedExclusion = z.infer<typeof ProposedExclusion>;

export const Assessment = z.strictObject({
  rules: z
    .array(
      z.strictObject({
        rule: z.enum(RULE_NAMES),
        standing: z.enum(['fits', 'conflicts', 'unclear', 'not_stated']),
        posting_quote: z
          .string()
          .nullable()
          .describe('Exact words of the posting that answer it. Null only when it is not stated.'),
        note: z.string().describe('One short sentence.'),
      }),
    )
    .max(RULE_NAMES.length)
    .describe('Every rule once.'),
  central: z
    .array(
      z.strictObject({
        need: z.string(),
        posting_quote: words('posting'),
        standing: z.enum(['shown', 'closely_related', 'agents_do_it', 'not_shown']),
        background_quote: z
          .string()
          .nullable()
          .describe('Exact words of the background that show it, or null.'),
      }),
    )
    .max(4)
    .describe('The two to four things this job is mostly about.'),
  match: z
    .enum(MATCHES)
    .describe('How well the applicant fits the work, whatever the policy says.'),
  strengths: z
    .array(
      z.strictObject({
        strength: z.string().describe('What speaks for the applicant, and how far it carries.'),
        background_quote: words('background that show it'),
        posting_quote: words('posting that it answers'),
      }),
    )
    .max(8),
  gaps: z
    .array(
      z.strictObject({
        gap: z.string(),
        demand: z.enum(['mandatory', 'preferred', 'unclear']),
        posting_quote: words('posting'),
        significance: z
          .string()
          .describe('What it means in practice, with alternatives or related experience.'),
      }),
    )
    .max(10),
  preferences: z
    .array(
      z.strictObject({
        preference: z.string(),
        posting_quote: words('posting'),
        standing: z.enum(['shown', 'partly_shown', 'not_shown']),
      }),
    )
    .max(10)
    .describe('What the posting would like and does not require, also when it decides nothing.'),
  exclusions: z
    .array(ProposedExclusion)
    .max(6)
    .describe('Firm exclusions of the policy that the posting establishes. Usually empty.'),
  uncertainties: z
    .array(
      z.strictObject({
        matter: z.string(),
        would_change: z.string().describe('How the answer could change the recommendation.'),
      }),
    )
    .max(6),
  research: z.array(z.string()).max(6).describe('What the job search should find out by itself.'),
  owner_questions: z
    .array(
      z.strictObject({
        question: z.string(),
        why: z.string().describe('Why only the applicant can answer, and what depends on it.'),
      }),
    )
    .max(3),
  ai_assistance: z
    .string()
    .nullable()
    .describe('How working with AI agents affects the match here, or null.'),
  recommendation: z.enum(RECOMMENDATIONS),
  explanation: z.string().describe('Why, in three to six sentences.'),
});
export type Assessment = z.infer<typeof Assessment>;

export const assessmentMessage = (background: string, policy: string, posting: string) =>
  `<background>\n${background.trim()}\n</background>\n\n<policy>\n${policy.trim()}\n</policy>\n\n<posting>\n${posting}\n</posting>\n\nAssess this posting for this applicant.`;
