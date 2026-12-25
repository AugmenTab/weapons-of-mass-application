import { z } from 'zod';

/**
 * What a batch of small jobs would leave after costs, per hour of a person's time. A projection
 * only: it is never recorded as work done or money earned. Money is exact decimal arithmetic;
 * anything not entered stays unknown and makes whatever depends on it unknown.
 */

const Decimal = z.string().regex(/^\d{1,12}(\.\d{1,6})?$/, 'Use digits, with a dot for decimals.');
const Known = Decimal.nullable();

export const PilotScenario = z.strictObject({
  name: z.string().trim().min(1).max(60),
  /** Units sent, and units the client accepted and pays for. */
  attempted: Known,
  accepted: Known,
  price_per_unit: Known,
  /** Charged for every attempt, accepted or not. */
  compute_per_attempt: Known,
  platform_fees: Known,
  rework_cost: Known,
  other_costs: Known,
  hours: z.strictObject({
    review_per_attempt: Known,
    rework: Known,
    acquisition: Known,
    support: Known,
    maintenance: Known,
    /** Building it. Counted in the first period only. */
    setup: Known,
  }),
});
export type PilotScenario = z.infer<typeof PilotScenario>;
export const PilotInput = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/),
  /** What one period is, such as "month". */
  period: z.string().trim().min(1).max(40),
  scenarios: z.array(PilotScenario).min(1).max(5),
});
export type PilotInput = z.infer<typeof PilotInput>;

const SCALE = 6;
const UNIT = 10n ** BigInt(SCALE);
/** Millionths. */
type Fixed = bigint;
const parse = (s: string | null): Fixed | null => {
  if (s === null) return null;
  const [whole, part = ''] = s.split('.');
  return BigInt(whole! + part.padEnd(SCALE, '0'));
};
const sum = (...all: (Fixed | null)[]): Fixed | null =>
  all.reduce<Fixed | null>((a, b) => (a === null || b === null ? null : a + b), 0n);
/** Half away from zero. */
const divide = (n: bigint, d: bigint): bigint => {
  const neg = n < 0n !== d < 0n;
  const [a, b] = [n < 0n ? -n : n, d < 0n ? -d : d];
  const q = (a * 2n + b) / (b * 2n);
  return neg ? -q : q;
};
const times = (a: Fixed | null, b: Fixed | null): Fixed | null =>
  a === null || b === null ? null : divide(a * b, UNIT);
const show = (v: Fixed | null, digits = 2): string | null => {
  if (v === null) return null;
  const n = divide(v, 10n ** BigInt(SCALE - digits));
  const s = (n < 0n ? -n : n).toString().padStart(digits + 1, '0');
  return `${n < 0n ? '-' : ''}${s.slice(0, -digits)}.${s.slice(-digits)}`;
};

export interface PilotOutcome {
  name: string;
  revenue: string | null;
  costs: string | null;
  /** Before taxes and before paying for anyone's time. */
  net: string | null;
  first_period: { hours: string | null; per_hour: string | null };
  recurring: { hours: string | null; per_hour: string | null };
  problems: ('accepted_exceeds_attempted' | 'no_hours' | 'unknown_inputs')[];
}

export function projectPilot(input: PilotInput): PilotOutcome[] {
  return input.scenarios.map((s) => {
    const attempted = parse(s.attempted);
    const accepted = parse(s.accepted);
    const h = s.hours;
    const revenue = times(accepted, parse(s.price_per_unit));
    const costs = sum(
      times(attempted, parse(s.compute_per_attempt)),
      parse(s.platform_fees),
      parse(s.rework_cost),
      parse(s.other_costs),
    );
    const net = revenue === null || costs === null ? null : revenue - costs;
    const recurring = sum(
      times(attempted, parse(h.review_per_attempt)),
      parse(h.rework),
      parse(h.acquisition),
      parse(h.support),
      parse(h.maintenance),
    );
    const first = sum(recurring, parse(h.setup));
    const rate = (hours: Fixed | null) =>
      net === null || hours === null || hours === 0n ? null : show(divide(net * UNIT, hours));
    const problems: PilotOutcome['problems'] = [];
    if (attempted !== null && accepted !== null && accepted > attempted) {
      problems.push('accepted_exceeds_attempted');
    }
    if (recurring === 0n || first === 0n) problems.push('no_hours');
    if (net === null || first === null) problems.push('unknown_inputs');
    return {
      name: s.name,
      revenue: show(revenue),
      costs: show(costs),
      net: show(net),
      first_period: { hours: show(first), per_hour: rate(first) },
      recurring: { hours: show(recurring), per_hour: rate(recurring) },
      problems,
    };
  });
}
