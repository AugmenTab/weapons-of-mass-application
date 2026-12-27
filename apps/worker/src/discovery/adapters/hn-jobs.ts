import { HttpError, mapLimit, type Http } from '@wma/discovery';
import { z } from 'zod';
import { counted, htmlToText } from '../text';

const HN = 'https://hacker-news.firebaseio.com/v0';
const MAX_STORIES = 30;

const Story = z.object({
  id: z.number().int().positive(),
  type: z.literal('job'),
  title: z.string().trim().min(1),
  url: z.string().optional(),
  text: z.string().optional(),
  time: z.number().optional(),
  dead: z.boolean().optional(),
  deleted: z.boolean().optional(),
});

/** Something worth looking into. Where to apply is not known, and nothing here claims it is. */
export interface FeedLead {
  key: string;
  title: string;
  /** The feed's own page about it. */
  source: string;
  /** Where the feed says it leads. Never opened here, and no proof of who runs it. */
  claimedUrl: string | null;
  text: string | null;
  postedAt: string | null;
}
export interface FeedResult {
  status: 'ok' | 'partial' | 'unavailable';
  leads: FeedLead[];
  detail?: string;
}

const claimed = (url: string | undefined): string | null => {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
};

/** Job stories need no list of employers. The monthly hiring thread is a separate source. */
export async function readJobStories(http: Http): Promise<FeedResult> {
  let ids: number[];
  try {
    ids = z
      .array(z.number().int().positive())
      .parse(await http.json<unknown>(`${HN}/jobstories.json`));
  } catch (e) {
    if (e instanceof HttpError || e instanceof z.ZodError)
      return { status: 'unavailable', leads: [], detail: 'job stories could not be read' };
    throw e;
  }
  const wanted = [...new Set(ids)].slice(0, MAX_STORIES);
  let failed = 0;
  const read = await mapLimit(wanted, 8, async (id): Promise<FeedLead[]> => {
    try {
      const s = Story.parse(await http.json<unknown>(`${HN}/item/${id}.json`));
      if (s.id !== id) throw new Error('another item');
      if (s.dead || s.deleted) return [];
      return [
        {
          key: `hn:${id}`,
          title: s.title,
          source: `https://news.ycombinator.com/item?id=${id}`,
          claimedUrl: claimed(s.url),
          text: s.text ? htmlToText(s.text) : null,
          postedAt: s.time ? new Date(s.time * 1000).toISOString() : null,
        },
      ];
    } catch {
      failed++;
      return [];
    }
  });
  const leads = read.flat();
  if (!failed) return { status: 'ok', leads };
  return {
    status: failed === wanted.length ? 'unavailable' : 'partial',
    leads,
    detail: `${failed} of ${counted(wanted.length, 'story', 'stories')} failed`,
  };
}
