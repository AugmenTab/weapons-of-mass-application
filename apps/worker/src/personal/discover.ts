import { discovery, type TenantHandle } from '@wma/db';
import { createHttp, mapLimit, type Http } from '@wma/discovery';
import { dedupeKey, parseAtsJobUrl, type AtsJobRef, type Candidate } from '@wma/shared';
import { ashbyAdapter } from '../discovery/adapters/ashby';
import { greenhouseAdapter } from '../discovery/adapters/greenhouse';
import { readJobStories } from '../discovery/adapters/hn-jobs';
import { hnAdapter } from '../discovery/adapters/hn';
import { leverAdapter } from '../discovery/adapters/lever';
import { postingUrl, readAlertFolder } from '../discovery/alerts';
import type { SourceContext } from '../discovery/types';
import { boardKeys, type Settings } from './settings';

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
  settings: Settings;
  now: () => Date;
  /** Asked before every source and before everything that is saved. */
  stopped: () => boolean;
}
export interface DiscoverResult {
  run: string | null;
  status: 'finished' | 'partial' | 'stopped' | 'running' | 'done' | 'given_up';
  sources: { source: string; status: string; counts: discovery.Counts }[];
}
type Reference = { ref: AtsJobRef; title: string | null; from: string };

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
    c.location && `Location: ${c.location}`,
    typeof raw.workplaceType === 'string' && `Workplace type: ${raw.workplaceType}`,
    raw.isRemote === true && 'Remote: yes',
    pay && `Pay: ${pay}`,
    c.description && `\n${c.description}`,
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * One run over every configured source. Each is saved by itself, so one that fails costs nothing
 * but itself. It reads and keeps leads. It evaluates nothing, calls no model and contacts nobody.
 */
export async function runDiscovery(d: DiscoverDeps, slot: string | null): Promise<DiscoverResult> {
  const { handle: h, userId, settings, http } = d;
  const deps = { now: d.now };
  if (d.stopped()) return { run: null, status: 'stopped', sources: [] };
  const claim = await discovery.claimRun(h, userId, slot, deps);
  if (!claim.run) return { run: null, status: claim.because, sources: [] };
  const run = claim.run;
  const sources: DiscoverResult['sources'] = [];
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
    sources.push({ source: done.source, status: done.status, counts: saved.counts });
  };
  const wanted = (title: string) =>
    settings.titles.some((t) => title.toLowerCase().includes(t.toLowerCase()));

  const references = new Map<string, Reference>();
  const refer = (r: Reference) => {
    const key = discovery.jobKey(r.ref);
    if (!references.has(key)) references.set(key, r);
    return key;
  };
  /** How each board answered, for the postings that were only named somewhere. */
  const boards = new Map<string, 'read' | 'failed'>();
  const named = ({ ref, title }: Reference, from: Pick<discovery.Sighting, 'method'>) => {
    const board = discovery.boardKey({ ats: ref.ats, slug: ref.boardSlug, region: ref.region });
    const url = postingUrl(ref);
    return {
      key: discovery.jobKey(ref),
      ledger_key: dedupeKey({ url }),
      board,
      url,
      label: title ?? `Posting ${ref.atsJobId} at ${ref.boardSlug}`,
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
    const r = await BOARDS[b.ats].fetch(ctx);
    go();
    if (r.status === 'unavailable') {
      boards.set(key, 'failed');
      return save({ source: key, status: 'failed', detail: r.detail ?? null, sightings: [] });
    }
    const all = r.candidates.map((c) => {
      const ref = { ats: b.ats, boardSlug: b.slug, atsJobId: c.atsJobId!, region: b.region };
      return { c, ref, key: discovery.jobKey(ref), text: textOf(c) };
    });
    const broken = all.filter((x) => !readable(x.text)).length;
    const keep = all.filter((x) => readable(x.text) && (wanted(x.c.title) || follow.has(x.key)));
    const whole = r.status === 'ok' && broken === 0;
    boards.set(key, whole ? 'read' : 'failed');
    return save({
      source: key,
      status: whole ? 'ok' : 'partial',
      detail: r.detail ?? (broken ? `${broken} listings could not be read` : null),
      passed_over: all.length - keep.length - broken,
      listed: whole ? { board: key, keys: all.map((x) => x.key) } : null,
      sightings: keep.map(({ c, ref, key: k, text }) => ({
        key: k,
        ledger_key: dedupeKey({ url: postingUrl(ref) }),
        board: key,
        url: postingUrl(ref),
        label: `${c.title} (${b.slug})`,
        // Who runs a board that was only found somewhere is still to be established.
        role: watched.has(key) ? 'self_hiring_employer' : 'unknown',
        channel: 'direct',
        method: 'api',
        text,
      })),
    });
  };

  const end = async (status: 'finished' | 'partial' | 'stopped' | 'failed') =>
    discovery.finishRun(h, userId, run, status, deps);
  try {
    // First what only names postings, so that the boards they are on are read in the same run.
    const later: (() => Promise<void>)[] = [];
    if (settings.hacker_news) {
      go();
      const thread = await hnAdapter.fetch({ http, now: d.now(), boards: [] } as Omit<
        SourceContext,
        'profile'
      > as SourceContext);
      go();
      const mine = thread.candidates.flatMap((c): Reference[] => {
        const ref = parseAtsJobUrl(c.url);
        return ref && wanted(c.title) ? [{ ref, title: c.title, from: 'hn-thread' }] : [];
      });
      mine.forEach(refer);
      later.push(() =>
        save({
          source: 'hn-thread',
          status: thread.status === 'unavailable' ? 'failed' : thread.status,
          detail: thread.detail ?? null,
          passed_over: thread.candidates.length - mine.length,
          sightings: mine.map((m) => named(m, { method: 'api' })),
        }),
      );
      const stories = await readJobStories(http);
      go();
      const kept = stories.leads.filter((s) => wanted(s.title));
      const onBoard = kept.map((s) => {
        const ref = s.claimedUrl ? parseAtsJobUrl(s.claimedUrl) : null;
        if (ref) refer({ ref, title: s.title, from: 'hn-jobs' });
        return { s, ref };
      });
      later.push(() =>
        save({
          source: 'hn-jobs',
          status: stories.status === 'unavailable' ? 'failed' : stories.status,
          detail: stories.detail ?? null,
          passed_over: stories.leads.length - kept.length,
          sightings: onBoard.map(({ s, ref }) =>
            ref
              ? named({ ref, title: s.title, from: 'hn-jobs' }, { method: 'api' })
              : {
                  key: s.key,
                  ledger_key: s.key,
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
    }
    if (settings.alerts_folder) {
      go();
      const inbox = await readAlertFolder(settings.alerts_folder);
      const before = await discovery.readBefore(
        h,
        userId,
        inbox.messages.map((m) => m.digest),
      );
      const fresh = inbox.messages.filter((m) => !before.has(m.digest));
      const jobs = fresh.flatMap((m) => m.jobs);
      for (const j of jobs) if (j.ref) refer({ ref: j.ref, title: j.title, from: 'alerts' });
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
            stale: inbox.newest
              ? `no message since ${inbox.newest.slice(0, 10)}`
              : 'no message has arrived yet',
            partial: `${inbox.unreadable} messages could not be read`,
          }[status],
          receipts: fresh.map((m) => m.digest),
          extra: {
            messages: fresh.length,
            read_before: inbox.messages.length - fresh.length,
            links_without_a_job: fresh.reduce((n, m) => n + m.unresolved, 0),
          },
          sightings: jobs.map((j) =>
            j.ref
              ? named({ ref: j.ref, title: j.title, from: 'alerts' }, { method: 'email' })
              : {
                  key: j.key,
                  ledger_key: j.key,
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
        ...following.map((f) => f.board),
      ]),
    ];
    await mapLimit(every.slice(0, MAX_BOARDS), 4, async (key) => {
      go();
      await readBoard(key, follow, watched);
    });
    if (every.length > MAX_BOARDS) {
      const detail = `${every.length - MAX_BOARDS} boards over the limit of ${MAX_BOARDS}`;
      await save({ source: 'boards', status: 'partial', detail, sightings: [] });
    }
    for (const step of later) await step();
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
