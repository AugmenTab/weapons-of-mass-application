/**
 * The self-identification policy, in one place: the answer resolver, the fill plan, the page layer
 * that types into the form and the scoring gate all use these rules.
 *
 * - A choice question gets the form's own explicit refusal option when it offers one.
 * - Without one, an optional question stays blank and a required one stops the application.
 * - Free text stays blank when optional. A required pronouns field gets exactly `REFUSAL_TEXT`;
 *   any other required demographic text stops the application.
 * - Nothing is ever inferred or disclosed, whatever a profile, resume, model or caller supplies.
 */

/** The only text ever typed into a self-identification field (required pronouns). */
export const REFUSAL_TEXT = 'Prefer not to say';

const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[*:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

const DEMOGRAPHIC =
  /\b(genders?|sex(?![- ]?(?:offen\w*|crimes?|traffick\w*|education|discrimination)\b)|sexuality|male or female|female or male|race(?! conditions?\b)|racial\w*|ethnic\w*|national origin|ancestry|hispanic|latin[oaxe]s?|veterans?|military(?! (?:systems?|hardware|software|programs?|projects?|customers?|clients?|contracts?|aircraft|grade|standards?|applications?|equipment|technolog\w*))|disabilit\w*|sexual orientation|transgender|non-?binary|lgbtq?\w*|marital status|self[- ]identif\w*|equal employment|eeo\w*|protected class|pronouns?)\b/;
// Substantive personal identity or ideological disclosures. Asking for a religious accommodation
// is a request, not a disclosure of belief.
const SUBSTANTIVE =
  /\breligio\w*\b(?!.*\baccommodat)|\bpolitical (?:views?|beliefs?|opinions?|affiliations?|party|ideolog\w*)\b|\bideolog\w*\b|\b(?:diversity|equity|inclusion|belonging|dei)\b[^.?]{0,30}\bstatement\b|\b(?:commitment|contributions?) to (?:diversity|equity|inclusion|belonging|dei)\b|\bpersonal identity\b(?! verification)|\bhow (?:has|have|does|do) your (?:\w+ )*identit(?:y|ies)\b/;

/** Whether a question's label asks for demographics, identity or belief. */
export function isSelfIdentificationLabel(label: string): boolean {
  const l = normalize(label);
  return DEMOGRAPHIC.test(l) || SUBSTANTIVE.test(l);
}

export const isPronounsLabel = (label: string): boolean => /\bpronouns?\b/i.test(label);

// The whole text must be a refusal. Anything before, after or beside it ("she/her, prefer not to
// share publicly", "I do not wish to identify as a protected veteran") can carry an answer.
const WHAT =
  '(?:my |your )?(?:gender(?: identity)?|sex(?: assigned at birth)?|race(?:(?:/| or | and |, )ethnicity)?|ethnicity|pronouns|sexual orientation|(?:veteran|disability|military|protected veteran) status)';
const REFUSAL = new RegExp(
  "^(?:i(?:'d| would)? )?" +
    "(?:(?:prefer|choose|opt|elect) not(?: to)?|rather not|(?:do not|don't) (?:wish|want|care) to|decline(?: to)?)" +
    '(?: (?:say|answer|respond|reply|disclose|share|state|specify|provide|identify|self[- ]?identify|self[- ]?disclose))' +
    `(?: (?:this|(?:to )?th(?:is|ese) questions?|this information|(?:for )?${WHAT}))?` +
    '(?: at this time)?[.!]?$',
);
const BARE_REFUSAL = /^(?:i )?(?:decline|prefer not to)[.!]?$/;

/** Whether a text is, as a whole, an explicit refusal to answer and nothing else. */
export function isRefusal(text: string): boolean {
  const t = normalize(text);
  return REFUSAL.test(t) || BARE_REFUSAL.test(t);
}

/** The option that explicitly refuses to answer, or null when the form offers none. */
export function refusalOption(options: readonly string[] | undefined): string | null {
  return options?.find(isRefusal) ?? null;
}

export type SelfIdentificationBlock =
  /** A required question whose options all disclose something. */
  | 'no-refusal-option'
  /** A required text or other field that can only be answered by disclosing. */
  | 'disclosure-required'
  /** The form would not keep the refusal. */
  | 'refusal-not-accepted'
  /** The form holds an answer nobody gave (a preset choice); submitting would disclose it. */
  | 'would-disclose';

export type SelfIdentificationDecision =
  | { action: 'refuse'; value: string }
  | { action: 'leave-blank' }
  | { action: 'stop'; why: SelfIdentificationBlock };

/** What to do with one self-identification question. */
export function decideSelfIdentification(f: {
  label: string;
  type: string;
  required: boolean;
  maxLength?: number | null;
  options?: readonly string[];
  /** The page could not read the control fully (a long list, an unknown control). */
  hint?: string;
}): SelfIdentificationDecision {
  if (f.type === 'file') return { action: 'leave-blank' };
  if (f.options?.length) {
    const value = refusalOption(f.options);
    if (value !== null) return { action: 'refuse', value };
    return f.required ? { action: 'stop', why: 'no-refusal-option' } : { action: 'leave-blank' };
  }
  if (!f.required) return { action: 'leave-blank' };
  const freeText = (f.type === 'text' || f.type === 'textarea') && !f.hint;
  if (freeText && isPronounsLabel(f.label)) {
    return f.maxLength && f.maxLength < REFUSAL_TEXT.length
      ? { action: 'stop', why: 'refusal-not-accepted' }
      : { action: 'refuse', value: REFUSAL_TEXT };
  }
  return { action: 'stop', why: 'disclosure-required' };
}
