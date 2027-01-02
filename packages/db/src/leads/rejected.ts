import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { TenantHandle, Tx } from '../client';
import { discoveryAliases, leadSources, postingRejections, webListings } from '../schema';

/**
 * Leads of the same posting from before it was known by its number on the employer's board: then a
 * site listed it under a number of its own. The later lead is the one that counts.
 */
export async function earlierLeads(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  leadId: string,
): Promise<string[]> {
  const [oldKey, oldSource] = [
    alias(discoveryAliases, 'old_key'),
    alias(leadSources, 'old_source'),
  ];
  const rows = await tx
    .selectDistinct({ id: oldSource.leadId })
    .from(leadSources)
    .innerJoin(
      discoveryAliases,
      and(
        eq(discoveryAliases.tenantId, leadSources.tenantId),
        eq(discoveryAliases.sourceId, leadSources.id),
      ),
    )
    .innerJoin(
      webListings,
      and(
        eq(webListings.tenantId, leadSources.tenantId),
        eq(webListings.userId, leadSources.userId),
        eq(webListings.sameAs, discoveryAliases.key),
        ne(webListings.key, discoveryAliases.key),
      ),
    )
    .innerJoin(
      oldKey,
      and(
        eq(oldKey.tenantId, webListings.tenantId),
        eq(oldKey.userId, webListings.userId),
        eq(oldKey.key, webListings.key),
      ),
    )
    .innerJoin(
      oldSource,
      and(
        eq(oldSource.tenantId, oldKey.tenantId),
        eq(oldSource.id, oldKey.sourceId),
        ne(oldSource.leadId, leadId),
      ),
    )
    .where(
      and(
        eq(leadSources.tenantId, h.tenantId),
        eq(leadSources.userId, userId),
        eq(leadSources.leadId, leadId),
      ),
    );
  return rows.map((r) => r.id);
}

/** The rejections that hold for a lead: its own, and those of its earlier leads. */
export async function heldRejections(tx: Tx, h: TenantHandle, userId: string, leadId: string) {
  const held = and(
    eq(postingRejections.tenantId, h.tenantId),
    eq(postingRejections.userId, userId),
    isNull(postingRejections.withdrawnAt),
  );
  const [any] = await tx
    .select({ id: postingRejections.id })
    .from(postingRejections)
    .where(held)
    .limit(1);
  if (!any) return [];
  const ids = [leadId, ...(await earlierLeads(tx, h, userId, leadId))];
  return tx
    .select()
    .from(postingRejections)
    .where(and(held, inArray(postingRejections.leadId, ids)));
}
