import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { discovery } from '@wma/db';
import { parseBoardUrl } from '@wma/discovery';
import { PageKind, Publisher } from '@wma/shared/research';
import { onDomain, OrganizationInput } from '@wma/shared/verification';
import { isValidZone, LedgerTimeError, addDays, localDateOf, resolveWallTime } from '@wma/shared';

const board = z.string().transform((url, ctx) => {
  const b = parseBoardUrl(url);
  if (b) return { ats: b.ats, slug: b.boardSlug.toLowerCase(), region: b.region };
  ctx.addIssue({ code: 'custom', message: 'not an Ashby, Greenhouse or Lever board' });
  return z.NEVER;
});
const page = z.string().refine((s) => {
  const u = URL.canParse(s) ? new URL(s) : null;
  return u?.protocol === 'https:' && !u.port && !u.username && /\.[a-z]{2,}$/.test(u.hostname);
}, 'not a public https address');

/** An employer the owner knows: its own site, the boards it uses and the pages that say so. */
export const Employer = z
  .strictObject({
    name: z.string().trim().min(1).max(200),
    domain: OrganizationInput.shape.domain.unwrap(),
    boards: z.array(board).min(1).max(10),
    pages: z.array(page).max(5).default([]),
    /** Other domains it runs itself. */
    other_domains: z.array(OrganizationInput.shape.domain.unwrap()).max(10).default([]),
    /** Public pages that say what kind of organization it is, and who put each of them up. */
    research: z
      .array(z.strictObject({ url: page, publisher: Publisher, kind: PageKind }))
      .max(24)
      .default([]),
  })
  .refine(
    (e) =>
      e.research.every(
        (r) =>
          (r.publisher === 'employer') ===
          [e.domain, ...e.other_domains].some((d) => onDomain(r.url, d)),
      ),
    {
      path: ['research'],
      message: 'a page on its own domains is by the employer, and no other is',
    },
  )
  .refine((e) => e.pages.every((p) => onDomain(p, e.domain)), {
    path: ['pages'],
    message: 'only pages on its own domain',
  });
export type Employer = z.infer<typeof Employer>;

/**
 * A page somebody else runs that the owner trusts, and the exact sentence on it that settles
 * something. `{name}` and `{domain}` stand for the employer.
 */
export const Reference = z
  .strictObject({
    url: page.refine(
      (u) => /\{(?:name|domain)\}/.test(u) || !/[{}]/.test(u),
      'unknown placeholder',
    ),
    sentence: z
      .string()
      .trim()
      .min(10)
      .max(500)
      .refine((s) => /\{(?:name|domain)\}/.test(s), 'has to name the employer: use {name}'),
    shows: z.enum(['registered', 'nothing_found']),
    /** The category of your principle, for `nothing_found`. */
    category: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,59}$/)
      .optional(),
  })
  .refine((r) => (r.shows === 'nothing_found') === (r.category !== undefined), {
    path: ['category'],
    message: 'belongs to nothing_found, and only there',
  });
export type Reference = z.infer<typeof Reference>;

/** What discovery reads. Nothing in it is required: without the file, public feeds are read. */
export const Settings = z.strictObject({
  /** Boards to follow, by their public address. */
  boards: z.array(board).max(100).default([]),
  employers: z.array(Employer).max(200).default([]),
  references: z.array(Reference).max(20).default([]),
  /** Words in a title that make a posting worth keeping. They never clear a job. */
  titles: z.array(z.string().trim().min(2).max(80)).min(1).default(['engineer', 'developer']),
  hacker_news: z.boolean().default(true),
  /** A folder that job alerts are synchronized to, as files or as a Maildir. */
  alerts_folder: z.string().refine(isAbsolute, 'use a full path').nullable().default(null),
  /** After this many days without a message the delivery counts as stalled. */
  alerts_expected_days: z.number().int().min(1).max(60).default(3),
  /** Local time of the daily run. */
  at: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .default('08:00'),
  /** Defaults to the time zone of the instance. */
  timezone: z.string().refine(isValidZone, 'not a time zone').optional(),
});
export type Settings = z.infer<typeof Settings>;

export const settingsFile = (configDir: string) => join(configDir, 'discovery.json');
export class SettingsError extends Error {}
export function readSettings(configDir: string): Settings {
  const file = settingsFile(configDir);
  if (!existsSync(file)) return Settings.parse({});
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw new SettingsError('config/discovery.json is not valid JSON');
  }
  const r = Settings.safeParse(raw);
  if (r.success) return r.data;
  const where = r.error.issues.map((i) => `${i.path.join('.') || 'file'}: ${i.message}`);
  throw new SettingsError(`config/discovery.json: ${where.join('; ')}`);
}

function instantOf(date: string, at: string, zone: string): number {
  try {
    return resolveWallTime(date, at, zone);
  } catch (e) {
    if (!(e instanceof LedgerTimeError)) throw e;
    // The clocks repeat this time: the first one counts.
    if (e.options[0]) return resolveWallTime(date, at, zone, e.options[0]);
    // The clocks skip it: an hour later exists.
    const later = String(Number(at.slice(0, 2)) + 1).padStart(2, '0');
    return resolveWallTime(date, `${later}${at.slice(2)}`, zone);
  }
}
/**
 * The newest daily run that should have started by now. One that was missed while the machine was
 * off is therefore still due, and several missed ones are one.
 */
export function dueSlot(now: Date, at: string, zone: string): string {
  let date = localDateOf(now.getTime(), zone);
  if (instantOf(date, at, zone) > now.getTime()) date = addDays(date, -1);
  return `${date} ${at} ${zone}`;
}

export const boardKeys = (s: Settings) =>
  new Set([...s.boards, ...s.employers.flatMap((e) => e.boards)].map(discovery.boardKey));
