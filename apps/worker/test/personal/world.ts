import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { discovery } from '@wma/db';
import { Settings } from '../../src/personal/settings';

/**
 * Made-up public sources that answer from memory, as they are on the first and the second day.
 * Used by tests and by `cycle.ts` only. The real command has no way to reach it.
 */
export const DAYS = ['2026-12-21T14:30:00Z', '2026-12-22T14:30:00Z'] as const;
export const SLOTS = DAYS.map((d) => `${d.slice(0, 10)} 08:00 America/Chicago`);
const HN = 'hacker-news.firebaseio.com/v0';
const RELAY = 'https://jobs.lever.co/cedar/00000000-0000-4000-8000-000000000001';

const juniper = (id: number, title: string, content: string) => ({
  id,
  title,
  absolute_url: `https://boards.greenhouse.io/juniper/jobs/${id}`,
  location: { name: 'Remote, US' },
  content,
});
const answers = (day: 0 | 1): Record<string, unknown> => ({
  'boards-api.greenhouse.io/v1/boards/juniper/jobs': {
    jobs: [
      juniper(1, 'Platform Engineer', '&lt;p&gt;We make paper.&lt;/p&gt;'),
      juniper(2, 'Tools Engineer', day ? 'Now with on-call.' : 'No on-call.'),
      ...(day ? [] : [juniper(3, 'Data Engineer', 'Pipelines.')]),
      juniper(4, 'Office Manager', 'Not for this search.'),
    ],
  },
  'api.lever.co/v0/postings/cedar': [
    {
      id: '00000000-0000-4000-8000-000000000001',
      text: 'Relay Engineer',
      descriptionPlain: 'We fix relays.',
      lists: [{ text: 'Terms', content: '<li>Fully remote</li>' }],
      salaryRange: { min: 150000, max: 170000, currency: 'USD', interval: 'per-year-salary' },
    },
  ],
  'api.ashbyhq.com/posting-api/job-board/willow': day
    ? undefined
    : {
        jobs: [
          {
            id: '00000000-0000-4000-8000-0000000000a1',
            title: 'Compiler Engineer',
            descriptionPlain: 'Compilers.',
          },
        ],
      },
  [`${HN}/user/whoishiring.json`]: { submitted: [10] },
  [`${HN}/item/10.json`]: {
    id: 10,
    title: 'Ask HN: Who is hiring? (December 2026)',
    kids: [11],
  },
  [`${HN}/item/11.json`]: {
    id: 11,
    text: `Cedar Example | Relay Engineer | Remote<p><a href="${RELAY}">${RELAY}</a>`,
  },
  [`${HN}/jobstories.json`]: [20, 21],
  [`${HN}/item/20.json`]: {
    id: 20,
    type: 'job',
    title: 'Birch Example (YC S26) is hiring a founding engineer',
    url: 'https://birch.example/jobs',
  },
  [`${HN}/item/21.json`]: { id: 21, type: 'job', title: 'Alder Example hires a chef' },
});

/** A third look: one row of a board is broken, another text differs, and a link names two jobs. */
export const IN_PART: Record<string, unknown> = {
  'boards-api.greenhouse.io/v1/boards/juniper/jobs': {
    jobs: [
      juniper(1, 'Platform Engineer', '&lt;p&gt;We make paper.&lt;/p&gt;'),
      juniper(2, 'Tools Engineer', 'Cut off in the'),
      { id: 5 },
    ],
  },
  [`${HN}/item/11.json`]: {
    id: 11,
    text: `Cedar Example | Relay Engineer | Remote<p><a href="${RELAY}">${RELAY}</a> <a href="https://boards.greenhouse.io/juniper/jobs/1/jobs/2">both</a>`,
  },
};

/** What a source answers, and every address that was asked for. */
export function world(day: 0 | 1, over: Record<string, unknown> = {}) {
  const all = { ...answers(day), ...over };
  const asked: string[] = [];
  const get = (async (input: unknown) => {
    const u = new URL(String(input));
    asked.push(u.host + u.pathname);
    const body = all[u.host + u.pathname];
    if (body instanceof Response) return body.clone();
    return body === undefined
      ? new Response('down', { status: 503 })
      : new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return { asked, fetch: get };
}

const mail = (day: number, body: string) =>
  `From: alerts@example.org\r\nDate: ${new Date(DAYS[day]!).toUTCString()}\r\nSubject: Jobs\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`;
/** Two aliases of one listing, a job that only LinkedIn shows, and a link without a number. */
export const MAIL = [
  mail(
    0,
    'https://boards.greenhouse.io/juniper/jobs/1?gh_src=SECRET https://job-boards.greenhouse.io/juniper/jobs/1 ' +
      'https://www.linkedin.com/comm/jobs/view/1234/?trackingId=SECRET',
  ),
  mail(1, 'https://www.indeed.com/rc/clk?tracker=opaque https://www.linkedin.com/jobs/view/1234'),
];
/** Delivers a day's message the way a mail synchronizer does. */
export function deliver(folder: string, day: 0 | 1): void {
  for (const d of ['new', 'cur', 'tmp']) mkdirSync(join(folder, d), { recursive: true });
  writeFileSync(join(folder, 'new', `17000000${day}.M1.example`), MAIL[day]!);
}
export const settings = (alerts_folder: string | null): Settings =>
  Settings.parse({
    boards: ['https://boards.greenhouse.io/juniper', 'https://jobs.ashbyhq.com/willow'],
    alerts_folder,
  });
export const summary = (r: {
  sources: { source: string; status: string; counts: discovery.Counts }[];
}) =>
  Object.fromEntries(
    r.sources.map((s) => [
      s.source,
      [
        s.status,
        ...Object.entries(s.counts)
          .filter(([, n]) => n)
          .map(([k, n]) => `${n} ${k}`),
      ].join(', '),
    ]),
  );
