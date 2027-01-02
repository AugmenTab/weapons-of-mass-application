import type { ExclusionPolicy } from './policy';

/**
 * Why a question need not go to the owner, or null when only the owner can answer it. What the
 * policy settles is not asked again, and what the employer knows is found out there. Whatever is not
 * recognized is asked: losing a question that matters is worse than one too many.
 */
export function needless(question: string, policy: ExclusionPolicy): string | null {
  const q = question;
  const names = (list: readonly string[]) =>
    list.some((n) =>
      new RegExp(`(?<![\\w#+.])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w#+])`).test(q),
    );
  const wish =
    /\b(?:willing\w*|accept\w*|comfortable|open to|okay with|ok with|consider\w*|want|prefer\w*|interested|agree\w*|would you|are you (?:able|ready|prepared)|expect\w*|minimum)\b/i.test(
      q,
    );
  const settled = 'the policy answers it';
  // Contract work, visits and what is optional are not settled by the policy.
  const open =
    /\b(?:contract\w*|hourly|part[- ]time|visits?|travel\w*|optional|voluntary|opt in|quarterly|monthly|occasional\w*|meetings?|visa|disclose|only to review)\b/i.test(
      q,
    ) || policy.offices.some((o) => q.includes(o.split(',')[0]!));
  if (wish && !open) {
    if (/\blearn\w*\b/i.test(q) && names(policy.refuses_to_learn)) return settled;
    if (
      /\b(?:by hand|hand[- ]?(?:writ\w+|cod\w+)|manually|without (?:AI|agents?))\b/i.test(q) &&
      names([...policy.by_hand, ...policy.other_languages])
    )
      return settled;
    if (policy.refuses_on_call && /\bon[- ]?call\b/i.test(q)) return settled;
    if (policy.most_hours !== null && /\bhours\b[^?]{0,30}\bweek|\bovertime\b/i.test(q))
      return settled;
    if (
      policy.minimum_base !== null &&
      /\b(?:base (?:salary|pay)|salary|pay|compensation)\b/i.test(q)
    )
      return settled;
    if (
      policy.offices.length &&
      /\b(?:relocat\w+|commut\w+|hybrid|on-?site|in[- ]office|work (?:from|in) (?:the|an|our) office)\b/i.test(
        q,
      )
    )
      return settled;
  }
  if (
    /\b(?:how (?:many|much)|more than|at least|additional|total|other)\b[^?]{0,50}\b(?:years?|experience)\b/i.test(
      q,
    ) &&
    /\b(?:professional|software|overall|total)\b[^?]{0,30}\b(?:engineering|development)\b/i.test(
      q,
    ) &&
    !/\b(?:in|with|using|of|on)\s+(?!software|professional|total)[A-Z]|\b(?:before|since|prior to|led|leading)\b/.test(
      q,
    )
  )
    return 'the length of professional experience is documented';
  // "If the schedule requires travel, how much …": whether it does is found out first.
  if (
    /^\W*(?:if|assuming|in case|should)\b[^?,]{0,20}\b(?:employer|company|team|role|position|job|posting)\b[^?]{0,80},/i.test(
      q,
    )
  )
    return 'whether it comes to that is found out first';
  if (/\binterviews?\b/i.test(q) && /\b(?:travel\w*|attend\w*|in[- ]person|on-?site)\b/i.test(q))
    return 'how the interviews are held is found out first';
  if (
    !/\b(?:you|your|acceptable|of interest)\b/i.test(q) &&
    /^\W*(?:does|do|is|are|will|would|can|what|which|how|has)\s+(?:the |this |their |an? )?(?:employer|company|team|role|position|job|posting|hiring manager)\b/i.test(
      q,
    )
  )
    return 'the employer or its public pages answer it';
  return null;
}
