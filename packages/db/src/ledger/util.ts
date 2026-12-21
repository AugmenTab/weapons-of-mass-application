import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Tx } from '../client';

/**
 * Serializes ledger writes per tenant, so the record cursor follows commit order and concurrent
 * replays of one request see each other. Reports take the shared form to freeze a cursor.
 */
export async function lockLedger(tx: Tx, tenantId: string, shared = false): Promise<void> {
  const fn = shared ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock';
  await tx.execute(sql`select ${sql.raw(fn)}(hashtextextended(${'ledger:' + tenantId}, 0))`);
}

/** Stable JSON (sorted keys) for request hashing. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v ?? null);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(',')}}`;
}

export const sha256Hex = (s: string | Uint8Array): string =>
  createHash('sha256').update(s).digest('hex');

/** A matching suggestion only: lowercase, no accents or punctuation, single spaces. */
export function normalizeName(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
