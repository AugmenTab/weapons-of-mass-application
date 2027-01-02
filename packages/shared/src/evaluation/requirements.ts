import { bareSkill, competencyKey, isAbout, isKindOf, SOFTWARE } from '../owner-profile/competency';
import type { AnswerItem, FactItem, PreferenceItem } from '../owner-profile/contract';
import {
  competencyTenure,
  engineeringTenure,
  independentProficiency,
  nameKey,
  sameName,
  standardAnswer,
  type SameSkill,
} from '../owner-profile/rules';
import type { Annotation, Extraction, RequirementGroup, RequirementTest } from './extraction';

/**
 * Requirements against approved facts. Every leaf ends up met, unmet, unknown or not blocking,
 * and an unmet one says whether that rejects or only needs the owner. Groups take their best
 * member (`any`) or their worst (`all`), so an alternative is always tried before a rejection.
 */

export type LeafStatus = 'met' | 'unmet' | 'unknown' | 'not_blocking';
/** Worst to best. */
const ORDER = ['reject', 'review', 'unknown', 'clear'] as const;
export type Standing = (typeof ORDER)[number];
const rank = (s: Standing) => ORDER.indexOf(s);
const best = (all: readonly Standing[]) =>
  all.reduce((a, b) => (rank(b) > rank(a) ? b : a), 'reject');
const worst = (all: readonly Standing[]) =>
  all.reduce((a, b) => (rank(b) < rank(a) ? b : a), 'clear');

export interface LeafResult {
  id: string;
  test: RequirementTest['test'];
  strength: 'required' | 'preferred' | 'unclear';
  status: LeafStatus;
  standing: Standing;
  code: string;
  /** Approved facts or answers this rests on. */
  fact_ids: string[];
  /** For time: what is needed, proven and possible, in months. */
  months: { needed: number; proven: number; possible: number } | null;
}
export interface GroupResult {
  id: string;
  op: 'all' | 'any';
  strength: RequirementGroup['strength'];
  standing: Standing;
  members: string[];
}
export interface RequirementResult {
  standing: Standing;
  leaves: LeafResult[];
  groups: GroupResult[];
  /** The top-level requirements and groups that are not clear. */
  open: { id: string; standing: Standing }[];
}

type Leaf = Pick<LeafResult, 'status' | 'standing' | 'code' | 'fact_ids' | 'months'>;
const leaf = (
  status: LeafStatus,
  standing: Standing,
  code: string,
  fact_ids: string[] = [],
  months: LeafResult['months'] = null,
): Leaf => ({ status, standing, code, fact_ids, months });

const LEVELS = ['none', 'secondary', 'associate', 'bachelor', 'master', 'doctorate'];

function education(facts: readonly FactItem[], level: string, field: string | null): Leaf {
  const held = facts.filter(
    (f) =>
      f.kind === 'education' &&
      f.state === 'stated' &&
      f.completed === true &&
      LEVELS.indexOf(f.level) >= LEVELS.indexOf(level),
  );
  const fitting = held.filter(
    (f) =>
      field === null ||
      (f.kind === 'education' && f.field !== null && nameKey(f.field) === nameKey(field)),
  );
  if (fitting.length) {
    return leaf(
      'met',
      'clear',
      'education_held',
      fitting.map((f) => f.id),
    );
  }
  const ids = held.map((f) => f.id);
  // An ordinary degree line never blocks, whatever it says. It is also never claimed as met.
  if (LEVELS.indexOf(level) <= LEVELS.indexOf('bachelor')) {
    return leaf(
      'not_blocking',
      'clear',
      ids.length ? 'ordinary_degree_other_field' : 'ordinary_degree_not_held',
      ids,
    );
  }
  // Whether one subject counts as another is not for the rules to say.
  if (ids.length) return leaf('unknown', 'review', 'degree_field_unconfirmed', ids);
  return leaf('unmet', 'review', 'graduate_degree_not_held');
}

type CredentialTest = Extract<RequirementTest, { test: 'credential' }>;
function credential(facts: readonly FactItem[], needs: CredentialTest, asOf: string): Leaf {
  const named = facts.filter(
    (f) => f.kind === 'credential' && nameKey(f.name) === nameKey(needs.name),
  );
  const about = named.filter((f) => f.kind === 'credential' && f.type === needs.type);
  const others = named.filter((f) => f.state === 'stated');
  // A license and a certificate can share a name. Only the owner can say one stands for the other.
  if (!about.length && others.length) {
    return leaf(
      'unknown',
      'review',
      'credential_type_unconfirmed',
      others.map((f) => f.id),
    );
  }
  const ids = about.map((f) => f.id);
  if (
    about.some(
      (f) =>
        f.kind === 'credential' && f.state === 'stated' && (!f.expires_on || f.expires_on > asOf),
    )
  ) {
    return leaf('met', 'clear', 'credential_held', ids);
  }
  if (about.some((f) => f.state === 'absent'))
    return leaf('unmet', 'reject', 'credential_absent', ids);
  if (about.some((f) => f.state === 'stated'))
    return leaf('unmet', 'reject', 'credential_expired', ids);
  return leaf('unknown', 'unknown', 'credential_not_recorded', ids);
}

function cohort(facts: readonly FactItem[], from: string | null, to: string | null): Leaf {
  const done = facts.filter((f) => f.kind === 'education' && f.state === 'stated');
  const dates = done.flatMap((f) =>
    f.kind === 'education' && f.completed && f.completed_on ? [f] : [],
  );
  const ids = done.map((f) => f.id);
  const inside = (on: string): 'yes' | 'no' | 'maybe' => {
    // Compared at the coarser precision of the two; equal there means it cannot be told apart.
    const cmp = (a: string, b: string) => {
      const n = Math.min(a.length, b.length);
      const [x, y] = [a.slice(0, n), b.slice(0, n)];
      return x < y ? -1 : x > y ? 1 : a.length >= b.length ? 0 : null;
    };
    const [lo, hi] = [from ? cmp(on, from) : 1, to ? cmp(on, to) : -1];
    if (lo === -1 || hi === 1) return 'no';
    return lo === null || hi === null ? 'maybe' : 'yes';
  };
  const all = dates.map((f) => inside(f.completed_on!));
  if (all.includes('yes')) return leaf('met', 'clear', 'cohort_inside', ids);
  if (all.includes('maybe')) return leaf('unknown', 'unknown', 'cohort_precision', ids);
  const undated = done.some(
    (f) => f.kind === 'education' && (f.completed === null || (f.completed && !f.completed_on)),
  );
  if (!done.length || undated) return leaf('unknown', 'unknown', 'cohort_not_recorded', ids);
  return leaf('unmet', 'reject', 'cohort_outside', ids);
}

function authorization(answers: readonly AnswerItem[], what: string): Leaf {
  const topic =
    what === 'no_sponsorship' ? 'sponsorship' : (what as 'work_authorization' | 'citizenship');
  const a = standardAnswer(answers, topic);
  const said =
    a.action === 'use' ? /^(yes|no)\.?$/i.exec(a.answer.trim())?.[1]?.toLowerCase() : undefined;
  if (a.action !== 'use' || !said)
    return leaf('unknown', 'unknown', 'answer_needed', a.action === 'use' ? [a.item_id] : []);
  // The sponsorship answer says whether it is needed.
  const good = what === 'no_sponsorship' ? said === 'no' : said === 'yes';
  return good
    ? leaf('met', 'clear', 'answer_satisfies', [a.item_id])
    : leaf('unmet', 'reject', 'answer_conflicts', [a.item_id]);
}

/**
 * Looks a skill up as the posting writes it, and if nothing is known then, by its bare name. What is
 * asked for beyond the bare name is not shown by it, so that stays open and says what it rests on.
 */
function check(needs: RequirementTest, p: RequirementProfile): Leaf {
  const l = checkNamed(needs, p);
  if (!p.bare_names || !('competency' in needs) || !needs.competency) return l;
  const { skill, more } = bareSkill(needs.competency);
  if (!skill || competencyKey(skill) === competencyKey(needs.competency)) return l;
  const bare = checkNamed({ ...needs, competency: skill }, p);
  // What the owner rules out holds for every form of it.
  if (bare.code === 'vetoed_learning') return bare;
  if (l.status !== 'unknown') return l;
  if (!more) return bare;
  return bare.status === 'met' && needs.test !== 'experience'
    ? leaf('unknown', 'unknown', 'skill_shown_in_part', bare.fact_ids)
    : l;
}

function checkNamed(needs: RequirementTest, p: RequirementProfile): Leaf {
  const same: SameSkill = p.exact_names ? sameName : isAbout;
  /** Entries that are one kind of what is asked for. They show that it was done, never how long. */
  const kinds = (skill: string, bases: readonly string[]) =>
    p.exact_names
      ? []
      : p.facts.flatMap((f) =>
          f.kind === 'experience' &&
          f.state === 'stated' &&
          bases.includes(f.basis) &&
          isKindOf(f.competency, skill)
            ? [f.id]
            : [],
        );
  switch (needs.test) {
    case 'experience': {
      const whole = !p.exact_names && competencyKey(needs.competency ?? SOFTWARE) === SOFTWARE;
      const t =
        needs.competency && !whole
          ? competencyTenure(p.facts, needs.competency, p.as_of, undefined, same)
          : engineeringTenure(p.facts, p.as_of);
      const months = { needed: needs.months, proven: t.proven_months, possible: t.possible_months };
      const done = (status: LeafStatus, s: Standing, code: string) =>
        leaf(status, s, code, t.fact_ids, months);
      if (t.proven_months >= needs.months) return done('met', 'clear', 'time_proven');
      if (needs.wording === 'typical') return done('not_blocking', 'clear', 'typical_time_below');
      if (t.known === 'none') return done('unknown', 'unknown', 'time_not_recorded');
      if (t.possible_months >= needs.months) return done('unknown', 'unknown', 'time_precision');
      return done('unmet', 'reject', t.known === 'absent' ? 'experience_absent' : 'time_short');
    }
    case 'skill': {
      if (needs.level === 'independent') {
        const known = independentProficiency(p.facts, needs.competency, same);
        const ids = competencyTenure(p.facts, needs.competency, p.as_of, undefined, same).fact_ids;
        return known === 'evidenced'
          ? leaf('met', 'clear', 'skill_independent', ids)
          : known === 'absent'
            ? leaf('unmet', 'reject', 'skill_absent', ids)
            : leaf('unknown', 'unknown', 'independent_skill_unknown', ids);
      }
      const bases =
        needs.level === 'familiar'
          ? (['paid_production', 'training', 'personal_project', 'volunteer'] as const)
          : (['paid_production'] as const);
      const t = competencyTenure(p.facts, needs.competency, p.as_of, bases, same);
      const recorded = p.facts.some(
        (f) =>
          f.kind === 'experience' &&
          t.fact_ids.includes(f.id) &&
          f.state === 'stated' &&
          (needs.level === 'familiar' ? f.basis !== 'unknown' : f.basis === 'paid_production'),
      );
      if (recorded) return leaf('met', 'clear', 'skill_recorded', t.fact_ids);
      if (t.known !== 'absent') {
        const shown = kinds(needs.competency, bases);
        if (shown.length) return leaf('met', 'clear', 'skill_of_that_kind', shown);
        if (!p.exact_names && competencyKey(needs.competency) === SOFTWARE) {
          const jobs = engineeringTenure(p.facts, p.as_of);
          if (jobs.proven_months > 0) return leaf('met', 'clear', 'skill_recorded', jobs.fact_ids);
        }
        // "HTML and CSS" are two skills, and each has to be there.
        const parts = p.exact_names ? [] : needs.competency.split(/\s+and\s+|\s*[&/]\s*/i);
        if (parts.length > 1 && parts.every((n) => n.trim())) {
          const each = parts.map((n) => check({ ...needs, competency: n.trim() }, p));
          if (each.every((l) => l.status === 'met'))
            return leaf('met', 'clear', 'skill_recorded', [
              ...new Set(each.flatMap((l) => l.fact_ids)),
            ]);
        }
      }
      return t.known === 'absent'
        ? leaf('unmet', 'reject', 'skill_absent', t.fact_ids)
        : leaf('unknown', 'unknown', 'skill_not_recorded', t.fact_ids);
    }
    case 'interest': {
      const t = competencyTenure(p.facts, needs.competency, p.as_of, undefined, same);
      const among = (names: readonly string[] = []) => names.some((n) => same(n, needs.competency));
      const vetoed = among(p.not_learning);
      // What an agent wrote in it is no wish to learn it. Before `evaluation/10` the entry won.
      if (vetoed && !p.exact_names) return leaf('unmet', 'reject', 'vetoed_learning');
      if (p.facts.some((f) => t.fact_ids.includes(f.id) && f.state === 'stated'))
        return leaf('met', 'clear', 'skill_recorded', t.fact_ids);
      if (vetoed) return leaf('unmet', 'reject', 'vetoed_learning');
      if (among(p.willing)) return leaf('met', 'clear', 'willing_to_learn');
      return leaf('unknown', 'unknown', 'interest_not_recorded');
    }
    case 'education':
      return education(p.facts, needs.level, needs.field);
    case 'credential':
      return credential(p.facts, needs, p.as_of);
    case 'cohort':
      return cohort(p.facts, needs.from, needs.to);
    case 'authorization':
      return authorization(p.answers, needs.what);
    case 'status': {
      const known =
        needs.what === 'veteran' ? p.eligibility?.veteran : p.eligibility?.can_obtain_clearance;
      if (known === undefined || known === null)
        return leaf('unknown', 'unknown', 'status_not_recorded');
      return known
        ? leaf('met', 'clear', 'status_satisfies')
        : leaf('unmet', 'reject', 'status_conflicts');
    }
    case 'other':
      return leaf('unknown', 'unknown', 'owner_must_read');
  }
}

export interface RequirementProfile {
  as_of: string;
  facts: readonly FactItem[];
  answers: readonly AnswerItem[];
  eligibility?: Extract<PreferenceItem, { kind: 'eligibility' }>;
  /** What the owner takes on by hand, and what they refuse to learn, by name. */
  willing?: readonly string[];
  not_learning?: readonly string[];
  /** As rules before `evaluation/10` did it: only the very same name is the same skill. */
  exact_names?: boolean;
  /** From `evaluation/11` on: a name is looked up without praise, size and examples as well. */
  bare_names?: boolean;
}

/** Preferred never counts against. Ambiguous wording can ask, but it cannot reject. */
const weigh = (s: Standing, strength: 'required' | 'preferred' | 'unclear'): Standing =>
  strength === 'preferred' ? 'clear' : strength === 'unclear' && s === 'reject' ? 'review' : s;

export function checkRequirements(
  x: Pick<Extraction, 'annotations' | 'groups'>,
  profile: RequirementProfile,
): RequirementResult {
  const needs = x.annotations.filter(
    (a): a is Extract<Annotation, { kind: 'requirement' }> => a.kind === 'requirement',
  );
  const leaves = needs.map((a): LeafResult => ({
    id: a.id,
    test: a.needs.test,
    strength: a.strength,
    ...check(a.needs, profile),
  }));
  // "Knowledge of X, or keen to learn it": who will not learn X has to know it already. That the
  // profile does not mention X leaves nothing open then.
  const key = profile.exact_names
    ? nameKey
    : (s: string) => competencyKey(profile.bare_names ? bareSkill(s).skill : s);
  const about = new Map(
    needs.map((a) => [a.id, 'competency' in a.needs ? key(a.needs.competency ?? '') : '']),
  );
  for (const g of x.groups.filter((q) => q.op === 'any'))
    for (const v of leaves.filter((l) => g.members.includes(l.id) && l.code === 'vetoed_learning'))
      for (const l of leaves)
        if (
          g.members.includes(l.id) &&
          l.standing !== 'clear' &&
          about.get(l.id) === about.get(v.id)
        )
          Object.assign(l, { status: 'unmet', standing: 'reject', code: v.code });
  const byLeaf = new Map(leaves.map((l) => [l.id, l]));
  const byGroup = new Map(x.groups.map((g) => [g.id, g]));
  const groups: GroupResult[] = [];

  const standing = (id: string, inside: 'any' | 'all' | null): Standing => {
    const l = byLeaf.get(id);
    // As one of several alternatives, a preferred item still has to be true to satisfy the group.
    if (l) return inside === 'any' ? l.standing : weigh(l.standing, l.strength);
    const g = byGroup.get(id)!;
    const all = g.members.map((m) => standing(m, g.op));
    const s = weigh(g.op === 'any' ? best(all) : worst(all), g.strength);
    groups.push({ id, op: g.op, strength: g.strength, standing: s, members: g.members });
    return s;
  };
  const nested = new Set(x.groups.flatMap((g) => g.members));
  const roots = [...byLeaf.keys(), ...byGroup.keys()]
    .filter((id) => !nested.has(id))
    .map((id) => ({ id, standing: standing(id, null) }));
  return {
    standing: worst(roots.map((r) => r.standing)),
    leaves,
    groups: groups.sort((a, b) => (a.id < b.id ? -1 : 1)),
    open: roots.filter((r) => r.standing !== 'clear').sort((a, b) => (a.id < b.id ? -1 : 1)),
  };
}
