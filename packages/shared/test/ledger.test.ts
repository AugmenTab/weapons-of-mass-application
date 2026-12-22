import { describe, expect, it } from 'vitest';
import {
  ActivityKind,
  checkContext,
  checkKind,
  checkParent,
  checkTerms,
  domainOf,
  kindDomain,
  OpportunityContext,
  OpportunityType,
  Terms,
  TYPE_KINDS,
} from '../src/ledger';
import {
  addDays,
  LedgerTimeError,
  localDateOf,
  localDayHours,
  localMidnight,
  occurredFromCell,
  resolveOccurred,
  resolveWallTime,
  weekStart,
} from '../src/ledger-time';

const codes = (issues: { code: string }[]) => issues.map((i) => i.code);

describe('opportunity types (shared contract)', () => {
  it('derives the domain from the validated type', () => {
    expect(domainOf('employment')).toBe('employment');
    for (const t of ['deliverable', 'consulting', 'managed_service', 'business_idea'] as const) {
      expect(domainOf(t)).toBe('commercial');
    }
  });

  it('requires the right variant and refuses a missing classification', () => {
    expect(checkContext('employment', 'primary')).toEqual([]);
    expect(checkContext('employment', 'supplemental')).toEqual([]);
    expect(codes(checkContext('employment', null))).toEqual(['variant_required']);
    expect(codes(checkContext('employment', ''))).toEqual(['variant_required']);
    expect(codes(checkContext('deliverable', 'primary'))).toEqual(['variant_required']);
    expect(checkContext('deliverable', 'batch')).toEqual([]);
    expect(codes(checkContext('consulting', 'batch'))).toEqual(['variant_not_allowed']);
    expect(checkContext('business_idea', '')).toEqual([]);
    // A missing or unknown type is an issue, never employment by default.
    expect(codes(checkContext(undefined, undefined))).toEqual(['unknown_type']);
    expect(codes(checkContext('', 'primary'))).toEqual(['unknown_type']);
    expect(codes(checkContext('job', 'primary'))).toEqual(['unknown_type']);
  });

  it('the discriminated union matches the variant table', () => {
    expect(OpportunityContext.safeParse({ type: 'employment', variant: 'primary' }).success).toBe(
      true,
    );
    expect(OpportunityContext.safeParse({ type: 'employment' }).success).toBe(false);
    expect(OpportunityContext.safeParse({ type: 'consulting', variant: 'batch' }).success).toBe(
      false,
    );
    expect(OpportunityContext.parse({ type: 'business_idea' })).toEqual({
      type: 'business_idea',
      variant: null,
    });
  });

  it('kinds stay in their domain: no application on a commercial opportunity, no proposal on employment', () => {
    expect(codes(checkKind('consulting', 'application', 'submitted'))).toEqual([
      'kind_not_allowed',
    ]);
    expect(codes(checkKind('business_idea', 'application', 'submitted'))).toEqual([
      'kind_not_allowed',
    ]);
    expect(codes(checkKind('employment', 'proposal', 'submitted'))).toEqual(['kind_not_allowed']);
    expect(codes(checkKind('employment', 'engagement', 'agreed'))).toEqual(['kind_not_allowed']);
    expect(checkKind('deliverable', 'acceptance', 'accepted')).toEqual([]);
    expect(codes(checkKind('consulting', 'acceptance', 'accepted'))).toEqual(['kind_not_allowed']);
    for (const type of OpportunityType.options) {
      for (const kind of TYPE_KINDS[type]) expect(kindDomain(kind)).toBe(domainOf(type));
    }
  });

  it('results come from a closed vocabulary per kind', () => {
    expect(checkKind('employment', 'application', 'submitted')).toEqual([]);
    expect(codes(checkKind('employment', 'application', 'failed'))).toEqual(['invalid_result']);
    expect(checkKind('employment', 'attempt', 'unconfirmed')).toEqual([]);
    expect(checkKind('deliverable', 'proposal', 'draft')).toEqual([]);
    expect(codes(checkKind('deliverable', 'proposal', null))).toEqual(['invalid_result']);
    expect(ActivityKind.safeParse('quote').success).toBe(false);
  });

  it('a draft price never becomes a payment, and employment carries no terms', () => {
    const t = (basis: string, amount = '250.00') => Terms.parse({ amount, currency: 'USD', basis });
    expect(checkTerms('proposal', t('per_batch'))).toEqual([]);
    expect(codes(checkTerms('proposal', t('payment')))).toEqual(['not_a_payment']);
    expect(codes(checkTerms('payment', t('per_batch')))).toEqual(['payment_basis']);
    expect(checkTerms('payment', t('payment', '100.00'))).toEqual([]);
    expect(codes(checkTerms('application', t('fixed')))).toEqual(['terms_not_allowed']);
    expect(Terms.safeParse({ amount: '1e3', currency: 'USD', basis: 'fixed' }).success).toBe(false);
    expect(Terms.safeParse({ amount: '10', currency: 'usd', basis: 'fixed' }).success).toBe(false);
    expect(Terms.safeParse({ amount: '0.80', currency: 'USD', basis: 'per_item' }).success).toBe(
      true,
    );
  });

  it('parent links: acceptance names a delivery, payment names an engagement', () => {
    expect(checkParent('acceptance', 'delivery')).toEqual([]);
    expect(codes(checkParent('acceptance', null))).toEqual(['parent_required']);
    expect(codes(checkParent('acceptance', 'engagement'))).toEqual(['parent_kind']);
    expect(checkParent('payment', 'engagement')).toEqual([]);
    expect(codes(checkParent('payment', 'proposal'))).toEqual(['parent_kind']);
    expect(checkParent('engagement', null)).toEqual([]);
    expect(checkParent('engagement', 'proposal')).toEqual([]);
    expect(checkParent('delivery', 'engagement')).toEqual([]);
    expect(codes(checkParent('candidacy', 'proposal'))).toEqual(['parent_not_allowed']);
    expect(codes(checkParent('experiment', 'engagement'))).toEqual(['parent_not_allowed']);
  });
});

const err = (fn: () => unknown): string => {
  try {
    fn();
    return 'none';
  } catch (e) {
    return e instanceof LedgerTimeError ? e.code : 'other';
  }
};

describe('activity time', () => {
  const Z = 'America/Chicago';

  it('keeps date-only, instant and unknown distinct; never invents today', () => {
    expect(resolveOccurred({ precision: 'date', date: '2026-12-13', zone: Z })).toEqual({
      precision: 'date',
      instant: null,
      localDate: '2026-12-13',
      zone: Z,
    });
    expect(resolveOccurred({ precision: 'unknown', zone: Z })).toMatchObject({
      precision: 'unknown',
      localDate: null,
      instant: null,
    });
    const a01 = occurredFromCell('2026-12-12T23:59:00-06:00', Z);
    // The Chicago Saturday is kept, though in UTC it is already Sunday.
    expect(a01).toEqual({
      precision: 'instant',
      instant: '2026-12-13T05:59:00.000Z',
      localDate: '2026-12-12',
      zone: Z,
    });
    expect(occurredFromCell('', Z).precision).toBe('unknown');
  });

  it('rejects impossible dates, invalid zones and contradictions', () => {
    expect(err(() => occurredFromCell('2026-02-30', Z))).toBe('invalid_date');
    expect(
      err(() => resolveOccurred({ precision: 'date', date: '2026-12-13', zone: 'Mars/Base' })),
    ).toBe('invalid_zone');
    // Chicago is at -06:00 in December, not -05:00.
    expect(err(() => occurredFromCell('2026-12-12T23:59:00-05:00', Z))).toBe('contradictory');
    expect(
      err(() =>
        resolveOccurred({
          precision: 'instant',
          instant: '2026-12-12T23:59:00-06:00',
          zone: Z,
          date: '2026-12-13',
        }),
      ),
    ).toBe('contradictory');
    expect(err(() => occurredFromCell('12/13/2026', Z))).toBe('invalid_instant');
    expect(err(() => occurredFromCell('2026-12-13T10:00:00', Z))).toBe('invalid_instant');
  });

  it('DST: March 8 2026 skips 02:30, November 1 repeats 01:30 (both offsets kept)', () => {
    expect(err(() => resolveWallTime('2026-03-08', '02:30', Z))).toBe('nonexistent_time');
    expect(err(() => resolveWallTime('2026-11-01', '01:30', Z))).toBe('ambiguous_time');
    const cdt = resolveWallTime('2026-11-01', '01:30', Z, '-05:00');
    const cst = resolveWallTime('2026-11-01', '01:30', Z, '-06:00');
    expect(new Date(cdt).toISOString()).toBe('2026-11-01T06:30:00.000Z');
    expect(new Date(cst).toISOString()).toBe('2026-11-01T07:30:00.000Z');
    expect(err(() => resolveWallTime('2026-11-01', '01:30', Z, '-07:00'))).toBe('contradictory');
    expect(localDayHours('2026-03-08', Z)).toBe(23);
    expect(localDayHours('2026-11-01', Z)).toBe(25);
    expect(localDayHours('2026-12-13', Z)).toBe(24);
  });

  it('calendar arithmetic: leap day, year boundary, Sunday weeks', () => {
    expect(occurredFromCell('2028-02-29', Z).localDate).toBe('2028-02-29');
    expect(err(() => occurredFromCell('2027-02-29', Z))).toBe('invalid_date');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(weekStart('2026-12-19')).toBe('2026-12-13');
    expect(weekStart('2026-12-20')).toBe('2026-12-20');
    expect(weekStart('2027-01-01')).toBe('2026-12-27');
    expect(new Date(localMidnight('2026-12-13', Z)).toISOString()).toBe('2026-12-13T06:00:00.000Z');
    expect(localDateOf(Date.parse('2026-12-20T05:59:59Z'), Z)).toBe('2026-12-19');
    expect(localDateOf(Date.parse('2026-12-20T06:00:00Z'), Z)).toBe('2026-12-20');
  });
});
