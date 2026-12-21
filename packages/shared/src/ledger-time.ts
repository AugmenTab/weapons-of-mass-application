import { z } from 'zod';

/**
 * Activity time with an explicit precision. `instant` is an actual moment (stored as UTC with the
 * original IANA zone), `date` a calendar date with no invented midnight, `unknown` neither. A
 * missing date is never replaced by today.
 */
export const TimePrecision = z.enum(['instant', 'date', 'unknown']);
export type TimePrecision = z.infer<typeof TimePrecision>;

export const DEFAULT_ZONE = 'America/Chicago';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_RE = /^(\d{2}):(\d{2})(?::(\d{2}))?$/;
const OFFSET_RE = /^(?:Z|[+-]\d{2}:\d{2})$/;
const ISO_INSTANT_RE =
  /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?)(Z|[+-]\d{2}:\d{2})$/;

export function isRealDate(s: string): boolean {
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!));
  return (
    d.getUTCFullYear() === +m[1]! && d.getUTCMonth() === +m[2]! - 1 && d.getUTCDate() === +m[3]!
  );
}

export function isValidZone(zone: string): boolean {
  if (!zone || zone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string): Intl.DateTimeFormat {
  let f = formatters.get(zone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(zone, f);
  }
  return f;
}

interface Wall {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
}

function wallOf(ms: number, zone: string): Wall {
  const parts = Object.fromEntries(
    formatter(zone)
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  return {
    y: +parts.year!,
    mo: +parts.month!,
    d: +parts.day!,
    h: +parts.hour! % 24,
    mi: +parts.minute!,
    s: +parts.second!,
  };
}

/** Minutes east of UTC that `zone` observes at instant `ms`. */
export function offsetMinutes(ms: number, zone: string): number {
  const w = wallOf(ms, zone);
  const asUtc = Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

const pad = (n: number, l = 2) => String(n).padStart(l, '0');

/** Local wall-clock HH:MM of an instant in a zone. */
export function localTimeOf(ms: number, zone: string): string {
  const w = wallOf(ms, zone);
  return `${pad(w.h)}:${pad(w.mi)}`;
}

export function localDateOf(ms: number, zone: string): string {
  const w = wallOf(ms, zone);
  return `${pad(w.y, 4)}-${pad(w.mo)}-${pad(w.d)}`;
}

export function formatOffset(minutes: number): string {
  const sign = minutes < 0 ? '-' : '+';
  const a = Math.abs(minutes);
  return `${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

function parseOffset(o: string): number {
  if (o === 'Z') return 0;
  const sign = o[0] === '-' ? -1 : 1;
  return sign * (Number(o.slice(1, 3)) * 60 + Number(o.slice(4, 6)));
}

export class LedgerTimeError extends Error {
  constructor(
    readonly code:
      | 'invalid_date'
      | 'invalid_time'
      | 'invalid_zone'
      | 'nonexistent_time'
      | 'ambiguous_time'
      | 'contradictory'
      | 'invalid_instant',
    message: string,
    /** For an ambiguous wall time: the offsets that would disambiguate it. */
    readonly options: string[] = [],
  ) {
    super(message);
    this.name = 'LedgerTimeError';
  }
}

/**
 * Resolves a local wall time in `zone` to an instant. A time skipped by a DST change is rejected;
 * a repeated time requires `offset` to pick one of its instants.
 */
export function resolveWallTime(
  date: string,
  time: string,
  zone: string,
  offset?: string | null,
): number {
  if (!isRealDate(date))
    throw new LedgerTimeError('invalid_date', `${date} is not a calendar date.`);
  const tm = TIME_RE.exec(time);
  if (!tm || +tm[1]! > 23 || +tm[2]! > 59 || +(tm[3] ?? 0) > 59) {
    throw new LedgerTimeError('invalid_time', `${time} is not a time of day.`);
  }
  if (!isValidZone(zone)) throw new LedgerTimeError('invalid_zone', `${zone} is not a time zone.`);
  const [y, mo, d] = date.split('-').map(Number) as [number, number, number];
  const naive = Date.UTC(y, mo - 1, d, +tm[1]!, +tm[2]!, +(tm[3] ?? 0));
  const candidates = new Set<number>();
  for (const probe of [naive - 36e5 * 26, naive, naive + 36e5 * 26]) {
    const off = offsetMinutes(probe, zone);
    const ms = naive - off * 60000;
    if (offsetMinutes(ms, zone) === off) candidates.add(ms);
  }
  const found = [...candidates].sort((a, b) => a - b);
  if (found.length === 0) {
    throw new LedgerTimeError(
      'nonexistent_time',
      `${date} ${time} does not exist in ${zone} (the clocks skipped it).`,
    );
  }
  if (offset) {
    if (!OFFSET_RE.test(offset))
      throw new LedgerTimeError('invalid_time', 'Offset must look like -05:00.');
    const want = parseOffset(offset);
    const hit = found.find((ms) => offsetMinutes(ms, zone) === want);
    if (hit === undefined) {
      throw new LedgerTimeError(
        'contradictory',
        `${zone} was not at ${offset} on ${date} ${time}.`,
      );
    }
    return hit;
  }
  if (found.length > 1) {
    throw new LedgerTimeError(
      'ambiguous_time',
      `${date} ${time} happened twice in ${zone}; choose the offset.`,
      found.map((ms) => formatOffset(offsetMinutes(ms, zone))),
    );
  }
  return found[0]!;
}

export const OccurredInput = z.discriminatedUnion('precision', [
  z.object({ precision: z.literal('unknown'), zone: z.string().default(DEFAULT_ZONE) }),
  z.object({
    precision: z.literal('date'),
    date: z.string(),
    zone: z.string().default(DEFAULT_ZONE),
  }),
  z.object({
    precision: z.literal('local'),
    date: z.string(),
    time: z.string(),
    zone: z.string().default(DEFAULT_ZONE),
    offset: z.string().nullable().optional(),
  }),
  z.object({
    precision: z.literal('instant'),
    instant: z.string(),
    zone: z.string().default(DEFAULT_ZONE),
    /** When given, must agree with the instant's local date in `zone`. */
    date: z.string().optional(),
  }),
]);
export type OccurredInput = z.input<typeof OccurredInput>;

export interface Occurred {
  precision: TimePrecision;
  /** UTC ISO string for an instant, else null. */
  instant: string | null;
  /** Local calendar date for instant and date precision, else null. */
  localDate: string | null;
  zone: string;
}

/** Normalizes an activity time. Throws LedgerTimeError for anything invalid or contradictory. */
export function resolveOccurred(raw: OccurredInput): Occurred {
  const input = OccurredInput.parse(raw);
  if (!isValidZone(input.zone)) {
    throw new LedgerTimeError('invalid_zone', `${input.zone} is not a time zone.`);
  }
  switch (input.precision) {
    case 'unknown':
      return { precision: 'unknown', instant: null, localDate: null, zone: input.zone };
    case 'date':
      if (!isRealDate(input.date)) {
        throw new LedgerTimeError('invalid_date', `${input.date} is not a calendar date.`);
      }
      return { precision: 'date', instant: null, localDate: input.date, zone: input.zone };
    case 'local': {
      const ms = resolveWallTime(input.date, input.time, input.zone, input.offset);
      return {
        precision: 'instant',
        instant: new Date(ms).toISOString(),
        localDate: input.date,
        zone: input.zone,
      };
    }
    case 'instant': {
      const m = ISO_INSTANT_RE.exec(input.instant);
      if (!m || !isRealDate(m[1]!)) {
        throw new LedgerTimeError(
          'invalid_instant',
          'An exact time needs a date, a time and an offset, such as 2026-12-12T23:59:00-06:00.',
        );
      }
      const ms = Date.parse(input.instant);
      if (Number.isNaN(ms)) throw new LedgerTimeError('invalid_instant', 'Not a valid time.');
      if (m[3] !== 'Z' && parseOffset(m[3]!) !== offsetMinutes(ms, input.zone)) {
        throw new LedgerTimeError(
          'contradictory',
          `${input.zone} was not at ${m[3]} at that moment; check the offset or the zone.`,
        );
      }
      const localDate = localDateOf(ms, input.zone);
      if (input.date !== undefined && input.date !== localDate) {
        throw new LedgerTimeError(
          'contradictory',
          `The date ${input.date} disagrees with the exact time, which is ${localDate} in ${input.zone}.`,
        );
      }
      return {
        precision: 'instant',
        instant: new Date(ms).toISOString(),
        localDate,
        zone: input.zone,
      };
    }
  }
}

/** A CSV cell: blank is unknown, YYYY-MM-DD a date, an ISO time with offset an instant. */
export function occurredFromCell(cell: string, zone: string): Occurred {
  const v = cell.trim();
  if (v === '') return resolveOccurred({ precision: 'unknown', zone });
  if (DATE_RE.test(v)) return resolveOccurred({ precision: 'date', date: v, zone });
  return resolveOccurred({ precision: 'instant', instant: v, zone });
}

/** Adds whole calendar days to a YYYY-MM-DD date. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

/** 0 = Sunday. */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

/** The Sunday that starts the week containing `date`. */
export const weekStart = (date: string): string => addDays(date, -weekdayOf(date));

/** UTC instant of local midnight starting `date` in `zone` (the first existing instant that day). */
export function localMidnight(date: string, zone: string): number {
  try {
    return resolveWallTime(date, '00:00', zone);
  } catch (e) {
    if (e instanceof LedgerTimeError && e.code === 'ambiguous_time') {
      return resolveWallTime(date, '00:00', zone, e.options[0]);
    }
    if (e instanceof LedgerTimeError && e.code === 'nonexistent_time') {
      // Midnight skipped: the day starts at the first instant after the gap.
      for (let mi = 1; mi <= 120; mi++) {
        try {
          return resolveWallTime(date, `${pad(Math.floor(mi / 60))}:${pad(mi % 60)}`, zone);
        } catch {
          /* keep looking */
        }
      }
    }
    throw e;
  }
}

/** Length of a local calendar day in hours (23 or 25 across DST changes). */
export const localDayHours = (date: string, zone: string): number =>
  (localMidnight(addDays(date, 1), zone) - localMidnight(date, zone)) / 36e5;
