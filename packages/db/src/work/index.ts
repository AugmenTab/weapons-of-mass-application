/**
 * What the unattended work keeps between its passes: postings a web search returned, assessments,
 * where the pages of an employer are, and the passes themselves. Leads and their texts go through
 * `discovery` and `leads`. Nothing here reads the network or permits an application.
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { dedupeKey, hasJobKey, linkedInNumber, openness, type Openness } from '@wma/shared';
import { rankOf } from '@wma/shared/assessment';
import { employerKey, provenApart, roughTitle } from '@wma/shared/same-posting';
import type { TenantHandle, Tx } from '../client';
import { LedgerNotFoundError } from '../ledger/errors';
import { employmentPostings } from '../ledger/identity';
import { heldRejections } from '../leads/rejected';
import {
  discoveryAliases,
  discoveryOutcomes,
  discoveryRuns,
  employerSources,
  leadEvaluations,
  leadObservations,
  leads,
  leadSources,
  ledgerActivities,
  ledgerEvents,
  ledgerOpportunities,
  ledgerOrganizations,
  postingAssessments,
  postingRejections,
  webListings,
  workPasses,
} from '../schema';

type Own =
  | typeof webListings
  | typeof postingAssessments
  | typeof postingRejections
  | typeof employerSources
  | typeof workPasses
  | typeof discoveryAliases
  | typeof discoveryOutcomes
  | typeof leads
  | typeof leadSources
  | typeof leadObservations
  | typeof leadEvaluations;
const mine = (t: Own, h: TenantHandle, userId: string) =>
  and(eq(t.tenantId, h.tenantId), eq(t.userId, userId));
const HOUR = 3_600_000;

// Postings found by a web search -----------------------------------------------------------------

export interface WebJob {
  key: string;
  site: 'linkedin' | 'indeed';
  url: string;
  title: string;
  snippet: string;
}
/** In `snippet`: the owner ruled it out, or its employer's own posting is here. No search revives it. */
export const SETTLED = 'settled by the owner';
/** Keeps what a search returned. A posting that is known already is only seen again. */
export async function keepFound(
  h: TenantHandle,
  userId: string,
  found: readonly WebJob[],
  worth: (title: string) => boolean,
  now: Date,
): Promise<{ new: number; seen_before: number; passed_over: number }> {
  const n = { new: 0, seen_before: 0, passed_over: 0 };
  await h.run(async (tx) => {
    for (const j of new Map(found.map((x) => [x.key, x])).values()) {
      const skip = j.title !== '' && !worth(j.title);
      const [made] = await tx
        .insert(webListings)
        .values({
          tenantId: h.tenantId,
          userId,
          ...j,
          state: skip ? 'passed_over' : 'found',
          nextAt: now,
          firstSeenAt: now,
          lastSeenAt: now,
        })
        .onConflictDoNothing()
        .returning({ id: webListings.id });
      if (made) n[skip ? 'passed_over' : 'new']++;
      else {
        n.seen_before++;
        await tx
          .update(webListings)
          .set({ lastSeenAt: now })
          .where(and(mine(webListings, h, userId), eq(webListings.key, j.key)));
        // The owner may read more kinds of titles by now.
        if (!skip)
          await tx
            .update(webListings)
            .set({ state: 'found', nextAt: now })
            .where(
              and(
                mine(webListings, h, userId),
                eq(webListings.key, j.key),
                eq(webListings.state, 'passed_over'),
                ne(webListings.snippet, SETTLED),
              ),
            );
      }
    }
  });
  return n;
}

const TRIES = 3;
/** In `tries` of one that is closed: it was said once, and is asked once more. */
const CLOSED_ONCE = 1;
export type WebListing = typeof webListings.$inferSelect;
/**
 * Postings to be read now: those never read, those worth another look because they may close, and
 * those said to be closed at the first look, once more.
 */
export async function dueListings(
  h: TenantHandle,
  userId: string,
  now: Date,
): Promise<WebListing[]> {
  return h.run((tx) =>
    tx
      .select()
      .from(webListings)
      .where(
        and(
          mine(webListings, h, userId),
          or(
            inArray(webListings.state, ['found', 'read']),
            and(eq(webListings.state, 'closed'), eq(webListings.tries, CLOSED_ONCE)),
          ),
          or(
            lte(webListings.nextAt, now),
            // Read before it was asked how one applies.
            and(eq(webListings.state, 'read'), sql`not (${webListings.listing} ? 'apply')`),
          ),
        ),
      )
      .orderBy(asc(webListings.state), desc(webListings.firstSeenAt), asc(webListings.key)),
  );
}
export async function settleListing(
  h: TenantHandle,
  userId: string,
  key: string,
  r:
    | { state: 'read'; listing: unknown; same_as: string; again: Date }
    | { state: 'closed'; listing: unknown }
    | { state: 'not_readable' },
  now: Date,
): Promise<void> {
  await h.run(async (tx) => {
    const here = and(mine(webListings, h, userId), eq(webListings.key, key));
    if (r.state === 'not_readable') {
      // One bad look says little. What was read before stays, and is looked at again later.
      await tx
        .update(webListings)
        .set({
          tries: sql`${webListings.tries} + 1`,
          state: sql`case when ${webListings.state} = 'found' and ${webListings.tries} + 1 >= ${TRIES}
            then 'not_readable' else ${webListings.state} end`,
          nextAt: new Date(now.getTime() + 12 * HOUR),
        })
        .where(here);
      return;
    }
    await tx
      .update(webListings)
      .set({
        state: r.state,
        listing: r.listing,
        readAt: now,
        ...(r.state === 'read'
          ? { tries: 0, sameAs: r.same_as, nextAt: r.again }
          : {
              // One that was open before is believed. The first look may have been wrong.
              tries: sql`case when ${webListings.state} = 'found' then ${CLOSED_ONCE} else 0 end`,
              nextAt: new Date(now.getTime() + 48 * HOUR),
            }),
      })
      .where(here);
  });
}
/** Every posting that was read, to tell the same one on two sites. */
export async function readListings(h: TenantHandle, userId: string) {
  return h.run((tx) =>
    tx
      .select({ key: webListings.key, same_as: webListings.sameAs, listing: webListings.listing })
      .from(webListings)
      .where(and(mine(webListings, h, userId), isNotNull(webListings.sameAs)))
      .orderBy(asc(webListings.readAt)),
  );
}

/** A board that nobody could read for so long may have changed since. */
const BOARD_DAYS = 8;
/**
 * Postings that have a number on a board, to find one again that a search only described. `by_board`
 * says that the text is from the board itself, and `current` that its last reading went through too.
 * The number alone shows nothing of the kind: a search result can have it too.
 */
export async function onBoards(h: TenantHandle, userId: string, now: Date) {
  return h.run(async (tx) => {
    const texts = await newestTexts(tx, h, userId);
    const last = await tx
      .selectDistinctOn([discoveryOutcomes.source], {
        source: discoveryOutcomes.source,
        status: discoveryOutcomes.status,
        at: discoveryRuns.startedAt,
      })
      .from(discoveryOutcomes)
      .innerJoin(
        discoveryRuns,
        and(
          eq(discoveryRuns.tenantId, discoveryOutcomes.tenantId),
          eq(discoveryRuns.id, discoveryOutcomes.runId),
        ),
      )
      .where(mine(discoveryOutcomes, h, userId))
      .orderBy(discoveryOutcomes.source, desc(discoveryRuns.startedAt));
    const since = now.getTime() - BOARD_DAYS * 24 * HOUR;
    const good = new Set(
      last.filter((o) => o.status === 'ok' && o.at.getTime() >= since).map((o) => o.source),
    );
    return texts.flatMap((t) =>
      t.key !== null && t.board !== null && t.state === 'listed'
        ? [
            {
              key: t.key,
              board: t.board,
              label: t.label,
              text: t.text,
              by_board: t.method === 'api',
              current: t.method === 'api' && good.has(t.board),
            },
          ]
        : [],
    );
  });
}

// Applications made before -----------------------------------------------------------------------

/** Postings and employers the owner applied to, so that none is offered as new. */
export async function appliedTo(h: TenantHandle, userId: string) {
  return h.run(async (tx) => {
    const done = (await employmentPostings(tx, h.tenantId, userId)).filter(
      (r) =>
        r.kind === 'application' &&
        r.status === 'recorded' &&
        !r.voided &&
        r.result === 'submitted',
    );
    const ids = [...new Set(done.map((r) => r.opportunity_id))];
    const rows = ids.length
      ? await tx
          .select({
            id: ledgerOpportunities.id,
            label: ledgerOpportunities.label,
            title: ledgerOpportunities.roleTitle,
            employer: ledgerOrganizations.displayName,
          })
          .from(ledgerOpportunities)
          .leftJoin(
            ledgerOrganizations,
            and(
              eq(ledgerOrganizations.tenantId, ledgerOpportunities.tenantId),
              eq(ledgerOrganizations.id, ledgerOpportunities.organizationId),
            ),
          )
          .where(
            and(
              eq(ledgerOpportunities.tenantId, h.tenantId),
              eq(ledgerOpportunities.userId, userId),
              inArray(ledgerOpportunities.id, ids),
            ),
          )
      : [];
    const keysOf = (id: string) =>
      done.flatMap((r) => (r.opportunity_id === id && r.key ? [r.key] : []));
    return {
      keys: done.flatMap((r) => (r.key ? [r.key] : [])),
      openings: rows.map(({ id, ...r }) => ({ ...r, keys: keysOf(id) })),
    };
  });
}

export interface Uncontacted {
  kind: string;
  activity_id: string;
  revision: number;
  employer: string;
  title: string | null;
  posting: string | null;
  contact: Contact;
  /** What an earlier revision had and the owner took out again. It is not put back. */
  ever: Contact[];
  organization_id: string;
  /** What the record of the employer says, with the e-mail address of the latest application. */
  known: Contact;
}
export type Contact = Record<string, string | null>;
/**
 * Applications sent since a day, and interviews and talks held, which the log lists with the same
 * details of the employer, each with what is on record about how to reach the employer.
 */
export async function applicationsSince(
  h: TenantHandle,
  userId: string,
  day: string,
): Promise<Uncontacted[]> {
  const rows = await h.run((tx) =>
    tx
      .select({
        a: ledgerActivities,
        e: ledgerEvents,
        org: ledgerOrganizations,
        ever: sql<Contact[]>`(
          select coalesce(jsonb_agg(x.contact), '[]') from ledger_events x
           where x.tenant_id = ${ledgerActivities.tenantId} and x.activity_id = ${ledgerActivities.id}
             and x.revision < ${ledgerActivities.currentRevision})`,
        email: sql<string | null>`(
          select x.contact->>'email' from ledger_activities b
            join ledger_events x on x.tenant_id = b.tenant_id and x.id = b.current_event_id
           where b.tenant_id = ${ledgerActivities.tenantId} and b.user_id = ${ledgerActivities.userId}
             and b.organization_id = ${ledgerActivities.organizationId}
             and b.kind = 'application' and not b.voided and x.contact->>'email' is not null
           order by b.updated_seq desc limit 1)`,
      })
      .from(ledgerActivities)
      .innerJoin(
        ledgerEvents,
        and(
          eq(ledgerEvents.tenantId, ledgerActivities.tenantId),
          eq(ledgerEvents.id, ledgerActivities.currentEventId),
        ),
      )
      .innerJoin(
        ledgerOrganizations,
        and(
          eq(ledgerOrganizations.tenantId, ledgerActivities.tenantId),
          eq(ledgerOrganizations.id, ledgerActivities.organizationId),
        ),
      )
      .where(
        and(
          eq(ledgerActivities.tenantId, h.tenantId),
          eq(ledgerActivities.userId, userId),
          eq(ledgerActivities.domain, 'employment'),
          eq(ledgerActivities.status, 'recorded'),
          eq(ledgerActivities.voided, false),
          sql`(${ledgerActivities.kind}, ${ledgerActivities.result}) in
            (('application', 'submitted'), ('interview', 'completed'), ('employer_contact', 'completed'))`,
          sql`${ledgerActivities.localDate} >= ${day}`,
        ),
      )
      .orderBy(asc(ledgerActivities.updatedSeq)),
  );
  return rows.map(({ a, e, org, ever, email }) => ({
    activity_id: a.id,
    kind: a.kind,
    revision: a.currentRevision,
    employer: org.displayName,
    title: e.roleTitle,
    posting: e.postingUrl,
    contact: e.contact as Contact,
    ever,
    organization_id: org.id,
    known: {
      street: org.street,
      city: org.city,
      state: org.state,
      postal_code: org.postalCode,
      phone: org.phone,
      email,
    },
  }));
}
/** Keeps on the record of an employer how it can be reached, for every later application there. */
export async function keepContact(
  h: TenantHandle,
  userId: string,
  organizationId: string,
  c: Contact,
): Promise<void> {
  const set = {
    ...(c.phone ? { phone: c.phone } : {}),
    ...(c.city
      ? { street: c.street, city: c.city, state: c.state, postalCode: c.postal_code }
      : {}),
  };
  if (!Object.keys(set).length) return;
  await h.run((tx) =>
    tx
      .update(ledgerOrganizations)
      .set(set)
      .where(
        and(
          eq(ledgerOrganizations.tenantId, h.tenantId),
          eq(ledgerOrganizations.userId, userId),
          eq(ledgerOrganizations.id, organizationId),
        ),
      ),
  );
}

// Assessments -----------------------------------------------------------------------------------

export interface ToAssess {
  lead_id: string;
  label: string;
  observation_id: string;
  text: string;
  method: string;
  key: string | null;
  board: string | null;
  url: string | null;
  /** Without one yet, or with one of an earlier text, background or policy. */
  had: boolean;
  /** The fixed rules rejected it and nobody has judged it since. */
  ruled: boolean;
}
/** The newest text of every listing of a posting that is still there. */
async function newestTexts(tx: Tx, h: TenantHandle, userId: string) {
  return tx
    .selectDistinctOn([leadSources.id], {
      lead_id: leads.id,
      label: leads.label,
      source_id: leadSources.id,
      url: sql<
        string | null
      >`case when ${leadSources.locatorKind} = 'url' then ${leadSources.locator} end`,
      observation_id: leadObservations.id,
      observed_at: leadObservations.observedAt,
      method: leadObservations.method,
      text: sql<string>`${leadObservations.body}`,
      key: discoveryAliases.key,
      board: discoveryAliases.board,
      state: discoveryAliases.state,
      first_seen_at: discoveryAliases.firstSeenAt,
    })
    .from(leadSources)
    .innerJoin(
      leads,
      and(eq(leads.tenantId, leadSources.tenantId), eq(leads.id, leadSources.leadId)),
    )
    .innerJoin(
      leadObservations,
      and(
        eq(leadObservations.tenantId, leadSources.tenantId),
        eq(leadObservations.sourceId, leadSources.id),
        eq(leadObservations.kind, 'capture'),
      ),
    )
    .leftJoin(
      discoveryAliases,
      and(
        eq(discoveryAliases.tenantId, leadSources.tenantId),
        eq(discoveryAliases.sourceId, leadSources.id),
      ),
    )
    .where(and(mine(leadSources, h, userId), eq(leadSources.purpose, 'listing')))
    .orderBy(leadSources.id, desc(leadObservations.sequence));
}
/** The newest evaluation by fixed rules of each lead: what it says of a repeat, and of a rejection. */
async function byRules(tx: Tx, h: TenantHandle, userId: string) {
  const rows = await tx
    .selectDistinctOn([leadEvaluations.leadId], {
      lead_id: leadEvaluations.leadId,
      action: sql<string>`${leadEvaluations.result}->>'action'`,
      duplicate: sql<{
        kind: string;
        reference: string;
      } | null>`${leadEvaluations.result}->'duplicate'`,
    })
    .from(leadEvaluations)
    .where(mine(leadEvaluations, h, userId))
    .orderBy(leadEvaluations.leadId, desc(leadEvaluations.number));
  return new Map(rows.map((r) => [r.lead_id, r]));
}

type Rules = Awaited<ReturnType<typeof byRules>>;
/** Another lead of the same posting is the one to look at. Of two that name each other, one stays. */
function repeats(rules: Rules, leadId: string): boolean {
  const d = rules.get(leadId)?.duplicate;
  if (d?.kind !== 'other_lead') return false;
  return !(rules.get(d.reference)?.duplicate?.reference === leadId && leadId < d.reference);
}

/**
 * Keys that a site gave to a posting which is here under its number on the employer's board too. A
 * later reading found that out, and one link would be shown twice. Without a text there, the first
 * lead is all there is, and stays.
 */
function superseded(
  web: readonly { key: string; same: string | null }[],
  texts: readonly { key: string | null }[],
): Set<string> {
  const here = new Set(texts.map((t) => t.key));
  return new Set(web.filter((w) => w.same !== w.key && here.has(w.same)).map((w) => w.key));
}

/**
 * Leads that the owner applied to, by what the history says now: an evaluation may be from before an
 * application was taken back. An address counts also where no search or board ever gave it a key.
 */
async function applications(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  applied: readonly string[],
  web: readonly { key: string; same: string | null }[],
): Promise<Set<string>> {
  if (!applied.length) return new Set();
  const rows = await tx
    .select({
      lead_id: leadSources.leadId,
      url: sql<
        string | null
      >`case when ${leadSources.locatorKind} = 'url' then ${leadSources.locator} end`,
      key: discoveryAliases.key,
    })
    .from(leadSources)
    .leftJoin(
      discoveryAliases,
      and(
        eq(discoveryAliases.tenantId, leadSources.tenantId),
        eq(discoveryAliases.sourceId, leadSources.id),
      ),
    )
    .where(and(mine(leadSources, h, userId), eq(leadSources.purpose, 'listing')));
  return new Set(
    rows
      .filter((r) => {
        const own = [...(r.key ? [r.key] : []), ...(r.url ? [dedupeKey({ url: r.url })] : [])];
        // What was said of the posting while it had only the number of a site still holds.
        const keys = [...own, ...web.filter((w) => own.includes(w.same ?? '')).map((w) => w.key)];
        return applied.some((k) => hasJobKey(keys, k));
      })
      .map((r) => r.lead_id),
  );
}

/** None at all is a posting whose text the owner brought along: no site says that it is closed. */
const allClosed = (seen: readonly { state: string }[]) =>
  seen.length > 0 && seen.every((w) => w.state === 'closed');

/**
 * Open postings whose newest text has no assessment by this prompt and this background and policy.
 * Only texts that a board or a search gave: a pasted one may hold more than a public posting.
 */
export async function toAssess(
  h: TenantHandle,
  userId: string,
  by: { prompt: string; basis: string },
): Promise<ToAssess[]> {
  const applied = await appliedTo(h, userId);
  return h.run(async (tx) => {
    const done = await tx
      .select({
        lead_id: postingAssessments.leadId,
        observation_id: postingAssessments.observationId,
        prompt: postingAssessments.prompt,
        basis: postingAssessments.basis,
      })
      .from(postingAssessments)
      .where(mine(postingAssessments, h, userId));
    const current = new Set(
      done
        .filter((d) => d.prompt === by.prompt && d.basis === by.basis)
        .map((d) => d.observation_id),
    );
    const any = new Set(done.map((d) => d.lead_id));
    const turnedDown = await rejections(tx, h, userId);
    const rules = await byRules(tx, h, userId);
    const web = await tx
      .select({ key: webListings.key, same: webListings.sameAs, state: webListings.state })
      .from(webListings)
      .where(and(mine(webListings, h, userId), isNotNull(webListings.sameAs)));
    const texts = await newestTexts(tx, h, userId);
    const again = superseded(web, texts);
    const sent = await applications(tx, h, userId, applied.keys, web);
    const leadOf = new Map(texts.map((t) => [t.key, t.lead_id]));
    const no = (t: (typeof texts)[number]) =>
      turnedDown.has(t.lead_id) ||
      web.some((w) => w.same === t.key && turnedDown.has(leadOf.get(w.key) ?? ''));
    return texts
      .filter(
        (t) =>
          (t.method === 'api' || t.method === 'search') &&
          t.state !== 'missing' &&
          !(t.key !== null && again.has(t.key)) &&
          !no(t) &&
          !(t.method === 'search' && allClosed(web.filter((w) => w.same === t.key))) &&
          !current.has(t.observation_id) &&
          !sent.has(t.lead_id) &&
          !repeats(rules, t.lead_id),
      )
      .map((t) => ({
        lead_id: t.lead_id,
        label: t.label,
        observation_id: t.observation_id,
        text: t.text,
        method: t.method,
        key: t.key,
        board: t.board,
        url: t.url,
        had: any.has(t.lead_id),
        ruled: !any.has(t.lead_id) && rules.get(t.lead_id)?.action === 'reject',
      }));
  });
}

export async function saveAssessment(
  h: TenantHandle,
  userId: string,
  a: {
    lead_id: string;
    observation_id: string;
    prompt: string;
    basis: string;
    recommendation: 'pursue' | 'investigate' | 'deprioritize' | 'reject' | null;
    score: number;
    body: unknown;
  },
): Promise<void> {
  await h.run((tx) =>
    tx
      .insert(postingAssessments)
      .values({
        tenantId: h.tenantId,
        userId,
        leadId: a.lead_id,
        observationId: a.observation_id,
        prompt: a.prompt,
        basis: a.basis,
        recommendation: a.recommendation,
        score: a.score,
        body: a.body,
      })
      .onConflictDoNothing(),
  );
}

/** What is not ruled out, however long ago, with its text, so that it can be judged again. */
export async function standing(h: TenantHandle, userId: string) {
  return h.run(async (tx) => {
    const rows = await tx
      .select({ a: postingAssessments, text: sql<string>`${leadObservations.body}` })
      .from(postingAssessments)
      .innerJoin(
        leadObservations,
        and(
          eq(leadObservations.tenantId, postingAssessments.tenantId),
          eq(leadObservations.id, postingAssessments.observationId),
        ),
      )
      .where(mine(postingAssessments, h, userId))
      .orderBy(asc(postingAssessments.createdAt));
    return [...new Map(rows.map((r) => [r.a.leadId, r])).values()].filter(
      ({ a }) => a.recommendation !== 'reject',
    );
  });
}

// Employers -------------------------------------------------------------------------------------

export type EmployerRow = typeof employerSources.$inferSelect;
/** One line for each employer, however many of its postings ask for it. */
export async function wantEmployer(
  h: TenantHandle,
  userId: string,
  e: { name_key: string; name: string; posting: string; site: string | null },
  now: Date,
): Promise<boolean> {
  const rows = await h.run((tx) =>
    tx
      .insert(employerSources)
      .values({
        tenantId: h.tenantId,
        userId,
        nameKey: e.name_key,
        name: e.name,
        posting: e.posting,
        site: e.site,
        nextAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: employerSources.id }),
  );
  return rows.length > 0;
}
export async function employers(h: TenantHandle, userId: string): Promise<EmployerRow[]> {
  return h.run((tx) =>
    tx
      .select()
      .from(employerSources)
      .where(mine(employerSources, h, userId))
      .orderBy(asc(employerSources.createdAt), asc(employerSources.nameKey)),
  );
}
export async function settleEmployer(
  h: TenantHandle,
  userId: string,
  nameKey: string,
  found: { domain: string; body: unknown } | null,
  now: Date,
): Promise<void> {
  await h.run((tx) =>
    tx
      .update(employerSources)
      .set(
        found
          ? { state: 'found', domain: found.domain, body: found.body, lookedAt: now, tries: 0 }
          : {
              tries: sql`${employerSources.tries} + 1`,
              state: sql`case when ${employerSources.tries} + 1 >= ${TRIES} then 'not_found' else 'wanted' end`,
              lookedAt: now,
              nextAt: new Date(now.getTime() + 24 * HOUR),
            },
      )
      .where(and(mine(employerSources, h, userId), eq(employerSources.nameKey, nameKey))),
  );
}

// Passes ----------------------------------------------------------------------------------------

export interface Step {
  step: string;
  status: 'ok' | 'waiting' | 'failed' | 'skipped';
  detail: string | null;
  counts: Record<string, number>;
}
const PASS_MS = 90 * 60_000;
/** Null while another pass is at work. One that broke off long ago is closed first. */
export async function startPass(
  h: TenantHandle,
  userId: string,
  scheduled: boolean,
  now: Date,
): Promise<string | null> {
  return h.run(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('woma:work', 0))`);
    const [busy] = await tx
      .select()
      .from(workPasses)
      .where(and(mine(workPasses, h, userId), eq(workPasses.status, 'running')))
      .limit(1);
    // There is one clock and it starts one thing at a time, so an earlier pass of its own is dead.
    const dead = scheduled && busy?.scheduled;
    if (busy && !dead && now.getTime() - busy.startedAt.getTime() < PASS_MS) return null;
    if (busy)
      await tx
        .update(workPasses)
        .set({ status: 'abandoned', finishedAt: now })
        .where(and(mine(workPasses, h, userId), eq(workPasses.status, 'running')));
    const [row] = await tx
      .insert(workPasses)
      .values({ tenantId: h.tenantId, userId, startedAt: now, scheduled, steps: [] })
      .returning({ id: workPasses.id });
    return row!.id;
  });
}
export async function notePass(
  h: TenantHandle,
  userId: string,
  id: string,
  steps: Step[],
  end: { status: 'finished' | 'partial' | 'stopped' | 'failed'; at: Date } | null,
): Promise<void> {
  await h.run((tx) =>
    tx
      .update(workPasses)
      .set({ steps, ...(end ? { status: end.status, finishedAt: end.at } : {}) })
      .where(
        and(mine(workPasses, h, userId), eq(workPasses.id, id), eq(workPasses.status, 'running')),
      ),
  );
}
/** Says in the last pass when the next batch is, also when the owner changed the day since. */
export async function noteNext(h: TenantHandle, userId: string, next: Date): Promise<void> {
  const [last] = await latestPasses(h, userId, 1);
  const detail = next.toISOString();
  const step = last?.steps.find((s) => s.step === 'next search');
  if (!last || !step || step.detail === detail) return;
  const steps = last.steps.map((s) => (s === step ? { ...s, detail } : s));
  await h.run((tx) =>
    tx
      .update(workPasses)
      .set({ steps })
      .where(and(mine(workPasses, h, userId), eq(workPasses.id, last.id))),
  );
}
export async function latestPasses(h: TenantHandle, userId: string, n = 20) {
  const rows = await h.run((tx) =>
    tx
      .select()
      .from(workPasses)
      .where(mine(workPasses, h, userId))
      .orderBy(desc(workPasses.startedAt))
      .limit(n),
  );
  return rows.map((r) => ({
    id: r.id,
    started_at: r.startedAt.toISOString(),
    finished_at: r.finishedAt?.toISOString() ?? null,
    status: r.status,
    scheduled: r.scheduled,
    steps: r.steps as Step[],
  }));
}
/** When a step last went through, so that it is not done again too soon. */
export async function lastDone(h: TenantHandle, userId: string, step: string) {
  const [r] = await h.run((tx) =>
    tx
      .select({ at: workPasses.startedAt })
      .from(workPasses)
      .where(
        and(
          mine(workPasses, h, userId),
          sql`${workPasses.steps} @> ${JSON.stringify([{ step, status: 'ok' }])}::jsonb`,
        ),
      )
      .orderBy(desc(workPasses.startedAt))
      .limit(1),
  );
  return r?.at ?? null;
}

// What the owner sees ---------------------------------------------------------------------------

export interface Opening {
  lead_id: string;
  key: string | null;
  label: string;
  url: string | null;
  /** Where else the same posting was seen. */
  also: string[];
  source: string;
  employer: string | null;
  first_seen_at: string | null;
  /** A web search read it, so its words are close to the page and no copy. */
  read_through_search: boolean;
  gone: boolean;
  /** What shows that it is still open. A search result alone never does. */
  open: Openness;
  /** Where one applies: on LinkedIn or Indeed itself with a click or two, or at the employer. */
  apply: 'on_site' | 'employer_site' | 'not_stated';
  state: 'ranked' | 'excluded' | 'applied' | 'rejected' | 'repeat' | 'waiting';
  /** Its text is newer than what was said of it. Until it is assessed again, nothing is. */
  changed: boolean;
  /** Others that go by this name at this employer. They may be the same job, and only a look tells. */
  maybe_same: { label: string; applied: boolean }[];
  /** Why the owner turned it down, and when. */
  rejected: { reason: string; at: string } | null;
  recommendation: string | null;
  score: number | null;
  assessed_at: string | null;
  body: unknown;
}
/** The highest number of LinkedIn that any search returned: how far behind it a posting is, tells its age. */
async function newestLinkedIn(tx: Tx, h: TenantHandle, userId: string): Promise<number> {
  const rows = await tx
    .select({ key: webListings.key })
    .from(webListings)
    .where(and(mine(webListings, h, userId), eq(webListings.site, 'linkedin')));
  return Math.max(0, ...rows.map((r) => linkedInNumber(r.key) ?? 0));
}
export const newestNumber = (h: TenantHandle, userId: string) =>
  h.run((tx) => newestLinkedIn(tx, h, userId));

/** What applying on the site itself is worth in the order. It rules nothing in or out. */
const ONE_CLICK = 40;
/** The openings that the owner turned down and has not taken back. */
async function rejections(tx: Tx, h: TenantHandle, userId: string) {
  const rows = await tx
    .select()
    .from(postingRejections)
    .where(and(mine(postingRejections, h, userId), isNull(postingRejections.withdrawnAt)));
  return new Map(rows.map((r) => [r.leadId, r]));
}
/** Turns an opening down, or with null takes that back. The same again changes nothing. */
export async function rejectOpening(
  h: TenantHandle,
  userId: string,
  leadId: string,
  reason: string | null,
  now: Date,
): Promise<void> {
  await h.run(async (tx) => {
    // The lock lets two requests at once go one after the other.
    const [lead] = await tx
      .select({ id: leads.id })
      .from(leads)
      .where(and(mine(leads, h, userId), eq(leads.id, leadId)))
      .for('update');
    if (!lead) throw new LedgerNotFoundError('lead');
    const held = await heldRejections(tx, h, userId, leadId);
    if (reason !== null && held.some((x) => x.leadId === leadId && x.reason === reason)) return;
    if (held.length)
      await tx
        .update(postingRejections)
        .set({ withdrawnAt: now })
        .where(
          and(
            mine(postingRejections, h, userId),
            inArray(
              postingRejections.id,
              held.map((x) => x.id),
            ),
          ),
        );
    if (reason !== null)
      await tx
        .insert(postingRejections)
        .values({ tenantId: h.tenantId, userId, leadId, reason, createdAt: now });
  });
}

/** Title and employer of an opening: the label has the employer, or its board, in brackets last. */
function nameOf(o: Opening): string | null {
  const m = /^(.*\S)\s*\(([^()]+)\)$/.exec(o.label);
  const employer =
    o.employer ?? (o.body as { employer?: string | null } | null)?.employer ?? m?.[2] ?? null;
  const title = roughTitle(m?.[1] ?? o.label);
  return employer && title ? `${employerKey(employer)}\n${title}` : null;
}
/** Says at each opening which others may be the same job, where no number shows that they are not. */
function alike(
  out: Opening[],
  applied: readonly {
    label: string;
    title: string | null;
    employer: string | null;
    keys: string[];
  }[],
): void {
  const by = new Map<string, Opening[]>();
  for (const o of out) {
    if (!['ranked', 'waiting'].includes(o.state) || o.gone) continue;
    const name = nameOf(o);
    if (name) by.set(name, [...(by.get(name) ?? []), o]);
  }
  const apart = (o: Opening, keys: string[]) =>
    o.key !== null && keys.length > 0 && keys.every((k) => provenApart(o.key!, k));
  for (const [name, all] of by)
    for (const o of all) {
      const sent = applied.filter(
        (x) =>
          x.employer &&
          `${employerKey(x.employer)}\n${roughTitle(x.title ?? x.label)}` === name &&
          !apart(o, x.keys),
      );
      o.maybe_same = [
        ...sent.map((x) => ({ label: x.label, applied: true })),
        ...all
          .filter((x) => x !== o && !(x.key && apart(o, [x.key])))
          .map((x) => ({ label: x.label, applied: false })),
      ];
    }
}

/** Every posting with a text, the best first. Nothing that was found is left out of the count. */
export async function openings(
  h: TenantHandle,
  userId: string,
  now = new Date(),
): Promise<Opening[]> {
  const applied = await appliedTo(h, userId);
  return h.run(async (tx) => {
    const texts = await newestTexts(tx, h, userId);
    const rules = await byRules(tx, h, userId);
    const turnedDown = await rejections(tx, h, userId);
    const all = await tx
      .select()
      .from(postingAssessments)
      .where(mine(postingAssessments, h, userId))
      .orderBy(asc(postingAssessments.createdAt));
    // An assessment counts for the text it was made for, and not for a newer one.
    const newest = new Map(all.map((a) => [a.observationId, a]));
    const assessed = new Set(all.map((a) => a.leadId));
    const web = await tx
      .select({
        key: webListings.key,
        url: webListings.url,
        same: webListings.sameAs,
        state: webListings.state,
        employer: sql<string | null>`${webListings.listing}->>'employer'`,
        apply: sql<string | null>`${webListings.listing}->>'apply'`,
        posted: sql<string | null>`${webListings.listing}->>'posted'`,
      })
      .from(webListings)
      .where(and(mine(webListings, h, userId), isNotNull(webListings.sameAs)));
    const newestNumber = await newestLinkedIn(tx, h, userId);
    const again = superseded(web, texts);
    const leadOf = new Map(texts.map((t) => [t.key, t.lead_id]));
    const sentTo = await applications(tx, h, userId, applied.keys, web);
    const byLead = new Map<string, (typeof texts)[number]>();
    // One that is still there goes first, then one that can be assessed: a pasted text never is.
    const use = (t: (typeof texts)[number]) =>
      (t.state === 'missing' ? 0 : 2) + (t.method === 'api' || t.method === 'search' ? 1 : 0);
    for (const t of texts) {
      const had = byLead.get(t.lead_id);
      if (!had || use(t) > use(had)) byLead.set(t.lead_id, t);
    }
    const out = [...byLead.values()].map((t): Opening => {
      const a = newest.get(t.observation_id);
      const changed = !a && assessed.has(t.lead_id);
      const r = rules.get(t.lead_id);
      const seen = web.filter((w) => w.same === t.key);
      // What was said of the posting while it had only the number of a site still holds.
      const keys = t.key === null ? [] : [t.key, ...seen.map((w) => w.key)];
      const no = [t.lead_id, ...keys.map((k) => leadOf.get(k) ?? '')]
        .map((id) => turnedDown.get(id))
        .find((x) => x !== undefined);
      const state =
        t.key !== null && again.has(t.key)
          ? 'repeat'
          : sentTo.has(t.lead_id)
            ? 'applied'
            : no
              ? 'rejected'
              : repeats(rules, t.lead_id)
                ? 'repeat'
                : a?.recommendation === 'reject' || (!a && !changed && r?.action === 'reject')
                  ? 'excluded'
                  : a
                    ? 'ranked'
                    : 'waiting';
      const apply = seen.some((w) => w.apply === 'on_site')
        ? 'on_site'
        : seen.some((w) => w.apply === 'employer_site')
          ? 'employer_site'
          : 'not_stated';
      return {
        lead_id: t.lead_id,
        key: t.key,
        label: t.label,
        url: t.url,
        apply,
        also: seen.map((w) => w.url).filter((u) => u !== t.url),
        source: seen[0]?.key.split(':')[0] ?? t.key?.split(':')[0] ?? 'by hand',
        employer: seen.find((w) => w.employer)?.employer ?? null,
        first_seen_at: t.first_seen_at?.toISOString() ?? null,
        read_through_search: t.method === 'search',
        gone: t.state === 'missing' || (t.method === 'search' && allClosed(seen)),
        open: openness({
          listed: t.method === 'api' && t.state !== 'missing',
          keys: seen.map((w) => w.key),
          // What the owner brought along was there on the day they copied it.
          posted:
            t.method === 'search' && !seen.length
              ? [t.observed_at.toISOString().slice(0, 10)]
              : seen.map((w) => w.posted),
          newest: newestNumber,
          now,
        }),
        state,
        changed,
        maybe_same: [],
        rejected: no ? { reason: no.reason, at: no.createdAt.toISOString() } : null,
        recommendation: a?.recommendation ?? null,
        // By today's order, also for what was assessed under an earlier one.
        score: a
          ? rankOf(a.body as Parameters<typeof rankOf>[0]) + (apply === 'on_site' ? ONE_CLICK : 0)
          : null,
        assessed_at: a?.createdAt.toISOString() ?? null,
        body: a?.body ?? null,
      };
    });
    alike(out, applied.openings);
    return out.sort(
      (a, b) => (b.score ?? -1) - (a.score ?? -1) || (a.lead_id < b.lead_id ? -1 : 1),
    );
  });
}

/** How many postings each site gave, and what became of them. */
export async function webCounts(h: TenantHandle, userId: string) {
  const rows = await h.run((tx) =>
    tx
      .select({ site: webListings.site, state: webListings.state, n: sql<number>`count(*)::int` })
      .from(webListings)
      .where(mine(webListings, h, userId))
      .groupBy(webListings.site, webListings.state),
  );
  const out: Record<string, Record<string, number>> = {};
  for (const r of rows) (out[r.site] ??= {})[r.state] = r.n;
  return out;
}
