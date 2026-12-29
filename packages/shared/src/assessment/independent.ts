import { isCityAbroad } from '../evaluation/statements';
import { establishes } from './grounds';
import type { Passage } from './passages';
import type { ExclusionPolicy } from './policy';
import type { Ground } from './shape';

export interface Evidence {
  ground: Ground;
  words: string;
}

// A signal used for investigation is not necessarily sufficient to reject without
// the reader. Require an explicit obligation and keep the whole-posting checks.
function explicit(ground: Ground, p: Passage, all: Passage[], policy: ExclusionPolicy) {
  const s = p.words;
  if (
    /\b(?:example|sample|formerly|previously|historical|past roles|our customers|our clients|previously employed)\b/i.test(
      p.heading + ' ' + s,
    )
  )
    return false;
  if (p.wished || /\b(?:optional|preferred|ideally|bonus|may|might|could|unless)\b/i.test(s))
    return false;
  if (/\b(?:if|unless|except|waiver|waive[ds]?|flexible|depending|conditional)\b/i.test(s))
    return false;
  switch (ground) {
    case 'office_elsewhere':
      return (
        policy.offices.length > 0 &&
        !all.some(
          (q) =>
            /^(?:available locations?|locations?|other locations?|office):/i.test(q.line) &&
            policy.offices.some((o) =>
              q.line.toLowerCase().includes(o.split(',')[0]!.toLowerCase()),
            ),
        ) &&
        /^locations?:\s*/i.test(p.line) &&
        !/\b(?:remote|worldwide|global|anywhere|flexible|multiple|various|TBD)\b/i.test(s) &&
        all.some(
          (q) =>
            /^workplace(?: type)?:\s*(?:hybrid|on-?site)$/i.test(q.line) ||
            (/^locations?:\s*[^,]+,\s*[^,]+$/i.test(q.line) &&
              isCityAbroad(q.line.split(':')[1]!.split(',')[0]!.trim())),
        ) &&
        !/^(?:locations?:\s*)(?:us|usa|united states|north america|[a-z]{2}|[a-z]+ state)$/i.test(
          s,
        ) &&
        !all.some((q) =>
          /\b(?:work from home|distributed worldwide|remote option|anywhere)\b/i.test(q.words),
        )
      );
    case 'residence_excluded':
      return (
        /^locations?:/i.test(p.line) &&
        !/\b(?:or|anywhere|global)\b/i.test(s) &&
        !all.some(
          (q) =>
            /\b(?:work from home|remote(?:ly)?)\b/i.test(q.words) &&
            /\b(?:US|USA|United States|Americas)\b/i.test(q.words),
        ) &&
        /\bremote\b/i.test(s) &&
        !all.some((q) => /\b(?:worldwide|global remote|from anywhere|any country)\b/i.test(q.words))
      );
    case 'on_call_required':
      return (
        !/\b(?:if|unless|instead|or|only when|choose)\b/i.test(s) &&
        /\b(?:you(?:'ll|’ll| will| must)|required to|must) (?:join|participate in|share|cover|be on|take) (?:the |our |an )?on[- ]call\b|\bon[- ]call (?:rotation|duty) is required\b/i.test(
          s,
        ) &&
        !all.some(
          (q) =>
            /on[- ]call/i.test(q.words) &&
            /\b(?:optional|voluntary|not required|opt out|no on[- ]call)\b/i.test(q.words),
        )
      );
    case 'experience_shortfall':
      return (
        !/\bor (?!more years?\b)|\b(?:up to|less than|maximum|waived)\b/i.test(s) &&
        /^(?:has |you have |at least |minimum (?:of )?|requires? )?\d+\+? (?:or more )?years? (?:of )?(?:professional )?(?:software|backend|back-end|full[- ]stack) (?:engineering|development)\b/i.test(
          s,
        ) &&
        !all.some((q) =>
          /\b(?:AI|agents?)\b[^.;]{0,45}\b(?:implement|generate|author|write|produce)\w*\b[^.;]{0,26}\bcode\b/i.test(
            q.words,
          ),
        ) &&
        !all.some((q) =>
          /\b(?:in lieu|years? (?:are )?(?:flexible|negotiable)|or equivalent|equivalent (?:experience|combination)|alternatively|agent[- ]led development|agents? (?:do|write|implement)|years? (?:less|fewer)|or (?:a |an )?(?:degree|master|bachelor|phd))\b/i.test(
            q.words,
          ),
        )
      );
    case 'base_pay_too_low':
      return (
        /^(?:annual )?base salary:\s*(?:USD *)?\$[\d,.]+K?\s*(?:-|–|to)\s*\$[\d,.]+K?(?: USD)?\.?$/i.test(
          s,
        ) &&
        all.filter((q) => /\$/.test(q.words)).length === 1 &&
        !all.some((q) =>
          /\b(?:CAD|AUD|NZD|Canadian dollars|Australian dollars|monthly|hourly)\b/i.test(q.words),
        )
      );
    case 'too_many_hours':
      return (
        !/\b(?:if|or|up to|maximum|occasionally)\b/i.test(s) &&
        /\b(?:we expect|you (?:must|will) work|requires? working) \d+ hours (?:a|per|each) week\b/i.test(
          s,
        )
      );
    case 'must_learn_refused':
      return (
        /\b(?:must|required|expected to learn)\b/i.test(s) ||
        /\b(?:must[- ]have|requirements|required)\b/i.test(p.heading)
      );
    default:
      return false;
  }
}

export function independentEvidence(all: Passage[], policy: ExclusionPolicy): Evidence[] {
  const grounds: Ground[] = [
    'residence_excluded',
    'office_elsewhere',
    'experience_shortfall',
    'on_call_required',
    'base_pay_too_low',
    'too_many_hours',
    'must_learn_refused',
  ];
  return grounds.flatMap((ground) => {
    const p = all.find(
      (x) =>
        explicit(ground, x, all, policy) && establishes(ground, { said: [x], all, policy }).holds,
    );
    return p ? [{ ground, words: p.words }] : [];
  });
}
