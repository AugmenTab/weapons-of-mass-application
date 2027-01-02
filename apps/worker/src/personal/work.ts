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
  sameJobKey,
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
import { employerKey, titleKey } from '@wma/shared/same-posting';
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

/** Whether a board can be this employer's, going by its name. A model's word alone is not enough. */
export function boardFits(slug: string, employer: string | null): boolean {
  if (!employer) return false;
  const [a, b] = [slug.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''), employerKey(employer)];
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

const siteOf = (key: string) => key.split(':')[0]!;
/** Earlier versions kept a posting under such a name when its title was like one applied to. */
const wasApplied = (key: string | null) => key?.startsWith('applied:') ?? false;
/** The posting that a key of a board names. */
function refOf(key: string): AtsJobRef | null {
  const m = /^(ashby|greenhouse|lever)(-eu)?:([^/]+)\/([^/]+)$/.exec(key);
  return (
    m && {
      ats: m[1] as AtsJobRef['ats'],
      region: m[2] ? 'eu' : '',
      boardSlug: m[3]!,
      atsJobId: m[4]!,
    }
  );
}
const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}+#$%]+/gu, ' ')
    .trim();
const lines = (all: string[]) => [...new Set(all.map(plain))].sort();
/**
 * What a recommendation rests on, without case, punctuation and order. A reading that puts the same
 * in other words counts as a change too: one more assessment costs less than a demand nobody saw.
 */
export const factsOf = (l: Listing | null) =>
  l &&
  JSON.stringify([
    titleKey(l.title ?? ''),
    l.employer && employerKey(l.employer),
    l.pay && plain(l.pay),
    l.workplace,
    l.location && plain(l.location),
    lines(l.duties),
    lines(l.required),
    lines(l.terms),
  ]);

/** The address on a board of this employer that a reading found. */
const boardLink = (l: Listing | null, employer: string | null) =>
  l?.same_opening.find((u) => {
    const r = parseAtsJobUrl(u);
    return r !== null && boardFits(r.boardSlug, employer);
  });
/** A place without its country, which one site adds and another does not. */
const placeKey = (s: string) =>
  plain(s).replace(/(?<=\S) (?:united states(?: of america)?|usa?)$/, '');
const placesOf = (s: string) => s.split(/[;|]/).map(placeKey).filter(Boolean);
/** The places that the text of a board states. */
const boardPlaces = (text: string) =>
  [...text.matchAll(/^(?:other )?locations?: (.+)$/gim)].flatMap((m) => placesOf(m[1]!));

interface Known {
  boards: { key: string; board: string; label: string; text: string }[];
  read: { key: string; same_as: string | null; listing: unknown }[];
}
/**
 * The posting it counts as. An address on the employer's board shows it, from this reading or an
 * earlier one. Without one, title, employer and place have to agree with a single posting that no
 * other number of this site may be as well. Whatever is left open stays a posting of its own.
 */
export function identify(
  l: Listing,
  own: string,
  known: Known,
): { key: string; ref: AtsJobRef | null; here: boolean; link: string | null } {
  const alone = { key: own, ref: null, here: false, link: null };
  const at = (link: string, here: boolean) => {
    const ref = parseAtsJobUrl(link)!;
    return { key: atsJobKey(ref), ref, here, link };
  };
  const link = boardLink(l, l.employer);
  if (link) return at(link, false);
  const title = l.title && titleKey(l.title);
  const onBoard = (label: string) => titleKey(label.replace(/ \([^()]*\)$/, ''));
  // A reading that does not find the address again changes nothing about it, unless the board has
  // another title for that one.
  const had = known.read.find((r) => r.key === own)?.listing as Listing | null | undefined;
  const earlier = had && boardLink(had, l.employer);
  if (earlier) {
    const r = at(earlier, true);
    const there = known.boards.find((b) => b.key === r.key);
    if (!there || onBoard(there.label) === title) return r;
  }
  if (!l.employer || !title || !l.location) return alone;

  const place = placeKey(l.location);
  const named = known.read.filter((r) => {
    const o = r.listing as Listing | null;
    return (
      r.key !== own &&
      r.same_as &&
      !wasApplied(r.same_as) &&
      o?.employer &&
      o.title &&
      employerKey(o.employer) === employerKey(l.employer!) &&
      titleKey(o.title) === title &&
      // One that does not say where it is may be this one or not.
      (!o.location || placeKey(o.location) === place)
    );
  });
  // A site that gave two numbers may mean two jobs, and then it is open which one another copy is.
  if (named.some((r) => siteOf(r.key) === siteOf(own))) return alone;
  const listed = known.boards.flatMap((b) => {
    if (!boardFits(b.board.slice(b.board.indexOf(':') + 1), l.employer)) return [];
    if (onBoard(b.label) !== title) return [];
    const places = boardPlaces(b.text);
    const agrees = places.length > 0 && placesOf(l.location!).every((p) => places.includes(p));
    return agrees || !places.length ? [{ key: b.key, agrees }] : [];
  });
  const may = new Set([...named.map((r) => r.same_as!), ...listed.map((b) => b.key)]);
  const [key] = may;
  if (!key || may.size > 1) return alone;
  if (!listed.some((b) => b.agrees) && !named.some((r) => (r.listing as Listing).location))
    return alone;
  // The others that count as that posting are part of the match, whatever they are called.
  const taken = [key, ...known.read.filter((r) => r.same_as === key).map((r) => r.key)];
  if (taken.some((k) => k !== own && siteOf(k) === siteOf(own))) return alone;
  return { key, ref: refOf(key), here: true, link: null };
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
  /** Of the step in which it is looked up. */
  name: string;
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
    // Two employers can go by one name. What is known of one is never written down for the other.
    const k = a.organization_id;
    by.set(k, [...(by.get(k) ?? []), a]);
  }
  // One of the same name that was looked up does not count for another.
  const stepOf = (a: work.Uncontacted) =>
    [...by.values()].some(
      ([o]) => o!.organization_id !== a.organization_id && o!.employer === a.employer,
    )
      ? `${contactStep(a.employer)} ${a.organization_id.slice(0, 8)}`
      : contactStep(a.employer);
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
    const { organization_id, known: kept } = mine[0]!;
    if ([...PLACE, 'phone'].some((f) => known[f] && known[f] !== kept[f]))
      await work.keepContact(d.handle, d.userId, organization_id, known);
    const name = stepOf(mine[0]!);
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
      out.push({ name, mine, known, ask });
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
  const read = async (): Promise<boolean> => {
    const all = await work.dueListings(h, userId, now());
    const newest = await work.newestNumber(h, userId);
    const points = (l: work.WebListing) =>
      pointsOf(settings, l.title, l.snippet) - ageOf(l.key, newest);
    const known = { boards, read: await work.readListings(h, userId) };
    /** It was put with another posting, and by what is known now that no longer holds. */
    const misplaced = (l: work.WebListing) =>
      l.state === 'read' &&
      l.listing !== null &&
      l.sameAs !== null &&
      l.sameAs !== l.key &&
      identify(l.listing as Listing, l.key, known).key !== l.sameAs;
    const due = all
      // A second look is for those that still count. What was never read comes first.
      .filter((l) => !looked.has(l.key))
      // Too old to be worth a reading. A saved copy of it would only say that it is open.
      .filter((l) => (daysBehind(l.key, newest) ?? 0) <= RECENT_DAYS)
      .filter(
        (l) =>
          !l.readAt ||
          l.state === 'closed' ||
          (l.sameAs !== null && counting.has(l.sameAs)) ||
          misplaced(l),
      )
      .sort((a, b) => Number(!!a.readAt) - Number(!!b.readAt) || points(b) - points(a))
      .slice(0, ROUND.read);
    if (!due.length) return false;
    const applied = await work.appliedTo(h, userId);
    const found: { sighting: discovery.Sighting; settle: () => Promise<void>; main: boolean }[] =
      [];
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
        let l = r.listing;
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
        // The address is kept with what was read, since a later reading may not find it again.
        if (same.link && !l.same_opening.includes(same.link))
          l = { ...l, same_opening: [same.link, ...l.same_opening] };
        // Only its number shows that it was applied to. What merely has the same name stays in view,
        // and the page says so there. This one is kept too, in case the application is taken back.
        const before = applied.keys.some((k) => sameJobKey(k, same.key) || sameJobKey(k, w.key));
        const settle = () =>
          work.settleListing(
            h,
            userId,
            w.key,
            {
              state: 'read',
              listing: l,
              same_as: same.key,
              again: new Date(now().getTime() + AGAIN_DAYS * DAY),
            },
            now(),
          );
        known.read = known.read.filter((x) => x.key !== w.key);
        known.read.push({ key: w.key, same_as: same.key, listing: l });
        const again = w.state === 'read' && !wasApplied(w.sameAs);
        // Put apart from another posting, it needs a text of its own.
        const apart = same.key === w.key && w.sameAs !== w.key;
        // While the board was read, what a search said was noted here and not saved. Once the board no
        // longer answers, it is saved also when it says just the same. After that it is the text.
        const text = boards.find((b) => b.key === same.key);
        const unsaved = !!text?.by_board && !text.current;
        const unchanged =
          again && !apart && !unsaved && factsOf(w.listing as Listing | null) === factsOf(l);
        // Only words that the board itself gave, and still gives, go before those of a copy.
        const onBoard = !!text?.current;
        if (unchanged || onBoard || (same.here && !again && !unsaved)) {
          await settle();
          add('read', before ? 'applied_before' : unchanged ? 'still_open' : 'known_already');
          continue;
        }
        const { ref } = same;
        const title = l.title ?? w.title;
        found.push({
          settle,
          main: w.key === same.key,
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
        add('read', before ? 'applied_before' : again ? 'changed' : 'read');
      } catch (e) {
        end = e;
        break;
      }
    }
    if (found.length) {
      // The readings are kept as operations, so what cannot be saved now is not paid for twice.
      // One run holds one text of a posting. The copy on the other site has a run of its own, and the
      // one that the posting is known by comes last, since the newest text is the one that counts.
      const rounds: (typeof found)[] = [];
      for (const f of found.sort((x, y) => Number(x.main) - Number(y.main))) {
        const free = rounds.find((r) => r.every((x) => x.sighting.key !== f.sighting.key));
        if (free) free.push(f);
        else rounds.push([f]);
      }
      for (const round of rounds) {
        const claim = await discovery.claimRun(h, userId, null, { now });
        if (!claim.run) {
          unsettled = true;
          add('read', 'to_be_saved', round.length);
          continue;
        }
        const bySite = new Map<string, typeof found>();
        for (const f of round) {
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
      }
    }
    await save();
    if (end) throw end;
    return due.length > 0;
  };
  /** The words of a board's own interface are never replaced by what a search made of them. */
  const fresh = async (list: { sighting: discovery.Sighting }[]) => {
    const there = new Set(boards.filter((b) => b.current).map((b) => b.key));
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
    for (const { name, mine, known, ask } of await unreached(d)) {
      go();
      const { employer, title, posting } = mine.find((a) => a.kind === 'application') ?? mine[0]!;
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
        await work.keepContact(h, userId, mine[0]!.organization_id, got);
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
    boards = await work.onBoards(h, userId, now());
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
