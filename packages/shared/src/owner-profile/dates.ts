import { z } from 'zod';

/**
 * Dates as precise as their source, and time worked computed from them without rounding up.
 *
 * A period is half-open: `end` is the first day after it. A month or year alone says only that the
 * boundary fell somewhere inside it, so every total comes as a proven and a possible figure.
 */

const isRealDate = (s: string) => {
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
};
export const DayDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(isRealDate, 'Not a real calendar date.');
/** YYYY, YYYY-MM or YYYY-MM-DD, exactly as known. */
export const PartialDate = z
  .string()
  .regex(/^\d{4}(-(0[1-9]|1[0-2])(-\d{2})?)?$/, 'Use YYYY, YYYY-MM or YYYY-MM-DD.')
  .refine((s) => s.length < 10 || isRealDate(s), 'Not a real calendar date.');
export type PartialDate = z.infer<typeof PartialDate>;

/** `end: null` means still going on; `end: 'unknown'` that nobody knows when it ended. */
export const Period = z
  .strictObject({
    start: z.union([PartialDate, z.literal('unknown')]),
    end: z.union([PartialDate, z.literal('unknown')]).nullable(),
  })
  .refine(
    (p) =>
      p.start === 'unknown' ||
      p.end === null ||
      p.end === 'unknown' ||
      earliest(p.start) < latest(p.end),
    'The end must be after the start.',
  );
export type Period = z.infer<typeof Period>;

const DAY = 86_400_000;
/** Days since 1970-01-01. */
type Day = number;
const dayOf = (iso: string): Day => Date.parse(`${iso}T00:00:00Z`) / DAY;
const ymd = (d: Day): [number, number, number] => {
  const x = new Date(d * DAY);
  return [x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()];
};
const utc = (y: number, m: number, d: number): Day => Date.UTC(y, m, d) / DAY;

function earliest(d: PartialDate): Day {
  return dayOf(d.length === 4 ? `${d}-01-01` : d.length === 7 ? `${d}-01` : d);
}
/** The first day that is certainly past the stated date's uncertainty. */
function latest(d: PartialDate): Day {
  if (d.length === 10) return dayOf(d);
  const [y, m] = ymd(earliest(d));
  return d.length === 4 ? utc(y + 1, 0, 1) : utc(y, m + 1, 1);
}

/** The day after an exact date, or null when it cannot be written as YYYY-MM-DD. */
export function dayAfter(d: string): string | null {
  const next = new Date((dayOf(d) + 1) * DAY).toISOString().slice(0, 10);
  return DayDate.safeParse(next).success ? next : null;
}

type Range = [Day, Day];

/**
 * Whether no reading of the two periods puts `inner` inside `outer`. Unknown and partial dates get
 * the benefit of the doubt; "still going on" contradicts an end that has passed by `asOf`.
 */
export function cannotFitWithin(inner: Period, outer: Period, asOf: string): boolean {
  if (outer.start !== 'unknown') {
    const from = earliest(outer.start);
    const lastStart = (d: PartialDate) => (d.length === 10 ? dayOf(d) : latest(d) - 1);
    if (inner.start !== 'unknown' && lastStart(inner.start) < from) return true;
    if (inner.end !== null && inner.end !== 'unknown' && latest(inner.end) <= from) return true;
  }
  if (outer.end !== null && outer.end !== 'unknown') {
    const to = latest(outer.end);
    if (inner.start !== 'unknown' && earliest(inner.start) >= to) return true;
    if (inner.end === null) return to < dayOf(asOf);
    if (inner.end !== 'unknown' && earliest(inner.end) > to) return true;
  }
  return false;
}

const merge = (ranges: Range[]): Range[] => {
  const out: Range[] = [];
  for (const [a, b] of ranges.filter(([a, b]) => a < b).sort((x, y) => x[0] - y[0])) {
    const last = out.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
};

const subtract = (from: Range[], cuts: Range[]): Range[] =>
  merge(cuts).reduce<Range[]>(
    (left, [c, d]) =>
      left.flatMap(([a, b]): Range[] =>
        d <= a || c >= b ? [[a, b]] : [[a, Math.min(b, c)] as Range, [Math.max(a, d), b] as Range],
      ),
    merge(from),
  );

const intersect = (a: Range[], b: Range[]): Range[] =>
  merge(a.flatMap(([s, e]) => b.map(([c, d]): Range => [Math.max(s, c), Math.min(e, d)])));

/** Complete months from `a` to `b`. A missing day (Jan 31 + 1 month) counts from the next one. */
function fullMonths(a: Day, b: Day, generous: boolean): { months: number; rest: number } {
  const [y, m, d] = ymd(a);
  const plus = (n: number): Day => {
    const exact = utc(y, m + n, d);
    const nextMonth = utc(y, m + n + 1, 1);
    return exact < nextMonth ? exact : generous ? nextMonth - 1 : nextMonth;
  };
  const [y2, m2] = ymd(b);
  let months = Math.max(0, (y2 - y) * 12 + (m2 - m));
  while (months > 0 && plus(months) > b) months--;
  return { months, rest: b - plus(months) };
}

export interface Tenure {
  /** Complete months the dates prove. Never rounded up. */
  proven_months: number;
  /** The most the same dates could allow. */
  possible_months: number;
}

export interface Work {
  worked: readonly Period[];
  /** Time off from this work only. It never cancels other work done at the same time. */
  away?: readonly Period[];
  /** The formal bounds of this work. Time outside them does not count. */
  within?: Period;
}

/**
 * Distinct time covered by all of `work`, up to `asOf`. Overlapping and adjacent periods count
 * once. The proven figure uses the shortest reading of every work date and the longest of every
 * absence; the possible figure the reverse. Formal bounds are read the same way as the work.
 */
export function tenure(work: readonly Work[], asOf: string): Tenure {
  const limit = dayOf(DayDate.parse(asOf));
  const clip = (a: Day, b: Day): Range => [a, Math.min(b, limit)];
  const shortest = (p: Period): Range[] =>
    p.start === 'unknown' || p.end === 'unknown'
      ? []
      : [clip(latest(p.start), p.end === null ? limit : earliest(p.end))];
  const longest = (p: Period): Range[] => [
    clip(
      p.start === 'unknown' ? 0 : earliest(p.start),
      p.end === null || p.end === 'unknown' ? limit : latest(p.end),
    ),
  ];
  const counted = (w: Work, read: (p: Period) => Range[], readAway: (p: Period) => Range[]) => {
    const worked = merge(w.worked.flatMap(read));
    return subtract(
      w.within ? intersect(worked, read(w.within)) : worked,
      (w.away ?? []).flatMap(readAway),
    );
  };
  const proven = merge(work.flatMap((w) => counted(w, shortest, longest)));
  const possible = merge(work.flatMap((w) => counted(w, longest, shortest)));
  const loose = possible.map(([a, b]) => fullMonths(a, b, true));
  return {
    proven_months: proven.reduce((n, [a, b]) => n + fullMonths(a, b, false).months, 0),
    possible_months:
      loose.reduce((n, x) => n + x.months, 0) +
      Math.floor(loose.reduce((n, x) => n + x.rest, 0) / 28),
  };
}
