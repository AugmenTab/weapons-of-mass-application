import type { Effective, EvaluationResult, Finding } from '@wma/shared/evaluation';
import { words } from '../profile/fields';

/** Plain words for every code a result can carry. */
export const REASON: Record<string, string> = {
  // The early screen
  undisclosed: 'The employer or client is not named',
  unrelated: 'Nontechnical labor is required',
  remote: 'It is not fully remote from your home state',
  engagement: 'It is not clear whether this is a job or a contract',
  identity: 'It is not clear whom this is for',
  incomplete: 'The listing text is incomplete',
  unavailable: 'The listing could not be read the last time',
  closed: 'The listing says it is closed',
  conflicting_update: 'A newer version of the listing contradicts an older one',
  conflict: 'Linked listings contradict each other',
  obligation: 'It is not clear whether a duty is required',
  duty_unclear: 'A required duty is not clear',
  attendance: 'It is not clear whether you must attend in person',
  remote_unconfirmed: 'The listing itself does not confirm remote work for your state',
  seniority: 'The advertised level and the role disagree',
  // Evidence
  no_text: 'There is no text to read',
  requirements_not_read: 'Nobody has recorded the facts in the text',
  preferences_not_approved: 'Your location and exclusion preferences are not approved',
  early_screen_open: 'The early screen still has open points',
  vacancy_closed: 'The listing says it is closed',
  kind_of_work_unclear: 'Choose what kind of work this is',
  not_checked_by_owner: 'You have not checked the recorded facts',
  read_by_rules: 'Read by fixed rules, not by you',
  read_by_model: 'Read by fixed rules and by Codex, not by you',
  only_a_summary: 'This is a summary, not the listing itself, so it decides nothing',
  text_incomplete: 'The text is marked incomplete',
  text_looks_cut: 'The text looks cut off',
  passages_not_read: 'Some passages were not read',
  newer_facts_not_checked: 'There are newer facts you have not checked',
  newer_text_not_read: 'There is a newer text nobody has read',
  deadline_passed: 'The deadline has passed',
  sources_disagree: 'Another listing of this job shows a reason to reject it',
  // Eligibility
  time_precision: 'Your dates are not precise enough to tell',
  time_short: 'Less time than required',
  time_not_recorded: 'Your profile does not say',
  experience_absent: 'You recorded that you do not have this',
  skill_absent: 'You recorded that you do not have this skill',
  skill_not_recorded: 'Your profile does not mention this skill',
  skill_shown_in_part:
    'Your profile shows this skill, but not at the size or in the role asked for',
  interest_not_recorded: 'Your profile does not say whether you would learn this',
  independent_skill_unknown: 'Your profile does not show you can do this without an agent',
  graduate_degree_not_held: 'A graduate degree is required',
  degree_field_unconfirmed: 'Your graduate degree is in another subject, or none is recorded',
  credential_type_unconfirmed: 'You hold something of this name, but of another kind',
  credential_absent: 'A required credential you do not have',
  credential_expired: 'A required credential that has expired',
  credential_not_recorded: 'Your profile does not mention this credential',
  cohort_outside: 'You graduated outside the required window',
  cohort_precision: 'Your graduation date is not precise enough to tell',
  cohort_not_recorded: 'Your profile does not say when you graduated',
  answer_needed: 'You have no approved yes or no for this question',
  answer_conflicts: 'Your approved answer rules this out',
  owner_must_read: 'A requirement only you can judge',
  no_alternative_met: 'None of the alternatives is clearly met',
  status_not_recorded: 'Your profile does not say',
  status_conflicts: 'Your profile rules this out',
  place_accepted: 'A way of working you accept',
  place_only_on_board: 'You accept this, but only a field on the board says it',
  place_not_stated: 'The text does not say where and how the work is done',
  place_contradictory: 'The text contradicts itself on where and how the work is done',
  workload_contradictory: 'The text contradicts itself on this duty',
  workplace_not_accepted: 'You do not accept this way of working',
  home_excluded: 'People who live in your state cannot have this job',
  home_not_confirmed: 'It is not said that you may work from your state',
  office_not_named: 'It is not certain which city the office is in',
  office_elsewhere: 'The office is in none of your cities',
  typical_time_below: 'Below the typical experience, which is not a minimum',
  ordinary_degree_not_held:
    'A degree is asked for. You do not hold one, and it does not count against you',
  ordinary_degree_other_field:
    'A degree in another subject is asked for, and it does not count against you',
  // Daily work
  vetoed_hand_coding: 'You would have to write this by hand',
  vetoed_learning: 'You would have to learn this',
  hand_coding_unsettled: 'You would write this by hand, and you wanted to be asked',
  willing_by_hand: 'You are willing to write this by hand',
  ai_forbidden: 'The work may not use AI tools',
  ai_forbidden_excepted: 'AI tools are forbidden, for work you would do by hand anyway',
  independent_skill_needed: 'You would need to do this without an agent',
  who_implements_unknown: 'It is not said who writes and repairs this',
  repair_unclear: 'The listing is unclear or contradicts itself on who repairs this',
  delegated_stack: 'Agents implement this and you may delegate it',
  // Workload
  presence_required: 'You would have to be there in person',
  over_limit: 'Beyond your limit',
  within_limit: 'Within your limit',
  amount_not_stated: 'Mentioned without an amount',
  workload_stated: 'Stated, and you set no limit',
  not_stated: 'Not mentioned',
  bounded_tasks: 'Work comes in bounded tasks',
  heavy_ownership: 'Heavy ownership',
  forced_output: 'Pressure for ever more output',
  repetitive_work: 'Repetitive work',
  individual_contributor: 'Individual contributor role',
  intermediate_level: 'Intermediate level role',
  // Terms, pay and principles
  term_missing: 'Not stated',
  term_unclear: 'Stated unclearly',
  automation_forbidden: 'Automated processing is not allowed',
  automation_not_stated: 'It is not said whether automated processing is allowed',
  own_restriction: 'You recorded a restriction that may apply',
  below_minimum: 'Pays less than your minimum',
  reaches_minimum: 'Reaches your minimum',
  minimums_conflict: 'Two of your own minimums cover this, so pay was not checked',
  pay_location_unclear: 'It is not clear which pay applies where you live',
  pay_not_comparable: 'Pay is missing or in other units than your minimum',
  sources_differ_on_pay: 'Listings give different pay',
  decision_allow: 'You decided to allow this organization',
  decision_exclude: 'You decided to exclude this organization',
  decision_hold: 'You put this organization on hold',
  decision_expired: 'Your decision about this organization has expired',
  division_decision: 'Your decision covers one division, and the listing does not say which',
};
export const reason = (f: Pick<Finding, 'code' | 'subject'>): string => {
  const plain = REASON[f.code] ?? words(f.code);
  return f.subject
    ? `${words(f.subject)}: ${plain.charAt(0).toLowerCase()}${plain.slice(1)}`
    : plain;
};

export const OUTCOME = (e: Effective): string =>
  e.action === 'skipped'
    ? 'Skipped by you'
    : e.action === 'reject'
      ? 'Reject'
      : e.action === 'continue'
        ? 'Eligible, pending verification'
        : e.review === 'owner_choice'
          ? 'Review: your choice'
          : 'Review: look something up';

/** Where the work would be done, in a few words. */
export const placeOf = (p: EvaluationResult['priority']): string =>
  p.place
    ? [p.place.mode === 'onsite' ? 'On site' : words(p.place.mode), p.place.city]
        .filter(Boolean)
        .join(', ')
    : '';
/** Better places first, then better fits. What has neither keeps its order. */
export const byRank = (
  a: EvaluationResult['priority'] | undefined,
  b: EvaluationResult['priority'] | undefined,
): number => {
  const level = { higher: 0, normal: 1, lower: 2, none: 3 };
  const of = (p: typeof a) => (p ? [p.place?.order ?? 1000, level[p.level]] : [1000, 3]);
  const [x, y] = [of(a), of(b)];
  return x[0]! - y[0]! || x[1]! - y[1]!;
};

export const QUESTION: Record<string, string> = {
  who_implements_unknown: 'Who writes and repairs the {} code day to day, and may an agent do it?',
  repair_unclear: 'When {} code breaks, must I repair it myself, or may an agent do it?',
  independent_skill_needed: 'Would I need to write or repair {} myself, without an agent?',
  amount_not_stated: 'How much {} should I expect, typically and at most?',
  not_stated: 'Is there any {}, and how much?',
  term_missing: 'What are the terms for {}?',
  term_unclear: 'Can you clarify the terms for {}?',
  automation_not_stated: 'May the work be processed with automated tools?',
  pay_location_unclear: 'Which pay range applies where I live?',
  pay_not_comparable: 'What is the base pay, and in what unit?',
};
export const question = (q: NonNullable<EvaluationResult['question']>): string =>
  (QUESTION[q.code] ?? '').replace('{}', (q.subject ?? '').replaceAll('_', ' '));
