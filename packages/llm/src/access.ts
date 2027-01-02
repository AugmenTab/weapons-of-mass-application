import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { CodexAccess } from './client';

/**
 * Works out from what Codex reports about the signed-in account whether a run could cost money.
 *
 * Codex has no switch that refuses credits. It does say, before a run, whether the account holds
 * any. With none, and with automatic reload off, there is nothing it could spend at that moment.
 * That is no proof: OpenAI may add promotional credits by itself. The owner accepted this rest on
 * December 27, 2026, on the condition that it is asked before every call and that any credit stops
 * the work. Field names are those of `account/read` and `account/rateLimits/read` in codex-cli
 * 0.157.0.
 */
export interface AccessSnapshot {
  /** The reply to `account/read`. */
  account: unknown;
  /** The reply to `account/rateLimits/read`. */
  limits: unknown;
  taken_at: Date;
  /** Digest of the program that answered. */
  cli?: string;
}
/**
 * Which account answered, as a digest, or null when it does not say. A statement about one account
 * says nothing about another.
 */
export function accountDigest(seen: AccessSnapshot | null): string | null {
  const who = z
    .object({ account: z.object({ type: z.string(), email: z.string().min(3) }) })
    .safeParse(seen?.account).data?.account;
  return who
    ? createHash('sha256').update(`${who.type}:${who.email.trim().toLowerCase()}`).digest('hex')
    : null;
}
/** Codex does not report automatic reload. Only the owner can say that it is off. */
export interface ReloadStatement {
  automatic_reload: 'off' | 'on';
  said_at: Date;
}

const Account = z.object({
  account: z.object({ type: z.string(), planType: z.string().optional() }).nullable(),
  requiresOpenaiAuth: z.boolean(),
});
const Bucket = z.object({
  credits: z
    .object({
      hasCredits: z.boolean(),
      unlimited: z.boolean(),
      balance: z.string().nullish(),
    })
    .nullish(),
});
const Limits = z.object({
  rateLimits: Bucket,
  rateLimitsByLimitId: z.record(z.string(), Bucket).nullish(),
});

/** How much of one window of the plan is used, in percent. */
export interface PlanUse {
  minutes: number;
  percent: number;
}
const Window = z.object({ usedPercent: z.number(), windowDurationMins: z.number() });
/** The windows of the plan, as the account tells them. One it does not describe is left out. */
export function planUse(limits: unknown): PlanUse[] {
  const own = z.object({ rateLimits: z.record(z.string(), z.unknown()) }).safeParse(limits).data;
  return ['primary', 'secondary'].flatMap((k) => {
    const w = Window.safeParse(own?.rateLimits[k]).data;
    return w ? [{ minutes: w.windowDurationMins, percent: w.usedPercent }] : [];
  });
}

/** Plans of one person. A workspace may pay from a pool that this account does not show. */
const PERSONAL = new Set(['free', 'go', 'plus', 'pro', 'prolite']);
/** A balance can change at any time, so it only counts for the run right after it. */
export const SNAPSHOT_MS = 60_000;
export const STATEMENT_MS = 30 * 86_400_000;
const recent = (at: Date, now: Date, within: number) => {
  const age = now.getTime() - at.getTime();
  return age >= 0 && age <= within;
};
const none = (balance: string | null | undefined) =>
  balance == null || /^0+(?:\.0+)?$/.test(balance.trim());

export function accessFrom(
  seen: AccessSnapshot | null,
  reload: ReloadStatement | null,
  now: Date,
): CodexAccess {
  const known = seen && recent(seen.taken_at, now, SNAPSHOT_MS) ? seen : null;
  const who = Account.safeParse(known?.account).data;
  const type = who?.account?.type;
  const login = type === undefined ? 'unknown' : type === 'chatgpt' ? 'chatgpt' : 'api_key';
  // False when requests go to another provider than the one the sign-in is for.
  const config = who === undefined ? 'unknown' : who.requiresOpenaiAuth ? 'trusted' : 'overridden';

  const limits = Limits.safeParse(known?.limits).data;
  const credits = limits
    ? [limits.rateLimits, ...Object.values(limits.rateLimitsByLimitId ?? {})].map((b) => b.credits)
    : [];
  const spendable = credits.some((c) => c && (c.hasCredits || c.unlimited || !none(c.balance)));
  const stated = reload && recent(reload.said_at, now, STATEMENT_MS) ? reload : null;
  const proven =
    credits.length > 0 &&
    credits.every(Boolean) &&
    stated !== null &&
    PERSONAL.has(who?.account?.planType ?? '');
  const billing =
    spendable || stated?.automatic_reload === 'on'
      ? 'overflow_possible'
      : proven
        ? 'no_credits'
        : 'unknown';
  return { login, billing, config };
}
