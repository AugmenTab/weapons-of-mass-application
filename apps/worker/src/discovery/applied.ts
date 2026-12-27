import { ledger, listApplicationJobKeys, type TenantHandle } from '@wma/db';
import { dedupeKey, hasJobKey, type Candidate } from '@wma/shared';

/**
 * Drops every candidate whose dedupe key matches a job the user already has an application for
 * (any status), or an employment opening recorded by hand in the activity ledger with an
 * effective submitted application (dated or not; drafts, failed or unconfirmed attempts and voided
 * records never suppress). The same `dedupeKey` function serves in-run dedupe and both lookups,
 * so all sides agree. A tenant without ledger records keeps exactly the previous behavior.
 */
export async function dropAlreadyApplied(
  handle: TenantHandle,
  userId: string,
  candidates: Candidate[],
): Promise<{ kept: Candidate[]; dropped: Candidate[] }> {
  const keys = new Set(
    (await listApplicationJobKeys(handle, userId)).map((k) =>
      dedupeKey({ ats: k.ats, atsJobId: k.atsJobId, url: k.url }),
    ),
  );
  for (const k of await ledger.listLedgerSubmittedJobKeys(handle, userId)) keys.add(k);
  const kept: Candidate[] = [];
  const dropped: Candidate[] = [];
  for (const c of candidates) (hasJobKey(keys, dedupeKey(c)) ? dropped : kept).push(c);
  return { kept, dropped };
}
