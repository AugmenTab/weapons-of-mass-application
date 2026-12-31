/**
 * Leads: supplied evidence, what was read in it, and frozen evaluations. Evidence is stored before
 * anything reads it, in the database with everything else, so one transaction covers it and one
 * backup holds it. Nothing here writes to the ledger.
 */
import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, inArray, isNull, lte, ne, sql } from 'drizzle-orm';
import { dedupeKey, hasJobKey } from '@wma/shared';
import {
  checkExtraction,
  effective,
  EMPTY_READING,
  Extraction,
  readByForms,
  readForms,
  LeadContext,
  canWaive,
  OwnerDecision,
  OWNER_DRAFT,
  parseDraft,
  pointOf,
  resolveDraft,
  SEMANTIC_READER,
  SEMANTIC_READERS,
  semanticHolds,
  together,
  uncoveredPassages,
  type DatedDecision,
  type EvaluationResult,
  type EvaluationRuleset,
} from '@wma/shared/evaluation';
import { toCapture } from '@wma/shared/evaluation/capture';
import { evaluateLead, type EvaluateInput } from '@wma/shared/evaluation/engine';
import type { Observation, ScreeningSource, SourceRole } from '@wma/shared/screening';
import { cleanUrl, redact } from '@wma/shared/verification';
import type { TenantHandle, Tx } from '../client';
import { listLedgerSubmittedJobKeys } from '../ledger';
import { LedgerConflictError, LedgerNotFoundError, LedgerValidationError } from '../ledger/errors';
import { canonicalJson, sha256Hex } from '../ledger/util';
import { freezeManifest, loadManifest } from '../owner-profile';
import { withUserLock } from '../repos/locks';
import { mustBeNewest, newestText, type Basis } from '../verification/by-rule';
import {
  leadDecisions,
  postingRejections,
  leadEvaluations,
  leadExtractions,
  leadObservations,
  leads,
  leadSources,
  profileManifests,
} from '../schema';

export interface LeadDeps {
  now: () => Date;
}
type AnyLeadTable =
  | typeof leads
  | typeof leadSources
  | typeof leadObservations
  | typeof leadExtractions
  | typeof leadEvaluations
  | typeof leadDecisions
  | typeof postingRejections;
const mine = (t: AnyLeadTable, h: TenantHandle, userId: string) =>
  and(eq(t.tenantId, h.tenantId), eq(t.userId, userId));
const invalid = (field: string, code: string, message: string) =>
  new LedgerValidationError([{ field, code, message }]);

/** The address without sign-in details, tracking or fragment. Refuses anything but http(s). */
export function cleanAddress(raw: string): string {
  const url = cleanUrl(raw);
  if (!url) throw invalid('url', 'invalid_url', 'Use an http or https address.');
  return url;
}

function checkContext(c: LeadContext): void {
  const needs =
    c.type === 'employment'
      ? ['primary', 'supplemental']
      : c.type === 'deliverable'
        ? ['piecework', 'batch']
        : [null];
  if (!(needs as (string | null)[]).includes(c.variant)) {
    throw invalid('context.variant', 'variant_mismatch', 'Choose a kind that fits this work.');
  }
}

/** A repeat of the same request answers the same way; the same key for anything else is refused. */
function sameRequest(row: { requestSha256: string }, sha: string): void {
  if (row.requestSha256 !== sha) {
    throw new LedgerConflictError(
      'idempotency_mismatch',
      'This request key was already used for something else.',
    );
  }
}

export interface NewObservation {
  request_key: string;
  /** `search`: read through a web search, so its words are close to the page and no copy of it. */
  method: 'page' | 'api' | 'email' | 'manual' | 'search';
  /** When it was seen. Defaults to now. */
  observed_at?: string;
  text?: string;
  outcome?: 'not_found' | 'blocked' | 'empty' | 'error';
}
export interface NewSource {
  role: SourceRole;
  /** Defaults to a listing of the opening. */
  purpose?: 'listing' | 'evidence';
  url?: string | null;
}

async function insertSource(tx: Tx, h: TenantHandle, userId: string, leadId: string, s: NewSource) {
  const locator = s.url ? cleanAddress(s.url) : null;
  const values = {
    tenantId: h.tenantId,
    userId,
    leadId,
    role: s.role,
    purpose: s.purpose ?? 'listing',
    locatorKind: locator ? 'url' : 'key',
    locator: locator ?? `pasted-${randomUUID()}`,
  };
  const [made] = await tx.insert(leadSources).values(values).onConflictDoNothing().returning();
  if (made) return made;
  const [found] = await tx
    .select()
    .from(leadSources)
    .where(
      and(
        mine(leadSources, h, userId),
        eq(leadSources.leadId, leadId),
        eq(leadSources.locator, values.locator),
      ),
    );
  if (found!.purpose !== values.purpose) {
    throw invalid(
      'url',
      'address_in_use',
      'This address is already recorded on this lead for another purpose.',
    );
  }
  return found!;
}

export async function insertObservation(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  sourceId: string,
  o: NewObservation,
  deps: LeadDeps,
) {
  if ((o.text === undefined) === (o.outcome === undefined)) {
    throw invalid('text', 'text_or_outcome', 'Give the text, or say why there is none.');
  }
  if (o.text !== undefined && !o.text.trim()) throw invalid('text', 'empty', 'The text is empty.');
  if (o.text !== undefined && (o.text.includes('\0') || /\p{Surrogate}/u.test(o.text))) {
    throw invalid('text', 'invalid_text', 'The text contains a broken character.');
  }
  const kept = o.text === undefined ? null : redact(o.text);
  // Not even a digest is made of anything that was cut.
  const requestSha256 = sha256Hex(
    canonicalJson({ sourceId, ...o, ...(kept ? { text: kept.text } : {}) }),
  );
  const [replay] = await tx
    .select()
    .from(leadObservations)
    .where(and(mine(leadObservations, h, userId), eq(leadObservations.requestKey, o.request_key)));
  if (replay) {
    sameRequest(replay, requestSha256);
    return replay;
  }
  const [last] = await tx
    .select()
    .from(leadObservations)
    .where(and(mine(leadObservations, h, userId), eq(leadObservations.sourceId, sourceId)))
    .orderBy(desc(leadObservations.sequence))
    .limit(1);
  const now = deps.now();
  const observedAt = o.observed_at ? new Date(o.observed_at) : now;
  if (observedAt > now)
    throw invalid('observed_at', 'in_future', 'That time has not happened yet.');
  if (last && observedAt < last.observedAt) {
    // An answer that arrives late is older evidence. It cannot become the newest.
    throw new LedgerConflictError(
      'stale_revision',
      'A newer look at this source is already recorded.',
      {
        newest: last.observedAt.toISOString(),
      },
    );
  }
  const [row] = await tx
    .insert(leadObservations)
    .values({
      tenantId: h.tenantId,
      userId,
      sourceId,
      sequence: (last?.sequence ?? 0) + 1,
      requestKey: o.request_key,
      requestSha256,
      kind: o.text === undefined ? 'failure' : 'capture',
      method: o.method,
      observedAt,
      body: kept?.text ?? null,
      sha256: kept && sha256Hex(kept.text),
      removed: kept?.removed ?? 0,
      outcome: o.outcome ?? null,
    })
    .returning();
  return row!;
}

export interface NewLead {
  request_key: string;
  label: string;
  context: LeadContext;
  source: NewSource;
  text?: string;
}

export async function createLead(h: TenantHandle, userId: string, input: NewLead, deps: LeadDeps) {
  const context = LeadContext.parse(input.context);
  checkContext(context);
  if (!input.source.url && !input.text) {
    throw invalid('text', 'nothing_supplied', 'Paste the text, or give the address.');
  }
  const label = redact(input.label).text;
  const requestSha256 = sha256Hex(
    canonicalJson({
      ...input,
      label,
      source: {
        ...input.source,
        ...(input.source.url ? { url: cleanAddress(input.source.url) } : {}),
      },
      ...(input.text === undefined ? {} : { text: redact(input.text).text }),
    }),
  );
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const [replay] = await tx
        .select()
        .from(leads)
        .where(and(mine(leads, h, userId), eq(leads.requestKey, input.request_key)));
      if (replay) {
        sameRequest(replay, requestSha256);
        return { id: replay.id, created: false };
      }
      const [lead] = await tx
        .insert(leads)
        .values({
          tenantId: h.tenantId,
          userId,
          requestKey: input.request_key,
          requestSha256,
          label,
          context,
        })
        .returning();
      const source = await insertSource(tx, h, userId, lead!.id, input.source);
      if (input.text !== undefined) {
        await insertObservation(
          tx,
          h,
          userId,
          source.id,
          { request_key: `${input.request_key}.text`, method: 'manual', text: input.text },
          deps,
        );
      }
      return { id: lead!.id, created: true };
    }),
  );
}

async function own<T extends AnyLeadTable>(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  t: T,
  id: string,
) {
  const [row] = await tx
    .select()
    .from(t as typeof leads)
    .where(and(mine(t, h, userId), eq((t as typeof leads).id, id)));
  if (!row) throw new LedgerNotFoundError('lead');
  return row as unknown as T['$inferSelect'];
}

export async function setContext(
  h: TenantHandle,
  userId: string,
  leadId: string,
  input: { expected_version: number; context: LeadContext },
): Promise<{ version: number }> {
  const context = LeadContext.parse(input.context);
  checkContext(context);
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const lead = await own(tx, h, userId, leads, leadId);
      if (lead.version !== input.expected_version) {
        throw new LedgerConflictError('stale_revision', 'This lead was changed somewhere else.', {
          current_version: lead.version,
        });
      }
      await tx
        .update(leads)
        .set({ context, version: lead.version + 1 })
        .where(and(mine(leads, h, userId), eq(leads.id, leadId)));
      return { version: lead.version + 1 };
    }),
  );
}

export async function addSource(h: TenantHandle, userId: string, leadId: string, s: NewSource) {
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      await own(tx, h, userId, leads, leadId);
      return { id: (await insertSource(tx, h, userId, leadId, s)).id };
    }),
  );
}

export async function observe(
  h: TenantHandle,
  userId: string,
  sourceId: string,
  input: NewObservation,
  deps: LeadDeps,
) {
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      await own(tx, h, userId, leadSources, sourceId);
      return { id: (await insertObservation(tx, h, userId, sourceId, input, deps)).id };
    }),
  );
}

/** What a model read and the owner has not checked. */
const isProposal = (body: unknown): boolean =>
  (body as Extraction | undefined)?.method === 'model' && !(body as Extraction).reviewed;

async function newestReading(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  observationId: string,
  proposals = true,
) {
  const [last] = await tx
    .select()
    .from(leadExtractions)
    .where(
      and(
        mine(leadExtractions, h, userId),
        eq(leadExtractions.observationId, observationId),
        proposals
          ? undefined
          : sql`not (${leadExtractions.body}->>'method' = 'model' and not (${leadExtractions.body}->>'reviewed')::boolean)`,
      ),
    )
    .orderBy(desc(leadExtractions.revision))
    .limit(1);
  return last;
}

export interface DraftInput {
  /** The text the owner was looking at. */
  sha256: string;
  expected_revision: number;
  /** The draft as pasted. */
  draft: string;
}

/**
 * Checks a pasted draft against the stored text and returns it as unchecked facts to look over.
 * Stores nothing: what the owner keeps is saved like any other facts.
 */
export async function previewDraft(
  h: TenantHandle,
  userId: string,
  observationId: string,
  input: DraftInput,
): Promise<{ extraction: Extraction; revision: number }> {
  // Whose text this is comes first, before anything in the request is read.
  const { o, last } = await h.run(async (tx) => ({
    o: await own(tx, h, userId, leadObservations, observationId),
    last: await newestReading(tx, h, userId, observationId),
  }));
  if (o.body === null) throw invalid('observation', 'no_text', 'There is no text to read.');
  const revision = last?.revision ?? 0;
  const stale = (message: string) =>
    new LedgerConflictError('stale_revision', message, { current_revision: revision });
  if (input.sha256 !== o.sha256) throw stale('This is not the text that is stored.');
  if (input.expected_revision !== revision) {
    throw stale('These facts were changed somewhere else.');
  }
  const refuse = (issues: { path: string; code: string; message: string }[]) =>
    new LedgerValidationError(
      issues.map(({ path, code, message }) => ({
        field: ['draft', path].filter(Boolean).join('.'),
        code,
        message,
      })),
    );
  const pasted = parseDraft(input.draft);
  if (!pasted.ok) throw refuse(pasted.issues);
  const { observation_id, sha256, revision: made } = pasted.claims;
  if (
    (observation_id !== undefined && observation_id !== o.id) ||
    (sha256 !== undefined && sha256 !== o.sha256) ||
    (made !== undefined && made !== revision)
  ) {
    throw invalid('draft', 'other_source', 'This draft was made for another text or version.');
  }
  const read = resolveDraft(o.body, pasted.draft, {
    method: 'manual',
    producer: OWNER_DRAFT,
    // Tells the facts of one draft from those of another.
    prefix: `d${sha256Hex(canonicalJson(pasted.draft)).slice(0, 10)}-`,
  });
  if (!read.ok) throw refuse(read.issues);
  return { extraction: read.extraction, revision };
}

/** Who or what a reading came from. Only the server says, whatever the request claims. */
function provenance(x: Extraction, last: Extraction | undefined): Extraction {
  // Checking a reading without changing its facts does not make it the owner's own.
  const same =
    last !== undefined &&
    canonicalJson([last.annotations, last.groups]) === canonicalJson([x.annotations, x.groups]);
  if (same) return { ...x, method: last.method, producer: last.producer };
  return { ...x, method: 'manual', producer: x.producer === OWNER_DRAFT ? OWNER_DRAFT : null };
}

export async function saveExtraction(
  h: TenantHandle,
  userId: string,
  observationId: string,
  input: { expected_revision: number; extraction: unknown },
): Promise<{ id: string; revision: number }> {
  const sent = Extraction.parse(input.extraction);
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const o = await own(tx, h, userId, leadObservations, observationId);
      if (o.body === null) throw invalid('observation', 'no_text', 'There is no text to read.');
      const issues = checkExtraction(o.body, sent);
      if (issues.length) {
        throw new LedgerValidationError(
          issues.slice(0, 50).map((i) => ({
            field: i.path,
            code: i.code,
            message: 'This does not fit the text.',
          })),
        );
      }
      const last = await newestReading(tx, h, userId, observationId);
      const x = provenance(sent, last?.body as Extraction | undefined);
      const sha256 = sha256Hex(canonicalJson(x));
      if (last?.sha256 === sha256) return { id: last.id, revision: last.revision };
      if ((last?.revision ?? 0) !== input.expected_revision) {
        throw new LedgerConflictError(
          'stale_revision',
          'These facts were changed somewhere else.',
          {
            current_revision: last?.revision ?? 0,
          },
        );
      }
      const [row] = await tx
        .insert(leadExtractions)
        .values({
          tenantId: h.tenantId,
          userId,
          observationId,
          revision: (last?.revision ?? 0) + 1,
          body: x,
          sha256,
        })
        .returning();
      return { id: row!.id, revision: row!.revision };
    }),
  );
}

/**
 * Reads a text from an interface by fixed rules and keeps that beside it, marked as what it is. It
 * never follows anything the owner recorded, and leaves pasted text and pages to the owner.
 */
export async function readByRules(
  h: TenantHandle,
  userId: string,
  observationId: string,
): Promise<Extraction | null> {
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const o = await own(tx, h, userId, leadObservations, observationId);
      if (o.body === null || o.method !== 'api' || sha256Hex(o.body) !== o.sha256) return null;
      // What a model read stands beside this, and neither replaces the other.
      const newest = await newestReading(tx, h, userId, observationId);
      const last = isProposal(newest?.body)
        ? await newestReading(tx, h, userId, observationId, false)
        : newest;
      if (last && !readByForms((last.body as Extraction).producer)) return null;
      if (last && (last.body as Extraction).reviewed) return null;
      const x = readForms(o.body);
      const sha256 = sha256Hex(canonicalJson(x));
      if (last?.sha256 !== sha256) {
        await tx.insert(leadExtractions).values({
          tenantId: h.tenantId,
          userId,
          observationId,
          revision: (newest?.revision ?? 0) + 1,
          body: x,
          sha256,
        });
      }
      return x;
    }),
  );
}

/**
 * Leads that are still open, the most promising first. One of a posting that was applied for, or
 * that is here twice, is not among them. With `named` it is that lead alone, repeat or not: to read
 * a posting is not to apply for it, and nothing about the repeat changes.
 */
export async function openLeads(h: TenantHandle, userId: string, deps: LeadDeps, named?: string) {
  const level = { higher: 0, normal: 1, lower: 2, none: 3 };
  return (await listLeads(h, userId, deps))
    .filter(
      (l) =>
        l.latest?.effective.action === 'review' && (named ? l.id === named : !l.latest.duplicate),
    )
    .sort((a, b) => {
      const [p, q] = [a.latest!.priority, b.latest!.priority];
      return (
        level[p.level] - level[q.level] ||
        (p.place?.order ?? 1e9) - (q.place?.order ?? 1e9) ||
        (a.id < b.id ? -1 : 1)
      );
    });
}

export interface UnreadText {
  lead_id: string;
  basis: Basis;
  text: string;
}
/**
 * The newest texts of a lead that rules read in part only and the owner has not touched. Only what
 * an interface returned: a pasted text or a page may hold more than a public posting.
 */
export async function unreadTexts(
  h: TenantHandle,
  userId: string,
  leadId: string,
): Promise<UnreadText[]> {
  return h.run(async (tx) => {
    const sources = await tx
      .select({ id: leadSources.id })
      .from(leadSources)
      .where(
        and(
          mine(leadSources, h, userId),
          eq(leadSources.leadId, leadId),
          eq(leadSources.purpose, 'listing'),
        ),
      )
      .orderBy(asc(leadSources.createdAt), asc(leadSources.id));
    const out: UnreadText[] = [];
    for (const s of sources) {
      const at = await newestText(tx, h, userId, s.id);
      if (!at) continue;
      const o = await own(tx, h, userId, leadObservations, at.id);
      if (o.method !== 'api' || o.body === null || sha256Hex(o.body) !== o.sha256) continue;
      const newest = (await newestReading(tx, h, userId, o.id))?.body as Extraction | undefined;
      // One of an earlier reader still counts, and may be read again.
      if (newest?.producer === SEMANTIC_READER && semanticHolds(o.body, newest)) continue;
      const last = isProposal(newest)
        ? ((await newestReading(tx, h, userId, o.id, false))?.body as Extraction | undefined)
        : newest;
      if (!last || last.reviewed || !readByForms(last.producer)) continue;
      if (!uncoveredPassages(o.body, last).length) continue;
      const basis = { source_id: s.id, observation_id: o.id, sha256: o.sha256! };
      out.push({ lead_id: leadId, basis, text: o.body });
    }
    return out;
  });
}

/**
 * Keeps what a model read in a text. It counts beside what the rules read, for as long as its words
 * pass the checks. Nothing is kept for a text that is no longer the newest, or that the owner has
 * read.
 */
export async function saveSemantic(
  h: TenantHandle,
  userId: string,
  basis: Basis,
  read: Extraction,
): Promise<'saved' | 'unchanged' | 'owner_has_read_it'> {
  const x = Extraction.parse(read);
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      await mustBeNewest(tx, h, userId, basis);
      const o = await own(tx, h, userId, leadObservations, basis.observation_id);
      if (o.body === null || sha256Hex(o.body) !== o.sha256 || !semanticHolds(o.body, x)) {
        throw invalid('extraction', 'does_not_fit', 'This does not fit the text.');
      }
      const last = await newestReading(tx, h, userId, o.id);
      const body = last?.body as Extraction | undefined;
      if (body && !isProposal(body) && !(readByForms(body.producer) && !body.reviewed)) {
        return 'owner_has_read_it';
      }
      const sha256 = sha256Hex(canonicalJson(x));
      if (last?.sha256 === sha256) return 'unchanged';
      await tx.insert(leadExtractions).values({
        tenantId: h.tenantId,
        userId,
        observationId: o.id,
        revision: (last?.revision ?? 0) + 1,
        body: x,
        sha256,
      });
      return 'saved';
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------------------------

/** References only, plus the facts that can change later. Enough to compute the result again. */
export interface PinnedInput {
  lead_id: string;
  context: LeadContext;
  as_of: string;
  manifest_id: string;
  sources: { source_id: string; role: SourceRole; observation_ids: string[] }[];
  /** Extraction used, by observation: the owner's, else the one by rules, else the newest. */
  extractions: Record<string, string>;
  /** Newer drafts, by observation. Absent when there are none. */
  drafts?: Record<string, string>;
  /** What a model read beside the rules, by observation. Absent when nothing was. */
  semantic?: Record<string, string>;
  duplicate: EvaluationResult['duplicate'];
}

async function assemble(
  h: TenantHandle,
  userId: string,
  pinned: PinnedInput,
  ruleset?: EvaluationRuleset,
): Promise<EvaluateInput> {
  const profile = await loadManifest(h, userId, pinned.manifest_id);
  return h.run(async (tx) => {
    const sourceIds = pinned.sources.map((s) => s.source_id);
    const rows = await tx
      .select()
      .from(leadSources)
      .where(and(mine(leadSources, h, userId), inArray(leadSources.id, sourceIds)));
    const obsIds = pinned.sources.flatMap((s) => s.observation_ids);
    const obs = obsIds.length
      ? await tx
          .select()
          .from(leadObservations)
          .where(and(mine(leadObservations, h, userId), inArray(leadObservations.id, obsIds)))
          .orderBy(asc(leadObservations.sequence))
      : [];
    const xIds = [...Object.values(pinned.extractions), ...Object.values(pinned.semantic ?? {})];
    const xs = xIds.length
      ? await tx
          .select()
          .from(leadExtractions)
          .where(and(mine(leadExtractions, h, userId), inArray(leadExtractions.id, xIds)))
      : [];
    const extractionOf = (observationId: string) =>
      xs.find((x) => x.id === pinned.extractions[observationId])?.body as Extraction | undefined;
    const byUrl = new Map(rows.map((s) => [s.locator, s.id]));
    const sources: ScreeningSource[] = [];
    for (const p of pinned.sources) {
      const row = rows.find((s) => s.id === p.source_id)!;
      const observations = obs
        .filter((o) => o.sourceId === p.source_id)
        .map((o): Observation => {
          const base = {
            source_id: o.sourceId,
            sequence: o.sequence,
            observed_at: o.observedAt.toISOString(),
            method: o.method as 'manual',
          };
          if (o.body === null) {
            return { ...base, kind: 'failure', attempt_id: o.id, outcome: o.outcome as 'error' };
          }
          const text = { ...base, snapshot_id: o.id, text: o.body, sha256: o.sha256! };
          return toCapture(text, extractionOf(o.id) ?? EMPTY_READING, byUrl, ruleset);
        });
      if (observations.length) {
        sources.push({
          source_id: p.source_id,
          role: p.role,
          locator: { kind: row.locatorKind as 'url', value: row.locator },
          observations,
        });
      }
    }
    return {
      lead: pinned.context,
      sources,
      extractions: Object.fromEntries(
        obs.flatMap((o) => {
          const x = extractionOf(o.id);
          return x ? [[o.id, x]] : [];
        }),
      ),
      unchecked: Object.keys(pinned.drafts ?? {}),
      semantic: Object.fromEntries(
        Object.entries(pinned.semantic ?? {}).flatMap(([o, id]) => {
          const x = xs.find((q) => q.id === id)?.body as Extraction | undefined;
          return x ? [[o, x]] : [];
        }),
      ),
      profile: { as_of: profile.as_of, items: profile.items, revisions: profile.revisions },
      duplicate: pinned.duplicate,
    };
  });
}

export async function findDuplicate(
  h: TenantHandle,
  userId: string,
  leadId: string,
  urls: string[],
): Promise<EvaluationResult['duplicate']> {
  const keys = new Set(urls.map((url) => dedupeKey({ url })));
  if (!keys.size) return null;
  const submitted = await listLedgerSubmittedJobKeys(h, userId);
  if (submitted.some((k) => hasJobKey(keys, k))) return { kind: 'submitted', reference: 'history' };
  const others = await h.run((tx) =>
    tx
      .select()
      .from(leadSources)
      .where(
        and(
          mine(leadSources, h, userId),
          eq(leadSources.purpose, 'listing'),
          eq(leadSources.locatorKind, 'url'),
          ne(leadSources.leadId, leadId),
        ),
      )
      .orderBy(asc(leadSources.createdAt), asc(leadSources.id)),
  );
  const other = others.find((s) => hasJobKey(keys, dedupeKey({ url: s.locator })));
  return other ? { kind: 'other_lead', reference: other.leadId } : null;
}

export interface EvaluationView {
  id: string;
  lead_id: string;
  number: number;
  created_at: string;
  as_of: string;
  manifest_id: string;
  result: EvaluationResult;
  result_sha256: string;
  decisions: (DatedDecision & { id: string })[];
  effective: ReturnType<typeof effective>;
  /** Digest of its texts, readings, unread drafts, approved profile versions and rules. */
  basis_sha256: string;
}

/** Everything an evaluation rested on except the day it was made and whether it is a repeat. */
function basis(
  e: typeof leadEvaluations.$inferSelect,
  m: typeof profileManifests.$inferSelect,
): string {
  const { context, sources, extractions, semantic } = e.input as PinnedInput;
  return canonicalJson({
    ruleset: e.ruleset,
    context,
    sources,
    extractions,
    ...(semantic ? { semantic } : {}),
    profile: [
      m.factsId,
      m.preferencesId,
      m.answersId,
      m.principlesId,
      m.employersId,
      m.commercialId,
    ],
  });
}

async function evaluationView(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  row: typeof leadEvaluations.$inferSelect,
  today: string,
): Promise<EvaluationView> {
  const rows = await tx
    .select({ d: leadDecisions, e: leadEvaluations, m: profileManifests })
    .from(leadDecisions)
    .innerJoin(
      leadEvaluations,
      and(
        eq(leadEvaluations.tenantId, leadDecisions.tenantId),
        eq(leadEvaluations.id, leadDecisions.evaluationId),
      ),
    )
    .innerJoin(
      profileManifests,
      and(
        eq(profileManifests.tenantId, leadEvaluations.tenantId),
        eq(profileManifests.id, leadEvaluations.manifestId),
      ),
    )
    .where(
      and(
        mine(leadDecisions, h, userId),
        eq(leadEvaluations.leadId, row.leadId),
        lte(leadEvaluations.number, row.number),
      ),
    )
    .orderBy(asc(leadDecisions.createdAt), asc(leadDecisions.id));
  const [manifest] = await tx
    .select()
    .from(profileManifests)
    .where(
      and(
        eq(profileManifests.tenantId, h.tenantId),
        eq(profileManifests.userId, userId),
        eq(profileManifests.id, row.manifestId),
      ),
    );
  // A decision lasts into later evaluations while the evidence, the approved profile and the rules
  // are the same. When any of them changes, the owner is asked again.
  const decisions = rows
    .filter(({ e, m }) => e.id === row.id || basis(e, m) === basis(row, manifest!))
    .map(({ d }) => ({ id: d.id, decided_on: d.decidedOn, ...(d.body as OwnerDecision) }));
  const result = row.result as EvaluationResult;
  // Turned down on the page Openings. That is about the job, so it outlasts a new text.
  const [rejected] = await tx
    .select({ id: postingRejections.id })
    .from(postingRejections)
    .where(
      and(
        mine(postingRejections, h, userId),
        eq(postingRejections.leadId, row.leadId),
        isNull(postingRejections.withdrawnAt),
      ),
    );
  return {
    id: row.id,
    lead_id: row.leadId,
    number: row.number,
    created_at: row.createdAt.toISOString(),
    as_of: (row.input as PinnedInput).as_of,
    manifest_id: row.manifestId,
    result,
    result_sha256: row.resultSha256,
    decisions,
    effective: rejected
      ? { action: 'skipped', review: null, waived: [] }
      : effective(result, decisions, today),
    basis_sha256: sha256Hex(
      canonicalJson({
        basis: basis(row, manifest!),
        drafts: (row.input as PinnedInput).drafts ?? {},
      }),
    ),
  };
}
const dayOf = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Freezes a new evaluation from the newest evidence and what is approved now. With a `basis`, only
 * while that text is the newest: this is checked under the lock that saving a text takes, so nothing
 * is ever judged by, or recorded from, another one.
 */
export async function evaluate(
  h: TenantHandle,
  userId: string,
  leadId: string,
  asOf: string,
  deps: LeadDeps,
  basis?: Basis,
): Promise<EvaluationView> {
  const manifest = await freezeManifest(h, userId, asOf);
  return withUserLock(h, userId, async (lh) => {
    if (basis) await lh.run((tx) => mustBeNewest(tx, lh, userId, basis));
    const pinned = await lh.run(
      async (tx): Promise<Omit<PinnedInput, 'duplicate'> & { urls: string[] }> => {
        const lead = await own(tx, h, userId, leads, leadId);
        const sources = await tx
          .select()
          .from(leadSources)
          .where(
            and(
              mine(leadSources, h, userId),
              eq(leadSources.leadId, leadId),
              eq(leadSources.purpose, 'listing'),
            ),
          )
          .orderBy(asc(leadSources.createdAt), asc(leadSources.id));
        const ids = sources.map((s) => s.id);
        const obs = await tx
          .select({
            id: leadObservations.id,
            sourceId: leadObservations.sourceId,
            body: leadObservations.body,
            sha256: leadObservations.sha256,
          })
          .from(leadObservations)
          .where(and(mine(leadObservations, h, userId), inArray(leadObservations.sourceId, ids)))
          .orderBy(asc(leadObservations.sequence));
        const xs = obs.length
          ? await tx
              .select({
                id: leadExtractions.id,
                observationId: leadExtractions.observationId,
                reviewed: sql<boolean>`(${leadExtractions.body}->>'reviewed')::boolean`,
                byRules: sql<boolean>`coalesce(${leadExtractions.body}->>'producer' like 'posting-forms/%', false)`,
                byModel: sql<boolean>`${leadExtractions.body}->>'method' = 'model' and ${inArray(sql`${leadExtractions.body}->>'producer'`, [...SEMANTIC_READERS])}`,
              })
              .from(leadExtractions)
              .where(
                and(
                  mine(leadExtractions, h, userId),
                  inArray(
                    leadExtractions.observationId,
                    obs.map((o) => o.id),
                  ),
                ),
              )
              .orderBy(asc(leadExtractions.revision))
          : [];
        if (!obs.length) {
          throw invalid(
            'text',
            'no_evidence',
            'An address alone cannot be judged. Paste the text first.',
          );
        }
        if (obs.some((o) => o.body !== null && sha256Hex(o.body) !== o.sha256)) {
          throw invalid(
            'text',
            'damaged_text',
            'A saved text of this lead is damaged. Restore a backup.',
          );
        }
        // In revision order, so the newest one wins. Facts the owner checked are not replaced by a
        // later draft until that is checked too.
        const extractions: Record<string, string> = {};
        const drafts: Record<string, string> = {};
        // The same goes for what the rules read, which only the owner's own check replaces.
        const rank = (x: (typeof xs)[number]) => (x.reviewed ? 2 : x.byRules ? 1 : 0);
        const best = new Map<string, number>();
        const semantic: Record<string, string> = {};
        const read = xs.filter((x) => x.reviewed || !x.byModel);
        for (const x of read)
          best.set(x.observationId, Math.max(rank(x), best.get(x.observationId) ?? 0));
        for (const x of read) {
          if (rank(x) === best.get(x.observationId)) {
            extractions[x.observationId] = x.id;
            delete drafts[x.observationId];
          } else if (rank(x) === 0) drafts[x.observationId] = x.id;
        }
        // Only beside what the rules read. Facts the owner checked are never added to.
        for (const x of xs)
          if (!read.includes(x) && best.get(x.observationId) === 1)
            semantic[x.observationId] = x.id;
        return {
          lead_id: leadId,
          context: lead.context as LeadContext,
          as_of: asOf,
          manifest_id: manifest.id,
          sources: sources.map((s) => ({
            source_id: s.id,
            role: s.role as SourceRole,
            observation_ids: obs.filter((o) => o.sourceId === s.id).map((o) => o.id),
          })),
          extractions,
          ...(Object.keys(drafts).length ? { drafts } : {}),
          ...(Object.keys(semantic).length ? { semantic } : {}),
          urls: sources.filter((s) => s.locatorKind === 'url').map((s) => s.locator),
        };
      },
    );
    const { urls, ...rest } = pinned;
    const input: PinnedInput = {
      ...rest,
      duplicate: await findDuplicate(lh, userId, leadId, urls),
    };
    const result = evaluateLead(await assemble(lh, userId, input));
    return lh.run(async (tx) => {
      const [last] = await tx
        .select()
        .from(leadEvaluations)
        .where(and(mine(leadEvaluations, h, userId), eq(leadEvaluations.leadId, leadId)))
        .orderBy(desc(leadEvaluations.number))
        .limit(1);
      const inputSha256 = sha256Hex(canonicalJson({ ruleset: result.ruleset, input }));
      const today = dayOf(deps.now());
      // The same evidence, profile and day give the same evaluation, not another copy.
      if (last?.inputSha256 === inputSha256) return evaluationView(tx, h, userId, last, today);
      const [row] = await tx
        .insert(leadEvaluations)
        .values({
          tenantId: h.tenantId,
          userId,
          leadId,
          number: (last?.number ?? 0) + 1,
          manifestId: manifest.id,
          ruleset: result.ruleset,
          input,
          inputSha256,
          result,
          resultSha256: sha256Hex(canonicalJson(result)),
        })
        .returning();
      return evaluationView(tx, h, userId, row!, today);
    });
  });
}

export async function getEvaluation(h: TenantHandle, userId: string, id: string, deps: LeadDeps) {
  return h.run(async (tx) =>
    evaluationView(tx, h, userId, await own(tx, h, userId, leadEvaluations, id), dayOf(deps.now())),
  );
}

/** Computes a stored evaluation again from its pinned references. */
export async function reproduce(
  h: TenantHandle,
  userId: string,
  id: string,
): Promise<{ matches: boolean; result: EvaluationResult }> {
  const row = await h.run((tx) => own(tx, h, userId, leadEvaluations, id));
  // By the rules it was made with. A row this version cannot know would not match, and is kept.
  const ruleset = row.ruleset as EvaluationRuleset;
  const result = evaluateLead(
    await assemble(h, userId, row.input as PinnedInput, ruleset),
    ruleset,
  );
  return { matches: sha256Hex(canonicalJson(result)) === row.resultSha256, result };
}

export async function decide(
  h: TenantHandle,
  userId: string,
  evaluationId: string,
  input: unknown,
  deps: LeadDeps,
): Promise<EvaluationView> {
  const parsed = OwnerDecision.parse(input);
  const body = { ...parsed, rationale: redact(parsed.rationale).text };
  const today = dayOf(deps.now());
  if (body.expires_on && body.expires_on <= today) {
    throw invalid('expires_on', 'already_expired', 'Choose a later day.');
  }
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const row = await own(tx, h, userId, leadEvaluations, evaluationId);
      if (body.decision === 'waive') {
        const result = row.result as EvaluationResult;
        const source = result.sources.find((s) => s.source_id === result.source_id)!;
        const open = new Set(source.findings.filter(canWaive).map(pointOf));
        const bad = body.points.findIndex((p) => !open.has(p));
        if (!body.points.length || bad >= 0) {
          throw invalid(
            `points.${Math.max(bad, 0)}`,
            'cannot_waive',
            'Only a preference or an open choice can be waived, not evidence or a requirement.',
          );
        }
      }
      await tx
        .insert(leadDecisions)
        .values({ tenantId: h.tenantId, userId, evaluationId, body, decidedOn: today });
      return evaluationView(tx, h, userId, row, today);
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

export async function listLeads(h: TenantHandle, userId: string, deps: LeadDeps) {
  return h.run(async (tx) => {
    const all = await tx
      .select()
      .from(leads)
      .where(mine(leads, h, userId))
      .orderBy(desc(leads.createdAt), asc(leads.id));
    const newest = await tx
      .selectDistinctOn([leadEvaluations.leadId])
      .from(leadEvaluations)
      .where(mine(leadEvaluations, h, userId))
      .orderBy(leadEvaluations.leadId, desc(leadEvaluations.number));
    const out = [];
    for (const l of all) {
      const e = newest.find((x) => x.leadId === l.id);
      const v = e ? await evaluationView(tx, h, userId, e, dayOf(deps.now())) : null;
      out.push({
        id: l.id,
        label: l.label,
        context: l.context as LeadContext,
        created_at: l.createdAt.toISOString(),
        latest: v && {
          id: v.id,
          effective: v.effective,
          duplicate: v.result.duplicate,
          priority: v.result.priority,
        },
      });
    }
    return out;
  });
}

export async function getLead(h: TenantHandle, userId: string, leadId: string, deps: LeadDeps) {
  return h.run(async (tx) => {
    const lead = await own(tx, h, userId, leads, leadId);
    const sources = await tx
      .select()
      .from(leadSources)
      .where(and(mine(leadSources, h, userId), eq(leadSources.leadId, leadId)))
      .orderBy(asc(leadSources.createdAt), asc(leadSources.id));
    const obs = await tx
      .select()
      .from(leadObservations)
      .where(
        and(
          mine(leadObservations, h, userId),
          inArray(
            leadObservations.sourceId,
            sources.map((s) => s.id),
          ),
        ),
      )
      .orderBy(asc(leadObservations.sequence));
    const all = obs.length
      ? await tx
          .select()
          .from(leadExtractions)
          .where(
            and(
              mine(leadExtractions, h, userId),
              inArray(
                leadExtractions.observationId,
                obs.map((o) => o.id),
              ),
            ),
          )
          .orderBy(asc(leadExtractions.revision))
      : [];
    // Shown as it counts: what the model read together with what the rules read.
    const shown = (o: (typeof obs)[number]) => {
      const own = all.filter((x) => x.observationId === o.id);
      const last = own.at(-1);
      if (!last) return null;
      const body = last.body as Extraction;
      const rules = own.findLast((x) => !isProposal(x.body))?.body as Extraction | undefined;
      const add = rules && !rules.reviewed && o.body !== null && semanticHolds(o.body, body);
      return { revision: last.revision, body: add ? together(o.body!, rules, body) : body };
    };
    const evals = await tx
      .select()
      .from(leadEvaluations)
      .where(and(mine(leadEvaluations, h, userId), eq(leadEvaluations.leadId, leadId)))
      .orderBy(desc(leadEvaluations.number));
    const today = dayOf(deps.now());
    const evaluations: EvaluationView[] = [];
    for (const e of evals) evaluations.push(await evaluationView(tx, h, userId, e, today));
    return {
      id: lead.id,
      label: lead.label,
      context: lead.context as LeadContext,
      version: lead.version,
      created_at: lead.createdAt.toISOString(),
      sources: sources.map((s) => ({
        id: s.id,
        role: s.role as SourceRole,
        purpose: s.purpose as 'listing' | 'evidence',
        url: s.locatorKind === 'url' ? s.locator : null,
        observations: obs
          .filter((o) => o.sourceId === s.id)
          .map((o) => {
            return {
              id: o.id,
              kind: o.kind as 'capture' | 'failure',
              observed_at: o.observedAt.toISOString(),
              text: o.body,
              sha256: o.sha256,
              removed: o.removed,
              outcome: o.outcome,
              extraction: shown(o),
            };
          }),
      })),
      evaluations,
    };
  });
}
