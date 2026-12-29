import { discovery, type TenantHandle } from '@wma/db';
import { createHttp, mapLimit, type Http } from '@wma/discovery';
import {
  atsJobKey,
  parseAtsJobUrl,
  readAtsLink,
  type AtsJobRef,
  type Candidate,
} from '@wma/shared';
import { ashbyAdapter } from '../discovery/adapters/ashby';
import { greenhouseAdapter } from '../discovery/adapters/greenhouse';
import { readJobStories } from '../discovery/adapters/hn-jobs';
import { hnAdapter } from '../discovery/adapters/hn';
import { leverAdapter } from '../discovery/adapters/lever';
import { postingUrl, readAlertFolder } from '../discovery/alerts';
import { counted, hasWords } from '../discovery/text';
import type { SourceContext } from '../discovery/types';
import { readCopiedAlerts } from './alerts-copy';
import { judgeFound, type Seen } from './judge';
import { boardKeys, type Employer, type Settings } from './settings';

/** The only hosts a run talks to. An address found in a feed or a message is never opened. */
const HOSTS = new Set([
  'boards-api.greenhouse.io',
  'boards-api.eu.greenhouse.io',
  'api.lever.co',
  'api.eu.lever.co',
  'api.ashbyhq.com',
  'hacker-news.firebaseio.com',
]);
const MAX_BOARDS = 200;
const BOARDS = { ashby: ashbyAdapter, greenhouse: greenhouseAdapter, lever: leverAdapter };

/** Public GET requests to the known hosts. A redirect is not followed and counts as a failure. */
export function publicHttp(options: Parameters<typeof createHttp>[0] = {}): Http {
  const send = options.fetch ?? fetch;
  return createHttp({
    ...options,
    fetch: (input, init) => {
      const u = new URL(String(input));
      if (u.protocol !== 'https:' || !HOSTS.has(u.host)) throw new Error('host not allowed');
      return send(input, { ...init, redirect: 'manual' });
    },
  });
}

class Stopped extends Error {}
export interface DiscoverDeps {
  handle: TenantHandle;
  userId: string;
  http: Http;
  /** For the single pages the owner named. Held to those hosts by its reader. */
  pages: typeof fetch;
  sleep: (ms: number) => Promise<void>;
  settings: Settings;
  /** Employers that a search found. Nothing about them is the owner's word: pages have to show it. */
  found?: Employer[];
  now: () => Date;
  /** Boards read in one run. The others are first in line for the next one. */
  maxBoards?: number;
  /** The alerts are a copy that says how old it is, as in the Compose stack. */
  copiedAlerts?: boolean;
  /** Asked before every source and before everything that is saved. */
  stopped: () => boolean;
}
export interface DiscoverResult {
  run: string | null;
  status: 'finished' | 'partial' | 'stopped' | 'running' | 'done' | 'given_up';
  sources: { source: string; status: string; counts: discovery.Counts }[];
}
type Reference = { ref: AtsJobRef; title: string | null };

const readable = (s: string) => !s.includes('\0') && !/\p{Surrogate}/u.test(s);
/** What the board publishes about one posting. Nothing is added that it does not say. */
function textOf(c: Candidate): string {
  const raw = (c.raw ?? {}) as Record<string, unknown>;
  const p = raw.pay as
    { min?: number; max?: number; currency?: string; interval?: string } | string | null;
  const pay =
    typeof p === 'string'
      ? p
      : p
        ? [p.min, p.max].filter((n) => n != null).join(' to ') +
          [p.currency, p.interval].map((x) => (x ? ` ${x}` : '')).join('')
        : '';
  return [
    c.title,
    typeof raw.company === 'string' && `Company: ${raw.company}`,
    c.location && `Location: ${c.location}`,
    Array.isArray(raw.otherLocations) &&
      raw.otherLocations.length > 0 &&
      `Other locations: ${raw.otherLocations.join('; ')}`,
    typeof raw.workplaceType === 'string' && `Workplace type: ${raw.workplaceType}`,
    pay && `Pay: ${pay}`,
    c.description && `\n${c.description}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * One run over every configured source. Each is saved by itself, so one that fails costs nothing
 * but itself. What was found is then judged by fixed rules. It calls no model and contacts nobody.
 */
export async function runDiscovery(d: DiscoverDeps, slot: string | null): Promise<DiscoverResult> {
  const { handle: h, userId, settings, http } = d;
  const deps = { now: d.now };
  if (d.stopped()) return { run: null, status: 'stopped', sources: [] };
  const claim = await discovery.claimRun(h, userId, slot, deps);
  if (!claim.run) return { run: null, status: claim.because, sources: [] };
  const run = claim.run;
  const sources: DiscoverResult['sources'] = [];
  /** Postings whose own source gave their text in this run, with the saved text that is the same. */
  const seen: Seen = new Map();
  const go = () => {
    if (d.stopped()) throw new Stopped();
  };
  const save = async (r: discovery.SourceReport) => {
    go();
    let done = r;
    let saved;
    try {
      saved = await discovery.saveReport(h, userId, run, r, deps);
    } catch (e) {
      if (e instanceof discovery.RunLostError) throw e;
      // What could not be saved is said, and does not take the other sources with it.
      done = { source: r.source, status: 'failed', detail: 'could not be saved', sightings: [] };
      saved = await discovery.saveReport(h, userId, run, done, deps);
    }
    for (const [key, basis] of saved.current) seen.set(key, basis);
    sources.push({ source: done.source, status: done.status, counts: saved.counts });
  };
  const wanted = (title: string) =>
    settings.titles.some((t) => title.toLowerCase().includes(t.toLowerCase()));

  const later: (() => Promise<void>)[] = [];
  /** What a source says that cannot be read is said of that source, and the others go on. */
  const attempt = async (source: string, read: () => Promise<void>) => {
    go();
    try {
      await read();
    } catch (e) {
      if (e instanceof Stopped || e instanceof discovery.RunLostError) throw e;
      go();
      later.push(() =>
        save({ source, status: 'failed', detail: 'could not be read', sightings: [] }),
      );
    }
  };

  const references = new Map<string, Reference>();
  const refer = (r: Reference) => {
    const key = atsJobKey(r.ref);
    if (!references.has(key)) references.set(key, r);
  };
  /** Boards that a source linked to as a whole. */
  const linked = new Set<string>();
  /** How each board answered, for the postings that were only named somewhere. */
  const boards = new Map<string, 'read' | 'failed'>();
  const named = ({ ref, title }: Reference, from: Pick<discovery.Sighting, 'method'>) => {
    const board = discovery.boardKey({ ats: ref.ats, slug: ref.boardSlug, region: ref.region });
    return {
      key: atsJobKey(ref),
      board,
      url: postingUrl(ref),
      label: title && hasWords(title) ? title : `Posting ${ref.atsJobId} at ${ref.boardSlug}`,
      role: 'unknown',
      channel: 'direct',
      method: from.method,
      text: null,
      gap: boards.get(board) === 'read' ? 'not_found' : 'error',
    } satisfies discovery.Sighting;
  };

  const readBoard = async (key: string, follow: Set<string>, watched: Set<string>) => {
    const b = discovery.readBoardKey(key)!;
    const ctx = {
      http,
      now: d.now(),
      boards: [
        { companyId: '', companyName: b.slug, ats: b.ats, boardSlug: b.slug, region: b.region },
      ],
    } as Omit<SourceContext, 'profile'> as SourceContext;
    const failed = (detail: string | null) => {
      boards.set(key, 'failed');
      return save({ source: key, status: 'failed', detail, sightings: [] });
    };
    let r;
    let all;
    try {
      r = await BOARDS[b.ats].fetch(ctx);
      all = r.candidates.map((c) => {
        const ref = { ats: b.ats, boardSlug: b.slug, atsJobId: c.atsJobId!, region: b.region };
        return { c, ref, key: atsJobKey(ref), text: textOf(c) };
      });
    } catch {
      go();
      return failed('could not be read');
    }
    go();
    if (r.status === 'unavailable') return failed(r.detail ?? null);
    const broken = all.filter((x) => !readable(x.text)).length;
    const keep = all.filter((x) => readable(x.text) && (wanted(x.c.title) || follow.has(x.key)));
    // A title without its description is no text of the posting, and replaces none.
    const bare = all.filter((x) => x.c.description === null).length;
    const whole = r.status === 'ok' && !broken && !bare;
    const detail = [
      r.detail,
      broken && `${counted(broken, 'listing')} could not be read`,
      bare && `${counted(bare, 'listing')} came without a description`,
    ].filter(Boolean);
    boards.set(key, whole ? 'read' : 'failed');
    return save({
      source: key,
      status: whole ? 'ok' : 'partial',
      detail: detail.join('; ') || null,
      passed_over: all.length - keep.length - broken,
      listed: whole ? { board: key, keys: all.map((x) => x.key) } : null,
      sightings: keep.map(({ c, ref, key: k, text }) => ({
        key: k,
        board: key,
        url: postingUrl(ref),
        label: `${c.title} (${b.slug})`,
        // Who runs a board that was only found somewhere is still to be established.
        role: watched.has(key) ? 'self_hiring_employer' : 'unknown',
        channel: 'direct',
        method: 'api',
        ...(c.description === null
          ? { text: null, gap: 'error' as const, incomplete: true }
          : { text }),
      })),
    });
  };

  const end = async (status: 'finished' | 'partial' | 'stopped' | 'failed') =>
    discovery.finishRun(h, userId, run, status, deps);
  try {
    // First what only names postings, so that the boards they are on are read in the same run. What
    // a source names is kept: words around a link are no title, and only its board knows that.
    if (settings.hacker_news) {
      await attempt('hn-thread', async () => {
        const thread = await hnAdapter.fetch({ http, now: d.now(), boards: [] } as Omit<
          SourceContext,
          'profile'
        > as SourceContext);
        go();
        const mine = thread.candidates.flatMap((c): Reference[] => {
          const ref = parseAtsJobUrl(c.url);
          return ref ? [{ ref, title: c.title }] : [];
        });
        mine.forEach(refer);
        for (const b of thread.boards ?? [])
          linked.add(discovery.boardKey({ ats: b.ats, slug: b.boardSlug, region: b.region }));
        later.push(() =>
          save({
            source: 'hn-thread',
            status: thread.status === 'unavailable' ? 'failed' : thread.status,
            detail: thread.detail ?? null,
            extra: { links_without_a_job: thread.unclearLinks ?? 0 },
            sightings: mine.map((m) => named(m, { method: 'api' })),
          }),
        );
      });
      await attempt('hn-jobs', async () => {
        const stories = await readJobStories(http);
        go();
        const all = stories.leads.map((s) => {
          const link = s.claimedUrl ? readAtsLink(s.claimedUrl) : null;
          return { s, link, ref: link === 'unresolved' ? null : link };
        });
        const kept = all.filter(({ s, ref }) => ref || wanted(s.title));
        for (const { s, ref } of kept) if (ref) refer({ ref, title: s.title });
        later.push(() =>
          save({
            source: 'hn-jobs',
            status: stories.status === 'unavailable' ? 'failed' : stories.status,
            detail: stories.detail ?? null,
            passed_over: all.length - kept.length,
            extra: { links_without_a_job: all.filter((x) => x.link === 'unresolved').length },
            sightings: kept.map(({ s, ref }) =>
              ref
                ? named({ ref, title: s.title }, { method: 'api' })
                : {
                    key: s.key,
                    board: null,
                    url: s.source,
                    label: s.title,
                    role: 'aggregator',
                    channel: 'board',
                    method: 'api',
                    text: [s.title, s.text, s.claimedUrl && `Links to: ${s.claimedUrl}`]
                      .filter(Boolean)
                      .join('\n\n'),
                  },
            ),
          }),
        );
      });
    }
    const folder = settings.alerts_folder;
    if (folder) {
      await attempt('alerts', async () => {
        const inbox = d.copiedAlerts
          ? await readCopiedAlerts(folder, go, d.sleep)
          : await readAlertFolder(folder, go);
        const before = await discovery.readBefore(
          h,
          userId,
          inbox.messages.map((m) => m.digest),
        );
        const fresh = inbox.messages.filter((m) => !before.has(m.digest));
        const jobs = fresh.flatMap((m) => m.jobs);
        for (const j of jobs) if (j.ref) refer({ ref: j.ref, title: j.title });
        const days = settings.alerts_expected_days;
        const quiet =
          !inbox.newest ||
          d.now().getTime() - new Date(inbox.newest).getTime() > days * 24 * 3600_000;
        const status = inbox.status === 'ok' && quiet ? 'stale' : inbox.status;
        later.push(() =>
          save({
            source: 'alerts',
            status,
            detail: {
              ok: null,
              missing: 'the folder is not there',
              failed: d.copiedAlerts
                ? 'the mail folder could not be read just now'
                : 'the folder could not be opened',
              stale: inbox.newest
                ? `no message since ${inbox.newest.slice(0, 10)}`
                : 'no message has arrived yet',
              partial: [
                inbox.unreadable && `${counted(inbox.unreadable, 'message')} could not be read`,
                inbox.closed && 'part of the folder could not be opened',
              ]
                .filter(Boolean)
                .join('; '),
            }[status],
            receipts: fresh.map((m) => m.digest),
            extra: {
              messages: fresh.length,
              read_before: inbox.messages.length - fresh.length,
              links_without_a_job: fresh.reduce((n, m) => n + m.unresolved, 0),
            },
            sightings: jobs.map((j) =>
              j.ref
                ? named({ ref: j.ref, title: j.title }, { method: 'email' })
                : {
                    key: j.key,
                    board: null,
                    url: j.url,
                    label: j.title ?? j.key.replace(':', ' job '),
                    role: 'job_board',
                    channel: 'board',
                    method: 'email',
                    text: null,
                  },
            ),
          }),
        );
      });
    }

    const following = await discovery.followed(h, userId);
    const follow = new Set([...references.keys(), ...following.map((f) => f.key)]);
    const watched = boardKeys(settings);
    const every = [
      ...new Set([
        ...watched,
        ...[...references.values()].map(({ ref }) =>
          discovery.boardKey({ ats: ref.ats, slug: ref.boardSlug, region: ref.region }),
        ),
        ...linked,
        ...(d.found ?? []).flatMap((e) => e.boards.map(discovery.boardKey)),
        ...following.map((f) => f.board),
      ]),
    ];
    // Your own boards every time, then those that have waited longest.
    const waiting = await discovery.boardsWaiting(h, userId);
    const since = (key: string) => (watched.has(key) ? 0 : (waiting.get(key) ?? Infinity));
    every.sort((a, b) => Number(since(a) > since(b)) - Number(since(a) < since(b)));
    const limit = d.maxBoards ?? MAX_BOARDS;
    await mapLimit(every.slice(0, limit), 4, async (key) => {
      go();
      await readBoard(key, follow, watched);
    });
    if (every.length > limit) {
      const detail = `${counted(every.length - limit, 'board')} over the limit of ${limit}, first in line next time`;
      await save({ source: 'boards', status: 'partial', detail, sightings: [] });
    }
    for (const step of later) await step();
    const { counts, items, detail } = await judgeFound(
      d,
      seen,
      async () => {
        go();
        await discovery.keepRun(h, userId, run, deps);
      },
      (e) => e instanceof Stopped || e instanceof discovery.RunLostError,
    );
    if (Object.values(counts).some((n) => n > 0)) {
      const status = counts.not_judged ? 'partial' : 'ok';
      await save({ source: 'judged', status, detail, sightings: [], extra: counts, items });
    }
    const status = sources.every((s) => s.status === 'ok') ? 'finished' : 'partial';
    await end(status);
    return { run: run.id, status, sources };
  } catch (e) {
    if (e instanceof Stopped) {
      await end('stopped');
      return { run: run.id, status: 'stopped', sources };
    }
    if (!(e instanceof discovery.RunLostError)) await end('failed').catch(() => undefined);
    throw e;
  }
}
