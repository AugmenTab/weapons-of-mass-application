/**
 * Records that fixed rules make for the owner. Each names its rule, none replaces anything the owner
 * recorded, and a link the owner took back is never made again.
 */
import { and, asc, desc, eq, ne, or, sql } from 'drizzle-orm';
import { OrganizationInput, ruleCounts, type Check } from '@wma/shared/verification';
import type { TenantHandle, Tx } from '../client';
import { withUserLock } from '../repos/locks';
import {
  leadObservations,
  leadSources,
  openingLinks,
  openings,
  organizations,
  verificationChecks,
} from '../schema';

/** The saved text of a listing that its source gave again in this run. */
export interface Basis {
  source_id: string;
  observation_id: string;
  sha256: string;
}
/** Another text was saved since. What was found for the earlier one is not recorded. */
export class SupersededError extends Error {
  override name = 'SupersededError';
}
export async function newestText(tx: Tx, h: TenantHandle, userId: string, sourceId: string) {
  const [o] = await tx
    .select({ id: leadObservations.id, sha256: leadObservations.sha256 })
    .from(leadObservations)
    .where(
      and(
        eq(leadObservations.tenantId, h.tenantId),
        eq(leadObservations.userId, userId),
        eq(leadObservations.sourceId, sourceId),
        eq(leadObservations.kind, 'capture'),
      ),
    )
    .orderBy(desc(leadObservations.sequence))
    .limit(1);
  return o ?? null;
}
export async function mustBeNewest(tx: Tx, h: TenantHandle, userId: string, b: Basis) {
  const o = await newestText(tx, h, userId, b.source_id);
  if (o?.id !== b.observation_id || o.sha256 !== b.sha256) throw new SupersededError();
}
export const stillNewest = (h: TenantHandle, userId: string, b: Basis) =>
  h.run((tx) => mustBeNewest(tx, h, userId, b));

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
 * Links a listing to the opening of its posting, making that opening if there is none. `key` names
 * the posting with its provider, region and board, because two boards can use one number. Null when
 * the owner took the link back, or linked it to an opening that is not clearly this posting's.
 */
export async function linkByRule(
  h: TenantHandle,
  userId: string,
  rule: string,
  input: {
    basis: Basis;
    organization_id: string;
    title: string;
    key: string;
    reason: string;
  },
): Promise<string | null> {
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      await mustBeNewest(tx, h, userId, input.basis);
      const { source_id } = input.basis;
      const scope = { tenantId: h.tenantId, userId };
      const own = (t: typeof openings | typeof openingLinks | typeof leadSources) =>
        and(eq(t.tenantId, h.tenantId), eq(t.userId, userId));
      const [source] = await tx
        .select()
        .from(leadSources)
        .where(and(own(leadSources), eq(leadSources.id, source_id)));
      if (source?.purpose !== 'listing') return null;
      const [last] = await tx
        .select()
        .from(openingLinks)
        .where(and(own(openingLinks), eq(openingLinks.sourceId, source_id)))
        .orderBy(desc(openingLinks.sequence))
        .limit(1);
      const about = and(
        own(openings),
        eq(openings.organizationId, input.organization_id),
        eq(openings.requisition, input.key),
      );
      if (last) {
        if (!last.openingId) return null;
        const [linked] = await tx
          .select()
          .from(openings)
          .where(and(own(openings), eq(openings.id, last.openingId)));
        if (linked?.organizationId !== input.organization_id) return null;
        if (linked.requisition === input.key) return linked.id;
        // The owner's own opening is as good if it has this number and no other listing shares it.
        // A bare number says nothing about the board, so a shared one is left to the owner.
        const number = input.key.slice(input.key.indexOf('/') + 1);
        if (linked.requisition?.toLowerCase() !== number) return null;
        const newest = await tx
          .selectDistinctOn([openingLinks.sourceId])
          .from(openingLinks)
          .where(and(own(openingLinks), ne(openingLinks.sourceId, source_id)))
          .orderBy(openingLinks.sourceId, desc(openingLinks.sequence));
        const live = newest.filter((l) => l.openingId === linked.id);
        return live.length ? null : linked.id;
      }
      await tx
        .insert(openings)
        .values({
          ...scope,
          organizationId: input.organization_id,
          title: input.title.slice(0, 200),
          requisition: input.key,
          rule,
        })
        .onConflictDoNothing();
      const [opening] = await tx.select().from(openings).where(about);
      await tx.insert(openingLinks).values({
        ...scope,
        sourceId: source_id,
        sequence: 1,
        openingId: opening!.id,
        reason: input.reason,
        rule,
      });
      return opening!.id;
    }),
  );
}

/** What rules recorded about one organization or opening, by the versions that count. */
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
  return rows.map((r) => r.body as Check).filter((c) => ruleCounts(c.rule));
}
