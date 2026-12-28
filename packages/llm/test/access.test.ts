import { describe, expect, it } from 'vitest';
import * as llm from '../src';
import { accessFrom, SNAPSHOT_MS, STATEMENT_MS, type AccessSnapshot } from '../src/access';

const NOW = new Date('2026-12-21T12:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const empty = { hasCredits: false, unlimited: false, balance: '0' };
const seen = (
  credits: unknown = empty,
  account: unknown = { type: 'chatgpt', planType: 'plus', email: null },
  over: Partial<AccessSnapshot> = {},
): AccessSnapshot => ({
  account: { account, requiresOpenaiAuth: true },
  limits: { rateLimits: { limitId: 'codex', credits }, rateLimitsByLimitId: null },
  taken_at: NOW,
  ...over,
});
const off = { automatic_reload: 'off', said_at: ago(0) } as const;
const billing = (s: AccessSnapshot | null, r: Parameters<typeof accessFrom>[1] = off) =>
  accessFrom(s, r, NOW).billing;

describe('what an account report proves', () => {
  it('is included use only when there is nothing to spend and nothing that buys more', () => {
    expect(accessFrom(seen(), off, NOW)).toEqual({
      login: 'chatgpt',
      billing: 'included_only',
      config: 'trusted',
    });
    expect(billing(seen({ hasCredits: false, unlimited: false, balance: null }))).toBe(
      'included_only',
    );
    expect(billing(seen({ hasCredits: false, unlimited: false, balance: '0.00' }))).toBe(
      'included_only',
    );
  });

  it.each<[string, unknown]>([
    ['credits', { ...empty, hasCredits: true }],
    ['unlimited credits', { ...empty, unlimited: true }],
    ['a balance', { ...empty, balance: '0.01' }],
    ['a debt', { ...empty, balance: '-3' }],
    ['a balance nobody can read', { ...empty, balance: 'some' }],
  ])('%s could be spent', (_n, credits) => {
    expect(billing(seen(credits))).toBe('overflow_possible');
    const other = { rateLimits: { credits: empty }, rateLimitsByLimitId: { other: { credits } } };
    expect(billing(seen(empty, undefined, { limits: other }))).toBe('overflow_possible');
  });

  it.each<[string, AccessSnapshot | null]>([
    ['no report', null],
    ['no word on credits', seen(null)],
    ['a report of another shape', seen(empty, undefined, { limits: { credits: empty } })],
    ['credits of another shape', seen({ hasCredits: 'no', unlimited: false })],
    [
      'one limit without a word on credits',
      seen(empty, undefined, {
        limits: { rateLimits: { credits: empty }, rateLimitsByLimitId: { other: {} } },
      }),
    ],
    ['an older report', seen(empty, undefined, { taken_at: ago(SNAPSHOT_MS + 1) })],
    ['a report from the future', seen(empty, undefined, { taken_at: ago(-1) })],
    ['a workspace', seen(empty, { type: 'chatgpt', planType: 'business' })],
    ['a plan nobody named', seen(empty, { type: 'chatgpt' })],
  ])('%s proves nothing', (_n, s) => {
    expect(billing(s)).toBe('unknown');
  });

  it('needs the owner to say that automatic reload is off, and to say so again later', () => {
    expect(billing(seen(), null)).toBe('unknown');
    expect(billing(seen(), { ...off, said_at: ago(STATEMENT_MS + 1) })).toBe('unknown');
    expect(billing(seen(), { ...off, automatic_reload: 'on' })).toBe('overflow_possible');
  });

  it('tells a plan from a key, and the usual provider from another', () => {
    expect(accessFrom(seen(empty, { type: 'apiKey' }), off, NOW).login).toBe('api_key');
    expect(accessFrom(seen(empty, null), off, NOW).login).toBe('unknown');
    const account = { account: { type: 'chatgpt', planType: 'plus' }, requiresOpenaiAuth: false };
    expect(accessFrom(seen(empty, null, { account }), off, NOW).config).toBe('overridden');
  });

  it('is not offered to the rest of the program', () => {
    expect(Object.keys(llm)).not.toContain('accessFrom');
  });
});
