/**
 * Report persistence: frozen snapshots and revision chains,
 * user-entered requirements and reminders. Every function takes the owner from the
 * session handle and user id; scope is resolved here from the closed report type before any
 * query, so a request cannot widen it.
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { and, asc, desc, eq, inArray, max, sql } from 'drizzle-orm';
import {
  addDays,
  localDateOf,
  type DownloadRequest,
  type ReminderInput,
  type ReportData,
  ReportRequest,
  type RequirementInput,
  TEMPLATE_VERSIONS,
  REPORT_SCHEMA_VERSION,
  weekStart,
} from '@wma/shared';
import type { TenantHandle, Tx } from '../client';
import { LedgerNotFoundError } from '../ledger/errors';
import { safePath } from '../ledger/evidence';
import { currentLedgerCursor, readLedgerInTx, type LedgerReadRow } from '../ledger/read';
import { canonicalJson, lockLedger, normalizeName, sha256Hex } from '../ledger/util';
import {
  ledgerBlobs,
  ledgerEvidence,
  ledgerEvidenceLinks,
  reportReminders,
  reportRequirements,
  reportSnapshots,
} from '../schema';
import {
  buildReport,
  requirementFor,
  requirementOver,
  selectability,
  type RequirementRow,
} from './model';

export interface ReportDeps {
  now: () => Date;
  /** The private file store, for the evidence. */
  filesDir: string;
}

/** A request the scope does not allow (another scope's record, an altered selection). */
export class ReportScopeError extends Error {
  readonly code = 'not_allowed' as const;
  constructor(message = 'That selection is not part of this report.') {
    super(message);
    this.name = 'ReportScopeError';
  }
}

export type ReportConflictCode =
  'evidence_changed' | 'incomplete_needs_decision' | 'idempotency_mismatch' | 'stale_revision';

export class ReportConflictError extends Error {
  constructor(
    readonly code: ReportConflictCode,
    message: string,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ReportConflictError';
  }
}

const DOMAINS = {
  employment: ['employment'],
  weekly: ['employment'],
  commercial: ['commercial'],
} as const;

// ---------------------------------------------------------------------------------------------
// Snapshot building
// ---------------------------------------------------------------------------------------------

async function fileChecker(rows: LedgerReadRow[], tx: Tx, tenantId: string, root: string) {
  const ids = [...new Set(rows.flatMap((r) => r.evidence.map((e) => e.evidence_id)))];
  const ok = new Set<string>();
  if (!ids.length) return (id: string) => ok.has(id);
  const blobs = await tx
    .select({ id: ledgerEvidence.id, key: ledgerBlobs.blobKey, size: ledgerBlobs.byteCount })
    .from(ledgerEvidence)
    .innerJoin(
      ledgerBlobs,
      and(
        eq(ledgerBlobs.tenantId, ledgerEvidence.tenantId),
        eq(ledgerBlobs.id, ledgerEvidence.blobId),
      ),
    )
    .where(and(eq(ledgerEvidence.tenantId, tenantId), inArray(ledgerEvidence.id, ids)));
  for (const b of blobs) {
    try {
      const st = await stat(await safePath(root, b.key));
      if (st.isFile() && st.size === b.size) ok.add(b.id);
    } catch {
      // Missing or unsafe: counted as unavailable, reported as a warning.
    }
  }
  return (id: string) => ok.has(id);
}

async function requirementsOf(tx: Tx, tenantId: string, userId: string): Promise<RequirementRow[]> {
  return (
    await tx
      .select()
      .from(reportRequirements)
      .where(and(eq(reportRequirements.tenantId, tenantId), eq(reportRequirements.userId, userId)))
  ).map((q) => ({
    effective_sunday: q.effectiveSunday,
    end_sunday: q.endSunday,
    status: q.status as RequirementRow['status'],
    value: q.value,
    ordinal: q.ordinal,
  }));
}

async function freeze(
  tx: Tx,
  tenantId: string,
  userId: string,
  request: ReportRequest,
  rowSalt: string,
  deps: ReportDeps,
): Promise<{ data: ReportData; cursor: bigint; generatedAt: Date }> {
  // Shared ledger lock: no write can land between reading the cursor and the rows.
  await lockLedger(tx, tenantId, true);
  const { cursor, rows } = await readLedgerInTx(tx, tenantId, userId, {
    domains: [...DOMAINS[request.type]],
  });
  const generatedAt = deps.now();
  const data = buildReport({
    request,
    rows,
    generatedAt,
    rowSalt,
    fileAvailable: await fileChecker(rows, tx, tenantId, deps.filesDir),
    requirements:
      request.type === 'weekly' ? await requirementsOf(tx, tenantId, userId) : undefined,
  });
  return { data, cursor, generatedAt };
}

export interface SnapshotView {
  id: string;
  root_id: string;
  parent_id: string | null;
  revision: number;
  type: string;
  request: ReportRequest;
  generated_at: string;
  template: string;
  data: ReportData;
  data_sha256: string;
  filing_date: string | null;
  hold: boolean;
  /** Records changed after this snapshot was frozen (it is never rerun silently). */
  live_changed: boolean;
  revisions: Array<{ id: string; revision: number; generated_at: string }>;
  retention: { suggested_review_after: string | null; reason: string };
}

type SnapshotRow = typeof reportSnapshots.$inferSelect;

async function loadSnapshot(
  tx: Tx,
  tenantId: string,
  userId: string,
  id: string,
): Promise<SnapshotRow> {
  const [s] = await tx
    .select()
    .from(reportSnapshots)
    .where(and(eq(reportSnapshots.tenantId, tenantId), eq(reportSnapshots.id, id)));
  if (!s || s.userId !== userId) throw new LedgerNotFoundError('report');
  return s;
}

function retentionOf(s: SnapshotRow): SnapshotView['retention'] {
  if (s.hold) return { suggested_review_after: null, reason: 'On hold: keep.' };
  if (!s.filingDate)
    return { suggested_review_after: null, reason: 'No filing date entered: keep.' };
  const [y, m, d] = s.filingDate.split('-');
  const next = `${Number(y) + 1}-${m}-${d === '29' && m === '02' ? '28' : d}`;
  return {
    suggested_review_after: next,
    reason:
      'Earliest suggested review, a year after the filing date you entered. Nothing is ever deleted automatically.',
  };
}

async function view(
  tx: Tx,
  tenantId: string,
  userId: string,
  s: SnapshotRow,
): Promise<SnapshotView> {
  const revisions = await tx
    .select({
      id: reportSnapshots.id,
      revision: reportSnapshots.revision,
      generatedAt: reportSnapshots.generatedAt,
    })
    .from(reportSnapshots)
    .where(
      and(
        eq(reportSnapshots.tenantId, tenantId),
        eq(reportSnapshots.userId, userId),
        eq(reportSnapshots.rootId, s.rootId),
      ),
    )
    .orderBy(asc(reportSnapshots.revision));
  const live = await currentLedgerCursor(tx, tenantId, userId);
  return {
    id: s.id,
    root_id: s.rootId,
    parent_id: s.parentId,
    revision: s.revision,
    type: s.type,
    request: s.request as ReportRequest,
    generated_at: s.generatedAt.toISOString(),
    template: s.templateVersion,
    data: s.data as ReportData,
    data_sha256: s.dataSha256,
    filing_date: s.filingDate,
    hold: s.hold,
    live_changed: live > s.cutoffSeq,
    revisions: revisions.map((r) => ({
      id: r.id,
      revision: r.revision,
      generated_at: r.generatedAt.toISOString(),
    })),
    retention: retentionOf(s),
  };
}

async function insertSnapshot(
  tx: Tx,
  tenantId: string,
  userId: string,
  request: ReportRequest,
  requestKey: string,
  chain: { id: string; rootId: string; parentId: string | null; revision: number },
  deps: ReportDeps,
) {
  const { data, cursor, generatedAt } = await freeze(
    tx,
    tenantId,
    userId,
    request,
    chain.rootId,
    deps,
  );
  const [s] = await tx
    .insert(reportSnapshots)
    .values({
      id: chain.id,
      tenantId,
      userId,
      type: request.type,
      rootId: chain.rootId,
      parentId: chain.parentId,
      revision: chain.revision,
      requestKey,
      request,
      cutoffSeq: cursor,
      generatedAt,
      schemaVersion: REPORT_SCHEMA_VERSION,
      templateVersion: TEMPLATE_VERSIONS[request.type],
      data,
      dataSha256: sha256Hex(canonicalJson(data)),
    })
    .returning();
  return s!;
}

/** Freezes a new report (revision 1). Repeating the request key returns the same snapshot. */
export async function createReport(
  handle: TenantHandle,
  userId: string,
  raw: unknown,
  deps: ReportDeps,
): Promise<SnapshotView> {
  const request = ReportRequest.parse(raw);
  return handle.run(async (tx) => {
    const [prior] = await tx
      .select()
      .from(reportSnapshots)
      .where(
        and(
          eq(reportSnapshots.tenantId, handle.tenantId),
          eq(reportSnapshots.userId, userId),
          eq(reportSnapshots.requestKey, request.request_key),
        ),
      );
    if (prior) {
      if (canonicalJson(prior.request) !== canonicalJson(request)) {
        throw new ReportConflictError(
          'idempotency_mismatch',
          'That request key was used for a different report.',
        );
      }
      return view(tx, handle.tenantId, userId, prior);
    }
    const id = randomUUID();
    const s = await insertSnapshot(
      tx,
      handle.tenantId,
      userId,
      request,
      request.request_key,
      { id, rootId: id, parentId: null, revision: 1 },
      deps,
    );
    return view(tx, handle.tenantId, userId, s);
  });
}

/** Creates the next revision of a report from the current ledger; older revisions stay. */
export async function regenerateReport(
  handle: TenantHandle,
  userId: string,
  snapshotId: string,
  requestKey: string,
  deps: ReportDeps,
): Promise<SnapshotView> {
  return handle.run(async (tx) => {
    const [prior] = await tx
      .select()
      .from(reportSnapshots)
      .where(
        and(
          eq(reportSnapshots.tenantId, handle.tenantId),
          eq(reportSnapshots.userId, userId),
          eq(reportSnapshots.requestKey, requestKey),
        ),
      );
    if (prior) return view(tx, handle.tenantId, userId, prior);
    const base = await loadSnapshot(tx, handle.tenantId, userId, snapshotId);
    const [{ top }] = (await tx
      .select({ top: max(reportSnapshots.revision) })
      .from(reportSnapshots)
      .where(
        and(eq(reportSnapshots.tenantId, handle.tenantId), eq(reportSnapshots.rootId, base.rootId)),
      )) as [{ top: number | null }];
    const request = ReportRequest.parse(base.request);
    const s = await insertSnapshot(
      tx,
      handle.tenantId,
      userId,
      request,
      requestKey,
      {
        id: randomUUID(),
        rootId: base.rootId,
        parentId: base.id,
        revision: (top ?? base.revision) + 1,
      },
      deps,
    );
    return view(tx, handle.tenantId, userId, s);
  });
}

export async function getReport(
  handle: TenantHandle,
  userId: string,
  id: string,
): Promise<SnapshotView> {
  return handle.run(async (tx) =>
    view(tx, handle.tenantId, userId, await loadSnapshot(tx, handle.tenantId, userId, id)),
  );
}

export interface ReportSummary {
  id: string;
  root_id: string;
  revision: number;
  type: string;
  range: ReportData['range'];
  generated_at: string;
  latest_in_chain: boolean;
}

export async function listReports(handle: TenantHandle, userId: string): Promise<ReportSummary[]> {
  return handle.run(async (tx) => {
    const rows = await tx.execute<{
      id: string;
      root_id: string;
      revision: number;
      type: string;
      data: ReportData;
      generated_at: string;
      latest: boolean;
    }>(sql`
      select s.id, s.root_id, s.revision, s.type, jsonb_build_object('range', s.data->'range') as data,
             s.generated_at, 
             s.revision = (select max(x.revision) from report_snapshots x where x.tenant_id = s.tenant_id and x.root_id = s.root_id) as latest
        from report_snapshots s
       where s.tenant_id = ${handle.tenantId} and s.user_id = ${userId}
       order by s.created_at desc
       limit 200`);
    return rows.rows.map((r) => ({
      id: r.id,
      root_id: r.root_id,
      revision: r.revision,
      type: r.type,
      range: r.data.range,
      generated_at: new Date(r.generated_at).toISOString(),
      latest_in_chain: r.latest,
    }));
  });
}

export async function setReportNotes(
  handle: TenantHandle,
  userId: string,
  id: string,
  notes: { filing_date: string | null; hold: boolean },
): Promise<SnapshotView> {
  return handle.run(async (tx) => {
    await loadSnapshot(tx, handle.tenantId, userId, id);
    const [s] = await tx
      .update(reportSnapshots)
      .set({ filingDate: notes.filing_date, hold: notes.hold })
      .where(and(eq(reportSnapshots.tenantId, handle.tenantId), eq(reportSnapshots.id, id)))
      .returning();
    return view(tx, handle.tenantId, userId, s!);
  });
}

// ---------------------------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------------------------

/**
 * Validates a download against its frozen snapshot: selected evidence must be an association the
 * snapshot allows; an incomplete report needs an explicit decision. Returns the selected
 * evidence, read and verified against the frozen hashes (a changed file aborts the packet).
 */
export async function prepareDownload(
  handle: TenantHandle,
  userId: string,
  snapshotId: string,
  request: DownloadRequest,
  deps: ReportDeps,
): Promise<{
  snapshot: SnapshotView;
  evidence: Array<{
    link_id: string;
    row_id: string;
    label: string;
    media_type: string;
    sha256: string;
    bytes: Buffer;
  }>;
}> {
  return handle.run(async (tx) => {
    const s = await loadSnapshot(tx, handle.tenantId, userId, snapshotId);
    const snapshot = await view(tx, handle.tenantId, userId, s);
    // The log goes to an agency. Its PDF holds what the agency asks for; other files hold more.
    if (snapshot.type === 'weekly' && request.format !== 'pdf')
      throw new ReportScopeError('The work-search log is a PDF only.');
    if (snapshot.data.incomplete && !request.accept_incomplete) {
      throw new ReportConflictError(
        'incomplete_needs_decision',
        'This report is incomplete. Confirm that you want it with its omissions listed.',
        {
          omissions: snapshot.data.warnings.map((w) => w.message),
        },
      );
    }
    const allowed = new Map(snapshot.data.evidence.map((e) => [e.link_id, e]));
    const unique = [...new Set(request.evidence_link_ids)];
    if (unique.some((id) => !allowed.has(id))) throw new ReportScopeError();
    if (!unique.length) return { snapshot, evidence: [] };
    const rows = await tx
      .select({
        linkId: ledgerEvidenceLinks.id,
        userId: ledgerEvidenceLinks.userId,
        domain: ledgerEvidenceLinks.domain,
        key: ledgerBlobs.blobKey,
        sha: ledgerBlobs.sha256,
        size: ledgerBlobs.byteCount,
        mediaType: ledgerEvidence.mediaType,
      })
      .from(ledgerEvidenceLinks)
      .innerJoin(
        ledgerEvidence,
        and(
          eq(ledgerEvidence.tenantId, ledgerEvidenceLinks.tenantId),
          eq(ledgerEvidence.id, ledgerEvidenceLinks.evidenceId),
        ),
      )
      .innerJoin(
        ledgerBlobs,
        and(
          eq(ledgerBlobs.tenantId, ledgerEvidence.tenantId),
          eq(ledgerBlobs.id, ledgerEvidence.blobId),
        ),
      )
      .where(
        and(
          eq(ledgerEvidenceLinks.tenantId, handle.tenantId),
          inArray(ledgerEvidenceLinks.id, unique),
        ),
      );
    const scope: readonly string[] = DOMAINS[snapshot.type as keyof typeof DOMAINS];
    const evidence = [];
    for (const id of unique) {
      const meta = allowed.get(id)!;
      const row = rows.find((r) => r.linkId === id);
      if (!row || row.userId !== userId || !scope.includes(row.domain))
        throw new ReportScopeError();
      let bytes: Buffer;
      try {
        const fh = await open(
          await safePath(deps.filesDir, row.key),
          constants.O_RDONLY | constants.O_NOFOLLOW,
        );
        try {
          bytes = await fh.readFile();
        } finally {
          await fh.close();
        }
      } catch {
        throw new ReportConflictError(
          'evidence_changed',
          'A selected file is missing. Preview again without it.',
          { label: meta.label },
        );
      }
      const sha = createHash('sha256').update(bytes).digest('hex');
      if (sha !== meta.sha256 || sha !== row.sha) {
        throw new ReportConflictError(
          'evidence_changed',
          'A selected file changed after the preview. Preview again.',
          { label: meta.label },
        );
      }
      evidence.push({
        link_id: id,
        row_id: meta.row_id,
        label: meta.label,
        media_type: row.mediaType,
        sha256: sha,
        bytes,
      });
    }
    return { snapshot, evidence };
  });
}

// ---------------------------------------------------------------------------------------------
// Work-search log
// ---------------------------------------------------------------------------------------------

export interface LogCandidate {
  activity_id: string;
  date: string;
  time: string | null;
  kind: string;
  result: string | null;
  mode: string;
  organization: string | null;
  title: string | null;
  state: ReturnType<typeof selectability>;
}

function candidatesIn(
  rows: LedgerReadRow[],
  start: string,
  end: string,
  zone: string,
): LogCandidate[] {
  const first = firstSubmissions(rows, zone);
  const out: LogCandidate[] = [];
  for (const r of rows) {
    const d = dateInZone(r, zone);
    if (r.voided || r.status !== 'recorded' || !d.date || d.date < start || d.date > end) continue;
    out.push({
      activity_id: r.activity_id,
      date: d.date,
      time: d.time,
      kind: r.kind,
      result: r.result,
      mode: r.mode,
      organization: r.organization_name,
      title: r.role_title ?? r.opportunity_label,
      state: selectability(r, first.has(r.activity_id)),
    });
  }
  const at = (c: LogCandidate) => `${c.date} ${c.time ?? '99'}`;
  return out.sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : 0));
}

/** Employment activities dated in a period, with whether each belongs in a work-search log. */
export async function logCandidates(
  handle: TenantHandle,
  userId: string,
  range: { start: string; end: string },
  zone: string,
): Promise<{ candidates: LogCandidate[]; requirement: ReturnType<typeof requirementOver> }> {
  return handle.run(async (tx) => {
    await lockLedger(tx, handle.tenantId, true);
    const { rows } = await readLedgerInTx(tx, handle.tenantId, userId, { domains: ['employment'] });
    return {
      candidates: candidatesIn(rows, range.start, range.end, zone),
      requirement: requirementOver(
        await requirementsOf(tx, handle.tenantId, userId),
        range.start,
        range.end,
      ),
    };
  });
}

function dateInZone(r: LedgerReadRow, zone: string): { date: string | null; time: string | null } {
  if (r.time_precision === 'instant' && r.occurred_at) {
    const ms = Date.parse(r.occurred_at);
    const local = new Intl.DateTimeFormat('en-GB', {
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(ms);
    return { date: localDateOf(ms, zone), time: local };
  }
  return { date: r.time_precision === 'date' ? r.local_date : null, time: null };
}

function firstSubmissions(rows: LedgerReadRow[], zone: string): Set<string> {
  const best = new Map<string, { id: string; key: string }>();
  for (const r of rows) {
    if (
      r.kind !== 'application' ||
      r.result !== 'submitted' ||
      !r.subject_id ||
      r.voided ||
      r.status !== 'recorded'
    )
      continue;
    const d = dateInZone(r, zone);
    const key = `${d.date ?? '9999-99-99'} ${d.time ?? '99:99'} ${r.first_seq.padStart(20, '0')}`;
    const cur = best.get(r.subject_id);
    if (!cur || key < cur.key) best.set(r.subject_id, { id: r.activity_id, key });
  }
  return new Set([...best.values()].map((b) => b.id));
}

// ---------------------------------------------------------------------------------------------
// Requirements and reminders
// ---------------------------------------------------------------------------------------------

export async function addRequirement(
  handle: TenantHandle,
  userId: string,
  input: RequirementInput,
) {
  return handle.run(async (tx) => {
    const [r] = await tx
      .insert(reportRequirements)
      .values({
        tenantId: handle.tenantId,
        userId,
        effectiveSunday: input.effective_sunday,
        endSunday: input.end_sunday,
        status: input.status,
        value: input.value,
        note: input.note,
      })
      .returning();
    return r!;
  });
}

export async function listRequirements(handle: TenantHandle, userId: string) {
  return handle.run(async (tx) =>
    (
      await tx
        .select()
        .from(reportRequirements)
        .where(
          and(
            eq(reportRequirements.tenantId, handle.tenantId),
            eq(reportRequirements.userId, userId),
          ),
        )
        .orderBy(desc(reportRequirements.ordinal))
    ).map((q) => ({
      id: q.id,
      effective_sunday: q.effectiveSunday,
      end_sunday: q.endSunday,
      status: q.status,
      value: q.value,
      note: q.note,
      created_at: q.createdAt.toISOString(),
      ordinal: q.ordinal,
    })),
  );
}

export type ReminderState = 'upcoming' | 'due' | 'overdue' | 'later' | 'snoozed' | 'done';

export async function addReminder(handle: TenantHandle, userId: string, input: ReminderInput) {
  return handle.run(async (tx) => {
    const normalized = normalizeName(input.title);
    await tx
      .insert(reportReminders)
      .values({
        tenantId: handle.tenantId,
        userId,
        kind: input.kind,
        title: input.title,
        normalizedTitle: normalized,
        dueDate: input.due_date,
        note: input.note,
      })
      .onConflictDoNothing();
    const [r] = await tx
      .select()
      .from(reportReminders)
      .where(
        and(
          eq(reportReminders.tenantId, handle.tenantId),
          eq(reportReminders.userId, userId),
          eq(reportReminders.kind, input.kind),
          eq(reportReminders.dueDate, input.due_date),
          eq(reportReminders.normalizedTitle, normalized),
        ),
      );
    return r!;
  });
}

export async function updateReminder(
  handle: TenantHandle,
  userId: string,
  id: string,
  change: { acknowledge?: boolean; snooze_until?: string | null },
  deps: Pick<ReportDeps, 'now'>,
) {
  return handle.run(async (tx) => {
    const [r] = await tx
      .select()
      .from(reportReminders)
      .where(and(eq(reportReminders.tenantId, handle.tenantId), eq(reportReminders.id, id)));
    if (!r || r.userId !== userId) throw new LedgerNotFoundError('reminder');
    await tx
      .update(reportReminders)
      .set({
        ...(change.acknowledge !== undefined
          ? { acknowledgedAt: change.acknowledge ? deps.now() : null }
          : {}),
        ...(change.snooze_until !== undefined ? { snoozedUntil: change.snooze_until } : {}),
      })
      .where(and(eq(reportReminders.tenantId, handle.tenantId), eq(reportReminders.id, id)));
  });
}

/**
 * The local dashboard, computed when opened from the injected clock: reminders by state and the
 * previous and current weeks against any entered requirement. Nothing runs in the background.
 */
export async function dashboard(
  handle: TenantHandle,
  userId: string,
  zone: string,
  deps: Pick<ReportDeps, 'now'>,
) {
  const today = localDateOf(deps.now().getTime(), zone);
  return handle.run(async (tx) => {
    const reminders = await tx
      .select()
      .from(reportReminders)
      .where(and(eq(reportReminders.tenantId, handle.tenantId), eq(reportReminders.userId, userId)))
      .orderBy(asc(reportReminders.dueDate));
    const state = (r: (typeof reminders)[number]): ReminderState => {
      if (r.acknowledgedAt) return 'done';
      if (r.snoozedUntil && r.snoozedUntil > today) return 'snoozed';
      if (r.dueDate < today) return 'overdue';
      if (r.dueDate === today) return 'due';
      return r.dueDate <= addDays(today, 14) ? 'upcoming' : 'later';
    };
    const reqs = await requirementsOf(tx, handle.tenantId, userId);
    const thisWeek = weekStart(today);
    await lockLedger(tx, handle.tenantId, true);
    const { rows } = await readLedgerInTx(tx, handle.tenantId, userId, { domains: ['employment'] });
    const weeks = [];
    for (const w of [addDays(thisWeek, -7), thisWeek]) {
      const requirement = requirementFor(reqs, w);
      const done = candidatesIn(rows, w, addDays(w, 6), zone).filter(
        (c) => c.state === 'selectable',
      ).length;
      weeks.push({
        week_start: w,
        week_end: addDays(w, 6),
        requirement,
        done,
        incomplete:
          requirement.status === 'value' && requirement.value !== null && done < requirement.value,
        in_progress: w === thisWeek,
      });
    }
    return {
      today,
      reminders: reminders.map((r) => ({
        id: r.id,
        kind: r.kind,
        title: r.title,
        due_date: r.dueDate,
        note: r.note,
        snoozed_until: r.snoozedUntil,
        state: state(r),
      })),
      weeks,
    };
  });
}
