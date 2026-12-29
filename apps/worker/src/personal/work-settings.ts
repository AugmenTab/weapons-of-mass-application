import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExclusionPolicy } from '@wma/shared/assessment';
import { z } from 'zod';

/**
 * What the unattended search goes by. It is the owner's own and lives in the configuration of the
 * instance, never beside the code. `background` and `policy` go to Codex with a posting. `searches`
 * and the employer's name are all that a web search ever gets to see.
 */
export const WorkSettings = z.strictObject({
  schema: z.literal('woma.work/1'),
  background: z.string().min(100).max(40_000),
  policy: z.string().min(100).max(40_000),
  exclusions: ExclusionPolicy,
  /** Each is one search on every site, in a few wordings. */
  searches: z
    .array(
      z.strictObject({
        name: z.string().min(2).max(60),
        words: z.array(z.string().min(3).max(200)).min(1).max(10),
      }),
    )
    .min(1)
    .max(20),
  /** A title has to have one of the first and none of the second to be read. */
  titles: z.array(z.string().min(2)).min(1),
  other_titles: z.array(z.string().min(2)).default([]),
  /** What is read and assessed first. It changes the order only. */
  first: z
    .array(z.strictObject({ words: z.string().min(1), points: z.number().int().min(-50).max(50) }))
    .max(60)
    .default([]),
  search_every_hours: z.number().int().min(1).max(168).default(8),
  /** Rests while more than this much of a window of the plan is used, so that some is left. */
  most_of_plan: z.number().int().min(10).max(100).default(80),
});
export type WorkSettings = z.infer<typeof WorkSettings>;

export class WorkSettingsError extends Error {}
export const workFile = (configDir: string) => join(configDir, 'work.json');
export function readWorkSettings(configDir: string): WorkSettings | null {
  const file = workFile(configDir);
  if (!existsSync(file)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new WorkSettingsError('config/work.json is not valid JSON');
  }
  const r = WorkSettings.safeParse(raw);
  if (r.success) return r.data;
  // Fields only: a message may not carry what is written there.
  const where = r.error.issues.map((i) => i.path.join('.') || 'file');
  throw new WorkSettingsError(`config/work.json: check ${[...new Set(where)].join(', ')}`);
}

const plain = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}+#.]+/gu, ' ')} `;
/** Whole words, so that `java` is not found in `javascript`. */
export const says = (text: string, words: string) => plain(text).includes(plain(words));
export const worthReading = (s: WorkSettings) => (title: string) =>
  s.titles.some((t) => says(title, t)) && !s.other_titles.some((t) => says(title, t));
export const pointsOf = (s: WorkSettings, title: string, text: string): number =>
  s.first.reduce(
    (n, f) => n + (says(title, f.words) ? 2 * f.points : says(text, f.words) ? f.points : 0),
    0,
  );
