/**
 * Whether a posting that a web search found is still open. A search often reads a saved copy, and an
 * old copy of an open posting says "open" and "1 day ago" for ever. So neither counts here. What
 * counts is a board that lists it now, the number LinkedIn gave it, and a date written out in full.
 */
export type Openness = 'listed_now' | 'recent' | 'old' | 'unknown';
const DAY = 86_400_000;
export const RECENT_DAYS = 30;
/** LinkedIn numbers its postings upwards, about twelve million a month (August to December 2026). */
const PER_DAY = 12e6 / 30;

export const linkedInNumber = (key: string): number | null =>
  Number(/^linkedin:(\d+)$/.exec(key)?.[1] ?? NaN) || null;
/** Postings with a lower number are older than `RECENT_DAYS`. */
export const oldestRecent = (newest: number): number => Math.round(newest - RECENT_DAYS * PER_DAY);
/** Days behind the newest number that was seen, or null for a posting without such a number. */
export function daysBehind(key: string, newest: number): number | null {
  const n = linkedInNumber(key);
  return n === null ? null : Math.max(0, (newest - n) / PER_DAY);
}

const MONTHS = 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ');
const UNIT = { day: 1, week: 7, month: 30, year: 365 } as const;
/**
 * How old the words say it is, in days. A full date is exact. "3 months ago" was true when the copy
 * was made, so it is that old at least. Anything younger that is said this way tells nothing.
 */
export function postedAge(
  words: string | null | undefined,
  now: Date,
): { days: number; exact: boolean } | null {
  if (!words) return null;
  const month = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase());
  const dates: number[] = [];
  for (const m of words.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g))
    dates.push(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  for (const m of words.matchAll(/\b([A-Z][a-z]{2,8})\.? (\d{1,2}),? (\d{4})\b/g))
    if (month(m[1]!) >= 0) dates.push(Date.UTC(+m[3]!, month(m[1]!), +m[2]!));
  for (const m of words.matchAll(/\b(\d{1,2}) ([A-Z][a-z]{2,8})\.? (\d{4})\b/g))
    if (month(m[2]!) >= 0) dates.push(Date.UTC(+m[3]!, month(m[2]!), +m[1]!));
  // Month first, as in the United States. When that is no date, the day came first.
  for (const m of words.matchAll(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/g)) {
    const [a, b] = [+m[1]!, +m[2]!];
    dates.push(a > 12 ? Date.UTC(+m[3]!, b - 1, a) : Date.UTC(+m[3]!, a - 1, b));
  }
  // The first is when it was posted. A later one may be when it closes.
  const [first] = dates.filter((d) => d <= now.getTime() + DAY);
  if (first !== undefined) return { days: Math.max(0, (now.getTime() - first) / DAY), exact: true };
  const ago = /\b(\d+)\+?\s*(day|week|month|year)s?\b[^.;]{0,6}\bago\b/i.exec(words);
  if (!ago) return null;
  return { days: +ago[1]! * UNIT[ago[2]!.toLowerCase() as keyof typeof UNIT], exact: false };
}

export function openness(p: {
  /** A board lists it at this moment, by its own public interface. */
  listed: boolean;
  keys: readonly string[];
  posted: readonly (string | null | undefined)[];
  newest: number;
  now: Date;
}): Openness {
  if (p.listed) return 'listed_now';
  const said = p.posted.flatMap((w) => postedAge(w, p.now) ?? []);
  const behind = p.keys.flatMap((k) => daysBehind(k, p.newest) ?? []);
  if (behind.some((d) => d <= RECENT_DAYS)) return 'recent';
  if (said.some((s) => s.exact && s.days <= RECENT_DAYS)) return 'recent';
  if (behind.length || said.some((s) => s.days >= RECENT_DAYS)) return 'old';
  return 'unknown';
}
