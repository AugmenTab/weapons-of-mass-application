import { createHash } from 'node:crypto';
import { discovery, inference, ledger, operationStore, work, type TenantHandle } from '@wma/db';
import {
  assessPosting,
  EMPLOYER_CHECK_PROMPT,
  EMPLOYER_CONTACT_PROMPT,
  EMPLOYER_READ_PROMPT,
  EMPLOYER_SOURCES_PROMPT,
  findEmployerContact,
  findEmployerSources,
  JOB_SEARCH_PROMPT,
  JOB_SITES,
  LISTING_READ_PROMPT,
  listingText,
  planUse,
  readListing,
  searchJobs,
  type CodexPort,
  type JobSite,
  type Listing,
  type StructuredLlm,
} from '@wma/llm';
import {
  atsJobKey,
  daysBehind,
  oldestRecent,
  parseAtsJobUrl,
  RECENT_DAYS,
  type AtsJobRef,
  type InferenceReason,
} from '@wma/shared';
import {
  ASSESSMENT_PROMPT,
  checkAssessment,
  independentEvidence,
  passages,
  JUDGING,
  rankOf,
} from '@wma/shared/assessment';
import { partyKey } from '@wma/shared/screening';
import { postingUrl } from '../discovery/alerts';
import { readEmployers } from './research/commands';
import { watched } from './semantic';
import type { Settings } from './settings';
import { batchTimes, pointsOf, worthReading, type WorkSettings } from './work-settings';

/**
 * One pass of the unattended work: looks for postings on LinkedIn and Indeed, reads them, holds
 * every open posting against the owner's background and policy, and finds out about employers. Each
 * step is kept by itself, so that one that fails costs nothing but itself, and a pass that is cut
 * off goes on in the next. There is one batch a night or a week: one search of each site, and then all that is
 * waiting. When nothing is left the clock starts no pass until the next. It opens no page and sends nothing: Codex searches, and only `chatgpt.com`
 * is reached. Whatever it concludes is advice, and permits no application.
 */
export interface WorkDeps {
  handle: TenantHandle;
  userId: string;
  port: CodexPort;
  /** A client for one call, counted against the permission. */
  client: (about: inference.CallAbout) => StructuredLlm;
  settings: WorkSettings;
  /** Whose clock says when a batch starts. */
  timezone: string;
  discovery: Settings;
  now: () => Date;
  /** No new step after this moment. */
  until: Date;
  stopped: () => boolean;
  signal: AbortSignal;
  scheduled: boolean;
  say?: (line: string) => void;
}
export interface WorkResult {
  pass: string | null;
  status: 'finished' | 'partial' | 'stopped' | 'running' | 'resting';
  steps: work.Step[];
}

const NOTHING = 'no posting came back';
/** Longer than any posting seen. */
const MAX_TEXT = 120_000;
const DAY = 86_400_000;
/** A posting that counts is looked at again after so many days, since it may have closed. */
const AGAIN_DAYS = 5;
/** So many passes may end with something still to be tried again. Then the batch is over. */
const BATCH_TRIES = 3;
const ROUND = { read: 4, assess: 8, employers: 1 };
/** One posting or search that goes wrong says nothing about the next. Anything else does. */
const ALONE: ReadonlySet<InferenceReason> = new Set([
  'timeout',
  'invalid_result',
  'execution_failed',
  'interrupted',
]);
const PROMPTS = [
  EMPLOYER_CONTACT_PROMPT,
  JOB_SEARCH_PROMPT,
  LISTING_READ_PROMPT,
  EMPLOYER_SOURCES_PROMPT,
  EMPLOYER_READ_PROMPT,
  EMPLOYER_CHECK_PROMPT,
  ASSESSMENT_PROMPT,
];

const squeeze = (s: string) => partyKey(s).replaceAll(' ', '');
/** What two sites both call the same job, without what each adds to it. */
export const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, ' ')
    .replace(/\bsr\b\.?/g, 'senior')
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .replace(/\b(?:remote|usa?|united states|full time|w2|contract)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
/** Whether a board can be this employer's, going by its name. A model's word alone is not enough. */
export function boardFits(slug: string, employer: string | null): boolean {
  if (!employer) return false;
  const [a, b] = [slug.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''), squeeze(employer)];
  const short = a.length < b.length ? a : b;
  // "thinkahead" is the board of AHEAD. A short name inside a longer one says too little.
  return (
    (short.length >= 3 && (a.startsWith(b) || b.startsWith(a))) ||
    (short.length >= 5 && (a.endsWith(b) || b.endsWith(a)))
  );
}

/**
 * How far behind the newest one it is, in points of the order. LinkedIn counts up, by about
 * twelve million a month, and what a search returns is often long closed. It changes the order only.
 */
export function ageOf(key: string, newest: number): number {
  const n = Number(/^linkedin:(\d+)$/.exec(key)?.[1] ?? NaN);
  return Number.isNaN(n) ? 15 : Math.min(200, Math.floor((newest - n) / 12e6) * 10);
}

/** The posting it counts as: the one on the employer's board, one that is here already, or itself. */
export function identify(
  l: Listing,
  own: string,
  known: {
    boards: { key: string; board: string; label: string }[];
    read: { key: string; same_as: string | null; listing: unknown }[];
  },
): { key: string; ref: AtsJobRef | null; here: boolean } {
  const ref = l.same_opening
    .map(parseAtsJobUrl)
    .find((r) => r !== null && boardFits(r.boardSlug, l.employer));
  if (ref) return { key: atsJobKey(ref), ref, here: false };
  if (l.employer && l.title) {
    const title = titleKey(l.title);
    const listed = known.boards.filter(
      (b) =>
        boardFits(b.board.slice(b.board.indexOf(':') + 1), l.employer) &&
        titleKey(b.label.replace(/ \([^()]*\)$/, '')) === title,
    );
    // Two of the same name are two jobs, and which one this is cannot be told.
    if (listed.length === 1) return { key: listed[0]!.key, ref: null, here: true };
    const twin = known.read.find((r) => {
      const o = r.listing as Listing | null;
      return (
        r.key !== own &&
        o?.employer &&
        o.title &&
        squeeze(o.employer) === squeeze(l.employer!) &&
        titleKey(o.title) === title &&
        (o.location ?? '') === (l.location ?? '')
      );
    });
    if (twin?.same_as) return { key: twin.same_as, ref: null, here: true };
  }
  return { key: own, ref: null, here: false };
}

export const basisOf = (s: WorkSettings): string =>
  createHash('sha256')
    .update(JSON.stringify([s.background, s.policy, s.exclusions]))
    .digest('hex');

class Ended extends Error {
  constructor(readonly why: string) {
    super(why);
  }
}

/** For so many days after an application its employer is looked up, and so long a look holds. */
const CONTACT_DAYS = 14;
const contactStep = (employer: string) => `contact ${employer}`;
const PLACE = ['street', 'city', 'state', 'postal_code'];
const lacks = (c: work.Contact) => !c.phone || !c.city;
/** What is known and not in the entry. What the owner wrote or took out stays so. */
function toAdd(a: work.Uncontacted, known: work.Contact): work.Contact {
  // An address is one thing: nothing is mixed into one that is there in part.
  const had = (f: string) => [a.contact, ...a.ever].some((c) => c[f]);
  const placed = PLACE.some(had);
  return Object.fromEntries(
    // An interview has the address of a person, and not the general one.
    [...PLACE, 'phone', ...(a.kind === 'application' ? ['email'] : [])]
      .filter((f) => known[f] && !(PLACE.includes(f) ? placed : had(f)))
      .map((f) => [f, known[f]!]),
  );
}
interface Reachable {
  mine: work.Uncontacted[];
  known: work.Contact;
  /** The web is searched only for what the record of the employer does not have. */
  ask: boolean;
}
/** Late applications by employer whose entries can be filled in, or whose employer is to be looked up. */
async function unreached(d: WorkDeps): Promise<Reachable[]> {
  const since = d.now().getTime() - CONTACT_DAYS * DAY;
  const by = new Map<string, work.Uncontacted[]>();
  for (const a of await work.applicationsSince(
    d.handle,
    d.userId,
    new Date(since).toISOString().slice(0, 10),
  )) {
    const k = partyKey(a.employer);
    by.set(k, [...(by.get(k) ?? []), a]);
  }
  const late = (await work.latestPasses(d.handle, d.userId)).filter(
    (p) => Date.parse(p.started_at) > d.now().getTime() - DAY,
  );
  const out: Reachable[] = [];
  for (const mine of by.values()) {
    const known = { ...mine[0]!.known };
    // The latest entry that says it counts, so that a correction by the owner reaches the record.
    // The number of an interviewer is not that of the employer.
    for (const a of mine.filter((x) => x.kind === 'application')) {
      if (a.contact.phone) known.phone = a.contact.phone;
      if (a.contact.email) known.email = a.contact.email;
      if (a.contact.city) for (const f of PLACE) known[f] = a.contact[f] ?? null;
    }
    for (const a of new Map(mine.map((x) => [x.organization_id, x])).values())
      if ([...PLACE, 'phone'].some((f) => known[f] && known[f] !== a.known[f]))
        await work.keepContact(d.handle, d.userId, a.organization_id, known);
    const name = contactStep(mine[0]!.employer);
    const asked = await work.lastDone(d.handle, d.userId, name);
    // What goes wrong again and again rests for a day.
    const failed = late.filter((p) =>
      p.steps.some((s) => s.step === name && s.status === 'failed'),
    );
    const ask =
      lacks(known) &&
      mine.some((a) => lacks(a.contact)) &&
      (asked === null || asked.getTime() < since) &&
      failed.length < BATCH_TRIES;
    if (ask || mine.some((a) => Object.keys(toAdd(a, known)).length))
      out.push({ mine, known, ask });
  }
  return out;
}

export async function runWork(d: WorkDeps): Promise<WorkResult> {
  const { handle: h, userId, settings, now } = d;
  const steps = new Map<string, work.Step>();
  const { start, next } = batchTimes(now(), settings.search_at, d.timezone, settings.search_on);
  const since = async (name: string) => {
    const last = await work.lastDone(h, userId, name);
    return last !== null && last >= start;
  };
  // Between two batches it only looks up employers that the owner has just applied to.
  const resting = d.scheduled && (await since('batch'));
  if (resting && !(await unreached(d)).length) {
    await work.noteNext(h, userId, next);
    return { pass: null, status: 'resting', steps: [] };
  }
  const last = resting ? (await work.latestPasses(h, userId, 1))[0] : null;
  const pass = await work.startPass(h, userId, d.scheduled, now());
  if (!pass) return { pass: null, status: 'running', steps: [] };
  const operations = operationStore(h, userId);
  const options = { operations, signal: d.signal };
  const day = now().toISOString().slice(0, 10);
  let broken = 0;
  /** Something of this batch is to be tried again. */
  let unsettled = false;

  const step = (name: string) => {
    if (!steps.has(name)) steps.set(name, { step: name, status: 'ok', detail: null, counts: {} });
    return steps.get(name)!;
  };
  const add = (name: string, what: string, n = 1) => {
    const s = step(name);
    if (n) s.counts[what] = (s.counts[what] ?? 0) + n;
  };
  const save = () => work.notePass(h, userId, pass, [...steps.values()], null);
  const go = () => {
    if (d.stopped() || d.signal.aborted) throw new Ended('stopped');
    if (now() >= d.until) throw new Ended('out_of_time');
  };
  /** Counts a call that gave nothing. Ends the pass when the next one would give nothing either. */
  const missed = async (name: string, reason: InferenceReason, waits: boolean) => {
    if (waits) {
      unsettled = true;
      return add(name, 'waiting');
    }
    add(name, reason);
    if (d.signal.aborted) throw new Ended('stopped');
    if (!ALONE.has(reason) || ++broken >= 5) throw new Ended(reason);
  };

  /** Rests while the plan is nearly used. Asking costs nothing. */
  const plan = async () => {
    const seen = await d.port.account().catch(() => null);
    if (!seen) throw new Ended('codex_not_reached');
    const most = Math.max(0, ...planUse(seen.limits).map((w) => w.percent));
    step('plan').counts = { percent_used: Math.round(most) };
    if (most >= settings.most_of_plan) throw new Ended('plan_nearly_used');
  };

  const search = async (site: JobSite) => {
    const name = `search ${site}`;
    if (await since(name)) return;
    const slot = now().toISOString().slice(0, 13);
    // Only a search that got to its end counts as done, also when the machine goes off in between.
    step(name).status = 'waiting';
    let answered = 0;
    let postings = 0;
    const newest = site === 'linkedin' ? await work.newestNumber(h, userId) : 0;
    for (const s of settings.searches) {
      go();
      const { llm, waits } = watched(d.client({ subject: `${name} ${s.name}` }));
      const r = await searchJobs(
        llm,
        site,
        s.words,
        slot,
        options,
        oldestRecent(newest) > 0 ? oldestRecent(newest) : null,
      );
      if (!r.ok) {
        step(name).detail = `${s.name}: ${r.reason.replaceAll('_', ' ')}`;
        await missed(name, r.reason, waits());
        continue;
      }
      broken = 0;
      add(name, 'searches');
      add(name, 'results', r.pages);
      answered++;
      postings += r.jobs.length;
      const kept = await work.keepFound(
        h,
        userId,
        r.jobs.map((j) => ({ ...j, site })),
        worthReading(settings),
        now(),
      );
      for (const [k, n] of Object.entries(kept)) add(name, k, n);
      d.say?.(`${name} ${s.name}: ${r.jobs.length} postings, ${kept.new} new`);
      await save();
    }
    // Some answers are enough to wait for the next turn. That none had a posting is said.
    step(name).status = answered ? 'ok' : 'failed';
    if (!answered) unsettled = true;
    if (!postings) step(name).detail ??= NOTHING;
    await save();
  };

  let boards: Awaited<ReturnType<typeof work.onBoards>> = [];
  /** Looked at in this pass. What waits is not asked about again and again. */
  const looked = new Set<string>();
  /** Postings that are worth it so far. */
  let counting = new Set<string>();
  /** The words of a reading differ every time. Only these say that the posting itself did. */
  const facts = (l: Listing | null) =>
    l && JSON.stringify([titleKey(l.title ?? ''), l.pay, l.workplace, l.employer]);
  const read = async (): Promise<boolean> => {
    const all = await work.dueListings(h, userId, now());
    const newest = await work.newestNumber(h, userId);
    const points = (l: work.WebListing) =>
      pointsOf(settings, l.title, l.snippet) - ageOf(l.key, newest);
    const due = all
      // A second look is for those that still count. What was never read comes first.
      .filter((l) => !looked.has(l.key))
      // Too old to be worth a reading. A saved copy of it would only say that it is open.
      .filter((l) => (daysBehind(l.key, newest) ?? 0) <= RECENT_DAYS)
      .filter(
        (l) => !l.readAt || l.state === 'closed' || (l.sameAs !== null && counting.has(l.sameAs)),
      )
      .sort((a, b) => Number(!!a.readAt) - Number(!!b.readAt) || points(b) - points(a))
      .slice(0, ROUND.read);
    if (!due.length) return false;
    const applied = await work.appliedTo(h, userId);
    const known = { boards, read: await work.readListings(h, userId) };
    const found: { sighting: discovery.Sighting; settle: () => Promise<void> }[] = [];
    let end: unknown = null;
    for (const w of due) {
      try {
        go();
        looked.add(w.key);
        const { llm, waits } = watched(d.client({ subject: `listing ${w.key}` }));
        const r = await readListing(llm, w, day, options);
        if (!r.ok) {
          await missed('read', r.reason, waits());
          // It is looked at again by itself, and is given up only after a few tries.
          if (!waits())
            await work.settleListing(h, userId, w.key, { state: 'not_readable' }, now());
          continue;
        }
        broken = 0;
        const l = r.listing;
        const enough = l.required.length + l.duties.length + l.terms.length >= 3;
        if (l.state === 'closed') {
          await work.settleListing(h, userId, w.key, { state: 'closed', listing: l }, now());
          add('read', 'closed');
          continue;
        }
        if (l.state !== 'open' || !enough) {
          await work.settleListing(h, userId, w.key, { state: 'not_readable' }, now());
          add('read', 'not_readable');
          continue;
        }
        const same = identify(l, w.key, known);
        const before = applied.openings.some(
          (o) =>
            o.employer &&
            l.employer &&
            l.title &&
            squeeze(o.employer) === squeeze(l.employer) &&
            titleKey(o.title ?? o.label) === titleKey(l.title),
        );
        const settle = () =>
          work.settleListing(
            h,
            userId,
            w.key,
            {
              state: 'read',
              listing: l,
              same_as: before ? `applied:${w.key}` : same.key,
              again: new Date(now().getTime() + AGAIN_DAYS * DAY),
            },
            now(),
          );
        known.read.push({ key: w.key, same_as: same.key, listing: l });
        const unchanged = w.state === 'read' && facts(w.listing as Listing | null) === facts(l);
        if (before || same.here || unchanged) {
          await settle();
          add('read', before ? 'applied_before' : unchanged ? 'still_open' : 'known_already');
          continue;
        }
        const { ref } = same;
        const title = l.title ?? w.title;
        found.push({
          settle,
          sighting: {
            key: same.key,
            board:
              ref && discovery.boardKey({ ats: ref.ats, slug: ref.boardSlug, region: ref.region }),
            url: ref ? postingUrl(ref) : w.url,
            label: `${title || w.key}${l.employer ? ` (${l.employer})` : ''}`,
            role: ref ? 'unknown' : 'job_board',
            channel: ref ? 'direct' : 'board',
            method: 'search',
            text: listingText(l, w.url, day, w.title),
          },
        });
        add('read', 'read');
      } catch (e) {
        end = e;
        break;
      }
    }
    if (found.length) {
      // The readings are kept as operations, so what cannot be saved now is not paid for twice.
      const claim = await discovery.claimRun(h, userId, null, { now });
      if (claim.run) {
        const bySite = new Map<string, typeof found>();
        for (const f of found) {
          const site = f.sighting.text!.includes('indeed.com/viewjob') ? 'indeed' : 'linkedin';
          bySite.set(site, [...(bySite.get(site) ?? []), f]);
        }
        for (const [site, list] of bySite) {
          await discovery.saveReport(
            h,
            userId,
            claim.run,
            { source: site, status: 'ok', detail: null, sightings: await fresh(list) },
            { now },
          );
          for (const f of list) await f.settle();
        }
        await discovery.finishRun(h, userId, claim.run, 'finished', { now });
      } else {
        unsettled = true;
        add('read', 'to_be_saved', found.length);
      }
    }
    await save();
    if (end) throw end;
    return due.length > 0;
  };
  /** The words of a board's own interface are never replaced by what a search made of them. */
  const fresh = async (list: { sighting: discovery.Sighting }[]) => {
    const there = new Set(boards.map((b) => b.key));
    return list.map(({ sighting: s }) => (there.has(s.key) ? { ...s, text: null } : s));
  };

  const basis = basisOf(settings);
  const by = { prompt: ASSESSMENT_PROMPT, basis };
  const tried = new Set<string>();
  const employerOf = (p: work.ToAssess): string | null => {
    const own = d.discovery.employers.find((e) =>
      e.boards.some((b) => discovery.boardKey(b) === p.board),
    );
    if (own) return own.name;
    const line = /^Company: (.{2,150})$/m.exec(p.text)?.[1]?.trim();
    if (line) return line;
    return p.board && p.method === 'api' ? p.board.slice(p.board.indexOf(':') + 1) : null;
  };
  const assess = async (): Promise<boolean> => {
    // A rejection by the fixed rules stands where the words of the posting plainly say so. Any other
    // gets a second look here.
    const newest = await work.newestNumber(h, userId);
    const open = (await work.toAssess(h, userId, by)).filter(
      (p) =>
        (p.key === null || (daysBehind(p.key, newest) ?? 0) <= RECENT_DAYS) &&
        !tried.has(p.observation_id) &&
        !(p.ruled && independentEvidence(passages(p.text), settings.exclusions).length),
    );
    step('assess').counts.left = open.length;
    const rank = (p: work.ToAssess) =>
      pointsOf(settings, p.label, p.text) -
      (p.had ? 20 : 0) -
      // What its own words rule out is still judged, but after everything else.
      (independentEvidence(passages(p.text), settings.exclusions).length ? 500 : 0);
    const next = open
      .map((p) => ({ p, n: rank(p) }))
      .sort((a, b) => b.n - a.n)
      .slice(0, ROUND.assess)
      .map((x) => x.p);
    for (const p of next) {
      go();
      tried.add(p.observation_id);
      if (p.text.length > MAX_TEXT) {
        add('assess', 'too_long');
        continue;
      }
      const { llm, waits } = watched(d.client({ observation_id: p.observation_id }));
      const r = await assessPosting(
        llm,
        { background: settings.background, policy: settings.policy, posting: p.text },
        options,
      );
      if (!r.ok) {
        await missed('assess', r.reason, waits());
        continue;
      }
      broken = 0;
      const checked = checkAssessment(
        r.reply,
        { posting: p.text, background: settings.background },
        settings.exclusions,
      );
      const score = rankOf(checked);
      const employer = employerOf(p);
      await work.saveAssessment(h, userId, {
        lead_id: p.lead_id,
        observation_id: p.observation_id,
        ...by,
        recommendation: checked.final,
        score,
        body: { ...checked, employer },
      });
      add('assess', checked.final ?? 'not_usable');
      step('assess').counts.left!--;
      if (employer && (checked.final === 'pursue' || checked.final === 'investigate'))
        await want(employer, p);
    }
    await save();
    return next.length > 0;
  };
  /**
   * What was assessed under laxer judging is judged again, from the answer that is kept. It can only
   * come down that way, and the earlier entry stays.
   */
  const rejudge = async () => {
    const prompt = `${ASSESSMENT_PROMPT}+judging/${JUDGING}`;
    for (const { a, text } of await work.standing(h, userId)) {
      const had = a.body as ReturnType<typeof checkAssessment> & { employer: string | null };
      const checked = checkAssessment(
        had.kept,
        { posting: text, background: settings.background },
        settings.exclusions,
      );
      const step = (r: string | null) =>
        ['reject', 'deprioritize', 'investigate', 'pursue', null].indexOf(r);
      if (a.prompt === prompt || step(checked.final) >= step(a.recommendation)) continue;
      await work.saveAssessment(h, userId, {
        lead_id: a.leadId,
        observation_id: a.observationId,
        prompt,
        basis,
        recommendation: checked.final,
        score: rankOf(checked),
        body: { ...checked, originalQuestions: had.originalQuestions, employer: had.employer },
      });
      add('assess', 'judged_down');
    }
  };
  /** Once for an employer, however many of its postings are worth it. */
  const want = async (name: string, p: work.ToAssess) => {
    const key = partyKey(name);
    const own = d.discovery.employers.find((e) => partyKey(e.name) === key);
    if (!key || own?.research.length) return;
    // The title is the posting's own. A label may have words of the owner in it.
    const posting = [p.url, p.text.split('\n')[0]!.slice(0, 200)].filter(Boolean).join(' ');
    if (
      await work.wantEmployer(
        h,
        userId,
        { name_key: key, name, posting, site: own?.domain ?? null },
        now(),
      )
    )
      add('employers', 'wanted');
  };

  const research = async (): Promise<boolean> => {
    go();
    const due = (await work.employers(h, userId))
      .filter(
        (e) => e.state === 'wanted' && e.nextAt <= now() && !looked.has(`employer ${e.nameKey}`),
      )
      .slice(0, ROUND.employers);
    for (const e of due) {
      looked.add(`employer ${e.nameKey}`);
      const { llm, waits } = watched(d.client({ subject: `employer ${e.nameKey}` }));
      const r = await findEmployerSources(llm, e, options);
      if (!r.ok) {
        await missed('employers', r.reason, waits());
        if (!waits()) await work.settleEmployer(h, userId, e.nameKey, null, now());
        continue;
      }
      broken = 0;
      const { domain } = r.found;
      const usable = domain !== null && r.found.pages.length > 0;
      await work.settleEmployer(
        h,
        userId,
        e.nameKey,
        usable ? { domain, body: r.found } : null,
        now(),
      );
      add('employers', usable ? 'sources_found' : 'sources_not_found');
    }
    go();
    const r = await readEmployers(h, userId, (id) => d.client({ dossier_id: id }), {
      most: ROUND.employers,
      until: d.until,
      now,
      stopped: d.stopped,
      signal: d.signal,
    });
    for (const [k, n] of Object.entries(r.outcomes)) if (k !== 'waiting') add('employers', k, n);
    if (r.ended && !['enough_for_now', 'out_of_time', 'stopped'].includes(r.ended))
      if (!ALONE.has(r.ended as InferenceReason)) throw new Ended(r.ended);
    await save();
    return due.length > 0 || r.read > 0;
  };

  /** The log of a job search asks how each employer can be reached. What the owner wrote stays. */
  const reach = async () => {
    for (const { mine, known, ask } of await unreached(d)) {
      go();
      const { employer, title, posting } = mine.find((a) => a.kind === 'application') ?? mine[0]!;
      const name = contactStep(employer);
      let got = known;
      let reason = 'Contact details taken from the record of this employer';
      if (ask) {
        const { llm, waits } = watched(d.client({ subject: name }));
        const about = [title, posting?.replace(/[?#].*$/, '')].filter(Boolean).join(' ');
        const r = await findEmployerContact(llm, { name: employer, posting: about }, day, options);
        if (!r.ok) {
          step(name).status = 'failed';
          await missed(name, r.reason, waits());
          continue;
        }
        broken = 0;
        const { phone, email, address, pages } = r.contact;
        // What is on record already is better known than what a search says.
        got = {
          ...(known.city ? known : address),
          phone: known.phone ?? phone,
          email: known.email ?? email,
        };
        reason = `Contact details found by a web search: ${pages.join(' ')}`.slice(0, 2000);
        for (const id of new Set(mine.map((a) => a.organization_id)))
          await work.keepContact(h, userId, id, got);
        step(name);
      }
      const added = ask ? name : 'contacts';
      for (const a of mine) {
        const extra = toAdd(a, got);
        if (!Object.keys(extra).length) continue;
        try {
          await ledger.correctActivity(
            h,
            userId,
            a.activity_id,
            {
              idempotency_key: `contact-${a.activity_id}-${a.revision}`,
              expected_revision: a.revision,
              reason,
              changes: { contact: { ...a.contact, ...extra } },
            },
            { now },
            'agent',
          );
          add(added, 'entries_filled_in');
        } catch (e) {
          // The owner was at it in the same moment. What they wrote counts.
          if (!(e instanceof ledger.LedgerConflictError)) throw e;
        }
      }
      await save();
    }
  };

  let status: 'finished' | 'partial' | 'stopped' = 'finished';
  // What the page says of the last batch is in its pass, and this one comes after it.
  for (const s of last?.steps ?? [])
    if (['batch', 'postings', 'next search'].includes(s.step)) steps.set(s.step, s);
  try {
    go();
    await plan();
    await reach();
    if (resting) throw new Ended('looked_up');
    step('batch').status = 'waiting';
    step('batch').detail = start.toISOString();
    await inference.retryPassing(h, userId, PROMPTS, now());
    for (const site of Object.keys(JOB_SITES) as JobSite[]) await search(site);
    await rejudge();
    boards = await work.onBoards(h, userId);
    counting = new Set(
      (await work.openings(h, userId))
        .filter((o) => o.state !== 'rejected')
        .filter((o) => ['pursue', 'investigate'].includes(o.recommendation ?? '') && o.key)
        .map((o) => o.key!),
    );
    for (let more = true; more;) {
      await plan();
      const did = [await read(), await assess()];
      // Employers come last: they change no recommendation, and the list is ready without them.
      if (did.some(Boolean)) continue;
      step('postings').status = 'ok';
      more = await research();
    }
    const before = (await work.latestPasses(h, userId)).filter(
      (p) =>
        p.id !== pass &&
        p.steps.some(
          (s) => s.step === 'batch' && s.detail === start.toISOString() && s.counts.to_try_again,
        ),
    ).length;
    if (unsettled && before + 1 < BATCH_TRIES) add('batch', 'to_try_again');
    else step('batch').status = 'ok';
  } catch (e) {
    if (!(e instanceof Ended)) {
      await work.notePass(h, userId, pass, [...steps.values()], { status: 'failed', at: now() });
      throw e;
    }
    const over = e.why === 'out_of_time' || e.why === 'looked_up';
    status = e.why === 'stopped' ? 'stopped' : over ? 'finished' : 'partial';
    if (!over)
      steps.set('ended', {
        step: 'ended',
        status: 'waiting',
        detail: e.why.replaceAll('_', ' '),
        counts: {},
      });
  }
  if (
    status === 'finished' &&
    [...steps.values()].some((s) => s.status === 'failed' || s.detail === NOTHING)
  )
    status = 'partial';
  const searched = await Promise.all(Object.keys(JOB_SITES).map((s) => since(`search ${s}`)));
  // A site that gave nothing is asked again with the next pass, unless this batch is over.
  const over = resting || searched.every(Boolean) || steps.get('batch')?.status === 'ok';
  step('next search').detail = (over ? next : now()).toISOString();
  await work.notePass(h, userId, pass, [...steps.values()], { status, at: now() });
  return { pass, status, steps: [...steps.values()] };
}
