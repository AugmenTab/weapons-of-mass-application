import { atsJobKey, Candidate, parseAtsJobUrl, readAtsLink, type AtsId } from '@wma/shared';
import { HttpError, mapLimit, parseBoardUrl } from '@wma/discovery';
import { z } from 'zod';
import { counted, hrefs, htmlToText } from '../text';
import type { SourceAdapter, SourceContext, SourceResult } from '../types';

const HN = 'https://hacker-news.firebaseio.com/v0';
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const MAX_COMMENTS = 500;
const MAX_THREADS_SCANNED = 8;

const Id = z.number().int().positive();
const HnItem = z.object({
  id: Id,
  title: z.string().optional(),
  text: z.string().optional(),
  time: z.number().optional(),
  kids: z.array(Id).optional(),
  dead: z.boolean().optional(),
  deleted: z.boolean().optional(),
});
type HnItem = z.infer<typeof HnItem>;
/** Null for an item that is not there. */
const Answer = HnItem.nullable();

/** `Ask HN: Who is hiring? (November 2026)` for the month of `now`. */
export function isThreadFor(title: string | undefined, now: Date): boolean {
  const m = title?.match(/^Ask HN: Who is hiring\? \(([A-Za-z]+) (\d{4})\)/i);
  return (
    !!m &&
    MONTHS.indexOf(m[1]!.toLowerCase()) === now.getUTCMonth() &&
    Number(m[2]) === now.getUTCFullYear()
  );
}

/**
 * One candidate per supported ATS job link in a comment. Comments that link only to careers pages
 * or email addresses yield nothing. The first `|`-separated segments are company and role.
 */
export function parseComment(item: HnItem): Candidate[] {
  if (!item.text || item.dead || item.deleted) return [];
  const links = new Map<string, { ats: AtsId; atsJobId: string; url: string }>();
  for (const href of hrefs(item.text)) {
    const ref = parseAtsJobUrl(href);
    if (ref && !links.has(atsJobKey(ref))) {
      links.set(atsJobKey(ref), { ats: ref.ats, atsJobId: ref.atsJobId, url: href });
    }
  }
  if (links.size === 0) return [];
  const text = htmlToText(item.text);
  const head = (text.split('\n')[0] ?? '')
    .split('|')
    .map((s) => s.trim())
    .filter(Boolean);
  const companyName = (head[0] ?? '').slice(0, 120) || 'Unknown company';
  const title = (head[1] ?? '').slice(0, 160) || `Role at ${companyName}`;
  const location = head.find((s, i) => i >= 2 && /remote|onsite|hybrid|,/i.test(s)) ?? null;
  return [...links.values()].map((l) =>
    Candidate.parse({
      source: 'hn',
      title,
      companyName,
      url: l.url,
      ats: l.ats,
      atsJobId: l.atsJobId,
      description: text,
      location,
      postedAt: item.time ? new Date(item.time * 1000).toISOString() : null,
      raw: { hnId: item.id },
    }),
  );
}

/** The boards a comment links to as a whole. A link that seems to mean one posting is not one. */
export function boardsNamed(item: HnItem): NonNullable<SourceResult['boards']> {
  if (!item.text || item.dead || item.deleted) return [];
  return hrefs(item.text).flatMap((u) => (readAtsLink(u) === null && parseBoardUrl(u)) || []);
}

export const hnAdapter: SourceAdapter = {
  id: 'hn-who-is-hiring',
  async fetch(ctx: SourceContext): Promise<SourceResult> {
    const { http } = ctx;
    let thread: HnItem | null = null;
    try {
      const user = z
        .object({ submitted: z.array(Id) })
        .parse(await http.json<unknown>(`${HN}/user/whoishiring.json`, { hostLimit: 8 }));
      for (const id of user.submitted.slice(0, MAX_THREADS_SCANNED)) {
        const item = Answer.parse(await http.json<unknown>(`${HN}/item/${id}.json`));
        if (item && isThreadFor(item.title, ctx.now)) {
          thread = item;
          break;
        }
      }
    } catch (e) {
      if (e instanceof HttpError)
        return { status: 'unavailable', candidates: [], detail: 'hacker news unreachable' };
      if (e instanceof z.ZodError)
        return { status: 'unavailable', candidates: [], detail: 'unexpected answer' };
      throw e;
    }
    if (!thread) return { status: 'ok', candidates: [], detail: 'no thread for the current month' };

    let failed = 0;
    let unclearLinks = 0;
    const boards: NonNullable<SourceResult['boards']> = [];
    const kids = (thread.kids ?? []).slice(0, MAX_COMMENTS);
    const parsed = await mapLimit(kids, 8, async (id) => {
      try {
        const item = Answer.parse(await http.json<unknown>(`${HN}/item/${id}.json`));
        if (!item) return [];
        const found = parseComment(item);
        if (item.text && !item.dead && !item.deleted)
          unclearLinks += new Set(hrefs(item.text).filter((u) => readAtsLink(u) === 'unresolved'))
            .size;
        boards.push(...boardsNamed(item));
        return found;
      } catch {
        failed++;
        return [] as Candidate[];
      }
    });
    const candidates = parsed.flat();
    if (kids.length > 0 && failed === kids.length) {
      return { status: 'unavailable', candidates: [], detail: 'no comment could be read' };
    }
    return failed
      ? {
          status: 'partial',
          candidates,
          unclearLinks,
          boards,
          detail: `${failed} of ${counted(kids.length, 'comment')} failed`,
        }
      : { status: 'ok', candidates, unclearLinks, boards };
  },
};
