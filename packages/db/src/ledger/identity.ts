import { sql } from 'drizzle-orm';
import { dedupeKey, sameJobKey, type DedupeInput } from '@wma/shared';
import type { Tx } from '../client';

/**
 * The posting identity of employment activity, one rule for every reader: discovery suppression,
 * manual duplicate detection and import.
 *
 * - An opening with an ATS job id is that job, whatever address an activity names (the strongest
 *   identity). Its board is read from the address, when that names the same job.
 * - Otherwise an activity whose revisions ever named a posting address is identified by the
 *   address of its latest revision. A correction moves it, and an address cleared on purpose
 *   leaves it with no posting.
 * - Only an activity that never named an address inherits the opening's own key (the address the
 *   opening was created with), read by today's rule from that address when it is known.
 */
export function activityPostingKey(x: {
  ats: string | null;
  ats_job_id: string | null;
  match_key: string | null;
  source_url: string | null;
  posting_url: string | null;
  ever_url: boolean | null;
}): string | null {
  if (x.ats && x.ats_job_id) {
    const of = (url: string | null) =>
      dedupeKey({ ats: x.ats as DedupeInput['ats'], atsJobId: x.ats_job_id, url: url ?? '' });
    const [posting, source] = [of(x.posting_url), of(x.source_url)];
    return posting === of(null) ? source : posting;
  }
  if (x.ever_url) {
    return x.posting_url ? dedupeKey({ ats: null, atsJobId: null, url: x.posting_url }) : null;
  }
  return x.source_url ? dedupeKey({ url: x.source_url }) : x.match_key;
}

/** The kinds that say which posting an application is for. */
export const IDENTITY_KINDS = ['application', 'attempt'] as const;

export interface EmploymentPostingRow {
  opportunity_id: string;
  label: string;
  has_candidacy: boolean;
  /** Null for an opening without any application or attempt. */
  activity_id: string | null;
  kind: string | null;
  status: string | null;
  voided: boolean | null;
  result: string | null;
  /** The effective key of this activity, or of the opening when it has no application. */
  key: string | null;
}

/** Every employment opening of this owner with its applications' effective posting keys, or one. */
export async function employmentPostings(
  tx: Tx,
  tenantId: string,
  userId: string,
  activityId?: string,
): Promise<EmploymentPostingRow[]> {
  const r = await tx.execute<{
    opportunity_id: string;
    label: string;
    has_candidacy: boolean;
    ats: string | null;
    ats_job_id: string | null;
    match_key: string | null;
    source_url: string | null;
    activity_id: string | null;
    kind: string | null;
    status: string | null;
    voided: boolean | null;
    result: string | null;
    posting_url: string | null;
    ever_url: boolean | null;
  }>(sql`
    with ev as (
      select e.activity_id,
             (array_agg(e.posting_url order by e.revision desc))[1] as posting_url,
             bool_or(e.posting_url is not null) as ever_url
        from ledger_events e
       where e.tenant_id = ${tenantId} and e.user_id = ${userId}
         ${activityId ? sql`and e.activity_id = ${activityId}` : sql``}
       group by e.activity_id
    )
    select o.id as opportunity_id, o.label, o.ats, o.ats_job_id, o.match_key, o.source_url,
           exists (select 1 from ledger_subjects s
                    where s.tenant_id = o.tenant_id and s.opportunity_id = o.id
                      and s.kind = 'candidacy') as has_candidacy,
           a.id as activity_id, a.kind, a.status, a.voided, a.result,
           ev.posting_url, ev.ever_url
      from ledger_opportunities o
      left join ledger_activities a
        on a.tenant_id = o.tenant_id and a.opportunity_id = o.id
       and a.kind in ('application', 'attempt')
      left join ev on ev.activity_id = a.id
     where o.tenant_id = ${tenantId} and o.user_id = ${userId} and o.domain = 'employment'
       ${activityId ? sql`and a.id = ${activityId}` : sql``}
     order by o.created_at, o.id, a.created_at, a.id`);
  return r.rows.map((x) => ({
    opportunity_id: x.opportunity_id,
    label: x.label,
    has_candidacy: x.has_candidacy,
    activity_id: x.activity_id,
    kind: x.kind,
    status: x.status,
    voided: x.voided,
    result: x.result,
    key: x.activity_id
      ? activityPostingKey(x)
      : activityPostingKey({ ...x, posting_url: null, ever_url: false }),
  }));
}

/**
 * The openings with a candidacy that are, now, for the given posting keys, oldest first. An
 * opening is for a posting through any application or attempt that is not void; one with no
 * application or attempt at all keeps the key it was created with.
 */
export async function candidaciesByPosting(
  tx: Tx,
  tenantId: string,
  userId: string,
  keys: Iterable<string>,
): Promise<Map<string, Array<{ id: string; label: string }>>> {
  const wanted = new Set(keys);
  const out = new Map<string, Array<{ id: string; label: string }>>();
  if (!wanted.size) return out;
  for (const r of await employmentPostings(tx, tenantId, userId)) {
    if (!r.has_candidacy || !r.key || r.voided) continue;
    for (const key of wanted) {
      if (!sameJobKey(key, r.key)) continue;
      const list = out.get(key) ?? [];
      if (!list.some((x) => x.id === r.opportunity_id))
        list.push({ id: r.opportunity_id, label: r.label });
      out.set(key, list);
    }
  }
  return out;
}
