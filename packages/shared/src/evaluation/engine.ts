import type {
  CommercialItem,
  EmployerItem,
  Focus,
  PreferenceItem,
  SectionItems,
  SectionName,
} from '../owner-profile/contract';
import { bareSkill, competencyKey } from '../owner-profile/competency';
import {
  compensationRule,
  independentProficiency,
  nameKey,
  sameName,
  screeningPolicy,
} from '../owner-profile/rules';
import type { Capture, ScreeningSource } from '../screening/contract';
import { partyKey, SCREENING_SCHEMA } from '../screening/contract';
import { answer as homeAnswer } from '../screening/claims';
import { screenVacancy, type SourceDecision } from '../screening/screen';
import {
  EMPTY_READING,
  payScope,
  WorkflowFact,
  type Annotation,
  type Extraction,
  type LeadContext,
  type TermName,
} from './extraction';
import { blocksRole } from './decide';
import { FORMS_READER, provenanceOf } from './forms';
import { passagesOf, readByModel, semanticHolds, together } from './semantic';
import { isCityAbroad, mayBeRemote, mayTakeUs } from './statements';
import { missingApprovals, type SkippedCheck } from './input';
import { readingGaps, toCapture } from './capture';
import { legacyPayArea, type PayArea } from './legacy-places';
import { checkRequirements, type LeafResult, type RequirementResult } from './requirements';
import {
  EVALUATION_RULESET,
  EVALUATION_SCHEMA,
  since,
  type Action,
  type Cite,
  type Effect,
  type EvaluationResult,
  type EvaluationRuleset,
  type Finding,
  type SourceEvaluation,
} from './result';

/**
 * Composes one explained outcome from supplied facts and a frozen profile. Pure: no clock, network,
 * model or storage. The early screen (02R) runs first; a source it rejects gets no further work.
 */

export interface EvaluateInput {
  lead: LeadContext;
  sources: ScreeningSource[];
  /** What was read, by snapshot. A capture without one has only its 02R facts. */
  extractions: Readonly<Record<string, Extraction>>;
  /** Snapshots with facts newer than the ones above that the owner has not checked. */
  unchecked?: readonly string[];
  /** What a model read, by snapshot. It only ever adds to what the rules read in the same text. */
  semantic?: Readonly<Record<string, Extraction>>;
  profile: {
    as_of: string;
    items: SectionItems;
    /** Approved revision per section; null where nothing is approved. */
    revisions: Record<SectionName, string | null>;
  };
  duplicate: EvaluationResult['duplicate'];
}

export class EvaluationInputError extends Error {
  constructor(readonly issues: { path: string; code: string }[]) {
    super('The evaluation input is not valid.');
    this.name = 'EvaluationInputError';
  }
}

type Of<K extends Annotation['kind']> = Extract<Annotation, { kind: K }>;
type Pref<K extends PreferenceItem['kind']> = Extract<PreferenceItem, { kind: K }>;
const STANCE: Record<'exclude' | 'review' | 'accept', Effect> = {
  exclude: 'reject',
  review: 'owner_choice',
  accept: 'note',
};

function strategyOf(lead: LeadContext): EvaluationResult['strategy'] {
  switch (lead.type) {
    case 'employment':
      return lead.variant === 'supplemental' ? 'supplemental' : 'primary';
    case 'consulting':
      return 'consulting';
    case 'managed_service':
      return 'recurring_service';
    case 'deliverable':
      return 'deliverable';
    case 'business_idea':
      return 'idea';
    default:
      return 'unclear';
  }
}

/** Terms each kind of work has to state before anyone commits to it. */
const TERMS: Partial<Record<EvaluationResult['strategy'], readonly TermName[]>> = {
  supplemental: ['overlap_hours', 'required_availability', 'exclusivity'],
  consulting: ['problem', 'budget', 'deliverable'],
  recurring_service: ['escalation_window', 'incident_liability', 'support_capacity'],
  deliverable: [
    'billable_unit',
    'volume_commitment',
    'unit_price',
    'input_structure',
    'output_schema',
    'acceptance_test',
    'revision_cap',
    'payment_terms',
    'fees',
    'permitted_tools',
    'confidentiality',
    'reuse_rights',
  ],
  idea: ['demand_signal', 'experiment'],
};

class Reader {
  readonly findings: Finding[] = [];
  readonly prefs: PreferenceItem[];
  constructor(
    readonly input: EvaluateInput,
    readonly capture: Capture,
    readonly x: Extraction,
    readonly ruleset: EvaluationRuleset,
  ) {
    this.prefs = input.profile.items.preferences.filter((p) => p.state === 'stated');
  }
  all<K extends Annotation['kind']>(kind: K): Of<K>[] {
    return this.x.annotations.filter((a): a is Of<K> => a.kind === kind);
  }
  pref<K extends PreferenceItem['kind']>(kind: K): Pref<K>[] {
    return this.prefs.filter((p): p is Pref<K> => p.kind === kind);
  }
  cite(...from: Annotation[]): Cite[] {
    const { source_id, snapshot_id } = this.capture;
    return from.flatMap((a) =>
      a.evidence.map((r) => ({ source_id, snapshot_id, start: r.start, end: r.end })),
    );
  }
  add(
    dimension: Finding['dimension'],
    code: string,
    effect: Effect,
    from: Annotation[] = [],
    /** `of` is the id of the requirement, statement or profile item that sets this one apart. */
    more: Partial<Pick<Finding, 'subject' | 'profile_ids' | 'scope'>> & { of?: string } = {},
  ) {
    this.findings.push({
      dimension,
      code,
      effect,
      scope: more.scope ?? 'role',
      subject: more.subject ?? null,
      ref: more.of === undefined ? null : `${this.capture.source_id}/${more.of}`,
      evidence: this.cite(...from),
      profile_ids: more.profile_ids ?? [],
    });
  }
}

function readEvidence(r: Reader) {
  const x = r.x;
  if (!x.reviewed) {
    // Drafts were left out before. From `evaluation/5` on, what is left here was read by rules.
    const byRules = since(r.ruleset, 5);
    const byModel = readByModel(x.producer);
    r.add(
      'evidence',
      byModel ? 'read_by_model' : byRules ? 'read_by_rules' : 'not_checked_by_owner',
      byRules ? 'note' : 'investigate',
      [],
      {
        scope: 'source',
      },
    );
  }
  if (x.completeness !== 'complete') {
    r.add('evidence', 'text_incomplete', 'investigate', [], { scope: 'source' });
  }
  const { unread, cut } = readingGaps(r.capture.text, x, r.ruleset);
  if (cut) r.add('evidence', 'text_looks_cut', 'investigate', [], { scope: 'source' });
  if (unread.length) {
    r.add('evidence', 'passages_not_read', 'investigate', [], { scope: 'source' });
    if (r.ruleset !== 'evaluation/1') {
      const { source_id, snapshot_id } = r.capture;
      // Says which ones, up to a readable number.
      r.findings.at(-1)!.evidence = unread
        .slice(0, 20)
        .map((u) => ({ source_id, snapshot_id, ...u }));
    }
  }
  for (const a of r.all('deadline')) {
    if (a.on < r.input.profile.as_of) r.add('evidence', 'deadline_passed', 'investigate', [a]);
  }
}

/** Which part of the owner's rule about gaps a point falls under. */
const GAPS: Record<string, 'years' | 'skills'> = {
  time_short: 'years',
  experience_absent: 'years',
  time_not_recorded: 'years',
  time_precision: 'years',
  skill_absent: 'skills',
  skill_not_recorded: 'skills',
  skill_shown_in_part: 'skills',
  interest_not_recorded: 'skills',
};

/** What a requirement names, when it names something. */
function named(needs: Of<'requirement'>['needs']): string | null {
  switch (needs.test) {
    case 'experience':
    case 'skill':
    case 'interest':
      return needs.competency;
    case 'education':
      return needs.field;
    case 'credential':
      return needs.name;
    default:
      return null;
  }
}

/** Under a year short is an ordinary gap: nearly five years against "5+" is for the owner to weigh. */
const ORDINARY_MONTHS = 12;
/**
 * The posting demands years, and what is recorded cannot reach them. A profile that says nothing
 * about a skill proves no lack of it, so that never counts here.
 */
const clearlyShort = (l: LeafResult): boolean =>
  l.strength === 'required' &&
  (l.code === 'experience_absent' ||
    (l.code === 'time_short' && l.months!.needed - l.months!.possible >= ORDINARY_MONTHS));

/** Agents do the implementing, the owner may let them, and nobody has to repair it by hand. */
function agentsDoIt(r: Reader): boolean {
  const says = (fact: WorkflowFact) =>
    new Set(r.all('workflow').flatMap((a) => (a.fact === fact ? [a.value] : [])));
  const only = (fact: WorkflowFact, v: string) =>
    says(fact).size === 1 && says(fact).has(v as 'yes');
  return (
    only('agent_implementation', 'yes') &&
    only('delegation_permitted', 'yes') &&
    (says('independent_repair').size === 0 || only('independent_repair', 'no'))
  );
}

function readRequirements(r: Reader): RequirementResult {
  const { profile } = r.input;
  const result = checkRequirements(r.x, {
    as_of: profile.as_of,
    facts: profile.items.facts,
    answers: profile.items.answers,
    eligibility: since(r.ruleset, 7) ? r.pref('eligibility')[0] : undefined,
    willing: r.pref('hand_coding')[0]?.willing,
    not_learning: r.pref('stack').flatMap((s) => (s.veto_required_learning ? [s.technology] : [])),
    exact_names: !since(r.ruleset, 10),
    bare_names: since(r.ruleset, 11),
  });
  const agents = since(r.ruleset, 10) && agentsDoIt(r);
  const gaps = since(r.ruleset, 7) ? r.pref('gaps')[0] : undefined;
  const byId = new Map(r.all('requirement').map((a) => [a.id, a]));
  const inside = (id: string): string[] => {
    const g = result.groups.find((q) => q.id === id);
    return g ? g.members.flatMap(inside) : [id];
  };
  /** What else the same line demands and the profile does not show: read as one demand with it. */
  const besides = (of: LeafResult[]) => {
    const spans = (l: LeafResult) => byId.get(l.id)!.evidence;
    const together = (a: LeafResult, b: LeafResult) =>
      spans(a).some((p) =>
        spans(b).some(
          (q) =>
            !r.capture.text
              .slice(Math.min(p.end, q.end), Math.max(p.start, q.start))
              .includes('\n'),
        ),
      );
    return result.leaves.filter(
      (l) =>
        !of.includes(l) &&
        l.strength === 'required' &&
        l.standing !== 'clear' &&
        of.some((a) => together(a, l)),
    );
  };
  for (const o of result.open) {
    const leaves = inside(o.id).map((id) => result.leaves.find((l) => l.id === id)!);
    // Only the members that kept it open are cited as the reason.
    const why = leaves.filter((l) => l.standing !== 'clear');
    // The owner said what a gap means. It stays shown as one, and is never called met.
    const group = result.groups.find((g) => g.id === o.id);
    // Years that are firmly demanded and clearly not there are no gap that can be waved through.
    const beyond = (l: LeafResult) =>
      since(r.ruleset, 10) && !agents && group?.strength !== 'unclear' && clearlyShort(l);
    const stances = gaps
      ? why.map((l) => (GAPS[l.code] && !beyond(l) ? gaps[GAPS[l.code]!] : null))
      : [];
    // One acceptable alternative is enough. Everything else has to be acceptable together.
    const either = group?.op === 'any' && group.members.every((m) => byId.has(m));
    const settled = either ? stances.filter((s) => s !== null) : stances;
    const has = (s: 'accept' | 'review') => settled.includes(s);
    const gap =
      !settled.length || settled.includes(null)
        ? null
        : (either ? has('accept') : settled.every((s) => s === 'accept'))
          ? ('note' as const)
          : has('review') && (either || !settled.includes('exclude'))
            ? ('owner_choice' as const)
            : null;
    const ownerOnly = why.some((l) => ['answer_needed', 'owner_must_read'].includes(l.code));
    r.add(
      'eligibility',
      why.length === 1 ? why[0]!.code : 'no_alternative_met',
      gap ??
        (o.standing === 'reject'
          ? 'reject'
          : o.standing === 'review' || ownerOnly
            ? 'owner_choice'
            : 'investigate'),
      [...why, ...(!gap && why.some(beyond) ? besides(why) : [])].map((l) => byId.get(l.id)!),
      {
        of: o.id,
        subject: why.length === 1 ? named(byId.get(why[0]!.id)!.needs) : null,
        profile_ids: [...new Set([...why.flatMap((l) => l.fact_ids), ...(gap ? [gaps!.id] : [])])],
      },
    );
  }
  for (const l of result.leaves) {
    if (
      ['typical_time_below', 'ordinary_degree_not_held', 'ordinary_degree_other_field'].includes(
        l.code,
      )
    ) {
      r.add('eligibility', l.code, 'note', [byId.get(l.id)!], {
        of: l.id,
        subject: named(byId.get(l.id)!.needs),
        profile_ids: l.fact_ids,
      });
    }
  }
  return result;
}

function readDailyWork(r: Reader): NonNullable<SourceEvaluation['workflow']> {
  const workflow = Object.fromEntries(
    WorkflowFact.options.flatMap((fact) => {
      if (fact === 'ai_forbidden' && !since(r.ruleset, 7)) return [];
      const said = new Set(
        r
          .all('workflow')
          .filter((a) => a.fact === fact)
          .map((a) => a.value),
      );
      return [[fact, said.size === 0 ? 'unknown' : said.size === 1 ? [...said][0]! : 'unclear']];
    }),
  ) as NonNullable<SourceEvaluation['workflow']>;
  // Delegation takes both: an agent does the implementing, and the owner is allowed to let it.
  const agentsMay =
    workflow.agent_implementation === 'yes' && workflow.delegation_permitted === 'yes';
  // Silence about repair is one thing; words about it that are vague or disagree are another.
  const repair = workflow.independent_repair;
  const delegated = agentsMay && (repair === 'no' || repair === 'unknown');
  const said = (...facts: WorkflowFact[]) =>
    r.all('workflow').filter((a) => facts.includes(a.fact));

  const byHandRule = since(r.ruleset, 7) ? r.pref('hand_coding')[0] : undefined;
  const key10 = since(r.ruleset, 11)
    ? (s: string) => competencyKey(bareSkill(s).skill)
    : since(r.ruleset, 10)
      ? competencyKey
      : nameKey;
  const names = new Map<string, Of<'technology'>[]>();
  for (const a of r.all('technology')) {
    names.set(key10(a.name), [...(names.get(key10(a.name)) ?? []), a]);
  }
  for (const [key, all] of names) {
    const subject = all[0]!.name;
    const pref = r.pref('stack').find((p) => key10(p.technology) === key);
    const demands = (d: string) => all.filter((a) => a.demand === d && a.strength !== 'preferred');
    let vetoed = false;
    for (const [demand, on, code] of [
      ['hand_coding', pref?.veto_hand_coding, 'vetoed_hand_coding'],
      ['learning', pref?.veto_required_learning, 'vetoed_learning'],
    ] as const) {
      const hits = on ? demands(demand) : [];
      if (!hits.length) continue;
      vetoed = true;
      const sure = hits.some((a) => a.strength === 'required');
      r.add('daily_work', code, sure ? 'reject' : 'owner_choice', hits, {
        subject,
        profile_ids: [pref!.id],
      });
    }
    if (vetoed) continue;
    const willing = byHandRule?.willing.some((w) => key10(w) === key) ?? false;
    const written = demands('hand_coding');
    if (byHandRule && written.length && !willing) {
      const open = byHandRule.ask.some((w) => key10(w) === key);
      const effect = open ? 'owner_choice' : STANCE[byHandRule.others];
      const sure = written.some((a) => a.strength === 'required');
      if (effect !== 'note') {
        r.add(
          'daily_work',
          open ? 'hand_coding_unsettled' : 'vetoed_hand_coding',
          effect === 'reject' && !sure ? 'owner_choice' : effect,
          written,
          { subject, profile_ids: [byHandRule.id] },
        );
        continue;
      }
    }
    if (willing) {
      r.add('daily_work', 'willing_by_hand', 'note', all, {
        subject,
        profile_ids: [byHandRule!.id],
      });
      continue;
    }
    const skill = independentProficiency(
      r.input.profile.items.facts,
      subject,
      since(r.ruleset, 10) ? undefined : sameName,
    );
    if (skill === 'evidenced') continue;
    const byHand = [...demands('hand_coding'), ...demands('independent_repair')];
    if (byHand.length) {
      const sure = skill === 'absent' && byHand.some((a) => a.strength === 'required');
      r.add('daily_work', 'independent_skill_needed', sure ? 'reject' : 'investigate', byHand, {
        subject,
      });
    } else if (demands('in_use').length || demands('learning').length) {
      const from = [...demands('in_use'), ...demands('learning')];
      if (delegated) {
        const proof = said('agent_implementation', 'delegation_permitted');
        r.add('daily_work', 'delegated_stack', 'note', [...from, ...proof], { subject });
      } else if (agentsMay && repair === 'unclear') {
        const words = said('independent_repair');
        r.add('daily_work', 'repair_unclear', 'investigate', [...from, ...words], { subject });
      } else {
        r.add('daily_work', 'who_implements_unknown', 'investigate', from, { subject });
      }
    }
  }
  readForbiddenAi(r, workflow.ai_forbidden);
  return workflow;
}

/** A job that forbids AI tools is only acceptable for work in the languages the owner named. */
function readForbiddenAi(r: Reader, says: string | undefined) {
  const rule = r.pref('ai_forbidden')[0];
  if (!rule || !since(r.ruleset, 7) || !says || says === 'unknown' || says === 'no') return;
  const words = r.all('workflow').filter((a) => a.fact === 'ai_forbidden');
  const used = r.all('technology').filter((a) => a.strength !== 'preferred');
  const key = since(r.ruleset, 11)
    ? (s: string) => competencyKey(bareSkill(s).skill)
    : since(r.ruleset, 10)
      ? competencyKey
      : nameKey;
  const fine = (a: Of<'technology'>) => rule.except.some((e) => key(e) === key(a.name));
  const excepted = used.length > 0 && used.every(fine);
  // Some of the work may be in one of them. Which part that is has to be found out first.
  const open = says === 'unclear' || !used.length || (used.some(fine) && !excepted);
  const effect = excepted ? 'note' : open ? 'investigate' : STANCE[rule.when_forbidden];
  r.add(
    'daily_work',
    excepted ? 'ai_forbidden_excepted' : 'ai_forbidden',
    STANCE[rule.when_forbidden] === 'note' ? 'note' : effect,
    [...words, ...used],
    { profile_ids: [rule.id] },
  );
}

type Option = {
  a: Of<'location'>;
  verdict: 'yes' | 'no' | 'unknown';
  code: string;
  city: string | null;
  order: number;
};
/** Where one stated way of working leads under the owner's rule. */
function placeOption(
  a: Of<'location'>,
  rule: Pref<'workplace'>,
  home: string | null,
  homes: readonly Of<'location'>[],
): Option {
  const out = (verdict: Option['verdict'], code: string, city: string | null = null, n = 0) => ({
    a,
    verdict,
    code,
    city,
    order: rule.order.indexOf(a.mode as 'remote') * 100 + n,
  });
  if (a.mode === 'unspecified' || !rule.order.includes(a.mode))
    return out('no', 'workplace_not_accepted');
  if (a.mode === 'remote') {
    if (home === null) return out('unknown', 'home_not_confirmed');
    // A rule that names no way of working holds for this one as well.
    const answers = new Set([a, ...homes].map((x) => homeAnswer(x.residence, home)));
    if (answers.has('no'))
      return answers.has('yes') || answers.has('weak')
        ? out('unknown', 'home_not_confirmed')
        : out('no', 'home_excluded');
    return answers.has('yes') || answers.has('weak')
      ? out('yes', 'place_accepted')
      : out('unknown', 'home_not_confirmed');
  }
  if (!a.offices) return out('unknown', 'office_not_named');
  const n = rule.cities.findIndex((c) =>
    a.offices!.some((o) => nameKey(o.city) === nameKey(c.city) && o.state === c.state),
  );
  if (n >= 0) {
    const city = rule.cities[n]!;
    // Whoever takes the office lives there or stays where they are. A rule that allows neither is open.
    const barred = [a, ...homes].some(
      (h) =>
        homeAnswer(h.residence, city.state) === 'no' &&
        (home === null || homeAnswer(h.residence, home) !== 'yes'),
    );
    return barred
      ? out('unknown', 'home_not_confirmed')
      : out('yes', 'place_accepted', `${city.city}, ${city.state}`, n);
  }
  // The right name without its state may be another place of that name.
  const maybe = a.offices.some(
    (o) => o.state === null && rule.cities.some((c) => nameKey(c.city) === nameKey(o.city)),
  );
  return maybe ? out('unknown', 'office_not_named') : out('no', 'office_elsewhere');
}

/**
 * "Hybrid" in one line and the office in another are one statement. A way of working that names no
 * office is about the offices that are named without a way of working. Where another statement of
 * the same way names its office, the bare one adds nothing.
 */
function withOffices(ways: Of<'location'>[], all: readonly Of<'location'>[]): Of<'location'>[] {
  const bare = (a: Of<'location'>) =>
    (a.mode === 'hybrid' || a.mode === 'onsite') && !a.offices?.length && !a.option;
  const named = all
    .filter((a) => a.mode === 'unspecified' && !a.option)
    .flatMap((a) => a.offices ?? []);
  return ways.flatMap((a) => {
    if (!bare(a)) return [a];
    if (ways.some((b) => b.mode === a.mode && !b.option && b.offices?.length)) return [];
    return [named.length ? { ...a, offices: named } : a];
  });
}

/** Only an office, in cities that are known to lie abroad. It says nothing about where people live. */
const officeAbroad = (a: Of<'location'>): boolean =>
  a.mode === 'unspecified' &&
  a.residence.rule === 'unspecified' &&
  !!a.offices?.length &&
  a.offices.every((o) => o.state === null && isCityAbroad(o.city));

/**
 * Remote, hybrid or on site, and where, against the owner's order. A badge decides nothing. Ways
 * that the text offers to choose from are alternatives; without that, two ways are a contradiction.
 */
function readPlace(r: Reader): NonNullable<EvaluationResult['priority']['place']> | null {
  const rule = r.pref('workplace')[0];
  if (!rule || !since(r.ruleset, 7)) return null;
  const home = r.pref('location')[0]?.home ?? null;
  const all = r.all('location');
  const homes = all.filter((a) => a.mode === 'unspecified' && a.residence.rule !== 'unspecified');
  const ways = all.filter((a) => a.mode !== 'unspecified');
  const more = (o?: Option) => ({
    subject: o ? [o.a.mode, o.city].filter(Boolean).join(', ') : null,
    profile_ids: [rule.id],
  });
  if (!ways.length) {
    // Whoever may work from home does so from where the office is, unless the posting says more.
    const abroad = since(r.ruleset, 11) ? all.filter(officeAbroad) : [];
    if (
      abroad.length &&
      abroad.length === all.length &&
      !r.all('location_badge').some((b) => b.mode === 'remote') &&
      !passagesOf(r.capture.text).some((p) => mayBeRemote(p.words) || mayTakeUs(p.words))
    ) {
      r.add('eligibility', 'office_elsewhere', 'reject', abroad, more());
      return null;
    }
    const no =
      homes.length > 0 &&
      home !== null &&
      homes.every((h) => homeAnswer(h.residence, home) === 'no');
    if (no) r.add('eligibility', 'home_excluded', 'reject', homes, more());
    else
      r.add(
        'eligibility',
        'place_not_stated',
        'investigate',
        [...homes, ...r.all('location_badge')],
        more(),
      );
    return null;
  }
  const placed = since(r.ruleset, 11) ? withOffices(ways, all) : ways;
  const options = placed.map((a) => placeOption(a, rule, home, homes));
  const fixed = new Set(options.filter((o) => !o.a.option).map((o) => o.a.mode));
  const good = options.filter((o) => o.verdict === 'yes').sort((x, y) => x.order - y.order)[0];
  // Where a way of working got its office from another line, that line is a part of the reason.
  const lent = placed.some((a) => !ways.includes(a));
  const where = lent ? all.filter((a) => a.mode === 'unspecified' && a.offices?.length) : [];
  const evidence = [...ways, ...homes, ...where].filter((a, i, list) => list.indexOf(a) === i);
  if (options.every((o) => o.verdict === 'no')) {
    r.add('eligibility', options[0]!.code, 'reject', evidence, more(options[0]));
    return null;
  }
  // One statement that rules it out stands against one that accepts it, unless they are a choice.
  const against = good && options.some((o) => o.verdict === 'no' && !o.a.option);
  if (fixed.size > 1 || against) {
    r.add('eligibility', 'place_contradictory', 'investigate', evidence, more());
    return null;
  }
  if (!good) {
    const open = options.find((o) => o.verdict === 'unknown')!;
    r.add('eligibility', open.code, 'investigate', evidence, more(open));
    return null;
  }
  // A field of the board is enough to rank by and to look into. The posting itself has to say it.
  const own = options.some((o) => o.verdict === 'yes' && !o.a.board);
  if (own) r.add('eligibility', 'place_accepted', 'note', [good.a, ...homes], more(good));
  else r.add('eligibility', 'place_only_on_board', 'investigate', evidence, more(good));
  return { mode: good.a.mode as 'remote', city: good.city, order: good.order };
}

const PRESENCE: Record<string, string> = {
  office_attendance: 'office',
  site_visit: 'client_site',
  field_observation: 'field_work',
  restaurant_service: 'nontechnical_duty',
  retail_service: 'nontechnical_duty',
  warehouse_work: 'nontechnical_duty',
  other_operational_labor: 'nontechnical_duty',
};

function readWorkload(r: Reader) {
  const presence = [
    ...r
      .all('duty')
      .flatMap((a) =>
        PRESENCE[a.duty] && a.attendance !== 'remote' ? [{ a, what: PRESENCE[a.duty]! }] : [],
      ),
    ...r.all('presence').map((a) => ({ a, what: a.what as string })),
  ];
  for (const { a, what } of presence) {
    if (a.obligation === 'optional') continue;
    const rule = r.pref('presence').find((p) => p.what === what);
    const effect = rule ? STANCE[rule.when_required] : 'note';
    r.add(
      'workload',
      'presence_required',
      a.obligation === 'unclear' && effect === 'reject' ? 'investigate' : effect,
      [a],
      { of: a.id, subject: what, profile_ids: rule ? [rule.id] : [] },
    );
  }
  const covered = new Set<string>();
  for (const a of r.all('workload')) {
    if (a.obligation === 'optional') continue;
    covered.add(a.what);
    const limit = r.pref('workload').find((p) => p.what === a.what);
    const more = { of: a.id, subject: a.what, profile_ids: limit ? [limit.id] : [] };
    const v5 = since(r.ruleset, 5);
    // "No on-call" in one line and a pager in another: which one holds has to be found out. Where the
    // owner recorded the duty, they have done that.
    const denied = r
      .all('workload')
      .some((q) => q.what === a.what && (q.value === 0) !== (a.value === 0));
    if (limit && denied && !r.x.reviewed && since(r.ruleset, 9) && limit.beyond !== 'accept')
      r.add('workload', 'workload_contradictory', 'investigate', [a], more);
    else if (!limit) r.add('workload', 'workload_stated', 'note', [a], more);
    else if (v5 && a.value === 0) r.add('workload', 'within_limit', 'note', [a], more);
    // Where none is acceptable, some is too much, however much it turns out to be.
    else if (limit.limit !== null && a.value === null && !(v5 && limit.limit === 0)) {
      r.add(
        'workload',
        'amount_not_stated',
        limit.beyond === 'accept' ? 'note' : 'investigate',
        [a],
        more,
      );
    } else if (limit.limit === null || a.value === null || a.value > limit.limit) {
      const effect = STANCE[limit.beyond];
      const sure = a.obligation === 'required';
      r.add(
        'workload',
        'over_limit',
        effect === 'reject' && !sure ? 'investigate' : effect,
        [a],
        more,
      );
    } else r.add('workload', 'within_limit', 'note', [a], more);
  }
  for (const p of r.pref('workload')) {
    // Silence is not zero: it is listed for verification and holds nothing up by itself.
    if (!covered.has(p.what) && p.beyond !== 'accept') {
      r.add('workload', 'not_stated', 'verify', [], { subject: p.what, profile_ids: [p.id] });
    }
  }
  const role = r.pref('role')[0];
  for (const a of r.all('title').filter((t) => t.where === 'role')) {
    // Only what the listing says the role is counts, and only when the owner set a rule for it.
    const manages = ['manager', 'director', 'executive'].includes(a.seniority);
    const rules = [
      ['individual_contributor', !manages && a.seniority !== 'unstated'],
      ['intermediate_level', a.seniority === 'mid' || a.seniority === 'junior'],
    ] as const;
    for (const [rule, applies] of rules) {
      if (role && applies && role[rule] !== 'accept') {
        r.add('workload', rule, STANCE[role[rule]], [a], { of: a.id, profile_ids: [role.id] });
      }
    }
  }
  for (const a of r.all('work_style')) {
    const stance =
      a.what === 'repetitive_work'
        ? role?.repetitive_work
        : a.what === 'heavy_ownership'
          ? role?.ownership_heavy
          : undefined;
    r.add('workload', a.what, stance ? STANCE[stance] : 'note', [a], {
      of: a.id,
      profile_ids: stance ? [role!.id] : [],
    });
  }
}

const cents = (s: string): bigint => {
  const [whole, part = ''] = s.split('.');
  return BigInt(whole! + part.padEnd(4, '0'));
};

/** Where a pay fact applies, seen from the owner's home state. Codes are compared, words never read. */
function payArea(a: Of<'pay'>, home: string | null): PayArea {
  const scope = payScope(a);
  if (scope.applies === 'general') return 'general';
  if (scope.applies === 'unknown' || home === null) return 'unknown';
  const named = scope.states.some((s) => s === home);
  if (scope.applies === 'included') return named ? 'home' : 'elsewhere';
  return named ? 'elsewhere' : 'general';
}

function readPay(r: Reader, employer: string | null) {
  const { lead } = r.input;
  const rule = compensationRule(r.prefs, {
    channel: lead.channel,
    arrangement: lead.engagement === 'employee' ? 'employee' : 'contract',
    employer,
  });
  // Approval refuses two minimums for one scope; an older approved profile may still hold them.
  if (rule.precedence === 'conflict') {
    r.add('compensation', 'minimums_conflict', 'verify', r.all('pay'), { scope: 'source' });
    return;
  }
  const item = rule.item;
  if (!item?.minimum) return;
  const more = { subject: rule.precedence, profile_ids: [item.id], scope: 'source' as const };
  const same = r
    .all('pay')
    .filter(
      (a) =>
        a.basis === item.basis && a.period === item.period && a.currency === item.minimum!.currency,
    );
  if (!same.length) {
    r.add('compensation', 'pay_not_comparable', 'verify', r.all('pay'), more);
    return;
  }
  const floor = cents(item.minimum.amount);
  const home = r.pref('location')[0]?.home ?? null;
  const bands = same.map((a) => ({
    a,
    top: cents((a.max ?? a.min)!),
    capped: a.max !== null && a.top === 'maximum',
    area: r.ruleset === 'evaluation/1' ? legacyPayArea(a.location, home) : payArea(a, home),
  }));
  const at = (area: PayArea) => bands.filter((b) => b.area === area);
  // A figure for the home state goes before one for everywhere. Other states' figures never count.
  const forHome = at('home').length > 0;
  const own = forHome ? at('home') : at('general');
  // The best of several offers for the same place counts, and an open one before an equal cap.
  const best = own.length
    ? own.reduce((x, y) => (y.top > x.top || (y.top === x.top && x.capped && !y.capped) ? y : x))
    : null;
  const reaches = best !== null && best.top >= floor;
  // Figures that might apply instead only matter when they would change the answer.
  const rivals = forHome ? (reaches ? [] : [...at('general'), ...at('unknown')]) : at('unknown');
  if (!best || rivals.some((b) => b.top >= floor !== reaches)) {
    r.add('compensation', 'pay_location_unclear', 'verify', same, more);
  } else if (reaches) r.add('compensation', 'reaches_minimum', 'note', [best.a], more);
  else {
    const effect = best.capped ? 'reject' : 'owner_choice';
    r.add('compensation', 'below_minimum', effect, [best.a], { ...more, of: best.a.id });
  }
}

/** The owner's own decisions about a named organization. They reach no further than their scope. */
function readPrecedents(r: Reader): string | null {
  const named = r.all('party').filter((a) => a.role === 'employer' || a.role === 'end_client');
  const asOf = r.input.profile.as_of;
  for (const e of r.input.profile.items.employers as readonly EmployerItem[]) {
    const hits = named.filter((a) => partyKey(a.name) === partyKey(e.organization));
    if (!hits.length || e.state !== 'stated') continue;
    const more = { of: e.id, subject: e.topic, profile_ids: [e.id] };
    const expired = e.expires_on !== null && e.expires_on <= asOf;
    if (e.effective_from > asOf || expired) {
      if (expired) r.add('principles', 'decision_expired', 'owner_choice', hits, more);
      continue;
    }
    // A division's decision says nothing certain about a listing that only names the organization.
    if (e.division !== null && e.decision !== 'allow') {
      r.add('principles', 'division_decision', 'owner_choice', hits, more);
    } else if (e.division === null) {
      const effect = { allow: 'note', exclude: 'reject', hold: 'owner_choice' } as const;
      r.add('principles', `decision_${e.decision}`, effect[e.decision], hits, more);
    }
  }
  const client = named.find((a) => a.role === 'end_client') ?? named[0];
  return client?.name ?? null;
}

function readTerms(r: Reader, strategy: EvaluationResult['strategy']) {
  const needed = TERMS[strategy] ?? [];
  const terms = r.all('term');
  for (const term of needed) {
    const said = terms.filter((a) => a.term === term);
    if (!said.length) r.add('terms', 'term_missing', 'investigate', [], { subject: term });
    else if (said.some((a) => a.says === 'unclear')) {
      r.add('terms', 'term_unclear', 'investigate', said, { subject: term });
    }
  }
  const automation = terms.filter((a) => a.term === 'automation');
  if (automation.some((a) => a.says === 'forbidden')) {
    // Blocks automated delivery of this work. It is no opinion on working for the same party.
    r.add(
      'terms',
      'automation_forbidden',
      strategy === 'deliverable' ? 'reject' : 'owner_choice',
      automation,
    );
  } else if (strategy === 'deliverable' && !automation.some((a) => a.says === 'stated')) {
    r.add('terms', 'automation_not_stated', 'investigate', automation);
  }
  const mine = r.input.profile.items.commercial.filter(
    (c): c is Extract<CommercialItem, { kind: 'restriction' }> =>
      c.kind === 'restriction' && c.state === 'stated',
  );
  if (strategy !== 'primary' && strategy !== 'unclear') {
    for (const c of mine.filter((q) => q.topic === 'exclusivity' || q.topic === 'contract')) {
      r.add('terms', 'own_restriction', 'owner_choice', [], {
        of: c.id,
        subject: c.topic,
        profile_ids: [c.id],
      });
    }
  }
}

const settle = (findings: readonly Finding[]): Pick<SourceEvaluation, 'action' | 'review'> => {
  const has = (e: Effect) => findings.some((f) => f.effect === e);
  if (has('reject')) return { action: 'reject', review: null };
  // Looking something up may settle it without asking anybody, so that comes first.
  if (has('investigate')) return { action: 'review', review: 'investigate' };
  if (has('owner_choice')) return { action: 'review', review: 'owner_choice' };
  return { action: 'continue', review: null };
};

const LATER: SkippedCheck[] = [
  { check: 'organization_and_conduct', because: 'Needs verified evidence about the organization.' },
  { check: 'authority_and_route', because: 'Needs verification of who may collect applications.' },
  { check: 'vacancy_is_open', because: 'Needs a fresh look at the original posting.' },
];

/** What rules a listing out can be in any part of it, so every reading is asked for these alone. */
function readReasons(r: Reader, strategy: EvaluationResult['strategy']) {
  readRequirements(r);
  readPlace(r);
  readDailyWork(r);
  readWorkload(r);
  readPay(r, readPrecedents(r));
  readTerms(r, strategy);
}

/** A paraphrase is not listing text. What it says can be looked into, and decides nothing. */
const paraphrased = (findings: readonly Finding[], effect: Effect): Finding[] =>
  findings.map((f) => (f.effect === 'reject' ? { ...f, effect } : f));

/**
 * Reasons to reject that the owner checked in other texts of this listing. They stand until a later
 * text that is complete, read and not cut off replaces the one they are in, and keep citing it.
 * Those in a summary are only shown.
 */
function standingReasons(
  input: EvaluateInput,
  captures: readonly Capture[],
  main: Capture,
  shown: readonly Finding[],
  strategy: EvaluationResult['strategy'],
  ruleset: EvaluationRuleset,
): Finding[] {
  const apart = since(ruleset, 4);
  const enough = captures.findLastIndex(
    (c) =>
      c.completeness === 'complete' &&
      (!apart || c.form === 'listing') &&
      input.extractions[c.snapshot_id] !== undefined &&
      (!since(ruleset, 5) || input.extractions[c.snapshot_id]!.reviewed) &&
      !readingGaps(c.text, input.extractions[c.snapshot_id]!, ruleset).cut,
  );
  const texts = new Map(captures.map((c) => [c.snapshot_id, c.text]));
  // The same words saying the same thing in two copies are one reason.
  const key = (f: Finding) =>
    JSON.stringify([
      f.code,
      f.subject,
      f.ref === null
        ? null
        : f.evidence.map((e) => texts.get(e.snapshot_id)!.slice(e.start, e.end)).sort(),
    ]);
  const seen = new Set(shown.filter((f) => f.effect === 'reject').map(key));
  const out: Finding[] = [];
  const newest = captures.slice(Math.max(enough, 0)).reverse();
  // Listing text first, so the same reason in a summary cannot stand in for it.
  const order = apart
    ? ['listing', 'summary'].flatMap((form) => newest.filter((c) => c.form === form))
    : newest;
  for (const c of order) {
    const x = input.extractions[c.snapshot_id];
    if (c === main || !x) continue;
    // What only the rules read holds for its own text.
    if (since(ruleset, 5) && !x.reviewed) continue;
    const r = new Reader(input, c, x, ruleset);
    readReasons(r, strategy);
    const rejects = sorted(r.findings.filter((q) => q.effect === 'reject'));
    for (const f of rejects) {
      if (seen.has(key(f))) continue;
      seen.add(key(f));
      // Two texts may use one id for different facts.
      const ref = f.ref && `${c.source_id}/${c.snapshot_id}/${f.ref.slice(c.source_id.length + 1)}`;
      const kept = { ...f, ref };
      out.push(...(apart && c.form === 'summary' ? paraphrased([kept], 'verify') : [kept]));
    }
  }
  return out;
}

function evaluateSource(
  input: EvaluateInput,
  source: ScreeningSource,
  decision: SourceDecision | null,
  strategy: EvaluationResult['strategy'],
  missing: readonly ('location' | 'exclusions')[],
  ruleset: EvaluationRuleset,
  places: Map<string, NonNullable<EvaluationResult['priority']['place']>>,
): SourceEvaluation {
  const captures = source.observations.filter((o): o is Capture => o.kind === 'capture');
  // The newest complete text stands. Later partial copies and failures never replace it.
  const complete = captures.find((c) => c.snapshot_id === decision?.last_complete?.snapshot_id);
  // Failing that, the newest text with checked facts, so unread text cannot hide what they prove.
  const read = captures.filter((c) => input.extractions[c.snapshot_id]);
  const apart = since(ruleset, 4);
  const checked = !since(ruleset, 2)
    ? undefined
    : ((apart ? read.findLast((c) => c.form === 'listing') : undefined) ?? read.at(-1));
  const capture = complete ?? checked ?? captures.at(-1);
  const x = capture && input.extractions[capture.snapshot_id];
  const base = {
    source_id: source.source_id,
    snapshot_id: capture?.snapshot_id ?? null,
    screening: decision,
    requirements: null,
    workflow: null,
  };
  const unset: SkippedCheck[] = missing.map((m) => ({
    check: m === 'location' ? 'remote_and_location' : 'exclusions',
    because: 'Your preference for this is not approved.',
  }));
  const none = (because: string): SkippedCheck[] => [
    ...unset,
    ...['requirements', 'daily_work', 'workload', 'compensation', 'terms'].map((check) => ({
      check,
      because,
    })),
    ...LATER.map((l) => ({ check: l.check, because })),
  ];
  const early: Finding[] = [];
  const note = (code: string, effect: Effect) =>
    early.push({
      dimension: 'evidence',
      code,
      effect,
      scope: 'source',
      subject: null,
      ref: null,
      evidence: [],
      profile_ids: [],
    });
  const draft = capture !== undefined && input.unchecked?.includes(capture.snapshot_id);
  if (!capture) note('no_text', 'investigate');
  else if (!x) note(draft ? 'not_checked_by_owner' : 'requirements_not_read', 'investigate');
  else if (draft) note('newer_facts_not_checked', 'investigate');
  // A summary may be all there is. It never clears a lead either, whatever kind of work it is.
  const paraphrase = apart && x !== undefined && capture?.form === 'summary';
  if (paraphrase) note('only_a_summary', 'investigate');
  const after = checked ? captures.slice(captures.indexOf(checked) + 1) : [];
  if (!complete && after.some((c) => !input.extractions[c.snapshot_id])) {
    note('newer_text_not_read', 'investigate');
  }
  // What is approved was applied. What is missing stays open, so nothing is cleared without it.
  if (missing.length && strategy !== 'unclear') {
    note('preferences_not_approved', 'owner_choice');
  }
  if (decision?.status === 'review') note('early_screen_open', 'investigate');
  if (decision?.vacancy === 'closed') note('vacancy_closed', 'investigate');
  if (strategy === 'unclear') note('kind_of_work_unclear', 'owner_choice');

  const others = (shown: readonly Finding[]) =>
    capture && x && since(ruleset, 3)
      ? standingReasons(input, captures, capture, shown, strategy, ruleset)
      : [];

  if (decision?.status === 'reject') {
    // Reasons already in hand are kept. Nothing further is looked up, asked or sent to a model.
    const r = capture && x ? new Reader(input, capture, x, ruleset) : null;
    if (r) {
      readRequirements(r);
      readPlace(r);
      readDailyWork(r);
      readWorkload(r);
      readPrecedents(r);
    }
    const own = (r?.findings ?? []).filter((f) => f.effect === 'reject');
    const shown = paraphrase ? paraphrased(own, 'investigate') : own;
    return {
      ...base,
      findings: sorted([...shown, ...others(own)]),
      skipped: none('The early screen already excluded this listing.'),
      action: 'reject',
      review: null,
    };
  }
  if (!capture || !x) {
    return {
      ...base,
      findings: early,
      skipped: none('Nobody has read the text for these yet.'),
      ...settle(early),
    };
  }
  const r = new Reader(input, capture, x, ruleset);
  readEvidence(r);
  const requirements = readRequirements(r);
  const place = readPlace(r);
  const workflow = readDailyWork(r);
  readWorkload(r);
  const employer = readPrecedents(r);
  readPay(r, employer);
  readTerms(r, strategy);
  const own = paraphrase ? paraphrased(r.findings, 'investigate') : r.findings;
  const findings = sorted([...early, ...own, ...others(r.findings)]);
  if (place) places.set(source.source_id, place);
  return {
    ...base,
    requirements,
    workflow,
    findings,
    skipped: [...unset, ...LATER],
    ...settle(findings),
  };
}

/** Independent of the order facts were supplied in. */
const keyOf = (f: Finding) =>
  [
    f.dimension,
    f.code,
    f.subject ?? '',
    ...f.evidence.map((e) => String(e.start).padStart(7, '0')),
    f.ref ?? '',
  ].join('|');
const sorted = (list: Finding[]): Finding[] =>
  list
    .map((f) => ({
      ...f,
      evidence: [...f.evidence].sort((a, b) => a.start - b.start || a.end - b.end),
      profile_ids: [...f.profile_ids].sort(),
    }))
    .sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : keyOf(a) > keyOf(b) ? 1 : 0));

/** Two figures agree when one is the other rounded the way a headline would round it. */
export function sameFigure(a: string, b: string): boolean {
  const [x, y] = [Number(a), Number(b)];
  const step = (n: number) => {
    let s = 1;
    while (n !== 0 && n % (s * 10) === 0) s *= 10;
    return s;
  };
  const rounds = (n: number, to: number) => Math.round(n / step(to)) * step(to) === to;
  return x === y || rounds(x, y) || rounds(y, x);
}

/** Sources that contradict each other are shown for verification, not read as fraud. */
function compareSources(
  input: EvaluateInput,
  done: SourceEvaluation[],
  ruleset: EvaluationRuleset,
) {
  const samePlace = (p: Of<'pay'>, q: Of<'pay'>) => {
    if (ruleset === 'evaluation/1') {
      return (
        p.location === null || q.location === null || nameKey(p.location) === nameKey(q.location)
      );
    }
    const [a, b] = [payScope(p), payScope(q)];
    if (a.applies === 'general' || b.applies === 'general') return true;
    if (a.applies === 'unknown' || b.applies === 'unknown') return false;
    return a.applies === b.applies && [...a.states].sort().join() === [...b.states].sort().join();
  };
  const seen = done.flatMap((s) => {
    const x = s.snapshot_id ? input.extractions[s.snapshot_id] : undefined;
    return x ? [{ s, x }] : [];
  });
  for (const [i, a] of seen.entries()) {
    for (const b of seen.slice(i + 1)) {
      const pays = (x: Extraction) => x.annotations.filter((q): q is Of<'pay'> => q.kind === 'pay');
      const differ = pays(a.x).flatMap((p) =>
        pays(b.x).flatMap((q) => {
          const comparable =
            p.basis === q.basis &&
            p.period === q.period &&
            p.currency === q.currency &&
            samePlace(p, q);
          const off = (m: string | null, n: string | null) =>
            m !== null && n !== null && !sameFigure(m, n);
          return comparable && (off(p.min, q.min) || off(p.max, q.max)) ? [[p, q] as const] : [];
        }),
      );
      if (!differ.length) continue;
      const cite = (e: typeof a, list: Annotation[]): Cite[] =>
        list.flatMap((q) =>
          q.evidence.map((r) => ({
            source_id: e.s.source_id,
            snapshot_id: e.s.snapshot_id!,
            ...r,
          })),
        );
      for (const e of [a, b]) {
        e.s.findings.push({
          dimension: 'compensation',
          code: 'sources_differ_on_pay',
          effect: 'verify',
          scope: 'role',
          subject: null,
          ref: null,
          evidence: [
            ...cite(
              a,
              differ.map((d) => d[0]),
            ),
            ...cite(
              b,
              differ.map((d) => d[1]),
            ),
          ],
          profile_ids: [],
        });
      }
    }
  }
}

/** The words of a title that name a field of work. */
const FOCUS: Record<Focus, RegExp> = {
  backend: /\b(?:back-?end|server|api|platform|integrations?)\b/i,
  data: /\b(?:data|etl|analytics)\b/i,
  machine_learning: /\b(?:machine learning|ml|ai|llm)\b/i,
  functional: /\b(?:haskell|purescript|functional|ocaml|elm|scala|clojure|compilers?)\b|\bf#/i,
  agent_workflow: /\b(?:agents?|agentic)\b/i,
  frontend: /\b(?:front-?end|ui|web)\b/i,
  mobile: /\b(?:mobile|ios|android)\b/i,
  infrastructure: /\b(?:infrastructure|devops|sre|reliability|cloud)\b/i,
  security: /\bsecurity\b/i,
  embedded: /\b(?:embedded|firmware|hardware)\b/i,
  management: /\b(?:manager|director|head of|vp|chief)\b/i,
};

const ACTION_RANK: Record<Action, number> = { continue: 2, review: 1, reject: 0 };

function prioritize(
  input: EvaluateInput,
  chosen: SourceEvaluation,
  strategy: EvaluationResult['strategy'],
  place: EvaluationResult['priority']['place'],
  ruleset: EvaluationRuleset,
): EvaluationResult['priority'] {
  if (chosen.action === 'reject') return { level: 'none', because: ['rejected'] };
  // Kinds of work are not ranked against each other.
  if (strategy !== 'primary' && strategy !== 'supplemental')
    return { level: 'normal', because: [] };
  const up: string[] = [];
  const down: string[] = [];
  const x = chosen.snapshot_id ? input.extractions[chosen.snapshot_id] : undefined;
  const key = since(ruleset, 10) ? competencyKey : nameKey;
  const stack = new Map(
    input.profile.items.preferences.flatMap((p) =>
      p.kind === 'stack' && p.state === 'stated' ? [[key(p.technology), p.interest]] : [],
    ),
  );
  for (const a of x?.annotations ?? []) {
    if (a.kind === 'technology' && a.strength !== 'preferred') {
      const interest = stack.get(key(a.name));
      if (interest === 'preferred') up.push('preferred_stack');
      if (interest === 'unwanted') down.push('unwanted_stack');
    }
    if (a.kind === 'work_style' && a.what === 'bounded_tasks') up.push('bounded_tasks');
    if (a.kind === 'work_style' && (a.what === 'forced_output' || a.what === 'heavy_ownership')) {
      down.push(a.what);
    }
  }
  if (since(ruleset, 7)) {
    const prefs = input.profile.items.preferences.filter((p) => p.state === 'stated');
    const wanted = prefs.flatMap((p) => (p.kind === 'focus' ? [p] : []));
    const text = input.sources
      .find((s) => s.source_id === chosen.source_id)
      ?.observations.find((o) => o.kind === 'capture' && o.snapshot_id === chosen.snapshot_id);
    const title = (x?.annotations ?? [])
      .filter((a) => a.kind === 'title')
      .flatMap((a) => a.evidence)
      .map((e) => (text?.kind === 'capture' ? text.text.slice(e.start, e.end) : ''))
      .join(' ');
    for (const p of wanted) {
      if (!FOCUS[p.what].test(title)) continue;
      (p.interest === 'preferred' ? up : down).push(`${p.interest}_focus`);
    }
    const rule = prefs.find((p) => p.kind === 'workplace');
    // Help with moving only matters where moving would be needed.
    const away = place !== undefined && place.mode !== 'remote' && place.order % 100 > 0;
    if (
      away &&
      rule?.kind === 'workplace' &&
      rule.relocation_help === 'improves_rank' &&
      x?.annotations.some((a) => a.kind === 'relocation_help')
    )
      up.push('relocation_help');
  }
  const because = [...new Set([...up, ...down])].sort();
  const n = new Set(up).size - new Set(down).size;
  return {
    level: n > 0 ? 'higher' : n < 0 ? 'lower' : 'normal',
    because,
    ...(place ? { place } : {}),
  };
}

/** The open point most worth asking about: one a recruiter or client could answer. */
const ASKABLE = [
  'who_implements_unknown',
  'repair_unclear',
  'independent_skill_needed',
  'amount_not_stated',
  'term_missing',
  'term_unclear',
  'automation_not_stated',
  'pay_not_comparable',
  'pay_location_unclear',
  'not_stated',
];

/**
 * Leaves out drafts, along with everything the early screen would have taken from them. A draft can
 * neither clear a lead nor reject it, whoever or whatever wrote it. A reading by fixed rules is no
 * draft while the same rules give it again for the same text.
 */
function checkedOnly(input: EvaluateInput, ruleset: EvaluationRuleset): EvaluateInput {
  const texts = new Map(
    input.sources.flatMap((s) =>
      s.observations.flatMap((o) => (o.kind === 'capture' ? [[o.snapshot_id, o] as const] : [])),
    ),
  );
  const reader = since(ruleset, 8)
    ? FORMS_READER
    : ruleset === 'evaluation/5'
      ? 'posting-forms/1'
      : 'posting-forms/2';
  const counts = (id: string, x: Extraction) => {
    const o = texts.get(id);
    // Only what an interface returned starts with its title, as the rules expect.
    return (
      x.reviewed ||
      (since(ruleset, 5) &&
        o?.method === 'api' &&
        provenanceOf(o.text, x, reader) === 'machine_validated')
    );
  };
  const drafts = Object.entries(input.extractions).flatMap(([id, x]) =>
    counts(id, x) ? [] : [id],
  );
  if (!drafts.length) return input;
  return {
    ...input,
    extractions: Object.fromEntries(
      Object.entries(input.extractions).filter(([id]) => !drafts.includes(id)),
    ),
    unchecked: [...(input.unchecked ?? []), ...drafts],
    sources: input.sources.map((s) => ({
      ...s,
      observations: s.observations.map((o) =>
        o.kind === 'capture' && drafts.includes(o.snapshot_id) ? toCapture(o, EMPTY_READING) : o,
      ),
    })),
  };
}

/**
 * Adds what a model read to what the rules read in the same text. Runs after drafts were left out,
 * so it never stands beside the owner's own facts, or beside a reading that does not count.
 *
 * Only for the text that an interface returned last. An earlier one is what the posting used to say,
 * so however well it was read, it does not stand against the newer one.
 */
function withSemantic(input: EvaluateInput, ruleset: EvaluationRuleset): EvaluateInput {
  const extractions = { ...input.extractions };
  const sources = input.sources.map((s) => ({
    ...s,
    observations: s.observations.map((o) => {
      if (o.kind !== 'capture') return o;
      const [rules, model] = [extractions[o.snapshot_id], input.semantic?.[o.snapshot_id]];
      if (!rules || rules.reviewed) return o;
      const later = s.observations.findLast((q) => q.kind === 'capture' && q.method === 'api');
      const old = o.method === 'api' && later !== o;
      if (!old && !(model && semanticHolds(o.text, model))) return o;
      const x = old
        ? { ...rules, completeness: 'partial' as const }
        : together(o.text, rules, model!, since(ruleset, 11));
      extractions[o.snapshot_id] = x;
      return toCapture(o, x, new Map(), ruleset);
    }),
  }));
  return { ...input, extractions, sources };
}

/** `ruleset` is only given to compute a saved evaluation again. */
export function evaluateLead(
  supplied: EvaluateInput,
  ruleset: EvaluationRuleset = EVALUATION_RULESET,
): EvaluationResult {
  const checked = ruleset === 'evaluation/1' ? supplied : checkedOnly(supplied, ruleset);
  const input = since(ruleset, 9) ? withSemantic(checked, ruleset) : checked;
  const strategy = strategyOf(input.lead);
  const { items, revisions } = input.profile;
  const policy = screeningPolicy(items.preferences, revisions.preferences ?? 'none');
  let decisions = new Map<string, SourceDecision>();
  const missing = policy.ok ? [] : policy.missing;
  const known = policy.ok ? policy.policy : policy.known;
  if (known) {
    const { type, variant, engagement } = input.lead;
    const screened = screenVacancy({
      schema: SCREENING_SCHEMA,
      policy: known,
      opportunity: { type, variant, engagement },
      sources: input.sources,
    });
    if (!screened.ok) throw new EvaluationInputError(screened.issues);
    decisions = new Map(screened.decisions.map((d) => [d.source_id, d]));
  }
  const places = new Map<string, NonNullable<EvaluationResult['priority']['place']>>();
  const sources = [...input.sources]
    .sort((a, b) => (a.source_id < b.source_id ? -1 : 1))
    .map((s) =>
      evaluateSource(
        input,
        s,
        decisions.get(s.source_id) ?? null,
        strategy,
        missing,
        ruleset,
        places,
      ),
    );
  compareSources(input, sources, ruleset);

  let chosen = sources.reduce((a, b) => (ACTION_RANK[b.action] > ACTION_RANK[a.action] ? b : a));
  let { action, review } = chosen;
  // A listing may only be cleared if no other listing of the same job proved a role exclusion.
  // It is recorded while other points are open too, so settling those cannot clear it.
  if (action !== 'reject' && sources.some((s) => s !== chosen && blocksRole(s))) {
    [action, review] = ['review', 'investigate'];
    chosen = {
      ...chosen,
      findings: [
        ...chosen.findings,
        {
          dimension: 'evidence',
          code: 'sources_disagree',
          effect: 'investigate',
          scope: 'role',
          subject: null,
          ref: null,
          evidence: [],
          profile_ids: [],
        },
      ],
      action,
      review,
    };
    sources[sources.findIndex((s) => s.source_id === chosen.source_id)] = chosen;
  }
  const open = chosen.findings.filter((f) => f.effect === 'investigate' || f.effect === 'verify');
  const ask =
    action === 'reject'
      ? undefined
      : ASKABLE.map((code) => open.find((f) => f.code === code)).find((f) => f !== undefined);
  return {
    schema: EVALUATION_SCHEMA,
    ruleset,
    strategy,
    action,
    review,
    source_id: chosen.source_id,
    sources,
    duplicate: input.duplicate,
    priority: prioritize(input, chosen, strategy, places.get(chosen.source_id), ruleset),
    question: ask ? { code: ask.code, subject: ask.subject } : null,
    missing_approvals: missingApprovals(revisions),
  };
}
