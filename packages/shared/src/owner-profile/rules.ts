import type { ScreeningPolicy } from '../screening/contract';
import type {
  AnswerItem,
  Authorship,
  Channel,
  CommercialItem,
  FactItem,
  PreferenceItem,
} from './contract';
import { isAbout } from './competency';
import { tenure, type Period, type Tenure } from './dates';

type Of<T, K> = Extract<T, { kind: K }>;
const only = <T extends { kind: string }, K extends T['kind']>(items: readonly T[], kind: K) =>
  items.filter((x): x is Of<T, K> => x.kind === kind);

/** Comparison key for names of skills and employers: exact apart from case and spacing. */
export const nameKey = (s: string): string =>
  s.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

// ---------------------------------------------------------------------------------------------
// What may leave: a positive list. Anything not named here does not exist for a draft.
// ---------------------------------------------------------------------------------------------

export interface PublicProfile {
  schema: 'woma.public-profile/1';
  as_of: string;
  entries: { kind: FactItem['kind']; text: string; authorship: Authorship | null }[];
}

/**
 * The exact content a later draft may use, from approved facts only. Carries approved wording and
 * who did the work: no ids, notes, sources, gaps, confidence, or anything from another section.
 */
export function publicProfile(approved: readonly FactItem[], asOf: string): PublicProfile {
  return {
    schema: 'woma.public-profile/1',
    as_of: asOf,
    entries: approved.flatMap((f) =>
      f.disclosure === 'public' && f.state === 'stated' && f.approved_wording && f.sources.length
        ? [
            {
              kind: f.kind,
              text: f.approved_wording,
              authorship: 'authorship' in f ? f.authorship : null,
            },
          ]
        : [],
    ),
  };
}

export interface PublicProposal {
  schema: 'woma.public-proposal/1';
  entries: { topic: string; text: string }[];
}

/**
 * Commercial claims a proposal may use: only evidence the client agreed to, about paid work that
 * is itself an approved fact. Limits, costs, capacity and restrictions are never included.
 */
export function publicProposal(
  approved: readonly CommercialItem[],
  facts: readonly FactItem[],
): PublicProposal {
  const paid = new Set(
    facts
      .filter(
        (f) =>
          f.state === 'stated' &&
          (f.kind === 'employment' || ('basis' in f && f.basis === 'paid_production')),
      )
      .map((f) => f.id),
  );
  return {
    schema: 'woma.public-proposal/1',
    entries: only(approved, 'client_evidence')
      .filter((c) => c.state === 'stated' && c.client_approved && paid.has(c.fact_id))
      .map((c) => ({ topic: c.topic, text: c.wording })),
  };
}

// ---------------------------------------------------------------------------------------------
// Experience
// ---------------------------------------------------------------------------------------------

export interface CompetencyEvidence extends Tenure {
  /** Whether the owner has said anything about this skill, and what. */
  known: 'evidenced' | 'absent' | 'none';
  /** The facts used, for tracing. */
  fact_ids: string[];
}

/** Whether an entry is about a skill. Rules before `evaluation/10` only knew the very same name. */
export type SameSkill = (entry: string, skill: string) => boolean;
export const sameName: SameSkill = (entry, skill) => nameKey(entry) === nameKey(skill);

/** Time in one named skill, from paid production work unless other bases are asked for. */
export function competencyTenure(
  facts: readonly FactItem[],
  competency: string,
  asOf: string,
  bases: readonly Of<FactItem, 'experience'>['basis'][] = ['paid_production'],
  same: SameSkill = isAbout,
): CompetencyEvidence {
  const about = only(facts, 'experience').filter((f) => same(f.competency, competency));
  const stated = about.filter((f) => f.state === 'stated' && bases.includes(f.basis));
  const absent = about.filter((f) => f.state === 'absent');
  // Undated or unsettled evidence can only add uncertainty, never proof.
  const open = about.some(
    (f) =>
      f.state === 'unknown' ||
      f.state === 'disputed' ||
      (f.state === 'stated' &&
        (f.basis === 'unknown' || (bases.includes(f.basis) && !f.periods.length))),
  );
  const t = tenure([{ worked: stated.flatMap((f) => f.periods) }], asOf);
  return {
    proven_months: t.proven_months,
    possible_months: open ? Math.max(t.possible_months, UNBOUNDED_MONTHS) : t.possible_months,
    known: stated.length || open ? 'evidenced' : absent.length ? 'absent' : 'none',
    fact_ids: about.map((f) => f.id),
  };
}
/** "Could be anything": larger than any requirement. */
export const UNBOUNDED_MONTHS = 1200;

/**
 * Time actually spent engineering for pay. Uses active work, not formal employment: when the
 * active dates are missing, nothing is proven and the formal dates only bound what is possible.
 * Active time outside a job's own formal dates never counts.
 * Fellowships, internships, training and projects are not salaried or contract tenure.
 */
export function engineeringTenure(facts: readonly FactItem[], asOf: string): CompetencyEvidence {
  const jobs = only(facts, 'employment').filter(
    (f) =>
      f.state === 'stated' &&
      f.engineering &&
      (f.arrangement === 'salaried' || f.arrangement === 'contract'),
  );
  const worked = (use: (f: Of<FactItem, 'employment'>) => Period[]) =>
    tenure(
      jobs.map((f) => ({
        worked: use(f),
        within: f.employed,
        away: f.away.map((a) => a.period),
      })),
      asOf,
    );
  return {
    proven_months: worked((f) => f.active ?? []).proven_months,
    possible_months: worked((f) => f.active ?? [f.employed]).possible_months,
    known: jobs.length ? 'evidenced' : 'none',
    fact_ids: jobs.map((f) => f.id),
  };
}

/**
 * Whether the owner can do this work without an agent. Work an agent wrote proves nothing either
 * way, and neither does a different skill.
 */
export function independentProficiency(
  facts: readonly FactItem[],
  competency: string,
  same: SameSkill = isAbout,
): 'evidenced' | 'absent' | 'unknown' {
  const about = only(facts, 'experience').filter((f) => same(f.competency, competency));
  if (
    about.some(
      (f) =>
        f.state === 'stated' && f.authorship === 'independent' && f.basis === 'paid_production',
    )
  ) {
    return 'evidenced';
  }
  return about.some((f) => f.state === 'absent') ? 'absent' : 'unknown';
}

// ---------------------------------------------------------------------------------------------
// Preferences and answers
// ---------------------------------------------------------------------------------------------

export interface CompensationRule {
  item: Of<PreferenceItem, 'compensation'> | null;
  /**
   * Why this one: the most specific rule that applies wins. `conflict` means two rules of the same
   * scope disagree, so there is no answer until the owner removes one.
   */
  precedence:
    | 'employer_exception'
    | 'channel_and_arrangement'
    | 'channel'
    | 'arrangement'
    | 'general'
    | 'none'
    | 'conflict';
}

/**
 * The minimum that applies to one lead, whatever order the rules were written in: an employer
 * exception first, then a named channel, then a named arrangement. There is no general floor
 * unless the owner wrote one.
 */
export function compensationRule(
  prefs: readonly PreferenceItem[],
  lead: {
    channel: Exclude<Channel, 'any'>;
    arrangement: 'employee' | 'contract';
    employer: string | null;
  },
): CompensationRule {
  const rank = (r: Of<PreferenceItem, 'compensation'>) =>
    (r.employer ? 4 : 0) + (r.channel !== 'any' ? 2 : 0) + (r.arrangement !== 'any' ? 1 : 0);
  const fits = only(prefs, 'compensation').filter(
    (r) =>
      r.state === 'stated' &&
      (r.channel === lead.channel || r.channel === 'any') &&
      (r.arrangement === lead.arrangement || r.arrangement === 'any') &&
      (!r.employer || (lead.employer !== null && nameKey(r.employer) === nameKey(lead.employer))),
  );
  const top = Math.max(...fits.map(rank));
  const [item, rival] = fits.filter((r) => rank(r) === top);
  if (!item) return { item: null, precedence: 'none' };
  if (rival) return { item: null, precedence: 'conflict' };
  const general = ['general', 'arrangement', 'channel', 'channel_and_arrangement'] as const;
  return { item, precedence: general[top] ?? 'employer_exception' };
}

/** The early screen's policy from approved preferences, or what is still missing for one. */
export function screeningPolicy(
  prefs: readonly PreferenceItem[],
  revisionId: string,
):
  | { ok: true; policy: ScreeningPolicy }
  | {
      ok: false;
      missing: ('location' | 'exclusions')[];
      /** The rules that are approved, with the missing ones off. It can reject, but never clear. */
      known: ScreeningPolicy | null;
    } {
  const location = only(prefs, 'location').find((x) => x.state === 'stated');
  const exclusions = only(prefs, 'exclusions').find((x) => x.state === 'stated');
  const policy: ScreeningPolicy = {
    ruleset: 'early-screen/1',
    revision: revisionId,
    exclusions: {
      undisclosed_party: exclusions?.undisclosed_party ?? false,
      unrelated_labor: exclusions?.unrelated_labor ?? false,
    },
    remote: location?.fully_remote
      ? { required: true, home: location.home, portability: location.portability }
      : { required: false },
  };
  if (location && exclusions) return { ok: true, policy };
  return {
    ok: false,
    missing: [
      ...(location ? [] : ['location' as const]),
      ...(exclusions ? [] : ['exclusions' as const]),
    ],
    known: location || exclusions ? policy : null,
  };
}

/** An approved answer, or a stop for the owner. Unknown never becomes a default. */
export function standardAnswer(
  approved: readonly AnswerItem[],
  topic: AnswerItem['topic'],
): { action: 'use'; answer: string; item_id: string } | { action: 'manual_review' } {
  const all = approved.filter((a) => a.topic === topic);
  const [a] = all;
  return all.length === 1 && a!.state === 'stated' && a!.answer
    ? { action: 'use', answer: a!.answer, item_id: a!.id }
    : { action: 'manual_review' };
}
