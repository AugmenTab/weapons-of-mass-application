import { boardApiUrl, boardPublicUrl } from '@wma/discovery';
import { assertExternalCapability } from '@wma/shared';
import { createHash } from 'node:crypto';
import { z } from 'zod';

const board = z
  .object({
    ats: z.enum(['lever', 'greenhouse', 'ashby']),
    slug: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,75}$/),
    employer: z.string().trim().min(1),
  })
  .strict();
export const watch = z
  .object({
    boards: z.array(board).max(100),
    titles: z.array(z.string().trim().min(1)).min(1),
    flag: z.array(z.string().trim().min(1)).default([]),
  })
  .strict();
type Watch = z.infer<typeof watch>;
const row = z.record(z.string(), z.unknown());
const str = (v: unknown) => (typeof v === 'string' ? v : '');
export const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
function plain(v: unknown) {
  return str(v)
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/<[^>]{0,500}>/g, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&nbsp;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}
function normalize(b: Watch['boards'][number], raw: unknown, config: Watch) {
  const j = row.parse(raw);
  const id = z.union([z.string(), z.number().int().positive()]).parse(j.id).toString();
  if (!/^[a-z0-9_-]+$/i.test(id)) throw Error('id');
  const base = boardPublicUrl(b.ats, b.slug);
  const url = base + (b.ats === 'greenhouse' ? '/jobs/' : '/') + id;
  const title = z
    .string()
    .trim()
    .min(1)
    .parse(b.ats === 'lever' ? j.text : j.title);
  let location = str(j.location),
    description = str(j.descriptionPlain);
  const compensation = j.compensation ?? j.salaryRange ?? j.pay_input_ranges ?? null;
  if (b.ats === 'greenhouse') {
    location = str(row.parse(j.location).name);
    description = plain(j.content);
  } else if (b.ats === 'lever') {
    location = str(row.parse(j.categories ?? {}).location);
    description = [
      description || plain(j.description),
      ...z
        .array(row)
        .parse(j.lists ?? [])
        .map((l) => plain(l.text) + ' ' + plain(l.content)),
      str(j.additionalPlain) || plain(j.additional),
      plain(j.salaryDescription),
    ]
      .filter(Boolean)
      .join('\n');
  }
  const text = [title, location, str(j.workplaceType), description, JSON.stringify(compensation)]
    .join('\n')
    .toLowerCase();
  const flags = config.flag.filter((s) => text.includes(s.toLowerCase()));
  const titleMatch = config.titles.some((s) => title.toLowerCase().includes(s.toLowerCase()));
  const item = {
    ...b,
    id,
    title,
    location,
    url,
    description,
    compensation,
    workplace: str(j.workplaceType),
    flags,
    titleMatch,
  };
  return { ...item, revision: digest(JSON.stringify([item, j])), raw: j };
}
export type Lead = ReturnType<typeof normalize>;
export async function scan(config: Watch, get: typeof fetch = fetch) {
  const jobs = new Map<string, Lead>(),
    failures: string[] = [];
  for (const b of config.boards) {
    assertExternalCapability('lead_fetch');
    try {
      const res = await get(boardApiUrl(b.ats, b.slug, { full: true }), {
        redirect: 'error',
        signal: AbortSignal.timeout(20000),
      });
      if (!res.ok || !res.body) throw Error('source');
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const part of res.body) {
        size += part.length;
        if (size > 32_000_000) throw Error('size');
        chunks.push(Buffer.from(part));
      }
      const data = JSON.parse(Buffer.concat(chunks).toString());
      const rows = z.array(z.unknown()).parse(b.ats === 'lever' ? data : row.parse(data).jobs);
      for (const entry of rows) {
        try {
          const job = normalize(b, entry, config);
          jobs.set(job.url, job);
        } catch {
          failures.push(b.ats + '/' + b.slug + ': invalid listing');
        }
      }
    } catch {
      failures.push(b.ats + '/' + b.slug + ': board unavailable');
    }
  }
  const leads = [...jobs.values()].sort(
    (a, b) => Number(b.titleMatch) - Number(a.titleMatch) || a.flags.length - b.flags.length,
  );
  return { at: new Date().toISOString(), failures, leads };
}

// Start without an employer list. Links from the public job feed are evidence only.
export async function stories(get: typeof fetch = fetch) {
  const base = 'https://hacker-news.firebaseio.com/v0/';
  async function read(path: string) {
    assertExternalCapability('lead_fetch');
    const r = await get(base + path + '.json', {
      redirect: 'error',
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) throw Error('feed');
    return r.json();
  }
  const jobs: { id: string; title: string; url: string; source: string }[] = [];
  const failures: string[] = [];
  try {
    const ids = z.array(z.number().int().positive()).parse(await read('jobstories'));
    for (const id of [...new Set(ids)].slice(0, 30)) {
      assertExternalCapability('lead_fetch');
      try {
        const item = z
          .object({
            id: z.literal(id),
            type: z.literal('job'),
            title: z.string().min(1),
            url: z.string().optional(),
            dead: z.boolean().optional(),
            deleted: z.boolean().optional(),
          })
          .parse(await read('item/' + id));
        if (item.dead || item.deleted) continue;
        const source = 'https://news.ycombinator.com/item?id=' + id;
        const link = new URL(item.url || source);
        jobs.push({
          id: 'hn:' + id,
          title: item.title,
          source,
          url: link.protocol === 'https:' && !link.username && !link.password ? link.href : source,
        });
      } catch {
        failures.push('HN: item ' + id);
      }
    }
  } catch {
    failures.push('HN: feed unavailable');
  }
  return { jobs, failures };
}
