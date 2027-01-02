import { z } from 'zod';

/**
 * The part of the owner's policy that can be checked against words and figures. There are no
 * defaults: a rule that is not set excludes nothing.
 */
const list = z.array(z.string().min(1)).default([]);
export const ExclusionPolicy = z.strictObject({
  /** Where the applicant lives, and the offices they accept. */
  home: z.strictObject({ state: z.string(), code: z.string().length(2) }).nullable(),
  offices: list,
  minimum_base: z.number().positive().nullable(),
  most_hours: z.number().positive().nullable(),
  refuses_on_call: z.boolean(),
  refuses_unrelated_labor: z.boolean(),
  is_veteran: z.boolean(),
  /** Languages that the applicant writes by hand, and what they will not learn. */
  by_hand: list,
  refuses_to_learn: list,
  /** Other languages and frameworks, so that they can be told from the ones above. */
  other_languages: list,
  /** A ban on AI excludes nothing when the work is done in one of these. */
  ai_ban_accepted_in: list,
  refuses_ai_ban: z.boolean(),
  refuses_unnamed_employer: z.boolean(),
  employers: list,
  /** What an employer must not do, each with the words that show it. */
  conduct: z.array(z.strictObject({ id: z.string(), terms: z.array(z.string().min(3)).min(1) })),
  experience: z.strictObject({
    /** From this shortfall on, a minimum may exclude. */
    tolerance_months: z.number().positive(),
    /** All professional software engineering together. Null: not known. */
    engineering_months: z.number().nonnegative().nullable(),
    /** Fields whose whole length is documented, by the names a posting may use. */
    fields: z.array(z.strictObject({ names: z.array(z.string()).min(1), months: z.number() })),
  }),
});
export type ExclusionPolicy = z.infer<typeof ExclusionPolicy>;
