import { describe, expect, it } from 'vitest';
import { daysBehind, openness, postedAge } from '../src/freshness';

const now = new Date('2026-12-29T12:00:00Z');
const is = (over: Partial<Parameters<typeof openness>[0]>) =>
  openness({ listed: false, keys: ['indeed:aa'], posted: [], newest: 4_505_000_000, now, ...over });

describe('whether a posting is still open', () => {
  it('reads full dates, whichever way they are written', () => {
    for (const s of [
      '2026-12-17',
      'Posted Dec 17, 2026',
      '17 Dec 2026',
      '12/17/2026',
      '17/12/2026',
    ])
      expect(Math.round(postedAge(s, now)!.days)).toBe(13);
    expect(postedAge('Posted 28 Jul 2026 · Open until 26 Feb 2027', now)!.days).toBeGreaterThan(
      150,
    );
  });
  it('believes no copy that says it is young, and one that says it is old', () => {
    for (const s of ['1 day ago', '2 weeks ago', '3 hours ago', 'today', null])
      expect(is({ posted: [s] })).toBe('unknown');
    for (const s of ['3 months ago', 'Posted 30+ Days Ago', '1 year ago', 'Aug 18, 2026'])
      expect(is({ posted: [s] })).toBe('old');
    expect(is({ posted: ['Dec 8, 2026'] })).toBe('recent');
  });
  it('goes by the number LinkedIn gave it, whatever the copy says', () => {
    expect(daysBehind('linkedin:4493000000', 4_505_000_000)).toBe(30);
    expect(is({ keys: ['linkedin:4446000000'], posted: ['1 day ago'] })).toBe('old');
    expect(is({ keys: ['linkedin:4504000000'] })).toBe('recent');
    expect(is({ keys: ['linkedin:4446000000'], posted: ['Dec 20, 2026'] })).toBe('recent');
  });
  it('trusts a board that lists it now before everything else', () =>
    expect(is({ listed: true, posted: ['Aug 18, 2026'] })).toBe('listed_now'));
});
