import { createHash } from 'node:crypto';
import type { Effective, EvaluationResult } from '../evaluation';
import type { PrincipleItem, SectionItems } from '../owner-profile/contract';
import { nameKey } from '../owner-profile/rules';
import type { SourceRole } from '../screening/vocabulary';
import { namesTenant, onDomain, tenantOf } from './address';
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
  observed_at: string;
  sha256: string;
}
export interface RecordedCheck {
  id: string;
  recorded_at: string;
  check: Check;
}
export interface VerifyInput {
  as_of: string;
  evaluation: Pick<EvaluationResult, 'source_id' | 'duplicate' | 'strategy'> & {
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
  answers: {
    question_key: string;
    answer: 'accept' | 'exclude';
    decided_on: string;
    expires_on: string | null;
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
] as const;

class Verifier {
  readonly docs: Map<string, EvidenceDoc>;
  /** Expiry of every record an outcome leaned on. */
  readonly expiries: string[] = [];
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
  /** The newest record of each evidence source. Corrections replace only their own source. */
  newest<T extends Topic>(topic: T, about: (c: Extract<Check, { topic: T }>) => boolean): Of<T>[] {
    const by = new Map<string, Of<T>>();
    const at = (r: RecordedCheck) =>
      `${this.docsOf(r)
        .map((d) => d.observed_at)
        .sort()
        .at(-1)}|${r.recorded_at}|${r.id}`;
    for (const r of this.input.checks) {
      if (r.check.topic !== topic || !about(r.check as Extract<Check, { topic: T }>)) continue;
      if (r.check.effective_from && r.check.effective_from > this.input.as_of) continue;
      const key = uniq(this.docsOf(r).map((d) => d.source_id))
        .sort()
        .join('+');
      const old = by.get(key);
      if (!old || at(r) > at(old)) by.set(key, r as Of<T>);
    }
    return [...by.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
  }
  /**
   * What the usable records agree on. `usable` says whether the evidence comes from somebody who
   * can know. Records that cannot be used are still named in the finding.
   */
  settle<T extends Topic>(all: Of<T>[], usable: (r: Of<T>) => boolean, says: (r: Of<T>) => string) {
    const fit = all.filter((r) => r.check.confidence !== 'low' && usable(r));
    const live = fit.filter((r) => this.until(r) > this.input.as_of);
    const values = uniq(live.map(says));
    const ids = all.map((r) => r.id);
    if (values.length > 1) return { state: 'conflicting' as const, value: null, live, ids };
    if (values.length === 1) {
      this.expiries.push(live.map((r) => this.until(r)).sort()[0]!);
      return { state: 'verified' as const, value: values[0]!, live, ids };
    }
    const state: 'stale' | 'unverified' = fit.length ? 'stale' : 'unverified';
    return { state, value: null, live, ids };
  }
  questionKey(of: Record<string, unknown>, records: RecordedCheck[]): string {
    const evidence = records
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
    return createHash('sha256')
      .update(canonical({ ...of, evidence }))
      .digest('hex');
  }
  answer(key: string) {
    const { as_of, answers } = this.input;
    const live = answers.filter(
      (a) =>
        a.question_key === key && a.decided_on <= as_of && (!a.expires_on || as_of < a.expires_on),
    );
    const last = live.at(-1);
    if (last?.expires_on) this.expiries.push(last.expires_on);
    return last?.answer;
  }
}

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

function conduct(
  v: Verifier,
  out: VerificationFinding[],
  opening: VerifyInput['openings'][number],
  intermediaries: Set<string>,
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
  const states: CheckState[] = [];
  for (const p of input.principles.filter((q): q is PrincipleItem => q.state === 'stated')) {
    const base = { topic: 'conduct' as const, subject: p.category, profile_ids: [p.id] };
    const all = v.newest('conduct', (c) => c.category === p.category && c.organization_id === org);
    const mine = all.filter(
      (r) =>
        !r.check.division ||
        !opening.division ||
        nameKey(r.check.division) === nameKey(opening.division),
    );
    const live = mine.filter((r) => v.until(r) > input.as_of);
    for (const r of live) v.expiries.push(v.until(r));
    const policy = {
      principle: { category: p.category, rules: p.rules, label: p.label },
      organization: org,
      division: opening.division,
    };
    const settled = (
      code: string,
      effect: VerificationFinding['effect'],
      records: RecordedCheck[],
    ) =>
      out.push({ ...base, code, effect, check_ids: records.map((r) => r.id), question_key: null });

    // Something about a parent, a successor or an earlier name is shown, and never carried over.
    for (const { id, r } of related) {
      const theirs = v
        .newest('conduct', (c) => c.category === p.category && c.organization_id === id)
        .filter((q) => !['none_found', ...INCIDENTAL].includes(q.check.relation));
      if (!theirs.length) continue;
      states.push('unverified');
      ask(
        v,
        out,
        {
          ...base,
          code: r.ends === null ? 'related_organization' : 'continuity_unclear',
          check_ids: theirs.map((q) => q.id),
        },
        { ...policy, relation: r },
        theirs,
      );
    }
    if (!live.length) {
      states.push(mine.length ? 'stale' : 'unverified');
      settled(mine.length ? 'conduct_stale' : 'conduct_not_checked', 'investigate', mine);
      continue;
    }
    const found = live.filter((r) => r.check.relation !== 'none_found');
    const incidental = (r: Of<'conduct'>) => INCIDENTAL.includes(r.check.relation);
    // Clearing somebody takes more than a weak impression that there was nothing.
    if (found.every(incidental) && live.every((r) => r.check.confidence === 'low')) {
      states.push('unverified');
      settled('conduct_unverified', 'investigate', live);
      continue;
    }
    if (!found.length) {
      states.push('verified');
      settled('nothing_found', 'note', live);
      continue;
    }
    for (const r of found) {
      const { relation, period, role_contributes, division } = r.check;
      const stance = p.rules.find((q) => q.relation === relation)?.stance;
      const question = (code: string) =>
        ask(v, out, { ...base, code, check_ids: live.map((q) => q.id) }, policy, live);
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
      const independent = v.docsOf(r).some((d) => !intermediaries.has(d.source_id));
      if (relation === 'unclear') question('connection_unclear');
      else if (live.length > found.length) question('evidence_disagrees');
      else if (division && !opening.division) question('division_unknown');
      else if (period !== 'current')
        question(period === 'unresolved' ? 'period_unclear' : 'no_longer_current');
      else if (stance === 'accept') settled('accepted_by_rule', 'note', [r]);
      else if (stance !== 'exclude') question(stance ? 'your_rule_asks' : 'no_rule_for_relation');
      else if (!independent || r.check.confidence === 'low') question('needs_independent_evidence');
      else if (INCIDENTAL.includes(relation)) question('incidental_but_excluded');
      else if (relation !== 'own_activity' && role_contributes !== 'yes')
        question('role_contribution');
      else settled('excluded_by_rule', 'reject', [r]);
    }
  }
  const order: CheckState[] = ['negative', 'stale', 'unverified'];
  return states.length ? (order.find((s) => states.includes(s)) ?? 'verified') : 'not_needed';
}

function verifySource(
  v: Verifier,
  source: VerifyInput['sources'][number],
  intermediaries: Set<string>,
): SourceVerification & { destination: string | null } {
  const { input } = v;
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
  const ev = input.evaluation.sources.find((s) => s.source_id === source.source_id);
  const done = (
    submit_here: boolean,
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
      submit_here,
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

  if (!ev || ev.action === 'reject' || ev.action === 'skipped') {
    add(
      'eligibility',
      ev?.action === 'skipped' ? 'skipped_by_owner' : ev ? 'not_eligible' : 'no_evidence',
      ev ? 'reject' : 'investigate',
    );
    return done(
      false,
      skip(
        ev
          ? 'This listing is already excluded. Nothing more was looked at.'
          : 'There is no text for this source.',
      ),
    );
  }
  if (ev.action === 'review') {
    add(
      'eligibility',
      'eligibility_open',
      ev.review === 'owner_choice' ? 'owner_choice' : 'investigate',
    );
  }
  const opening = input.openings.find((o) => o.id === source.opening_id);
  if (!opening) {
    add('link', 'opening_not_linked', 'investigate');
    return done(false, skip('Say which organization and opening this listing is about first.'));
  }
  const org = input.organizations.find((o) => o.id === opening.organization_id)!;
  const own = (url: string | null) => onDomain(url, org.domain);
  const ownDocs = (r: RecordedCheck) => v.docsOf(r).every((d) => own(d.url));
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

  // The listing itself, or the board that shows it, cannot vouch for the employer.
  const listing = source.url && tenantOf(source.url);
  const identity = v.settle(
    v.newest('identity', (c) => c.organization_id === org.id),
    (r) =>
      v
        .docsOf(r)
        .some(
          (d) =>
            d.url !== null &&
            (own(d.url) || (d.source_id !== source.source_id && tenantOf(d.url) !== listing)),
        ),
    (r) => r.check.says,
  );
  if (!simple('identity', identity, 'confirmed') && identity.value) {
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
          (r) =>
            ownDocs(r) &&
            r.check.evidence.some((e) => r.check.says === 'denied' || namesTenant(e.quote, tenant)),
          (r) => r.check.says,
        ),
      );
    }
    return boards.get(tenant)!;
  };
  const official = (url: string | null) => own(url) || endorsement(url)?.value === 'endorsed';
  const officialDocs = (r: RecordedCheck) => v.docsOf(r).every((d) => official(d.url));

  const intermediary = intermediaries.has(source.source_id);
  const direct = !intermediary && official(source.url);
  let submit = direct;
  if (direct) states.board = own(source.url) ? 'not_needed' : 'verified';
  else if (!intermediary) {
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
    // What a vendor writes about working remotely has to be confirmed by the employer.
    const r = v.settle(
      v.newest('remote', (c) => c.opening_id === opening.id),
      officialDocs,
      (q) => q.check.says,
    );
    if (!simple('remote', r, 'confirmed') && r.value) {
      add('remote', r.value === 'refuted' ? 'remote_refuted' : 'remote_unclear', 'investigate', {
        check_ids: r.ids,
      });
    }
  }

  const vacancy = v.settle(
    v.newest('vacancy', (c) => c.opening_id === opening.id),
    officialDocs,
    (r) => r.check.says,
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
  );
  const [says, url] = route.value?.split(' ') ?? [];
  let destination: string | null = null;
  if (!route.value) simple('route', route, '');
  else if (!official(url!)) {
    states.route = 'unverified';
    add('route', 'destination_unverified', 'investigate', {
      subject: tenantOf(url!),
      check_ids: route.ids,
    });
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
  for (const r of b.state === 'verified' ? b.live.slice(0, 1) : []) {
    for (const i of r.check.items) {
      const more = {
        topic: 'burden' as const,
        subject: i.what,
        check_ids: [r.id],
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
          [r],
        );
      } else if (i.obligation === 'required') add('burden', 'required_item', 'note', more);
    }
    if (r.check.later_stages === 'unknown')
      add('burden', 'later_stages_unknown', 'note', { check_ids: [r.id] });
  }

  if (input.evaluation.strategy !== 'primary' && input.evaluation.strategy !== 'supplemental') {
    const payer = v.settle(
      v.newest('payer', (c) => c.organization_id === org.id),
      (r) =>
        v
          .docsOf(r)
          .some((d) => d.source_id !== source.source_id && !intermediaries.has(d.source_id)),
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
        () => true,
        (r) => r.check.says,
      );
      const more = { subject: term, check_ids: t.ids, profile_ids: [] };
      termStates.push(t.state === 'verified' && t.value !== 'acceptable' ? 'negative' : t.state);
      if (t.state !== 'verified') add('term', `term_${t.state}`, 'investigate', more);
      else if (t.value === 'unclear') add('term', 'term_unclear', 'investigate', more);
      else if (
        t.value === 'forbidden' &&
        term === 'automation' &&
        input.evaluation.strategy === 'deliverable'
      ) {
        add('term', 'automation_forbidden', 'reject', more);
      } else if (t.value !== 'acceptable') {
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
  states.conduct = conduct(v, findings, opening, intermediaries);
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
      Number(b.submit_here) - Number(a.submit_here) ||
      Number(b.source_id === input.evaluation.source_id) -
        Number(a.source_id === input.evaluation.source_id),
  )[0]!;
  const linked = input.sources.find((s) => s.source_id === best.source_id)!.opening_id;
  return {
    schema: DECISION_SCHEMA,
    ruleset: DECISION_RULESET,
    as_of: input.as_of,
    outcome: best.outcome,
    review: best.review,
    source_id: best.source_id,
    opening_id: linked,
    organization_id: input.openings.find((o) => o.id === linked)?.organization_id ?? null,
    destination: best.submit_here ? best.destination : null,
    sources: done.map(({ destination, ...s }) => {
      void destination;
      return {
        ...s,
        findings: [...s.findings].sort((a, b) => (canonical(a) < canonical(b) ? -1 : 1)),
      };
    }),
    duplicate: input.evaluation.duplicate,
    // Nothing recorded has nothing to expire, but an answer never outlives the week.
    valid_until: [addDays(input.as_of, 7), ...v.expiries].filter((d) => d > input.as_of).sort()[0]!,
    permission_to_contact: false,
  };
}
