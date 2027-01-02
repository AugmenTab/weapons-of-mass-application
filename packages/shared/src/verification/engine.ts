import { createHash } from 'node:crypto';
import type { Effective, EvaluationResult } from '../evaluation';
import type { PrincipleItem, SectionItems } from '../owner-profile/contract';
import { nameKey } from '../owner-profile/rules';
import {
  assess,
  identified,
  staleFrom,
  type Assessment,
  type Dossier,
  type Standard,
} from '../research';
import type { SourceRole } from '../screening/vocabulary';
import {
  boardAddress,
  namesPosting,
  namesTenant,
  otherPosting,
  onDomain,
  postingOf,
  postingsConflict,
  tenantOf,
} from './address';
import { MAX_AGE, type Check, type Topic } from './contract';
import {
  DECISION_RULESET,
  DECISION_SCHEMA,
  type CheckState,
  type Decision,
  type Outcome,
  type SourceVerification,
  type VerificationFinding,
} from './result';

/**
 * Decides what is verified, from records the owner made and the evidence they quote. Pure: no
 * clock, network, model or storage. Eligibility comes in as a finished answer and is never
 * improved here.
 */

export interface EvidenceDoc {
  observation_id: string;
  /** Where the text came from. */
  source_id: string;
  url: string | null;
  /** A listing speaks for itself only. Supporting pages are kept as `evidence`. */
  purpose: 'listing' | 'evidence';
  observed_at: string;
  sha256: string;
  /** The stored text no longer matches its digest, so nothing quoted from it counts. */
  damaged: boolean;
}
export interface RecordedCheck {
  id: string;
  recorded_at: string;
  /** Its place in the order of recording. Two with the same place: nobody knows which came first. */
  order: number;
  check: Check;
}
export interface VerifyInput {
  as_of: string;
  evaluation: Pick<EvaluationResult, 'source_id' | 'duplicate' | 'strategy'> & {
    /** What stands for the lead as a whole, after the owner's decisions. No copy escapes it. */
    lead: Pick<Effective, 'action' | 'review'>;
    /** First day the evaluation could come out differently by itself, such as an expiring waiver. */
    next_change: string | null;
    /** Digest of the texts, readings, profile versions and rules it was made from. */
    basis: string;
    sources: {
      source_id: string;
      action: Effective['action'];
      review: EvaluationResult['review'];
    }[];
  };
  sources: {
    source_id: string;
    role: SourceRole;
    url: string | null;
    opening_id: string | null;
    /** The last look at the listing failed. */
    failed: string | null;
    /** Some of its stored text no longer matches its digest. */
    damaged: boolean;
  }[];
  openings: { id: string; organization_id: string; division: string | null }[];
  organizations: { id: string; domain: string | null }[];
  relations: {
    from_id: string;
    to_id: string;
    kind: string;
    starts: string;
    ends: string | null;
  }[];
  checks: RecordedCheck[];
  evidence: EvidenceDoc[];
  /** Null when the owner has not approved any version of that section. */
  principles: SectionItems['principles'] | null;
  /**
   * Employer research, and the standard the owner switched on for it. Absent while none is: then
   * nothing here looks at research, and decisions are what they were without it.
   */
  research?: {
    standard: Standard;
    dossiers: { organization_id: string; sha256: string; dossier: Dossier }[];
  };
  answers: {
    question_key: string;
    answer: 'accept' | 'exclude';
    decided_on: string;
    expires_on: string | null;
    /** As for a check. */
    order: number;
  }[];
}

type Of<T extends Topic> = RecordedCheck & { check: Extract<Check, { topic: T }> };

const addDays = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const canonical = (v: unknown): string =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(',')}]`
    : v !== null && typeof v === 'object'
      ? `{${Object.entries(v)
          .filter(([, x]) => x !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([k, x]) => `${JSON.stringify(k)}:${canonical(x)}`)
          .join(',')}}`
      : JSON.stringify(v);
const uniq = <T>(list: T[]) => [...new Set(list)];

const TERMS_NEEDED = [
  'fees',
  'upfront_payment',
  'approval_discretion',
  'disputes',
  'automation',
  'confidentiality',
  'ip_assignment',
  'data_destination',
  'account_restrictions',
  'sample_authorization',
] as const;

interface Placed<R> {
  r: R;
  at: string;
}
/** Keeps the newest under a key, or all of them where nobody knows which is. Takes oldest first. */
function keep<R>(by: Map<string, Placed<R>[]>, key: string, r: R, at: string): void {
  const kept = by.get(key);
  if (kept?.[0]!.at === at) kept.push({ r, at });
  else by.set(key, [{ r, at }]);
}
const records = <R>(by: Map<string, Placed<R>[]>): R[] => [...by.values()].flat().map((p) => p.r);

class Verifier {
  readonly docs: Map<string, EvidenceDoc>;
  /** Expiry of every record an outcome leaned on, and the start of every one still to come. */
  readonly expiries: string[] = [];
  /** Records that contradict one whose place nobody knows. */
  readonly unordered = new Set<string>();
  /** For a newest record, the first of those that may as well be the newest. */
  private readonly group = new Map<string, string>();
  /** Current records whose evidence is damaged, for the source being verified. */
  damaged = new Set<string>();
  constructor(readonly input: VerifyInput) {
    this.docs = new Map(input.evidence.map((d) => [d.observation_id, d]));
  }
  docsOf(r: RecordedCheck): EvidenceDoc[] {
    return r.check.evidence.map((e) => this.docs.get(e.observation_id)!);
  }
  /** The day the record stops counting: what was entered, or its topic's limit if sooner. */
  until(r: RecordedCheck): string {
    const seen = this.docsOf(r)
      .map((d) => d.observed_at.slice(0, 10))
      .sort()[0]!;
    const limits = [r.check.expires_on, addDays(seen, MAX_AGE[r.check.topic])];
    if (r.check.effective_until) limits.push(r.check.effective_until);
    return limits.sort()[0]!;
  }
  live = (r: RecordedCheck) => this.until(r) > this.input.as_of;
  intact(r: RecordedCheck): boolean {
    if (!this.docsOf(r).some((d) => d.damaged)) return true;
    this.damaged.add(r.id);
    return false;
  }
  /** Records in effect today, oldest first. One that starts later ends the decision that day. */
  inEffect<T extends Topic>(
    topic: T,
    about: (c: Extract<Check, { topic: T }>) => boolean,
  ): { r: Of<T>; from: string; at: string }[] {
    const at = (r: RecordedCheck) =>
      `${this.docsOf(r)
        .map((d) => d.observed_at)
        .sort()
        .at(-1)}|${String(r.order).padStart(12, '0')}`;
    return this.input.checks
      .filter((r): r is Of<T> => {
        if (r.check.topic !== topic || !about(r.check as Extract<Check, { topic: T }>))
          return false;
        const starts = r.check.effective_from;
        if (!starts || starts <= this.input.as_of) return true;
        this.expiries.push(starts);
        return false;
      })
      .sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0))
      .map((r) => ({
        r,
        from: uniq(this.docsOf(r).map((d) => d.source_id))
          .sort()
          .join('+'),
        at: at(r),
      }));
  }
  /**
   * The newest record of each evidence source. Corrections replace only their own source. Where
   * nobody knows which of several came last, all of them count, so they have to agree.
   */
  newest<T extends Topic>(topic: T, about: (c: Extract<Check, { topic: T }>) => boolean): Of<T>[] {
    const by = new Map<string, Placed<Of<T>>[]>();
    for (const { r, from, at } of this.inEffect(topic, about)) keep(by, from, r, at);
    for (const group of by.values())
      for (const { r } of group) this.group.set(r.id, group[0]!.r.id);
    const out = records(by).sort((a, b) => (a.id < b.id ? -1 : 1));
    // Asked of every one, so damage is reported even where the record would have changed nothing.
    for (const r of out) this.intact(r);
    return out;
  }
  /**
   * What the usable records agree on. `usable` says whether the evidence comes from somebody who
   * can know, and `knows` the same for a record that speaks against: one page that can know is
   * enough, whatever else it quotes. Records that cannot be used are still named in the finding.
   */
  settle<T extends Topic>(
    all: Of<T>[],
    usable: (r: Of<T>) => boolean,
    says: (r: Of<T>) => string,
    knows: (r: Of<T>) => boolean = usable,
  ) {
    const against = (r: Of<T>) => 'says' in r.check && !CLEARING.has(r.check.says);
    const fit = all.filter(
      (r) => r.check.confidence !== 'low' && this.intact(r) && (against(r) ? knows(r) : usable(r)),
    );
    const live = fit.filter((r) => this.until(r) > this.input.as_of);
    const values = uniq(live.map(says));
    const ids = all.map((r) => r.id);
    // Where nobody knows which came last, it must not matter. A weak or expired one may be the last
    // as well, so this is asked before any of them is put aside.
    const counts = (r: Of<T>) => (live.includes(r) ? `says ${says(r)}` : 'nothing');
    const heard = new Map<string, string>();
    for (const r of all) {
      const g = this.group.get(r.id) ?? r.id;
      if ((heard.get(g) ?? counts(r)) !== counts(r))
        return { state: 'conflicting' as const, value: null, live, ids, doubt: true };
      heard.set(g, counts(r));
    }
    if (values.length > 1)
      return { state: 'conflicting' as const, value: null, live, ids, doubt: true };
    // A weak or expired "no" from somebody who can know stays open until something newer clears it.
    const seen = (r: Of<T>) =>
      this.docsOf(r)
        .map((d) => d.observed_at)
        .sort()
        .at(-1)!;
    const cleared = live
      .filter((r) => !against(r))
      .map(seen)
      .sort()
      .at(-1);
    const doubts = all.filter(
      (r) =>
        against(r) &&
        this.intact(r) &&
        knows(r) &&
        !live.includes(r) &&
        (cleared === undefined || seen(r) >= cleared),
    );
    if (doubts.length && !live.some(against)) {
      const state = doubts.some(this.live) ? ('unverified' as const) : ('stale' as const);
      return { state, value: null, live, ids, doubt: true };
    }
    if (values.length === 1) {
      this.expiries.push(live.map((r) => this.until(r)).sort()[0]!);
      return { state: 'verified' as const, value: values[0]!, live, ids, doubt: false };
    }
    const state: 'stale' | 'unverified' = fit.length ? 'stale' : 'unverified';
    return { state, value: null, live, ids, doubt: false };
  }
  questionKey(of: Record<string, unknown>, records: RecordedCheck[]): string {
    // Every version that may be the newest belongs to the question. The same recorded twice is one.
    const versions = records
      .map((r) => ({
        check: {
          ...r.check,
          evidence: r.check.evidence.map((e) => ({
            sha256: this.docs.get(e.observation_id)!.sha256,
            quote: e.quote,
          })),
        },
      }))
      .map(canonical)
      .sort();
    const evidence = uniq(versions);
    return createHash('sha256')
      .update(canonical({ ...of, evidence }))
      .digest('hex');
  }
  answer(key: string) {
    const { as_of } = this.input;
    const given = this.input.answers.filter((a) => a.question_key === key && a.decided_on <= as_of);
    // The last one counts, even if it is over by now: its end brings no earlier answer back.
    const place = Math.max(...given.map((a) => a.order));
    const last = given.filter((a) => a.order === place);
    if (last.some((a) => a.expires_on && a.expires_on <= as_of)) return undefined;
    // Two answers nobody can put in order settle nothing, unless they say the same.
    if (uniq(last.map((a) => a.answer)).length !== 1) return undefined;
    for (const a of last) if (a.expires_on) this.expiries.push(a.expires_on);
    return last[0]!.answer;
  }
}

/** What each kind of record has to say to count in favor. Anything else speaks against. */
const CLEARING = new Set<string>([
  'confirmed',
  'endorsed',
  'listed',
  'open',
  'authorized',
  'available',
  'verified',
  'acceptable',
  'not_applicable',
]);

type Add = (
  topic: VerificationFinding['topic'],
  code: string,
  effect: VerificationFinding['effect'],
  more?: Partial<Pick<VerificationFinding, 'subject' | 'check_ids' | 'profile_ids'>>,
) => void;

/** Only the owner can settle it, once per policy, scope and evidence version. */
function ask(
  v: Verifier,
  out: VerificationFinding[],
  f: Pick<VerificationFinding, 'topic' | 'code' | 'subject' | 'check_ids' | 'profile_ids'>,
  scope: Record<string, unknown>,
  records: RecordedCheck[],
) {
  const question_key = v.questionKey(
    { topic: f.topic, code: f.code, subject: f.subject, ...scope },
    records,
  );
  const said = v.answer(question_key);
  const effect = said === 'accept' ? 'note' : said === 'exclude' ? 'reject' : 'owner_choice';
  out.push({ ...f, effect, question_key });
}

const INCIDENTAL = ['incidental_customer', 'geography'];
type Conduct = Of<'conduct'>;
/** Whether it makes a difference which of two records about one unit came last. */
const orderMatters = (v: Verifier, a: Conduct, b: Conduct): boolean => {
  const means = (r: Conduct) => {
    const { period, role_opening_id, role_contributes, confidence } = r.check;
    return canonical([
      [period, role_opening_id, role_contributes, confidence],
      [v.live(r), v.intact(r)],
    ]);
  };
  return a.check.relation === b.check.relation
    ? means(a) !== means(b)
    : [a, b].some((r) => ['none_found', 'unclear'].includes(r.check.relation));
};
/** What a finding quotes, so that an answer to it holds for these words and no others. */
const quoted = (d: Dossier, a: Assessment) =>
  a.reasons.map((r) => ({
    code: r.code,
    words: r.statements.map((i) => {
      const s = d.statements[i]!;
      return [d.sources.find((x) => x.id === s.source)!.url, s.quote, s.field, s.connection];
    }),
  }));

/** What research adds for one principle. The owner's own records are never set aside by it. */
function researched(
  v: Verifier,
  out: VerificationFinding[],
  opening: VerifyInput['openings'][number],
  p: PrincipleItem,
  /** What the records on file came to, and whether there are any. */
  recorded: CheckState | null,
): CheckState | null {
  const { research, as_of } = v.input;
  const mine = research?.dossiers.find((d) => d.organization_id === opening.organization_id);
  if (!research || !mine) return null;
  const a = assess(mine.dossier, research.standard, p, opening.division, as_of);
  const f = { topic: 'conduct' as const, subject: p.category, check_ids: [], profile_ids: [p.id] };
  const add = (code: string, effect: VerificationFinding['effect']) =>
    out.push({ ...f, code, effect, question_key: null });
  if (recorded !== null) {
    // Records decide. Research that found something else reopens the matter, and clears nothing.
    if (recorded === 'verified' && a.result !== 'adequate' && a.result !== 'insufficient') {
      add('research_disagrees', 'investigate');
      return 'conflicting';
    }
    return null;
  }
  if (a.result !== 'insufficient') v.expiries.push(a.until);
  switch (a.result) {
    case 'violation':
      add('research_violation', 'reject');
      return 'negative';
    case 'contradictory':
      add('research_contradictory', 'investigate');
      return 'conflicting';
    case 'insufficient':
      add('research_insufficient', 'investigate');
      return 'unverified';
    case 'adequate':
      add('research_adequate', 'note');
      return 'verified';
    case 'ambiguous': {
      // Asked once there is nothing left to read that could answer it.
      if (a.missing.length) {
        add('research_unfinished', 'investigate');
        return 'unverified';
      }
      const scope = {
        principle: { category: p.category, rules: p.rules, label: p.label },
        organization: opening.organization_id,
        division: opening.division,
        opening: opening.id,
        research: quoted(mine.dossier, a),
      };
      ask(v, out, { ...f, code: 'research_ambiguous' }, scope, []);
      return 'negative';
    }
  }
}
const sameUnit = (a: string | null, b: string | null) =>
  a !== null && b !== null && nameKey(a) === nameKey(b);

/**
 * What is on record about one organization and category, after corrections. A record corrects only
 * the same source on the same unit and connection. Finding nothing takes back what that source said
 * about that unit, and only when it could clear somebody by itself. Records whose order nobody knows
 * take nothing back from each other, and where the order would matter they are marked.
 */
function conductRecords(
  v: Verifier,
  organization: string,
  category: string,
  clears: (r: Conduct) => boolean,
): Conduct[] {
  const by = new Map<string, Map<string, Placed<Conduct>[]>>();
  const about = (c: Conduct['check']) =>
    c.category === category && c.organization_id === organization;
  for (const { r, from, at } of v.inEffect('conduct', about)) {
    const unit = JSON.stringify([from, r.check.division && nameKey(r.check.division)]);
    const kept = by.get(unit) ?? new Map<string, Placed<Conduct>[]>();
    by.set(unit, kept);
    const replaced =
      r.check.relation !== 'none_found'
        ? ['none_found', 'unclear']
        : clears(r)
          ? [...kept.keys()]
          : [];
    for (const k of replaced) if (kept.get(k)?.every((q) => q.at < at)) kept.delete(k);
    // Marked for good: what comes later may replace only one of the two.
    for (const q of [...kept.values()].flat())
      if (q.at === at && orderMatters(v, q.r, r)) v.unordered.add(q.r.id).add(r.id);
    keep(kept, r.check.relation, r, at);
  }
  const out = [...by.values()].flatMap(records);
  for (const r of out) v.intact(r);
  return out.sort((a, b) => (a.id < b.id ? -1 : 1));
}

function conduct(
  v: Verifier,
  out: VerificationFinding[],
  opening: VerifyInput['openings'][number],
  attributable: (r: RecordedCheck) => boolean,
): CheckState {
  const { input } = v;
  const org = opening.organization_id;
  if (!input.principles) {
    out.push({
      topic: 'conduct',
      code: 'principles_not_approved',
      effect: 'owner_choice',
      subject: null,
      check_ids: [],
      profile_ids: [],
      question_key: null,
    });
    return 'unverified';
  }
  const related = input.relations.flatMap((r) =>
    r.from_id === org ? [{ id: r.to_id, r }] : r.to_id === org ? [{ id: r.from_id, r }] : [],
  );
  /** Strong enough to say something by itself: sure, current, undamaged and not a listing's word. */
  const solid = (r: Conduct) =>
    r.check.confidence !== 'low' && v.live(r) && v.intact(r) && attributable(r);
  const states: CheckState[] = [];
  for (const p of input.principles.filter((q): q is PrincipleItem => q.state === 'stated')) {
    const base = { topic: 'conduct' as const, subject: p.category, profile_ids: [p.id] };
    const mine = conductRecords(v, org, p.category, solid).filter(
      (r) => !r.check.division || !opening.division || sameUnit(r.check.division, opening.division),
    );
    // Weak and expired ones too: each may be the last word of its source. Only a later one settles it.
    const unknown = mine.filter((r) => v.unordered.has(r.id));
    const live = mine.filter((r) => v.live(r) && v.intact(r) && !unknown.includes(r));
    for (const r of live) v.expiries.push(v.until(r));
    const policy = {
      principle: { category: p.category, rules: p.rules, label: p.label },
      organization: org,
      division: opening.division,
      // An answer about one role is no answer about the next one there.
      opening: opening.id,
    };
    const settled = (
      code: string,
      effect: VerificationFinding['effect'],
      records: RecordedCheck[],
    ) =>
      out.push({ ...base, code, effect, check_ids: records.map((r) => r.id), question_key: null });

    // Something about a parent, a successor or an earlier name is shown, and never carried over.
    for (const { id, r } of related) {
      const theirs = conductRecords(v, id, p.category, solid).filter(
        (q) => !['none_found', ...INCIDENTAL].includes(q.check.relation),
      );
      if (!theirs.length) continue;
      const open = theirs.filter((q) => v.unordered.has(q.id));
      if (open.length) {
        states.push('conflicting');
        settled('conduct_conflicting', 'investigate', open);
        continue;
      }
      const over = r.ends !== null && (r.ends === 'unknown' || r.ends <= input.as_of);
      if (!over && r.ends !== null) v.expiries.push(`${r.ends}-01-01`.slice(0, 10));
      states.push('unverified');
      ask(
        v,
        out,
        {
          ...base,
          code: over ? 'continuity_unclear' : 'related_organization',
          check_ids: theirs.map((q) => q.id),
        },
        { ...policy, relation: r },
        theirs,
      );
    }
    if (unknown.length) {
      states.push('conflicting');
      settled('conduct_conflicting', 'investigate', unknown);
      if (!live.length) continue;
    }
    if (!live.length) {
      const instead = mine.length ? null : researched(v, out, opening, p, null);
      if (instead) {
        states.push(instead);
        continue;
      }
      states.push(mine.length ? 'stale' : 'unverified');
      settled(mine.length ? 'conduct_stale' : 'conduct_not_checked', 'investigate', mine);
      continue;
    }
    // An answer is about all that may be the last word, not only about what is certain.
    const asked = [...live, ...unknown];
    const found = live.filter((r) => r.check.relation !== 'none_found');
    // A clean look at one unit clears that unit. It says nothing about the rest, or an unknown one.
    const covers = (r: Conduct) =>
      !r.check.division || sameUnit(r.check.division, opening.division);
    const clean = live.filter((r) => r.check.relation === 'none_found' && solid(r));
    const clears = clean.filter(covers);
    // One that may be the last word of its source is enough to disagree, and not enough to clear.
    const mayClear = unknown.some(
      (r) => r.check.relation === 'none_found' && solid(r) && covers(r),
    );
    const incidental = (r: Conduct) => INCIDENTAL.includes(r.check.relation);
    // Clearing somebody takes more than a weak impression, or a listing that does not mention it.
    if (found.every(incidental) && ![...clears, ...found].some((r) => solid(r) && covers(r))) {
      states.push('unverified');
      settled(clean.length ? 'conduct_other_division' : 'conduct_unverified', 'investigate', live);
      continue;
    }
    if (!found.length) {
      states.push('verified');
      settled('nothing_found', 'note', clears);
      const other = researched(v, out, opening, p, 'verified');
      if (other) states.push(other);
      continue;
    }
    for (const r of found) {
      const { relation, period, division } = r.check;
      // Judged for this opening and unit and no other, by the newest word of each source on the unit
      // and on the whole. Only one about today that is strong enough to say something by itself
      // counts, and those have to agree.
      const said = new Map<string, Placed<Conduct>[]>();
      for (const { r: q, from, at } of v.inEffect(
        'conduct',
        (c) =>
          c.organization_id === org &&
          c.category === p.category &&
          c.relation === relation &&
          c.role_opening_id === opening.id &&
          (!c.division || sameUnit(c.division, opening.division)),
      ))
        keep(said, JSON.stringify([from, !!q.check.division]), q, at);
      const words = records(said).filter(
        (q) => solid(q) && q.check.period === 'current' && q.check.role_contributes !== 'unknown',
      );
      const contributes =
        words.length > 0 &&
        words.every((q) => q.check.role_contributes === 'yes' && !v.unordered.has(q.id));
      const stance = p.rules.find((q) => q.relation === relation)?.stance;
      const question = (code: string, records: Conduct[] = asked) => {
        // The same records in a known order are another question.
        const scope = records.some((q) => v.unordered.has(q.id))
          ? { ...policy, order: 'unknown' }
          : policy;
        ask(v, out, { ...base, code, check_ids: records.map((q) => q.id) }, scope, records);
      };
      if (
        relation === 'geography' ||
        (relation === 'incidental_customer' && stance !== 'exclude')
      ) {
        // Being near something, or selling to somebody who does it, is not the organization's act.
        settled('incidental', 'note', [r]);
        states.push('verified');
        continue;
      }
      states.push('negative');
      if (relation === 'unclear') question('connection_unclear');
      else if (clears.length || mayClear) question('evidence_disagrees');
      else if (division && !opening.division) question('division_unknown');
      else if (period !== 'current')
        question(period === 'unresolved' ? 'period_unclear' : 'no_longer_current');
      else if (stance === 'accept') settled('accepted_by_rule', 'note', [r]);
      else if (stance !== 'exclude') question(stance ? 'your_rule_asks' : 'no_rule_for_relation');
      else if (!attributable(r) || r.check.confidence === 'low')
        question('needs_independent_evidence');
      else if (INCIDENTAL.includes(relation)) question('incidental_but_excluded');
      else if (relation === 'own_activity') settled('excluded_by_rule', 'reject', [r]);
      else if (!contributes) question('role_contribution', uniq([...asked, ...words]));
      else {
        for (const q of words) v.expiries.push(v.until(q));
        settled('excluded_by_rule', 'reject', uniq([r, ...words]));
      }
    }
  }
  const order: CheckState[] = ['negative', 'conflicting', 'stale', 'unverified'];
  return states.length ? (order.find((s) => states.includes(s)) ?? 'verified') : 'not_needed';
}

function verifySource(
  v: Verifier,
  source: VerifyInput['sources'][number],
  intermediaries: Set<string>,
): SourceVerification & { destination: string | null } {
  const { input } = v;
  v.damaged = new Set();
  const findings: VerificationFinding[] = [];
  const states: SourceVerification['states'] = {};
  const add: Add = (topic, code, effect, more = {}) =>
    findings.push({
      topic,
      code,
      effect,
      subject: null,
      check_ids: [],
      profile_ids: [],
      question_key: null,
      ...more,
    });
  const { lead } = input.evaluation;
  const ev = input.evaluation.sources.find((s) => s.source_id === source.source_id);
  const done = (
    may_collect: boolean,
    skipped: SourceVerification['skipped'],
    destination: string | null = null,
  ) => {
    const has = (e: VerificationFinding['effect']) => findings.some((f) => f.effect === e);
    const [outcome, review]: [Outcome, SourceVerification['review']] = has('reject')
      ? ['reject', null]
      : has('closed')
        ? ['closed', null]
        : has('investigate')
          ? ['review', 'investigate']
          : has('owner_choice')
            ? ['review', 'owner_choice']
            : [has('hold') ? 'hold' : 'verified', null];
    return {
      source_id: source.source_id,
      outcome,
      review,
      may_collect,
      states,
      findings,
      skipped,
      destination,
    };
  };
  const skip = (because: string) =>
    [
      'organization_and_conduct',
      'authority_and_route',
      'vacancy_is_open',
      'application_burden',
    ].map((check) => ({ check, because }));

  // The owner skips a lead, never one copy of it.
  const skipped =
    lead.action === 'skipped' || input.evaluation.sources.some((s) => s.action === 'skipped');
  const out = skipped || lead.action === 'reject' || ev?.action === 'reject';
  if (!ev || out) {
    add(
      'eligibility',
      skipped ? 'skipped_by_owner' : out ? 'not_eligible' : 'no_evidence',
      out ? 'reject' : 'investigate',
    );
    return done(
      false,
      skip(
        out
          ? 'This listing is already excluded. Nothing more was looked at.'
          : 'There is no text for this source.',
      ),
    );
  }
  const kind = (review: SourceVerification['review']) =>
    review === 'owner_choice' ? 'owner_choice' : 'investigate';
  if (ev.action === 'review') add('eligibility', 'eligibility_open', kind(ev.review));
  // Another copy of this job proved a reason against it, or is still open. A better copy of the
  // same job does not settle that.
  else if (lead.action === 'review') add('eligibility', 'lead_not_settled', kind(lead.review));
  if (source.damaged) add('listing', 'text_damaged', 'investigate');
  const opening = input.openings.find((o) => o.id === source.opening_id);
  if (!opening) {
    add('link', 'opening_not_linked', 'investigate');
    return done(false, skip('Say which organization and opening this listing is about first.'));
  }
  const org = input.organizations.find((o) => o.id === opening.organization_id)!;
  const own = (url: string | null) => onDomain(url, org.domain);
  const ownDocs = (r: RecordedCheck) => v.docsOf(r).every((d) => own(d.url));
  const ownDoc = (r: RecordedCheck) => v.docsOf(r).some((d) => own(d.url));
  const simple = <T extends Topic>(
    topic: T,
    s: ReturnType<typeof v.settle>,
    good: string,
    more = {},
  ) => {
    states[topic] = s.state === 'verified' && s.value !== good ? 'negative' : s.state;
    if (s.state === 'verified' && s.value === good) return true;
    if (s.state !== 'verified')
      add(topic, `${topic}_${s.state}`, 'investigate', { check_ids: s.ids, ...more });
    return false;
  };

  const listing = source.url && tenantOf(source.url);
  const brokers = new Set(
    input.sources.flatMap((s) =>
      intermediaries.has(s.source_id) && s.url ? [tenantOf(s.url)] : [],
    ),
  );
  /** A page somebody other than the publisher of this listing, or a broker, put up. */
  const apart = (d: EvidenceDoc) => {
    const tenant = d.url && tenantOf(d.url);
    return (
      d.purpose === 'evidence' &&
      !!tenant &&
      tenant !== listing &&
      !brokers.has(tenant) &&
      !(own(d.url) && own(source.url))
    );
  };
  /** The employer's site and its board pages are its own word, whichever listing is judged. */
  const independent = (d: EvidenceDoc) =>
    apart(d) && !own(d.url) && !boardAddress(d.url!) && !intermediaries.has(d.source_id);
  // Nobody vouches for themselves: not in a listing, on their own site or on a job board.
  const identity = v.settle(
    v.newest('identity', (c) => c.organization_id === org.id),
    (r) => v.docsOf(r).some(independent),
    (r) => r.check.says,
    (r) => v.docsOf(r).some(apart),
  );
  const studied = input.research?.dossiers.find((d) => d.organization_id === org.id);
  if (
    !identity.ids.length &&
    studied &&
    studied.dossier.employer.domain === org.domain &&
    input.research!.standard.readers.includes(studied.dossier.reader) &&
    input.as_of >= studied.dossier.as_of &&
    input.as_of < staleFrom(studied.dossier, input.research!.standard) &&
    identified(studied.dossier)
  ) {
    // Nobody recorded anything about who this is. Somebody else's page names it and its domain.
    v.expiries.push(staleFrom(studied.dossier, input.research!.standard));
    states.identity = 'verified';
    add('identity', 'research_identity', 'note');
  } else if (!simple('identity', identity, 'confirmed') && identity.value) {
    add('identity', 'identity_doubtful', 'investigate', { check_ids: identity.ids });
  }

  const boards = new Map<string, ReturnType<typeof v.settle>>();
  /** A board counts once the employer's own site links to exactly that tenant. */
  const endorsement = (url: string | null) => {
    const tenant = url && tenantOf(url);
    if (!tenant) return null;
    if (!boards.has(tenant)) {
      boards.set(
        tenant,
        v.settle(
          v.newest('board', (c) => c.organization_id === org.id && c.tenant === tenant),
          (r) => ownDocs(r) && r.check.evidence.some((e) => namesTenant(e.quote, tenant)),
          (r) => r.check.says,
          ownDoc,
        ),
      );
    }
    return boards.get(tenant)!;
  };
  const jobs = new Map<string, ReturnType<typeof v.settle>>();
  /**
   * Without that, a link on the employer's own site to one posting vouches for this posting alone:
   * same provider, region, board and number, for the opening it was recorded for.
   */
  const jobLink = (posting: string) => {
    if (!jobs.has(posting)) {
      jobs.set(
        posting,
        v.settle(
          v.newest('job', (c) => c.opening_id === opening.id && c.posting === posting),
          (r) => ownDocs(r) && r.check.evidence.some((e) => namesPosting(e.quote, posting)),
          (r) => r.check.says,
          ownDoc,
        ),
      );
    }
    return jobs.get(posting)!;
  };
  const listedJob = (url: string | null): boolean => {
    const posting = url && postingOf(url);
    if (!posting) return false;
    // A site that disowns the board, or contradicts itself about it, vouches for nothing there.
    const b = endorsement(url);
    if (b && (b.value === 'denied' || b.doubt)) return false;
    return jobLink(posting).value === 'listed';
  };
  /** Its own site speaks against this one posting, whatever it says about the board. */
  const disowned = (url: string | null) => {
    const posting = url && postingOf(url);
    const j = posting ? jobLink(posting) : null;
    return j !== null && (j.value === 'denied' || j.doubt);
  };
  const official = (url: string | null) =>
    own(url) || (!disowned(url) && (endorsement(url)?.value === 'endorsed' || listedJob(url)));
  /** A page of the board speaks for that one posting where the words themselves link to it. */
  const speaks = (r: RecordedCheck) =>
    r.check.evidence.map((e) => {
      const { url } = v.docs.get(e.observation_id)!;
      const posting = source.url && postingOf(source.url);
      return (
        official(url) ||
        (!!url &&
          !!posting &&
          tenantOf(url) === tenantOf(source.url!) &&
          (postingOf(url) ?? posting) === posting &&
          namesPosting(e.quote, posting) &&
          listedJob(source.url))
      );
    });
  const officialDocs = (r: RecordedCheck) => speaks(r).every(Boolean);
  const officialDoc = (r: RecordedCheck) => speaks(r).some(Boolean);

  /** Somebody who can know said it: the employer, or a page apart from every listing and broker. */
  const attributable = (r: RecordedCheck) =>
    v.docsOf(r).some((d) => {
      const tenant = d.url && tenantOf(d.url);
      if (!tenant || intermediaries.has(d.source_id) || brokers.has(tenant)) return false;
      return (
        d.purpose === 'evidence' ||
        (r.check.topic === 'conduct' && r.check.relation !== 'none_found' && official(d.url))
      );
    });

  const intermediary = intermediaries.has(source.source_id);
  const direct = !intermediary && official(source.url);
  let submit = direct;
  if (direct && listedJob(source.url) && endorsement(source.url)?.value !== 'endorsed') {
    states.board = 'not_needed';
    states.job = 'verified';
  } else if (direct) states.board = own(source.url) ? 'not_needed' : 'verified';
  else if (!intermediary && disowned(source.url)) {
    states.job = 'negative';
    add('job', 'job_denied', 'investigate', { check_ids: jobLink(postingOf(source.url!)!).ids });
  } else if (!intermediary) {
    const b = endorsement(source.url);
    states.board = b?.value === 'denied' ? 'negative' : (b?.state ?? 'unverified');
    add('board', b?.value === 'denied' ? 'board_denied' : `board_${states.board}`, 'investigate', {
      subject: listing,
      check_ids: b?.ids ?? [],
    });
  } else {
    const a = v.settle(
      v.newest('authority', (c) => c.source_id === source.source_id),
      ownDocs,
      (r) => r.check.says,
      ownDoc,
    );
    submit = simple('authority', a, 'authorized');
    if (!submit && a.value) {
      add(
        'authority',
        a.value === 'refused' ? 'authority_refused' : 'authority_unclear',
        'investigate',
        { check_ids: a.ids },
      );
    }
  }
  // What the employer says about working remotely counts for the opening, whoever lists it. Only a
  // vendor's claim also has to be confirmed; a direct listing is the employer's own word already.
  const remote = v.settle(
    v.newest('remote', (c) => c.opening_id === opening.id),
    officialDocs,
    (q) => q.check.says,
    officialDoc,
  );
  if (intermediary || remote.value || remote.doubt) {
    if (!simple('remote', remote, 'confirmed') && remote.value) {
      add(
        'remote',
        remote.value === 'refuted' ? 'remote_refuted' : 'remote_unclear',
        'investigate',
        { check_ids: remote.ids },
      );
    }
  }

  const vacancy = v.settle(
    v.newest('vacancy', (c) => c.opening_id === opening.id),
    officialDocs,
    (r) => r.check.says,
    officialDoc,
  );
  if (!simple('vacancy', vacancy, 'open') && vacancy.value) {
    const closed = vacancy.value === 'closed';
    add(
      'vacancy',
      closed ? 'vacancy_closed' : 'vacancy_unclear',
      closed ? 'closed' : 'investigate',
      { check_ids: vacancy.ids },
    );
  }
  // A listing that cannot be opened is not the same as an application form that is down.
  if (source.failed)
    add('listing', 'listing_unavailable', 'investigate', { subject: source.failed });

  const route = v.settle(
    v.newest('route', (c) => c.opening_id === opening.id),
    officialDocs,
    (r) => `${r.check.says} ${r.check.url}`,
    officialDoc,
  );
  // Every address the employer itself lists this opening under has to agree with the route. A copy
  // without a number cannot clear what a numbered one contradicts.
  const listed = input.sources.flatMap((s) =>
    s.url && s.opening_id === opening.id && !intermediaries.has(s.source_id) && official(s.url)
      ? [s.url]
      : [],
  );
  // Listings that contradict each other are not one opening, whatever the route says.
  if (postingsConflict(listed)) add('link', 'postings_conflict', 'investigate');
  const [says, url] = route.value?.split(' ') ?? [];
  let destination: string | null = null;
  if (!route.value) simple('route', route, '');
  else if (!official(url!)) {
    states.route = 'unverified';
    add('route', 'destination_unverified', 'investigate', {
      subject: tenantOf(url!),
      check_ids: route.ids,
    });
  } else if ([source.url, ...listed].some((k) => otherPosting(k ?? url!, url!))) {
    states.route = 'unverified';
    add('route', 'destination_other_posting', 'investigate', { check_ids: route.ids });
  } else {
    destination = url!;
    states.route = says === 'available' ? 'verified' : 'negative';
    if (says === 'temporarily_down') add('route', 'route_down', 'hold', { check_ids: route.ids });
    if (says === 'disabled')
      add('route', 'route_disabled', 'investigate', { check_ids: route.ids });
  }

  const burden = v.newest('burden', (c) => c.opening_id === opening.id);
  const b = v.settle(
    burden,
    () => true,
    (r) => canonical([r.check.items, r.check.later_stages]),
  );
  states.burden = b.state;
  if (b.state !== 'verified')
    add('burden', `burden_${b.state}`, 'investigate', { check_ids: b.ids });
  // They agree on what is asked for, but each in its own words, so an answer has to cover them all.
  const agreed = b.state === 'verified' ? b.live : [];
  const check_ids = agreed.map((r) => r.id);
  for (const r of agreed.slice(0, 1)) {
    for (const i of r.check.items) {
      const more = {
        topic: 'burden' as const,
        subject: i.what,
        check_ids,
        profile_ids: [],
      };
      const scope = { opening: opening.id, item: i };
      if (i.obligation === 'unclear') add('burden', 'obligation_unclear', 'investigate', more);
      else if (i.obligation === 'required' && i.what === 'test' && i.paid !== 'yes') {
        ask(
          v,
          findings,
          { ...more, code: i.minutes === null ? 'unbounded_unpaid_test' : 'unpaid_test' },
          scope,
          agreed,
        );
      } else if (i.obligation === 'required') add('burden', 'required_item', 'note', more);
    }
    if (r.check.later_stages === 'unknown')
      add('burden', 'later_stages_unknown', 'note', { check_ids });
  }

  if (input.evaluation.strategy !== 'primary' && input.evaluation.strategy !== 'supplemental') {
    const payer = v.settle(
      v.newest('payer', (c) => c.organization_id === org.id),
      (r) => v.docsOf(r).some(apart),
      (r) => r.check.says,
    );
    if (!simple('payer', payer, 'verified') && payer.value) {
      add('payer', 'payer_unverifiable', 'investigate', { check_ids: payer.ids });
    }
    const termStates: CheckState[] = [];
    const recorded = uniq(
      input.checks.flatMap((r) =>
        r.check.topic === 'term' && r.check.opening_id === opening.id ? [r.check.term] : [],
      ),
    );
    for (const term of uniq([...TERMS_NEEDED, ...recorded])) {
      const t = v.settle(
        v.newest('term', (c) => c.opening_id === opening.id && c.term === term),
        // A broker's account of the client's terms settles none of them.
        officialDocs,
        (r) => r.check.says,
        officialDoc,
      );
      const more = { subject: term, check_ids: t.ids, profile_ids: [] };
      const fine = t.value === 'acceptable' || t.value === 'not_applicable';
      termStates.push(t.state === 'verified' && !fine ? 'negative' : t.state);
      if (t.state !== 'verified') add('term', `term_${t.state}`, 'investigate', more);
      else if (t.value === 'unclear') add('term', 'term_unclear', 'investigate', more);
      else if (
        t.value === 'forbidden' &&
        term === 'automation' &&
        input.evaluation.strategy === 'deliverable'
      ) {
        add('term', 'automation_forbidden', 'reject', more);
      } else if (!fine) {
        ask(
          v,
          findings,
          { ...more, topic: 'term', code: `term_${t.value}` },
          { opening: opening.id },
          t.live,
        );
      }
    }
    states.term =
      (['negative', 'conflicting', 'stale', 'unverified'] as const).find((s) =>
        termStates.includes(s),
      ) ?? 'verified';
  }
  states.conduct = conduct(v, findings, opening, attributable);
  // Whatever a damaged text said, for or against, has to be looked up again.
  if (v.damaged.size)
    add('listing', 'evidence_damaged', 'investigate', { check_ids: [...v.damaged].sort() });
  return done(submit, [], destination);
}

const RANK: Outcome[] = ['verified', 'hold', 'review', 'closed', 'reject'];

export function verifyLead(input: VerifyInput): Decision {
  const v = new Verifier(input);
  // Anyone but the employer's own channel needs the employer's word.
  const intermediaries = new Set(
    input.sources.filter((s) => s.role !== 'self_hiring_employer').map((s) => s.source_id),
  );
  const done = input.sources.map((s) => verifySource(v, s, intermediaries));
  const best = [...done].sort(
    (a, b) =>
      RANK.indexOf(a.outcome) - RANK.indexOf(b.outcome) ||
      Number(b.may_collect) - Number(a.may_collect) ||
      Number(b.source_id === input.evaluation.source_id) -
        Number(a.source_id === input.evaluation.source_id),
  )[0]!;
  const linked = input.sources.find((s) => s.source_id === best.source_id)!.opening_id;
  const { duplicate, next_change } = input.evaluation;
  return {
    schema: DECISION_SCHEMA,
    ruleset: DECISION_RULESET,
    as_of: input.as_of,
    outcome: best.outcome,
    review: best.review,
    source_id: best.source_id,
    opening_id: linked,
    organization_id: input.openings.find((o) => o.id === linked)?.organization_id ?? null,
    destination:
      best.outcome === 'verified' && best.may_collect && duplicate?.kind !== 'submitted'
        ? best.destination
        : null,
    sources: done.map(({ destination, ...s }) => {
      void destination;
      return {
        ...s,
        findings: [...s.findings].sort((a, b) => (canonical(a) < canonical(b) ? -1 : 1)),
      };
    }),
    duplicate,
    // Nothing recorded has nothing to expire, but an answer never outlives the week.
    valid_until: [addDays(input.as_of, 7), next_change ?? '', ...v.expiries]
      .filter((d) => d > input.as_of)
      .sort()[0]!,
    permission_to_contact: false,
  };
}
