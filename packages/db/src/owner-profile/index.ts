/**
 * The owner profile store. Drafts change; approved revisions and manifests do not. Every write
 * runs under the owner's lock and names the version it was made from, so a second tab cannot
 * overwrite the first. Errors name fields and codes, never the values.
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import {
  checkItems,
  compareImport,
  DayDate,
  parseItems,
  previewImport,
  PROFILE_SCHEMA,
  rangeFits,
  publicProfile,
  publicProposal,
  SECTIONS,
  type FactItem,
  type ImportComparison,
  type ImportPreview,
  type ProfileIssue,
  type ProfileItem,
  type SectionItems,
  type SectionName,
} from '@wma/shared/owner-profile';
import type { TenantHandle, Tx } from '../client';
import { LedgerConflictError, LedgerNotFoundError, LedgerValidationError } from '../ledger/errors';
import { canonicalJson, sha256Hex } from '../ledger/util';
import { withUserLock } from '../repos/locks';
import {
  profileDrafts as drafts,
  profileManifests as manifests,
  profileRevisions as revisions,
  profileSources as sources,
} from '../schema';

export interface ProfileDeps {
  now: () => Date;
}

type RevisionRow = typeof revisions.$inferSelect;

export interface RevisionView<S extends SectionName = SectionName> {
  id: string;
  section: S;
  number: number;
  items: SectionItems[S];
  sha256: string;
  supersedes_id: string | null;
  approved_at: string;
  revoked_at: string | null;
  revoke_reason: string | null;
}
export type RevisionSummary = Omit<RevisionView, 'items'> & { item_count: number };

const summary = (r: RevisionRow): RevisionSummary => ({
  id: r.id,
  section: r.section as SectionName,
  number: r.number,
  sha256: r.sha256,
  supersedes_id: r.supersedesId,
  approved_at: r.approvedAt.toISOString(),
  revoked_at: r.revokedAt?.toISOString() ?? null,
  revoke_reason: r.revokeReason,
  item_count: (r.items as unknown[]).length,
});
function view<S extends SectionName>(r: RevisionRow): RevisionView<S> {
  const { item_count, ...rest } = summary(r);
  void item_count;
  return { ...rest, section: r.section as S, items: r.items as SectionItems[S] };
}

const mine = (
  t: typeof drafts | typeof revisions | typeof sources | typeof manifests,
  h: TenantHandle,
  userId: string,
) => and(eq(t.tenantId, h.tenantId), eq(t.userId, userId));

const fail = (issues: ProfileIssue[]): void => {
  if (issues.length) throw new LedgerValidationError(issues.slice(0, 50));
};

/** The approved revision in force: the newest one, unless it was revoked. */
async function current(tx: Tx, h: TenantHandle, userId: string, section: SectionName) {
  const [r] = await tx
    .select()
    .from(revisions)
    .where(and(mine(revisions, h, userId), eq(revisions.section, section)))
    .orderBy(desc(revisions.number))
    .limit(1);
  return { newest: r ?? null, approved: r && !r.revokedAt ? r : null };
}

async function readDraft(tx: Tx, h: TenantHandle, userId: string, section: SectionName) {
  const [d] = await tx
    .select()
    .from(drafts)
    .where(and(mine(drafts, h, userId), eq(drafts.section, section)));
  return d ?? null;
}

async function checkSources(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  items: readonly ProfileItem[],
): Promise<ProfileIssue[]> {
  const ids = [...new Set(items.flatMap((i) => i.sources.map((s) => s.source_id)))];
  if (!ids.length) return [];
  const rows = await tx
    .select({ id: sources.id, body: sources.body })
    .from(sources)
    .where(and(mine(sources, h, userId), inArray(sources.id, ids)));
  // Ranges are checked here, not in SQL: the database counts characters, not UTF-16 units.
  const bodies = new Map(rows.map((r) => [r.id, r.body]));
  return items.flatMap((item, i) =>
    item.sources.flatMap((s, j) => {
      const field = `items.${i}.sources.${j}`;
      const body = bodies.get(s.source_id);
      if (body === undefined) {
        return [{ field, code: 'unknown_source', message: 'That source does not exist.' }];
      }
      return rangeFits(s, body)
        ? []
        : [{ field, code: 'invalid_range', message: 'That is not a range of the source text.' }];
    }),
  );
}

export interface SectionView<S extends SectionName = SectionName> {
  section: S;
  draft: { version: number; items: SectionItems[S]; updated_at: string | null };
  approved: RevisionView<S> | null;
  revisions: RevisionSummary[];
}

export async function getSection<S extends SectionName>(
  h: TenantHandle,
  userId: string,
  section: S,
): Promise<SectionView<S>> {
  return h.run(async (tx) => {
    const d = await readDraft(tx, h, userId, section);
    const all = await tx
      .select()
      .from(revisions)
      .where(and(mine(revisions, h, userId), eq(revisions.section, section)))
      .orderBy(desc(revisions.number));
    const newest = all[0];
    return {
      section,
      draft: {
        version: d?.version ?? 0,
        items: (d?.items ?? []) as SectionItems[S],
        updated_at: d?.updatedAt.toISOString() ?? null,
      },
      approved: newest && !newest.revokedAt ? view<S>(newest) : null,
      revisions: all.map(summary),
    };
  });
}

export async function overview(h: TenantHandle, userId: string) {
  const all = await Promise.all(SECTIONS.map((s) => getSection(h, userId, s)));
  return all.map((s) => ({
    section: s.section,
    draft_version: s.draft.version,
    draft_items: s.draft.items.length,
    approved: s.revisions[0] && !s.revisions[0].revoked_at ? s.revisions[0] : null,
    /** The draft says something the approved version does not. */
    pending: canonicalJson(s.draft.items) !== canonicalJson(s.approved?.items ?? []),
  }));
}

export async function saveDraft<S extends SectionName>(
  h: TenantHandle,
  userId: string,
  section: S,
  input: { expected_version: number; items: unknown },
  deps: ProfileDeps,
): Promise<{ version: number }> {
  const items = parseItems(section, input.items);
  fail(checkItems(section, items));
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const d = await readDraft(tx, h, userId, section);
      const version = d?.version ?? 0;
      if (version !== input.expected_version) {
        // The same content again is a replay, not a conflict.
        if (
          version === input.expected_version + 1 &&
          canonicalJson(d!.items) === canonicalJson(items)
        ) {
          return { version };
        }
        throw new LedgerConflictError(
          'stale_revision',
          'This section was changed somewhere else. Reload it before saving.',
          { current_version: version },
        );
      }
      fail(await checkSources(tx, h, userId, items));
      return { version: await writeDraft(tx, h, userId, section, version, items, deps) };
    }),
  );
}

async function writeDraft(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  section: SectionName,
  version: number,
  items: readonly ProfileItem[],
  deps: ProfileDeps,
): Promise<number> {
  const next = { version: version + 1, items, updatedAt: deps.now() };
  await tx
    .insert(drafts)
    .values({ tenantId: h.tenantId, userId, section, ...next })
    .onConflictDoUpdate({ target: [drafts.tenantId, drafts.userId, drafts.section], set: next });
  return version + 1;
}

export interface ApproveInput {
  /** The draft version the owner was looking at. */
  expected_version: number;
  /** The approved revision they compared it with; null when there was none in force. */
  expected_revision_id: string | null;
  /** Draft items to approve as they are now. */
  item_ids: string[];
  /** Approved items to leave out of the new version. */
  remove_ids?: string[];
}

/**
 * Freezes a new revision: the one in force, with the chosen draft items added or replaced and the
 * chosen removals left out. Items not chosen keep their approved wording. All or nothing.
 */
export async function approve<S extends SectionName>(
  h: TenantHandle,
  userId: string,
  section: S,
  input: ApproveInput,
  deps: ProfileDeps,
): Promise<RevisionView<S>> {
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const d = await readDraft(tx, h, userId, section);
      const { newest, approved } = await current(tx, h, userId, section);
      if (
        (d?.version ?? 0) !== input.expected_version ||
        (approved?.id ?? null) !== input.expected_revision_id
      ) {
        throw new LedgerConflictError(
          'stale_revision',
          'This section was changed somewhere else. Compare it again before approving.',
          { current_version: d?.version ?? 0, current_revision_id: approved?.id ?? null },
        );
      }
      const draft = (d?.items ?? []) as ProfileItem[];
      const base = (approved?.items ?? []) as ProfileItem[];
      const chosen = new Map(
        input.item_ids.map((id, i) => {
          const item = draft.find((x) => x.id === id);
          if (!item) {
            throw new LedgerValidationError([
              {
                field: `item_ids.${i}`,
                code: 'unknown_item',
                message: 'That item is not in the draft.',
              },
            ]);
          }
          return [id, item];
        }),
      );
      const removed = new Set(input.remove_ids ?? []);
      const items = [
        ...base.map((x) => chosen.get(x.id) ?? x).filter((x) => !removed.has(x.id)),
        ...[...chosen.values()].filter(
          (x) => !base.some((b) => b.id === x.id) && !removed.has(x.id),
        ),
      ];
      const parsed = parseItems(section, items);
      fail(checkItems(section, parsed, deps.now().toISOString().slice(0, 10)));
      fail(await checkSources(tx, h, userId, parsed));
      if (section === 'commercial') {
        const facts = (await current(tx, h, userId, 'facts')).approved?.items as
          FactItem[] | undefined;
        fail(checkFactReferences(parsed as SectionItems['commercial'], facts ?? []));
      }
      const [row] = await tx
        .insert(revisions)
        .values({
          tenantId: h.tenantId,
          userId,
          section,
          number: (newest?.number ?? 0) + 1,
          schemaVersion: PROFILE_SCHEMA,
          items: parsed,
          sha256: sha256Hex(canonicalJson({ schema: PROFILE_SCHEMA, section, items: parsed })),
          supersedesId: newest?.id ?? null,
          approvedAt: deps.now(),
        })
        .returning();
      return view<S>(row!);
    }),
  );
}

function checkFactReferences(
  items: SectionItems['commercial'],
  facts: readonly FactItem[],
): ProfileIssue[] {
  const ids = new Set(facts.map((f) => f.id));
  return items.flatMap((item, i) => {
    const refs =
      item.kind === 'client_evidence'
        ? [item.fact_id]
        : item.kind === 'service'
          ? item.evidence
          : [];
    return refs.some((id) => !ids.has(id))
      ? [
          {
            field: `items.${i}`,
            code: 'fact_not_approved',
            message: 'Approve the fact this refers to first.',
          },
        ]
      : [];
  });
}

/** Stops future use. Decisions that already used the revision still open and reproduce. */
export async function revoke(
  h: TenantHandle,
  userId: string,
  revisionId: string,
  reason: string,
  deps: ProfileDeps,
): Promise<RevisionSummary> {
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const where = and(mine(revisions, h, userId), eq(revisions.id, revisionId));
      const [r] = await tx.select().from(revisions).where(where);
      if (!r) throw new LedgerNotFoundError('revision');
      if (r.revokedAt) return summary(r);
      const [out] = await tx
        .update(revisions)
        .set({ revokedAt: deps.now(), revokeReason: reason })
        .where(where)
        .returning();
      return summary(out!);
    }),
  );
}

export async function getRevision(
  h: TenantHandle,
  userId: string,
  id: string,
): Promise<RevisionView> {
  const [r] = await h.run((tx) =>
    tx
      .select()
      .from(revisions)
      .where(and(mine(revisions, h, userId), eq(revisions.id, id))),
  );
  if (!r) throw new LedgerNotFoundError('revision');
  return view(r);
}

// ---------------------------------------------------------------------------------------------
// Manifests
// ---------------------------------------------------------------------------------------------

export interface Manifest {
  id: string;
  as_of: string;
  sha256: string;
  /** Revision per section; null where nothing was approved. */
  revisions: Record<SectionName, string | null>;
}
const manifestView = (m: typeof manifests.$inferSelect): Manifest => ({
  id: m.id,
  as_of: m.asOf,
  sha256: m.sha256,
  revisions: {
    facts: m.factsId,
    preferences: m.preferencesId,
    answers: m.answersId,
    principles: m.principlesId,
    employers: m.employersId,
    commercial: m.commercialId,
  },
});

/** Freezes what is approved right now, for one evaluation date. The same set is stored once. */
export async function freezeManifest(
  h: TenantHandle,
  userId: string,
  asOf: string,
): Promise<Manifest> {
  DayDate.parse(asOf);
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const pinned = {} as Record<SectionName, string | null>;
      const digests: Record<string, string | null> = {};
      for (const s of SECTIONS) {
        const { approved } = await current(tx, h, userId, s);
        pinned[s] = approved?.id ?? null;
        digests[s] = approved ? `${approved.id}:${approved.sha256}` : null;
      }
      const sha256 = sha256Hex(canonicalJson({ as_of: asOf, revisions: digests }));
      await tx
        .insert(manifests)
        .values({
          tenantId: h.tenantId,
          userId,
          asOf,
          factsId: pinned.facts,
          preferencesId: pinned.preferences,
          answersId: pinned.answers,
          principlesId: pinned.principles,
          employersId: pinned.employers,
          commercialId: pinned.commercial,
          sha256,
        })
        .onConflictDoNothing();
      const [m] = await tx
        .select()
        .from(manifests)
        .where(and(mine(manifests, h, userId), eq(manifests.sha256, sha256)));
      return manifestView(m!);
    }),
  );
}

export type PinnedProfile = Manifest & { items: SectionItems };

/** A frozen manifest with its items, whatever has been approved or revoked since. */
export async function loadManifest(
  h: TenantHandle,
  userId: string,
  id: string,
): Promise<PinnedProfile> {
  return h.run(async (tx) => {
    const [m] = await tx
      .select()
      .from(manifests)
      .where(and(mine(manifests, h, userId), eq(manifests.id, id)));
    if (!m) throw new LedgerNotFoundError('manifest');
    const out = manifestView(m);
    const ids = Object.values(out.revisions).filter((x) => x !== null);
    const rows = ids.length
      ? await tx
          .select()
          .from(revisions)
          .where(and(mine(revisions, h, userId), inArray(revisions.id, ids)))
      : [];
    const of = (s: SectionName) => rows.find((r) => r.id === out.revisions[s])?.items ?? [];
    return {
      ...out,
      items: Object.fromEntries(SECTIONS.map((s) => [s, of(s)])) as unknown as SectionItems,
    };
  });
}

/** Exactly what a later draft or proposal could use, from approved revisions only. */
export async function publicView(h: TenantHandle, userId: string, asOf: string) {
  DayDate.parse(asOf);
  const [facts, commercial] = await h.run(async (tx) => [
    ((await current(tx, h, userId, 'facts')).approved?.items ?? []) as SectionItems['facts'],
    ((await current(tx, h, userId, 'commercial')).approved?.items ??
      []) as SectionItems['commercial'],
  ]);
  return { profile: publicProfile(facts, asOf), proposal: publicProposal(commercial, facts) };
}

// ---------------------------------------------------------------------------------------------
// Sources and résumé import
// ---------------------------------------------------------------------------------------------

export type SourceKind = 'resume' | 'document' | 'statement';
export interface SourceSummary {
  id: string;
  kind: SourceKind;
  label: string;
  created_at: string;
}
const sourceView = (s: typeof sources.$inferSelect): SourceSummary => ({
  id: s.id,
  kind: s.kind as SourceKind,
  label: s.label,
  created_at: s.createdAt.toISOString(),
});

export async function listSources(h: TenantHandle, userId: string): Promise<SourceSummary[]> {
  const rows = await h.run((tx) =>
    tx
      .select()
      .from(sources)
      .where(mine(sources, h, userId))
      .orderBy(sources.createdAt, sources.id),
  );
  return rows.map(sourceView);
}

async function putSource(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  input: { kind: SourceKind; label: string; body: string | null },
) {
  const sha256 = sha256Hex(input.body ?? `label:${input.label}`);
  const [made] = await tx
    .insert(sources)
    .values({ tenantId: h.tenantId, userId, ...input, sha256 })
    .onConflictDoNothing()
    .returning();
  if (made) return { source: made, created: true };
  const [found] = await tx
    .select()
    .from(sources)
    .where(and(mine(sources, h, userId), eq(sources.kind, input.kind), eq(sources.sha256, sha256)));
  return { source: found!, created: false };
}

/** Adds a source with no text, such as a letter kept on paper. The same one is stored once. */
export async function addSource(
  h: TenantHandle,
  userId: string,
  input: { kind: SourceKind; label: string },
): Promise<SourceSummary> {
  return h.run(async (tx) =>
    sourceView((await putSource(tx, h, userId, { ...input, body: null })).source),
  );
}

export type ComparedPreview = Omit<ImportPreview, 'suggestions'> & {
  draft_version: number;
  suggestions: (ImportPreview['suggestions'][number] & ImportComparison)[];
  /** What is in the draft and not in this text. It stays as it is. */
  untouched: FactItem[];
};

const PREVIEW_SOURCE = '00000000-0000-4000-8000-000000000000';

/** Reads pasted text and compares it with the draft. Stores nothing. */
export async function importPreview(
  h: TenantHandle,
  userId: string,
  text: string,
): Promise<ComparedPreview> {
  const { d, source } = await h.run(async (tx) => ({
    d: await readDraft(tx, h, userId, 'facts'),
    source: (
      await tx
        .select({ id: sources.id })
        .from(sources)
        .where(
          and(
            mine(sources, h, userId),
            eq(sources.kind, 'resume'),
            eq(sources.sha256, sha256Hex(text)),
          ),
        )
    )[0],
  }));
  const existing = (d?.items ?? []) as FactItem[];
  const p = previewImport(text, PREVIEW_SOURCE);
  const suggestions = p.suggestions.map((s) => ({
    ...s,
    ...compareWithDraft(s.item, s.says, existing, source ? importedId(s.item.id, source.id) : null),
  }));
  const met = new Set(suggestions.map((s) => s.existing_id));
  return {
    draft_version: d?.version ?? 0,
    unmapped: p.unmapped,
    suggestions,
    untouched: existing.filter((i) => !met.has(i.id)),
  };
}

const importedId = (id: string, sourceId: string) =>
  id.replace('import', `r${sourceId.slice(0, 8)}`);
/**
 * Compares with the draft. An item that came from the same place of the same text, and that the
 * owner has since changed into something else, is that item still: it is kept and not added again.
 */
function compareWithDraft(
  item: FactItem,
  says: readonly string[],
  draft: readonly FactItem[],
  id: string | null,
): ImportComparison {
  const c = compareImport(item, draft, says);
  const edited = draft.find((d) => d.id === id && d.kind === item.kind);
  return c.status === 'new' && edited ? { ...c, status: 'duplicate', existing_id: edited.id } : c;
}

export interface ImportInput {
  text: string;
  label: string;
  expected_version: number;
  /** What the owner decided for each suggestion they want, by its id in the preview. */
  choices: { id: string; action: 'add' | 'amend' | 'dispute' | 'replace' }[];
}

/**
 * Adds chosen suggestions to the draft. Never approves. `dispute` keeps both versions of a
 * conflicting fact, marked disputed, until the owner settles it. `amend` only fills blanks, and
 * `replace` takes the values of the text. Everything the text does not say stays as it is, with its
 * id. The same text again adds nothing.
 */
export async function importResume(
  h: TenantHandle,
  userId: string,
  input: ImportInput,
  deps: ProfileDeps,
): Promise<{ version: number; added: number; duplicates: number; source_id: string }> {
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const d = await readDraft(tx, h, userId, 'facts');
      const version = d?.version ?? 0;
      const existing = (d?.items ?? []) as FactItem[];
      const { source } = await putSource(tx, h, userId, {
        kind: 'resume',
        label: input.label,
        body: input.text,
      });
      const p = previewImport(input.text, source.id);
      let items = [...existing];
      let added = 0;
      let duplicates = 0;
      for (const [i, c] of input.choices.entries()) {
        const s = p.suggestions.find((x) => x.item.id === c.id);
        if (!s) {
          throw new LedgerValidationError([
            {
              field: `choices.${i}`,
              code: 'unknown_item',
              message: 'That line is not in the text.',
            },
          ]);
        }
        let item = { ...s.item, id: importedId(s.item.id, source.id) };
        const { status, existing_id, changes } = compareWithDraft(item, s.says, items, item.id);
        if (status === 'duplicate') {
          duplicates++;
          continue;
        }
        // The id may be taken by something of another kind. That one is not touched.
        for (let n = 2; items.some((x) => x.id === item.id); n++) {
          item = { ...item, id: `${importedId(s.item.id, source.id)}-${n}` };
        }
        const settled = status === 'new' ? 'add' : status === 'amend' ? 'amend' : null;
        if (settled !== null && c.action !== settled) {
          throw new LedgerConflictError(
            'stale_revision',
            'Your facts changed since this preview. Preview the text again.',
            { current_version: version },
          );
        }
        if (status === 'conflict' && c.action !== 'dispute' && c.action !== 'replace') {
          throw new LedgerValidationError([
            {
              field: `choices.${i}`,
              code: 'conflict',
              message:
                'This disagrees with a fact you already have. Keep both as disputed, or replace it.',
            },
          ]);
        }
        const replace = c.action === 'replace' || c.action === 'amend';
        const dispute = c.action === 'dispute';
        const values = Object.fromEntries(
          changes.flatMap((x) => (x.outcome === 'retain' ? [] : [[x.field, x.found]])),
        );
        items = items.map((x) =>
          x.id !== existing_id
            ? x
            : replace
              ? ({ ...x, ...values, sources: withSources(x.sources, item.sources) } as FactItem)
              : { ...x, state: 'disputed' as const, disclosure: 'private' as const },
        );
        if (!replace) items.push(dispute ? { ...item, state: 'disputed' as const } : item);
        added++;
      }
      if (!added) return { version, added, duplicates, source_id: source.id };
      if (version !== input.expected_version) {
        throw new LedgerConflictError(
          'stale_revision',
          'Your facts changed since this preview. Preview the text again.',
          { current_version: version },
        );
      }
      const parsed = parseItems('facts', items);
      fail(checkItems('facts', parsed));
      const next = await writeDraft(tx, h, userId, 'facts', version, parsed, deps);
      return { version: next, added, duplicates, source_id: source.id };
    }),
  );
}

const withSources = (there: FactItem['sources'], more: FactItem['sources']) => [
  ...there,
  ...more.filter(
    (m) =>
      !there.some((t) => t.source_id === m.source_id && t.start === m.start && t.end === m.end),
  ),
];
