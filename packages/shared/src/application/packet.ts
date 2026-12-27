import type { AnswerItem, FactItem } from '../owner-profile';
import { decideSelfIdentification, isSelfIdentificationLabel } from '../self-identification';

/**
 * What would be sent with one application, worked out from the form's own questions before anything
 * is typed. Every value names the approved item it comes from. Nothing is derived, guessed or
 * agreed to: what no approved item answers in the form's own words stays blank, and stops the
 * application when the form requires it.
 */
export const PACKET_RULES = 'packet/1';

export interface FormField {
  id: string;
  label: string;
  type: 'text' | 'textarea' | 'select' | 'checkbox' | 'radio' | 'file' | 'date' | 'number';
  required: boolean;
  maxLength: number | null;
  options?: string[];
  description?: string;
  /** The page could not read the control fully. */
  hint?: string;
  /** Not a question: sending the form agrees to this. No answer to it is ever looked up. */
  agrees?: true;
  /** What the page has set here already, and sends unless something else is entered. */
  preset?: string[];
}
export type Authority =
  | { by: 'fact' | 'answer'; item_id: string }
  /** The form's own way to decline, never an answer. */
  | { by: 'refusal_policy' }
  | { by: 'approved_resume' };
export interface PacketEntry {
  field_id: string;
  question: string;
  value: string | string[] | null;
  authority: Authority;
}
export type BlockCode =
  | 'consent'
  | 'no_approved_answer'
  | 'answer_not_offered'
  | 'answer_too_long'
  | 'answers_disagree'
  | 'self_identification'
  | 'upload_not_approved'
  | 'control_not_read'
  | 'preset_value'
  | 'no_resume_field';
export interface PacketBlock {
  code: BlockCode;
  field_id: string | null;
  question: string | null;
}
export interface PacketPlan {
  rules: typeof PACKET_RULES;
  entries: PacketEntry[];
  /** Optional questions left empty, by their own words. */
  blank: string[];
  /** Anything here stops the application before a single character is typed. */
  blocks: PacketBlock[];
}

/** Case, spacing and the marks forms add to a required question. No word is ever dropped. */
export const sameQuestion = (s: string): string =>
  s
    .normalize('NFKC')
    .replace(/[*✱]/g, ' ')
    .replace(/\((?:required|optional)\)/gi, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s*[:?.]+\s*$/, '')
    .trim()
    .toLowerCase();

/**
 * Agreeing, certifying or waiving is the owner's own act, whatever the form calls it and whether or
 * not an approved answer exists.
 */
const CONSENT =
  /\b(?:i|we) (?:hereby )?(?:agree|consent|accept|acknowledge|certify|attest|confirm|understand|authori[sz]e|declare|affirm|waive)\b|\bconsent\b|\bby (?:checking|clicking|submitting|ticking|signing|applying|sending|continuing|pressing|selecting)\b|\barbitrat\w*|\bterms (?:of|and|&)\b|\bprivacy (?:policy|notice)\b|\b(?:e-?)?signature\b|\bbackground check\b|\btrue and (?:correct|complete|accurate)\b/i;
export const asksConsent = (f: Pick<FormField, 'label' | 'description' | 'options'>): boolean =>
  [f.label, f.description ?? '', ...(f.options ?? [])].some((s) => CONSENT.test(s));

/** Words of an act that sends the form, and of agreeing. Near each other they are one agreement. */
const ACT = String.raw`\b(?:submit(?:s|ted|ting)?|submission|send(?:s|ing)?|click(?:ing)?|press(?:ing)?|tap(?:ping)?|applying|continu(?:e|ing)|proceed(?:ing)?|complet(?:e|ing)|(?:this|your|the|an) (?:application|form|button))\b`;
const AGREE = String.raw`\b(?:agree(?:s|d|ing|ment)?|consent(?:s|ed|ing)?|accept(?:s|ing|ance)|acknowledg\w*|certif(?:y|ies|ying)|attest\w*|authori[sz](?:e|es|ing)|waiv\w*|affirm(?:s|ing)?|declar(?:e|es|ing|ation)|warrant(?:s|y|ies)?|arbitrat\w*|signature|bound by|subject to (?:our|the|these)|(?:our|these) terms|(?<!\bin )terms (?:of|and|&))\b`;
const TOGETHER = new RegExp(`${ACT}[^]{0,200}?${AGREE}|${AGREE}[^]{0,200}?${ACT}`, 'i');
const BY_ACT =
  /\bby (?:checking|clicking|submitting|ticking|signing|applying|sending|continuing|pressing|selecting|tapping|proceeding|completing)\b/i;
/** Someone agrees or certifies in so many words, with no act named. */
const PERSON = [
  /\bi(?:['’]ve| have)?(?:[\s,]+\w+){0,4}?[\s,]+(?:agree|consent|accept|acknowledge|certify|attest|confirm|understand|authori[sz]e|declare|affirm|waive|warrant|represent)\b/i,
  /\bwe (?:hereby )?(?:agree|consent|certify|attest|waive|authori[sz]e)\b/i,
  /\b(?:you|applicants?|candidates?)(?:[\s,]+\w+){0,3}?[\s,]+(?:agree|consent|accept|acknowledge|certify|attest|authori[sz]e|declare|affirm|waive|warrant)\b/i,
];
/**
 * Whether a passage beside the questions makes sending an agreement or a statement by the owner.
 * `rest` is the passage without the text that belongs to a choice in the page itself: agreeing there
 * is ticking, which is never done. Words that are merely the same are no reason to leave them out.
 */
export function agreesBySending(passage: string, rest = passage): boolean {
  return BY_ACT.test(passage) || TOGETHER.test(passage) || PERSON.some((p) => p.test(rest));
}
/** Whether the words on the button itself say more than that it sends. */
export const buttonAgrees = (words: string): boolean =>
  /\b(?:agree|accept|consent|certify|acknowledge|attest|authori[sz]e|confirm|waive|declare|terms|sign(?! (?:in|up)))\b/i.test(
    words,
  );

const RESUME = /^(?:resume|résumé|cv|resume ?\/ ?cv|résumé ?\/ ?cv|cv ?\/ ?resume)$/;
/** Labels that name one identity fact and nothing else. */
const IDENTITY: Record<string, 'name' | 'email' | 'phone' | 'location'> = {
  name: 'name',
  'full name': 'name',
  email: 'email',
  'email address': 'email',
  phone: 'phone',
  'phone number': 'phone',
  'current location': 'location',
};

export function planPacket(
  fields: readonly FormField[],
  profile: { facts: readonly FactItem[]; answers: readonly AnswerItem[] },
): PacketPlan {
  const plan: PacketPlan = { rules: PACKET_RULES, entries: [], blank: [], blocks: [] };
  let resume = false;
  for (const f of fields) {
    const stop = (code: BlockCode) => plan.blocks.push({ code, field_id: f.id, question: f.label });
    const enter = (value: PacketEntry['value'], authority: Authority) =>
      plan.entries.push({ field_id: f.id, question: f.label, value, authority });
    const q = sameQuestion(f.label);

    if (f.agrees) {
      stop('consent');
      continue;
    }
    // Switched off or without a name: whatever it shows, the form would not send it.
    if (f.hint === 'not-sent') {
      if (f.required) stop('control_not_read');
      else plan.blank.push(f.label);
      continue;
    }
    if (isSelfIdentificationLabel(f.label)) {
      const d = decideSelfIdentification(f);
      if (d.action === 'stop') stop('self_identification');
      else if (d.action === 'refuse')
        enter(f.type === 'checkbox' ? [d.value] : d.value, { by: 'refusal_policy' });
      else plan.blank.push(f.label);
      continue;
    }
    // Before anything else is looked up: an approved answer does not make it an automatic act.
    if (asksConsent(f)) {
      // An optional box stays empty. A required one is the owner's to tick.
      if (f.required) stop('consent');
      else plan.blank.push(f.label);
      continue;
    }
    if (f.type === 'file') {
      if (RESUME.test(q) && !resume) {
        resume = true;
        enter(null, { by: 'approved_resume' });
      } else if (f.required) stop('upload_not_approved');
      else plan.blank.push(f.label);
      continue;
    }
    if (f.hint) {
      if (f.required) stop('control_not_read');
      else plan.blank.push(f.label);
      continue;
    }

    const field = IDENTITY[q];
    const found: { value: string; authority: Authority }[] = [
      ...profile.answers.flatMap((a) =>
        a.state === 'stated' && a.answer !== null && a.question && sameQuestion(a.question) === q
          ? [{ value: a.answer, authority: { by: 'answer' as const, item_id: a.id } }]
          : [],
      ),
      ...profile.facts.flatMap((x) =>
        field && x.kind === 'identity' && x.field === field && x.state === 'stated'
          ? [{ value: x.value, authority: { by: 'fact' as const, item_id: x.id } }]
          : [],
      ),
    ];
    const [first] = found;
    if (!first) {
      if (f.required) stop('no_approved_answer');
      else plan.blank.push(f.label);
      continue;
    }
    // Two approved answers to one question are for the owner to settle, required or not.
    if (new Set(found.map((x) => x.value)).size > 1) {
      stop('answers_disagree');
      continue;
    }
    const choice = f.type === 'select' || f.type === 'radio' || f.type === 'checkbox';
    if (choice) {
      // Only the option in the owner's exact words. "Yes" is not "Yes, with sponsorship".
      const option = f.options?.filter((o) => o.trim() === first.value.trim()) ?? [];
      if (option.length !== 1) stop('answer_not_offered');
      else enter(f.type === 'checkbox' ? [option[0]!] : option[0]!, first.authority);
    } else if (f.maxLength !== null && first.value.length > f.maxLength) stop('answer_too_long');
    else enter(first.value, first.authority);
  }
  // A choice the page made is not an answer, and it is not empty either.
  for (const f of fields) {
    if (!f.preset?.length || plan.entries.some((e) => e.field_id === f.id)) continue;
    if (plan.blocks.some((b) => b.field_id === f.id)) continue;
    const at = plan.blank.indexOf(f.label);
    if (at >= 0) plan.blank.splice(at, 1);
    const question = `${f.label}: ${f.preset.join(', ')}`;
    plan.blocks.push({ code: 'preset_value', field_id: f.id, question });
  }
  if (!resume) plan.blocks.push({ code: 'no_resume_field', field_id: null, question: null });
  return plan;
}
