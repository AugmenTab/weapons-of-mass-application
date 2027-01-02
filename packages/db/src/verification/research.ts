/**
 * What public pages say about employers, and the owner's standard for it. Rows are only added. A
 * dossier decides nothing by being here: see `research` in the verification engine.
 */
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  assess,
  Dossier,
  faultsOf,
  hollow,
  identified,
  Standard,
  type Assessment,
  type Fault,
} from '@wma/shared/research';
import { redact } from '@wma/shared/verification';
import type { PrincipleItem } from '@wma/shared/owner-profile';
import type { TenantHandle, Tx } from '../client';
import { canonicalJson, sha256Hex } from '../ledger/util';
import { withUserLock } from '../repos/locks';
import { employerDossiers, organizations, researchStandards } from '../schema';
import { organizationByRule } from './by-rule';

/** Pages that were read and that nobody has said anything about yet. */
export const COLLECTED = 'collected/1';

export class DossierError extends Error {
  override name = 'DossierError';
  constructor(readonly faults: Fault[]) {
    super(`the dossier does not agree with its pages: ${faults.map((f) => f.code).join(', ')}`);
  }
}
const mine = (
  t: typeof employerDossiers | typeof researchStandards,
  h: TenantHandle,
  userId: string,
) => and(eq(t.tenantId, h.tenantId), eq(t.userId, userId));

export interface StoredDossier {
  id: string;
  organization_id: string;
  sha256: string;
  dossier: Dossier;
}

/**
 * Keeps a dossier with the words of its pages. Refused unless every quotation stands in them, and
 * whether a page names the employer's domain is looked up here, not taken from whoever read it.
 */
export async function saveDossier(
  h: TenantHandle,
  userId: string,
  input: unknown,
  given: Record<string, string>,
): Promise<{ id: string; saved: boolean }> {
  const parsed = Dossier.parse(input);
  const faults = faultsOf(parsed, new Map(Object.entries(given)), sha256Hex);
  // Pages are public, but a page can still hold a key somebody left in it. Such a page is not kept.
  for (const s of parsed.sources)
    if (s.ok && redact(given[s.id] ?? '').text !== given[s.id])
      faults.push({ where: s.id, code: 'text_differs' });
  if (faults.length) throw new DossierError(faults);
  const own = [parsed.employer.domain, ...parsed.employer.other_domains];
  const names = (text: string) =>
    own.some((d) =>
      new RegExp(`(?<![\\w-])${d.replaceAll('.', '\\.')}(?![\\w-]|\\.[a-z])`, 'i').test(text),
    );
  const empty = hollow(parsed, new Map(Object.entries(given)));
  const dossier: Dossier = {
    ...parsed,
    // Neither is taken from whoever read it: both can be seen in the words.
    sources: parsed.sources.map((s) =>
      s.ok
        ? {
            ...s,
            read_in_full: s.read_in_full && !empty.has(s.id),
            names_domain: names(given[s.id]!),
          }
        : s,
    ),
  };
  const texts = Object.fromEntries(
    parsed.sources.flatMap((s) => (s.ok ? [[s.id, given[s.id]!]] : [])),
  );
  const organization = await organizationByRule(h, userId, 'configured-employer/1', {
    name: dossier.employer.name,
    domain: dossier.employer.domain,
  });
  const sha256 = sha256Hex(canonicalJson(dossier));
  return withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const [last] = await tx
        .select({ id: employerDossiers.id, sha256: employerDossiers.sha256 })
        .from(employerDossiers)
        .where(
          and(mine(employerDossiers, h, userId), eq(employerDossiers.organizationId, organization)),
        )
        .orderBy(desc(employerDossiers.seq))
        .limit(1);
      if (last?.sha256 === sha256) return { id: last.id, saved: false };
      const [row] = await tx
        .insert(employerDossiers)
        .values({
          tenantId: h.tenantId,
          userId,
          organizationId: organization,
          reader: dossier.reader,
          body: dossier,
          texts,
          sha256,
        })
        .returning({ id: employerDossiers.id });
      return { id: row!.id, saved: true };
    }),
  );
}

/** The newest dossier of each of these organizations that somebody read. */
export async function newestDossiers(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  organizationIds: string[] | null,
): Promise<StoredDossier[]> {
  if (organizationIds && !organizationIds.length) return [];
  const rows = await tx
    .selectDistinctOn([employerDossiers.organizationId], {
      id: employerDossiers.id,
      organization_id: employerDossiers.organizationId,
      sha256: employerDossiers.sha256,
      body: employerDossiers.body,
    })
    .from(employerDossiers)
    .where(
      and(
        mine(employerDossiers, h, userId),
        ne(employerDossiers.reader, COLLECTED),
        organizationIds ? inArray(employerDossiers.organizationId, organizationIds) : undefined,
      ),
    )
    .orderBy(employerDossiers.organizationId, desc(employerDossiers.seq));
  return rows.map(({ body, ...r }) => ({ ...r, dossier: body as Dossier }));
}

/** Pages that were collected after the last reading of that employer, with their words. */
export async function unreadDossiers(
  h: TenantHandle,
  userId: string,
): Promise<(StoredDossier & { texts: Record<string, string> })[]> {
  const rows = await h.run((tx) =>
    tx
      .selectDistinctOn([employerDossiers.organizationId])
      .from(employerDossiers)
      .where(mine(employerDossiers, h, userId))
      .orderBy(employerDossiers.organizationId, desc(employerDossiers.seq)),
  );
  return rows
    .filter((r) => r.reader === COLLECTED)
    .map((r) => ({
      id: r.id,
      organization_id: r.organizationId,
      sha256: r.sha256,
      dossier: r.body as Dossier,
      texts: r.texts as Record<string, string>,
    }));
}

export async function currentStandard(
  tx: Tx,
  h: TenantHandle,
  userId: string,
): Promise<{ standard: Standard; sha256: string; since: Date } | null> {
  const [row] = await tx
    .select()
    .from(researchStandards)
    .where(mine(researchStandards, h, userId))
    .orderBy(desc(researchStandards.seq))
    .limit(1);
  return row?.body
    ? { standard: row.body as Standard, sha256: row.sha256!, since: row.createdAt }
    : null;
}

export const standardDigest = (s: unknown) => sha256Hex(canonicalJson(Standard.parse(s)));

/**
 * Switches research on, by exactly this standard, or off with null. The caller repeats the digest
 * of what was reviewed, so another file cannot take its place unnoticed.
 */
export async function setStandard(
  h: TenantHandle,
  userId: string,
  input: { standard: unknown; reviewed_sha256: string } | null,
): Promise<void> {
  const body = input ? Standard.parse(input.standard) : null;
  const sha256 = body ? standardDigest(body) : null;
  if (input && sha256 !== input.reviewed_sha256)
    throw new Error('this is not the standard that was reviewed');
  await withUserLock(h, userId, (lh) =>
    lh.run(async (tx) => {
      const now = await currentStandard(tx, h, userId);
      if ((now?.sha256 ?? null) === sha256) return;
      await tx.insert(researchStandards).values({ tenantId: h.tenantId, userId, body, sha256 });
    }),
  );
}

export interface ResearchView {
  organization_id: string;
  dossier: Dossier;
  identified: boolean;
  /** By the standard that is switched on. Empty while none is. */
  assessments: (Assessment & { label: string })[];
}
/** What the page of a lead shows about its employers. */
export async function researchView(
  tx: Tx,
  h: TenantHandle,
  userId: string,
  about: { organization_id: string; division: string | null }[],
  principles: PrincipleItem[],
  today: string,
): Promise<{ counts: boolean; employers: ResearchView[] }> {
  const on = await currentStandard(tx, h, userId);
  const found = await newestDossiers(tx, h, userId, [
    ...new Set(about.map((a) => a.organization_id)),
  ]);
  return {
    counts: on !== null,
    employers: found.map(({ organization_id, dossier }) => ({
      organization_id,
      dossier,
      identified: identified(dossier),
      assessments: on
        ? principles
            .filter((p) => p.state === 'stated')
            .map((p) => ({
              label: p.label,
              ...assess(
                dossier,
                on.standard,
                p,
                about.find((a) => a.organization_id === organization_id)!.division,
                today,
              ),
            }))
        : [],
    })),
  };
}

/** One line for each employer on file. */
export async function researchStatus(h: TenantHandle, userId: string) {
  return h.run(async (tx) => {
    const rows = await tx
      .selectDistinctOn([employerDossiers.organizationId], {
        name: organizations.name,
        domain: organizations.domain,
        reader: employerDossiers.reader,
        at: employerDossiers.createdAt,
        sources: sql<number>`jsonb_array_length(${employerDossiers.body}->'sources')::int`,
        statements: sql<number>`jsonb_array_length(${employerDossiers.body}->'statements')::int`,
      })
      .from(employerDossiers)
      .innerJoin(
        organizations,
        and(
          eq(organizations.tenantId, employerDossiers.tenantId),
          eq(organizations.id, employerDossiers.organizationId),
        ),
      )
      .where(mine(employerDossiers, h, userId))
      .orderBy(employerDossiers.organizationId, desc(employerDossiers.seq));
    return { employers: rows, standard: await currentStandard(tx, h, userId) };
  });
}
