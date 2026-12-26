/**
 * Records that fixed rules make for the owner. Each names its rule, none replaces anything the owner
 * recorded, and a link the owner took back is never made again.
 */
import { and, asc, desc, eq, or, sql } from 'drizzle-orm';
import { OrganizationInput, type Check } from '@wma/shared/verification';
import type { TenantHandle } from '../client';
import { withUserLock } from '../repos/locks';
import { leadSources, openingLinks, openings, organizations, verificationChecks } from '../schema';

/** The organization with this domain: the one on record, or a new one. */
export async function organizationByRule(
  h: TenantHandle,
  userId: string,
  rule: string,
  input: { name: string; domain: string },
): Promise<string> {
  const o = OrganizationInput.parse(input);
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const mine = and(eq(organizations.tenantId, h.tenantId), eq(organizations.userId, userId));
      const [found] = await tx
        .select()
        .from(organizations)
        .where(and(mine, eq(organizations.domain, o.domain!)))
        .orderBy(asc(organizations.createdAt), asc(organizations.id))
        .limit(1);
      if (found) return found.id;
      const [made] = await tx
        .insert(organizations)
        .values({ tenantId: h.tenantId, userId, ...o, rule })
        .returning();
      return made!.id;
    }),
  );
}

/**
 * Links a listing to the opening with its number, making that opening if there is none. Null when
 * the owner linked it to another one, or took its link back.
 */
export async function linkByRule(
  h: TenantHandle,
  userId: string,
  rule: string,
  input: {
    source_id: string;
    organization_id: string;
    title: string;
    requisition: string;
    reason: string;
  },
): Promise<string | null> {
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const scope = { tenantId: h.tenantId, userId };
      const own = (t: typeof openings | typeof openingLinks | typeof leadSources) =>
        and(eq(t.tenantId, h.tenantId), eq(t.userId, userId));
      const [source] = await tx
        .select()
        .from(leadSources)
        .where(and(own(leadSources), eq(leadSources.id, input.source_id)));
      if (source?.purpose !== 'listing') return null;
      const [last] = await tx
        .select()
        .from(openingLinks)
        .where(and(own(openingLinks), eq(openingLinks.sourceId, input.source_id)))
        .orderBy(desc(openingLinks.sequence))
        .limit(1);
      const about = and(
        own(openings),
        eq(openings.organizationId, input.organization_id),
        eq(openings.requisition, input.requisition),
      );
      if (last) {
        if (!last.openingId) return null;
        const [linked] = await tx
          .select()
          .from(openings)
          .where(and(own(openings), eq(openings.id, last.openingId)));
        // The owner's own opening for this listing is as good, if it is the same organization's.
        return linked?.organizationId === input.organization_id ? linked.id : null;
      }
      await tx
        .insert(openings)
        .values({
          ...scope,
          organizationId: input.organization_id,
          title: input.title.slice(0, 200),
          requisition: input.requisition,
          rule,
        })
        .onConflictDoNothing();
      const [opening] = await tx.select().from(openings).where(about);
      await tx.insert(openingLinks).values({
        ...scope,
        sourceId: input.source_id,
        sequence: 1,
        openingId: opening!.id,
        reason: input.reason,
        rule,
      });
      return opening!.id;
    }),
  );
}

/** What rules recorded about one organization or opening. */
export async function checksByRule(h: TenantHandle, userId: string, about: string) {
  const rows = await h.run((tx) =>
    tx
      .select()
      .from(verificationChecks)
      .where(
        and(
          eq(verificationChecks.tenantId, h.tenantId),
          eq(verificationChecks.userId, userId),
          or(
            eq(verificationChecks.organizationId, about),
            eq(verificationChecks.openingId, about),
            // Authority is about a source. Its rule rests on the same page as the board's.
            eq(verificationChecks.topic, 'authority'),
          ),
          sql`${verificationChecks.body} ? 'rule'`,
        ),
      ),
  );
  return rows.map((r) => r.body as Check);
}
