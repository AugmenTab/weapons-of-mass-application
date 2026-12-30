import { discovery, work, type TenantHandle } from '@wma/db';
import { atsJobKey, dedupeKey, parseAtsJobUrl, siteJob } from '@wma/shared';
import { z } from 'zod';
import { postingUrl } from '../discovery/alerts';
import type { JobSite } from '@wma/llm';

/**
 * Postings that the owner collected elsewhere, such as from alert mails. Each is a mere address: a
 * board of an employer is then read through its public interface, and the rest through the search,
 * like everything else that was found. What the owner ruled out already is kept and not read.
 */
export const FoundFile = z
  .array(
    z.strictObject({
      /** On LinkedIn or Indeed. */
      url: z.url({ protocol: /^https$/ }).nullable(),
      title: z.string().trim().min(1).max(200),
      /** The employer's own posting, when it is known. It is used instead of the advertisement. */
      direct: z
        .url({ protocol: /^https$/ })
        .nullable()
        .default(null),
      ruled_out: z.boolean().default(false),
      /** The words of `direct`, copied from the page. Then nothing has to be read any more. */
      text: z.string().trim().min(200).max(100_000).nullable().default(null),
    }),
  )
  .max(1000);
export type FoundFile = z.infer<typeof FoundFile>;

export async function importFound(
  h: TenantHandle,
  userId: string,
  file: FoundFile,
  now: Date,
): Promise<Record<string, number>> {
  const n = { boards: 0, to_read: 0, ruled_out: 0, known_already: 0, no_address: 0 };
  const boards: discovery.Sighting[] = [];
  const read: work.WebJob[] = [];
  const passed: work.WebJob[] = [];
  for (const f of file) {
    const job = f.url ? siteJob(f.url) : null;
    const id = job && job !== 'unresolved' ? job : null;
    const site = id?.key.split(':')[0] as JobSite | undefined;
    const ref = f.direct ? parseAtsJobUrl(f.direct) : null;
    if (ref && !f.ruled_out)
      boards.push({
        key: atsJobKey(ref),
        board: discovery.boardKey({ ats: ref.ats, slug: ref.boardSlug, region: ref.region }),
        url: postingUrl(ref),
        label: `${f.title} (${ref.boardSlug})`,
        role: 'unknown',
        channel: 'direct',
        method: 'email',
        text: null,
        gap: 'error',
      });
    const own = !ref && !f.ruled_out && f.direct && f.text ? f.direct : null;
    if (own)
      boards.push({
        key: dedupeKey({ url: own }),
        board: null,
        url: own,
        label: f.title,
        role: 'unknown',
        channel: 'direct',
        method: 'search',
        text: f.text,
      });
    if (!id || !site) {
      if (!ref && !own) n.no_address++;
      continue;
    }
    const one = { key: id.key, site, url: id.url, title: f.title, snippet: '' };
    // Its board says it better than an advertisement of it.
    if (f.ruled_out || ref || own) passed.push({ ...one, snippet: work.SETTLED });
    else read.push({ ...one, url: f.direct ?? id.url });
    if (f.ruled_out) n.ruled_out++;
  }
  if (boards.length) {
    const claim = await discovery.claimRun(h, userId, null, { now: () => now });
    if (!claim.run) throw new Error('another discovery run is going');
    await discovery.saveReport(
      h,
      userId,
      claim.run,
      { source: 'import', status: 'ok', detail: null, sightings: boards },
      { now: () => now },
    );
    await discovery.finishRun(h, userId, claim.run, 'finished', { now: () => now });
    n.boards = new Set(boards.map((b) => b.key)).size;
  }
  const kept = await work.keepFound(h, userId, read, () => true, now);
  const left = await work.keepFound(h, userId, passed, () => false, now);
  n.to_read = kept.new;
  n.known_already = kept.seen_before + left.seen_before;
  return n;
}
