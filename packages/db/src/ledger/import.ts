import { and, eq, sql } from 'drizzle-orm';
import {
  type ActivityFactsInput,
  ActivityKind,
  checkContext,
  checkKind,
  checkParent,
  checkTerms,
  ContactMethod,
  DEFAULT_ZONE,
  dedupeKey,
  domainOf,
  EvidenceClaim,
  ExecutionMode,
  KIND_SUBJECT,
  type LedgerIssue,
  LedgerTimeError,
  occurredFromCell,
  type OpportunityType,
  type OpportunityVariant,
  RecordActivityInput,
  type SubjectKind,
  Terms,
  UNLINKED_EMPLOYMENT_KINDS,
} from '@wma/shared';
import type { TenantHandle, Tx } from '../client';
import {
  ledgerActivities,
  ledgerImportBatches,
  ledgerOpportunities,
  ledgerOrganizations,
  ledgerSubjects,
} from '../schema';
import { type LedgerDeps, recordInTx } from './commands';
import { LedgerValidationError, LedgerConflictError } from './errors';
import { candidaciesByPosting } from './identity';
import { canonicalJson, lockLedger, normalizeName, sha256Hex } from './util';

// ---------------------------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------------------------

export const IMPORT_MAX_BYTES = 2 * 1024 * 1024;
export const IMPORT_MAX_ROWS = 5000;

export interface CsvRecord {
  /** Physical line where the record starts (the header is line 1). */
  line: number;
  cells: string[];
}

export class CsvError extends Error {
  constructor(
    readonly code:
      | 'too_large'
      | 'too_many_rows'
      | 'unterminated_quote'
      | 'empty'
      | 'unknown_layout'
      | 'bad_mapping',
    message: string,
  ) {
    super(message);
    this.name = 'CsvError';
  }
}

/** RFC 4180 with a UTF-8 BOM, CRLF or LF, quoted commas, quotes and embedded newlines. */
export function parseCsv(text: string): { header: string[]; records: CsvRecord[] } {
  if (Buffer.byteLength(text, 'utf8') > IMPORT_MAX_BYTES) {
    throw new CsvError('too_large', `The file is larger than ${IMPORT_MAX_BYTES / 1048576} MiB.`);
  }
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const records: CsvRecord[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let start = 1;
  let any = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (ch === '\n') line++;
        cell += ch;
      }
      continue;
    }
    if (ch === '"' && cell === '') {
      quoted = true;
      any = true;
    } else if (ch === ',') {
      cells.push(cell);
      cell = '';
      any = true;
    } else if (ch === '\r' && src[i + 1] === '\n') {
      continue;
    } else if (ch === '\n' || ch === '\r') {
      cells.push(cell);
      if (any || cells.some((c) => c !== '')) records.push({ line: start, cells });
      cells = [];
      cell = '';
      any = false;
      line++;
      start = line;
      if (records.length > IMPORT_MAX_ROWS + 1) {
        throw new CsvError('too_many_rows', `The file has more than ${IMPORT_MAX_ROWS} rows.`);
      }
    } else {
      cell += ch;
      any = true;
    }
  }
  if (quoted)
    throw new CsvError(
      'unterminated_quote',
      `A quoted value starting on line ${start} never ends.`,
    );
  if (any || cell !== '' || cells.length) {
    cells.push(cell);
    records.push({ line: start, cells });
  }
  if (records.length === 0) throw new CsvError('empty', 'The file is empty.');
  if (records.length > IMPORT_MAX_ROWS + 1) {
    throw new CsvError('too_many_rows', `The file has more than ${IMPORT_MAX_ROWS} rows.`);
  }
  const [head, ...rest] = records;
  return { header: head!.cells.map((h) => h.trim()), records: rest };
}

// ---------------------------------------------------------------------------------------------
// Formats
// ---------------------------------------------------------------------------------------------

export const LEGACY_COLUMNS = [
  'external_id',
  'application_key',
  'employer',
  'role',
  'url',
  'kind',
  'occurred',
  'zone',
  'mode',
  'result',
  'method',
  'evidence',
  'notes',
] as const;
export const MIXED_COLUMNS = [
  'external_id',
  'opportunity_key',
  'organization_key',
  'organization',
  'label',
  'type',
  'variant',
  'kind',
  'subject_key',
  'parent_key',
  'occurred',
  'result',
  'amount',
  'currency',
  'basis',
  'private_note',
] as const;

export type ImportFormat = 'legacy-jobs' | 'mixed-v2';
export const FORMAT_COLUMNS: Record<ImportFormat, readonly string[]> = {
  'legacy-jobs': LEGACY_COLUMNS,
  'mixed-v2': MIXED_COLUMNS,
};

/** Synthetic example rows for the downloadable templates. */
export const TEMPLATE_ROWS: Record<ImportFormat, string[]> = {
  'legacy-jobs': [
    'X1,X,Example Employer,Example Role,https://employer.example/jobs/1,application,2026-12-14,America/Chicago,personal,submitted,online,self_recorded,Private note (never exported)',
  ],
  'mixed-v2': [
    'X1,OPP1,ORG1,Example Client,Example opportunity,consulting,,proposal,P1,,2026-12-14,submitted,100.00,USD,fixed,Private note (never exported)',
  ],
};

export function importTemplate(format: ImportFormat): string {
  return [FORMAT_COLUMNS[format].join(','), ...TEMPLATE_ROWS[format]].join('\r\n') + '\r\n';
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && [...a].sort().join('\u0000') === [...b].sort().join('\u0000');

/**
 * The column positions for a known layout. Never guesses: an unknown header needs an explicit
 * format and mapping (canonical column -> header in the file).
 */
export function resolveLayout(
  header: string[],
  format?: ImportFormat | null,
  mapping?: Record<string, string> | null,
): { format: ImportFormat; index: Record<string, number> } {
  const pick = (f: ImportFormat, names: Record<string, string>) => {
    const index: Record<string, number> = {};
    for (const col of FORMAT_COLUMNS[f]) {
      const h = names[col];
      const i = h === undefined ? -1 : header.indexOf(h);
      if (i < 0)
        throw new CsvError('bad_mapping', `Map the "${col}" column to a column in the file.`);
      index[col] = i;
    }
    return { format: f, index };
  };
  const identity = (f: ImportFormat) => Object.fromEntries(FORMAT_COLUMNS[f].map((c) => [c, c]));
  if (format && mapping) return pick(format, mapping);
  if (format) {
    if (!same(header, FORMAT_COLUMNS[format])) {
      throw new CsvError(
        'unknown_layout',
        `The columns do not match the ${format} layout; map them explicitly.`,
      );
    }
    return pick(format, identity(format));
  }
  for (const f of ['legacy-jobs', 'mixed-v2'] as const) {
    if (same(header, FORMAT_COLUMNS[f])) return pick(f, identity(f));
  }
  throw new CsvError(
    'unknown_layout',
    'This layout is not recognized. Choose the format and map its columns; nothing is guessed.',
  );
}

// ---------------------------------------------------------------------------------------------
// Normalization
// ---------------------------------------------------------------------------------------------

export type RowStatus = 'valid' | 'invalid' | 'unchanged' | 'conflict' | 'review';

export interface PlannedRow {
  line: number;
  externalId: string;
  status: RowStatus;
  issues: LedgerIssue[];
  warnings: LedgerIssue[];
  contentHash: string;
  type: OpportunityType | null;
  variant: OpportunityVariant | null;
  kind: ActivityKind | null;
  opportunityKey: string | null;
  orgKey: string | null;
  orgName: string | null;
  label: string | null;
  roleTitle: string | null;
  url: string | null;
  subjectKey: string | null;
  subjectKind: SubjectKind | null;
  parentKey: string | null;
  facts: ActivityFactsInput | null;
  localDate: string | null;
  /** For a row of a new candidacy that may duplicate one already known: what it may duplicate. */
  duplicateOf: DuplicateMatch | null;
}

/**
 * What a new candidacy may duplicate. `match` identifies it exactly ("opportunity:<id>" for a
 * recorded opening, "row:<external id>" for an earlier candidacy in the same file): a confirmation
 * applies only to the match the owner reviewed.
 */
export interface DuplicateMatch {
  match: string;
  description: string;
}

const blank = (v: string | undefined) => (v === undefined || v.trim() === '' ? null : v.trim());

function issue(field: string, code: string, message: string): LedgerIssue {
  return { field, code, message };
}

function timeOf(cell: string, zone: string, issues: LedgerIssue[]) {
  try {
    return occurredFromCell(cell, zone);
  } catch (e) {
    issues.push(
      issue(
        'occurred',
        e instanceof LedgerTimeError ? e.code : 'invalid_date',
        e instanceof Error ? e.message : 'Invalid date.',
      ),
    );
    return null;
  }
}

function occurredInput(cell: string, zone: string): ActivityFactsInput['occurred'] {
  const v = cell.trim();
  if (!v) return { precision: 'unknown', zone };
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return { precision: 'date', date: v, zone };
  return { precision: 'instant', instant: v, zone };
}

function legacyRow(rec: CsvRecord, at: (c: string) => string): PlannedRow {
  const issues: LedgerIssue[] = [];
  const externalId = at('external_id').trim();
  const kindRaw = at('kind').trim();
  const kind = ActivityKind.safeParse(kindRaw);
  const zone = blank(at('zone')) ?? DEFAULT_ZONE;
  const occurred = timeOf(at('occurred'), zone, issues);
  const appKey = blank(at('application_key'));
  const employer = blank(at('employer'));
  if (!externalId) issues.push(issue('external_id', 'required', 'Every row needs an external_id.'));
  if (
    !kind.success ||
    ![
      'application',
      'attempt',
      'confirmation',
      'interview',
      'interview_invitation',
      'outcome',
      'employer_contact',
      'job_fair',
      'other',
    ].includes(kindRaw)
  ) {
    issues.push(issue('kind', 'unknown_kind', `"${kindRaw}" is not an employment activity.`));
  }
  const k = kind.success ? kind.data : null;
  if (k && KIND_SUBJECT[k] && !appKey)
    issues.push(issue('application_key', 'required', `A ${k} row needs an application_key.`));
  if (k && UNLINKED_EMPLOYMENT_KINDS.includes(k) && appKey) {
    issues.push(
      issue('application_key', 'not_applicable', `A ${k} row is not part of an application.`),
    );
  }
  const mode = ExecutionMode.safeParse(at('mode').trim() || 'unknown');
  if (!mode.success)
    issues.push(
      issue('mode', 'invalid_mode', 'mode must be personal, assisted, autonomous or unknown.'),
    );
  const method = ContactMethod.safeParse(at('method').trim() || 'unknown');
  if (!method.success)
    issues.push(issue('method', 'invalid_method', 'method is not a known contact method.'));
  const claim = EvidenceClaim.safeParse(at('evidence').trim() || 'none');
  if (!claim.success)
    issues.push(
      issue('evidence', 'invalid_evidence', 'evidence must be self_recorded, email, page or none.'),
    );
  const result = blank(at('result'));
  if (k) issues.push(...checkKind('employment', k, result));
  const url = blank(at('url'));
  const facts: ActivityFactsInput = {
    occurred: occurredInput(at('occurred'), zone),
    result,
    mode: mode.success ? mode.data : 'unknown',
    method: method.success ? method.data : 'unknown',
    evidence_claim: claim.success ? claim.data : null,
    role_title: blank(at('role')),
    posting_url: url,
    contact: { organization_name: employer },
    private_note: blank(at('notes')),
  };
  return {
    line: rec.line,
    externalId,
    status: issues.length ? 'invalid' : 'valid',
    issues,
    warnings: [],
    contentHash: sha256Hex(canonicalJson(LEGACY_COLUMNS.map((c) => at(c)))),
    type: 'employment',
    variant: 'primary',
    kind: k,
    opportunityKey: k && KIND_SUBJECT[k] ? appKey : null,
    orgKey: employer ? `name:${normalizeName(employer)}` : null,
    orgName: employer,
    label: blank(at('role')),
    roleTitle: blank(at('role')),
    url,
    subjectKey: k && KIND_SUBJECT[k] ? appKey : null,
    subjectKind: k ? KIND_SUBJECT[k] : null,
    duplicateOf: null,
    parentKey: null,
    facts,
    localDate: occurred?.localDate ?? null,
  };
}

function mixedRow(rec: CsvRecord, at: (c: string) => string): PlannedRow {
  const issues: LedgerIssue[] = [];
  const externalId = at('external_id').trim();
  if (!externalId) issues.push(issue('external_id', 'required', 'Every row needs an external_id.'));
  const ctx = checkContext(blank(at('type')) ?? undefined, blank(at('variant')));
  issues.push(...ctx);
  const type = ctx.length ? null : (at('type').trim() as OpportunityType);
  const variant = ctx.length ? null : (blank(at('variant')) as OpportunityVariant | null);
  const kindRaw = at('kind').trim();
  const kind = ActivityKind.safeParse(kindRaw);
  if (!kind.success)
    issues.push(issue('kind', 'unknown_kind', `"${kindRaw}" is not a known activity.`));
  const k = kind.success ? kind.data : null;
  const result = blank(at('result'));
  if (type && k) issues.push(...checkKind(type, k, result));
  const zone = DEFAULT_ZONE;
  const occurred = timeOf(at('occurred'), zone, issues);
  const oppKey = blank(at('opportunity_key'));
  const subjectKey = blank(at('subject_key'));
  if (!oppKey)
    issues.push(issue('opportunity_key', 'required', 'Every row needs an opportunity_key.'));
  if (k && KIND_SUBJECT[k] && !subjectKey)
    issues.push(issue('subject_key', 'required', `A ${k} row needs a subject_key.`));
  const amount = blank(at('amount'));
  const currency = blank(at('currency'));
  const basis = blank(at('basis'));
  let terms: Terms | null = null;
  if (amount || currency || basis) {
    const t = Terms.safeParse({
      amount: amount ?? '',
      currency: currency ?? '',
      basis: basis ?? '',
    });
    if (!t.success)
      issues.push(
        issue(
          'terms',
          'invalid_terms',
          'amount, currency and basis go together and must be valid.',
        ),
      );
    else {
      terms = t.data;
      if (k) issues.push(...checkTerms(k, terms));
    }
  }
  const label = blank(at('label'));
  const orgName = blank(at('organization'));
  const facts: ActivityFactsInput = {
    occurred: occurredInput(at('occurred'), zone),
    result,
    mode: 'personal',
    method: 'unknown',
    role_title: type === 'employment' ? label : null,
    contact: { organization_name: orgName },
    terms,
    private_note: blank(at('private_note')),
  };
  return {
    line: rec.line,
    externalId,
    status: issues.length ? 'invalid' : 'valid',
    issues,
    warnings: [],
    contentHash: sha256Hex(canonicalJson(MIXED_COLUMNS.map((c) => at(c)))),
    type,
    variant,
    kind: k,
    opportunityKey: oppKey,
    orgKey: blank(at('organization_key')),
    orgName,
    label,
    roleTitle: type === 'employment' ? label : null,
    url: null,
    subjectKey: k && KIND_SUBJECT[k] ? subjectKey : null,
    subjectKind: k ? KIND_SUBJECT[k] : null,
    duplicateOf: null,
    parentKey: blank(at('parent_key')),
    facts,
    localDate: occurred?.localDate ?? null,
  };
}

// ---------------------------------------------------------------------------------------------
// Plan (preview) and commit
// ---------------------------------------------------------------------------------------------

export interface ImportRequest {
  csv: string;
  format?: ImportFormat | null;
  /** Source namespace; defaults to the format name. */
  namespace?: string | null;
  mapping?: Record<string, string> | null;
  /** Explicit links of a source organization key to an existing organization id. */
  organization_map?: Record<string, string> | null;
}

export interface ImportPreviewRow {
  line: number;
  external_id: string;
  status: RowStatus;
  issues: LedgerIssue[];
  warnings: LedgerIssue[];
  kind: string | null;
  type: string | null;
  variant: string | null;
  date: string | null;
  organization: string | null;
  /** The source's organization key (mixed-v2), for explicit links to existing organizations. */
  organization_key: string | null;
  label: string | null;
  /** Set on review rows of a possible duplicate candidacy; confirm with this exact `match`. */
  duplicate_of: DuplicateMatch | null;
}

export interface ImportPreview {
  format: ImportFormat;
  namespace: string;
  file_sha256: string;
  counts: Record<RowStatus | 'total', number>;
  rows: ImportPreviewRow[];
}

const NAMESPACE_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

interface Existing {
  orgs: Map<string, { id: string }>;
  opps: Map<
    string,
    {
      id: string;
      type: OpportunityType;
      variant: OpportunityVariant | null;
      matchKey: string | null;
    }
  >;
  subjects: Map<
    string,
    { id: string; kind: SubjectKind; opportunityId: string; parentId: string | null }
  >;
  activities: Map<string, { id: string; sourceHash: string | null }>;
  oppKeyById: Map<string, string>;
  subjectKeyById: Map<string, string>;
}

async function loadExisting(
  tx: Tx,
  tenantId: string,
  userId: string,
  ns: string,
): Promise<Existing> {
  const orgs = await tx
    .select()
    .from(ledgerOrganizations)
    .where(
      and(
        eq(ledgerOrganizations.tenantId, tenantId),
        eq(ledgerOrganizations.userId, userId),
        eq(ledgerOrganizations.sourceNamespace, ns),
      ),
    );
  const opps = await tx
    .select()
    .from(ledgerOpportunities)
    .where(
      and(
        eq(ledgerOpportunities.tenantId, tenantId),
        eq(ledgerOpportunities.userId, userId),
        eq(ledgerOpportunities.sourceNamespace, ns),
      ),
    );
  const subjects = await tx
    .select()
    .from(ledgerSubjects)
    .where(
      and(
        eq(ledgerSubjects.tenantId, tenantId),
        eq(ledgerSubjects.userId, userId),
        eq(ledgerSubjects.sourceNamespace, ns),
      ),
    );
  const acts = await tx
    .select({
      id: ledgerActivities.id,
      key: ledgerActivities.sourceKey,
      hash: ledgerActivities.sourceHash,
    })
    .from(ledgerActivities)
    .where(
      and(
        eq(ledgerActivities.tenantId, tenantId),
        eq(ledgerActivities.userId, userId),
        eq(ledgerActivities.sourceNamespace, ns),
      ),
    );
  return {
    orgs: new Map(orgs.filter((o) => o.sourceKey).map((o) => [o.sourceKey!, { id: o.id }])),
    opps: new Map(
      opps
        .filter((o) => o.sourceKey)
        .map((o) => [
          o.sourceKey!,
          { id: o.id, type: o.type, variant: o.variant, matchKey: o.matchKey },
        ]),
    ),
    subjects: new Map(
      subjects
        .filter((s) => s.sourceKey)
        .map((s) => [
          s.sourceKey!,
          { id: s.id, kind: s.kind, opportunityId: s.opportunityId, parentId: s.parentId },
        ]),
    ),
    activities: new Map(
      acts.filter((a) => a.key).map((a) => [a.key!, { id: a.id, sourceHash: a.hash }]),
    ),
    oppKeyById: new Map(opps.filter((o) => o.sourceKey).map((o) => [o.id, o.sourceKey!])),
    subjectKeyById: new Map(subjects.filter((s) => s.sourceKey).map((s) => [s.id, s.sourceKey!])),
  };
}

function invalidate(row: PlannedRow, i: LedgerIssue) {
  row.issues.push(i);
  row.status = 'invalid';
}

/**
 * Validates every row against the format, each other (irrespective of order) and what this
 * namespace already holds. Read-only.
 */
async function planRows(
  tx: Tx,
  tenantId: string,
  userId: string,
  req: ImportRequest,
): Promise<{
  preview: ImportPreview;
  rows: PlannedRow[];
  existing: Existing;
  namespace: string;
  postingUrls: Map<string, string | null>;
}> {
  const { header, records } = parseCsv(req.csv);
  const layout = resolveLayout(header, req.format, req.mapping);
  const namespace = req.namespace ?? layout.format;
  if (!NAMESPACE_RE.test(namespace) || namespace === 'manual') {
    throw new CsvError(
      'bad_mapping',
      'The source namespace must be a short lowercase name other than "manual".',
    );
  }
  const rows = records.map((rec) => {
    const at = (c: string) => rec.cells[layout.index[c]!] ?? '';
    return layout.format === 'legacy-jobs' ? legacyRow(rec, at) : mixedRow(rec, at);
  });
  const existing = await loadExisting(tx, tenantId, userId, namespace);

  // Duplicate external ids within the file.
  const seen = new Map<string, PlannedRow>();
  for (const r of rows) {
    if (!r.externalId) continue;
    if (seen.has(r.externalId))
      invalidate(
        r,
        issue(
          'external_id',
          'duplicate_in_file',
          `external_id ${r.externalId} appears more than once (first on line ${seen.get(r.externalId)!.line}).`,
        ),
      );
    else seen.set(r.externalId, r);
  }

  // Opportunities: one type and variant per key, matching what the namespace already holds.
  const oppType = new Map<string, string>();
  for (const r of rows) {
    if (!r.opportunityKey || !r.type) continue;
    const t = `${r.type}:${r.variant ?? ''}`;
    const prior = existing.opps.get(r.opportunityKey);
    if (prior && `${prior.type}:${prior.variant ?? ''}` !== t) {
      invalidate(
        r,
        issue(
          'opportunity_key',
          'incompatible_key',
          `Opportunity ${r.opportunityKey} is already recorded as ${prior.type}; reclassifying needs a void and a new record.`,
        ),
      );
    }
    const inFile = oppType.get(r.opportunityKey);
    if (inFile && inFile !== t)
      invalidate(
        r,
        issue(
          'opportunity_key',
          'incompatible_key',
          `Rows for opportunity ${r.opportunityKey} disagree on its type.`,
        ),
      );
    else oppType.set(r.opportunityKey, t);
  }

  // Subjects: one kind, opportunity and parent per key.
  interface SubjectDef {
    kind: SubjectKind;
    opp: string;
    parent: string | null;
    rows: PlannedRow[];
  }
  const defs = new Map<string, SubjectDef>();
  for (const r of rows) {
    if (!r.subjectKey || !r.subjectKind || !r.opportunityKey) continue;
    const prior = existing.subjects.get(r.subjectKey);
    if (prior) {
      const priorOpp = existing.oppKeyById.get(prior.opportunityId);
      // Rows adding to a subject from an earlier batch need no definition of their own.
      if (prior.kind !== r.subjectKind || priorOpp !== r.opportunityKey) {
        invalidate(
          r,
          issue(
            'subject_key',
            'incompatible_key',
            `${r.subjectKey} is already a ${prior.kind} of another opportunity or kind.`,
          ),
        );
        continue;
      }
    }
    const d = defs.get(r.subjectKey);
    if (!d)
      defs.set(r.subjectKey, {
        kind: r.subjectKind,
        opp: r.opportunityKey,
        parent: r.parentKey,
        rows: [r],
      });
    else {
      d.rows.push(r);
      if (
        d.kind !== r.subjectKind ||
        d.opp !== r.opportunityKey ||
        (r.parentKey && d.parent && r.parentKey !== d.parent)
      ) {
        invalidate(
          r,
          issue(
            'subject_key',
            'incompatible_key',
            `Rows for ${r.subjectKey} disagree on what it is.`,
          ),
        );
      } else if (r.parentKey && !d.parent) d.parent = r.parentKey;
    }
  }
  // Parents: allowed kind, same opportunity, present (in the file or already recorded), no
  // cycles. Repeated until stable, so the outcome does not depend on row order.
  const priorParent = (key: string): string | null => {
    const p = existing.subjects.get(key);
    return p?.parentId ? (existing.subjectKeyById.get(p.parentId) ?? null) : null;
  };
  const parentOf = (key: string): string | null =>
    existing.subjects.has(key) ? priorParent(key) : (defs.get(key)?.parent ?? null);
  const subjectInfo = (key: string): { kind: SubjectKind; opp: string; valid: boolean } | null => {
    const p = existing.subjects.get(key);
    if (p)
      return { kind: p.kind, opp: existing.oppKeyById.get(p.opportunityId) ?? '', valid: true };
    const d = defs.get(key);
    if (d) return { kind: d.kind, opp: d.opp, valid: d.rows.some((r) => r.status === 'valid') };
    return null;
  };
  let changed = true;
  while (changed) {
    changed = false;
    for (const r of rows) {
      if (r.status !== 'valid' || !r.subjectKind || !r.subjectKey) continue;
      const fail = (i: LedgerIssue) => {
        invalidate(r, i);
        changed = true;
      };
      if (
        existing.subjects.has(r.subjectKey) &&
        r.parentKey &&
        r.parentKey !== priorParent(r.subjectKey)
      ) {
        fail(
          issue(
            'parent_key',
            'incompatible_key',
            `${r.subjectKey} already has a different parent.`,
          ),
        );
        continue;
      }
      const parentKey = parentOf(r.subjectKey);
      if (!parentKey) {
        for (const i of checkParent(r.subjectKind, null)) fail({ ...i, field: 'parent_key' });
        continue;
      }
      const chain = new Set<string>([r.subjectKey]);
      let cur: string | null = parentKey;
      let cyclic = false;
      while (cur) {
        if (chain.has(cur)) {
          cyclic = true;
          break;
        }
        chain.add(cur);
        cur = parentOf(cur);
      }
      if (cyclic) {
        fail(
          issue(
            'parent_key',
            'cyclic_reference',
            `${r.subjectKey} refers back to itself through ${parentKey}.`,
          ),
        );
        continue;
      }
      const parent = subjectInfo(parentKey);
      if (!parent || !parent.valid) {
        fail(
          issue(
            'parent_key',
            'missing_parent',
            `${parentKey} is not a valid record in this file or source.`,
          ),
        );
      } else if (parent.opp !== r.opportunityKey) {
        fail(
          issue(
            'parent_key',
            'parent_other_opportunity',
            `${parentKey} belongs to opportunity ${parent.opp}, not ${r.opportunityKey}.`,
          ),
        );
      } else {
        for (const i of checkParent(r.subjectKind, parent.kind))
          fail({ ...i, field: 'parent_key' });
      }
    }
  }

  // Organization links must exist for this owner.
  for (const [key, id] of Object.entries(req.organization_map ?? {})) {
    const [org] = await tx
      .select({ id: ledgerOrganizations.id, userId: ledgerOrganizations.userId })
      .from(ledgerOrganizations)
      .where(and(eq(ledgerOrganizations.tenantId, tenantId), eq(ledgerOrganizations.id, id)));
    if (!org || org.userId !== userId) {
      for (const r of rows.filter((x) => x.orgKey === key))
        invalidate(
          r,
          issue(
            'organization_key',
            'unknown_link',
            `The organization linked for ${key} does not exist.`,
          ),
        );
    }
  }

  // Replays and changes of rows this namespace already holds.
  for (const r of rows) {
    const prior = existing.activities.get(r.externalId);
    if (!prior) continue;
    if (r.status === 'invalid') continue;
    if (prior.sourceHash === r.contentHash) r.status = 'unchanged';
    else {
      r.status = 'conflict';
      r.issues.push(
        issue(
          'external_id',
          'changed_row',
          `${r.externalId} was imported before with different content; correct that activity instead.`,
        ),
      );
    }
  }

  // Possible duplicate candidacies. One posting must not silently become two submitted
  // applications: a new candidacy whose posting (its canonical key, tracking stripped) already
  // has a candidacy recorded anywhere (manual entry, another source, or an earlier import in this
  // namespace), or belongs to an earlier new candidacy in this file, needs an explicit decision.
  // Rows of a candidacy that already exists are follow-ups and never flagged.
  //
  // A new opening's posting comes only from rows that will import: its applications and attempts
  // first, its other rows only when no application names an address. Refused, changed or
  // already-imported rows never decide it. Eligible rows naming different postings are refused
  // together: one application is for one posting, and the file must say which.
  const postingUrls = new Map<string, string | null>();
  const eligible = (r: PlannedRow) => r.status === 'valid' || r.status === 'review';
  const groups = new Map<string, PlannedRow[]>();
  for (const r of rows) {
    if (r.type !== 'employment' || !r.opportunityKey || existing.opps.has(r.opportunityKey))
      continue;
    groups.set(r.opportunityKey, [...(groups.get(r.opportunityKey) ?? []), r]);
  }
  for (const [key, group] of groups) {
    const named = group.filter((r) => eligible(r) && r.url);
    const keyOf = (r: PlannedRow) => dedupeKey({ ats: null, atsJobId: null, url: r.url! });
    const distinct = new Map<string, PlannedRow>();
    for (const r of named) if (!distinct.has(keyOf(r))) distinct.set(keyOf(r), r);
    if (distinct.size > 1) {
      const where = [...distinct.values()].map((r) => `${r.externalId} (line ${r.line})`);
      for (const r of group.filter(eligible))
        invalidate(
          r,
          issue(
            'url',
            'conflicting_posting',
            `The rows of ${key} name different postings: ${where.join(', ')}. One application is for one posting; correct the file.`,
          ),
        );
      postingUrls.set(key, null);
      continue;
    }
    const primary = named.find((r) => r.kind === 'application' || r.kind === 'attempt');
    postingUrls.set(key, (primary ?? named[0])?.url ?? null);
  }
  const postingKeyOf = (r: PlannedRow): string | null => {
    const url = r.opportunityKey ? postingUrls.get(r.opportunityKey) : null;
    return url ? dedupeKey({ ats: null, atsJobId: null, url }) : null;
  };
  // Every candidacy this file gives a posting is checked against the other candidacies, recorded
  // or earlier in the file: a new candidacy through its derived posting, and a candidacy already
  // imported into this namespace through an application or attempt row naming a posting (it may
  // be the first to say which posting that candidacy is for). Its own opening never counts, and
  // follow-ups (confirmations, interviews) of a known candidacy never ask for a check. Openings
  // created by import carry no ATS id, so the address a row names is its identity.
  interface Claim {
    subjectKey: string;
    postingKey: string;
    first: PlannedRow;
    /** The opening the candidacy already has, never a duplicate of itself. */
    ownOpportunity: string | null;
    /** The rows a confirmation is asked for. */
    flag: PlannedRow[];
  }
  const claims = new Map<string, Claim>();
  for (const r of rows) {
    if (r.status !== 'valid' || r.subjectKind !== 'candidacy' || !r.subjectKey) continue;
    const known = existing.subjects.get(r.subjectKey);
    if (!known) {
      const postingKey = postingKeyOf(r);
      if (!postingKey || claims.has(r.subjectKey)) continue;
      claims.set(r.subjectKey, {
        subjectKey: r.subjectKey,
        postingKey,
        first: r,
        ownOpportunity: null,
        flag: rows.filter((x) => x.subjectKey === r.subjectKey && x.status === 'valid'),
      });
      continue;
    }
    if (!r.url || (r.kind !== 'application' && r.kind !== 'attempt')) continue;
    const postingKey = dedupeKey({ ats: null, atsJobId: null, url: r.url });
    const id = `${r.subjectKey}\u0000${postingKey}`;
    const claim = claims.get(id);
    if (claim) claim.flag.push(r);
    else
      claims.set(id, {
        subjectKey: r.subjectKey,
        postingKey,
        first: r,
        ownOpportunity: known.opportunityId,
        flag: [r],
      });
  }
  if (claims.size) {
    // Recorded openings are matched by their effective identity now (corrections included).
    const recorded = await candidaciesByPosting(
      tx,
      tenantId,
      userId,
      [...claims.values()].map((c) => c.postingKey),
    );
    const firstInFile = new Map<string, Claim>();
    for (const c of [...claims.values()].sort((a, b) => a.first.line - b.first.line)) {
      const hit = recorded.get(c.postingKey)?.find((o) => o.id !== c.ownOpportunity);
      let dup: DuplicateMatch | null = null;
      if (hit) {
        dup = {
          match: `opportunity:${hit.id}`,
          description: `The same posting already has an application recorded (${hit.label}).`,
        };
      } else {
        const earlier = firstInFile.get(c.postingKey);
        if (earlier && earlier.subjectKey !== c.subjectKey) {
          dup = {
            match: `row:${earlier.first.externalId}`,
            description: `The same posting as ${earlier.first.externalId} on line ${earlier.first.line}, a separate application in this file.`,
          };
        } else if (!earlier) firstInFile.set(c.postingKey, c);
      }
      if (!dup) continue;
      for (const r of c.flag) {
        if (r.status !== 'valid') continue;
        r.status = 'review';
        r.duplicateOf = dup;
        r.warnings.push(
          issue(
            'url',
            'possible_duplicate',
            `${dup.description} Import it only if it is a different application, and confirm that.`,
          ),
        );
      }
    }
  }
  for (const r of rows) {
    if (r.status === 'valid' && r.facts?.mode === 'assisted') {
      r.warnings.push(
        issue(
          'mode',
          'incomplete_provenance',
          'Assisted history without an authorization reference.',
        ),
      );
    }
    if (r.status === 'valid' && r.localDate === null) {
      r.warnings.push(issue('occurred', 'unknown_date', 'No date: kept out of dated totals.'));
    }
  }

  const counts = { total: rows.length, valid: 0, invalid: 0, unchanged: 0, conflict: 0, review: 0 };
  for (const r of rows) counts[r.status]++;
  return {
    namespace,
    existing,
    rows,
    postingUrls,
    preview: {
      format: layout.format,
      namespace,
      file_sha256: sha256Hex(req.csv),
      counts,
      rows: rows.map((r) => ({
        line: r.line,
        external_id: r.externalId,
        status: r.status,
        issues: r.issues,
        warnings: r.warnings,
        kind: r.kind,
        type: r.type,
        variant: r.variant,
        date: r.localDate,
        organization: r.orgName,
        organization_key: layout.format === 'mixed-v2' ? r.orgKey : null,
        label: r.label ?? r.roleTitle,
        duplicate_of: r.duplicateOf,
      })),
    },
  };
}

/** Preview: validation only. Nothing is written. */
export async function previewImport(
  handle: TenantHandle,
  userId: string,
  req: ImportRequest,
): Promise<ImportPreview> {
  return handle.run(async (tx) => {
    await tx.execute(sql`set transaction read only`);
    return (await planRows(tx, handle.tenantId, userId, req)).preview;
  });
}

export interface ImportCommitRequest extends ImportRequest {
  /** Request idempotency for this confirmation (repeats return the stored result). */
  batch_key: string;
  /** External ids to import; omitted means every valid row (never review rows). */
  include?: string[] | null;
  /**
   * Explicit decisions that a possible duplicate is a different application, each bound to the
   * match the owner reviewed (`duplicate_of.match` of the preview). Separate from `include`.
   */
  confirm_duplicates?: Array<{ external_id: string; match: string }> | null;
}

export interface ImportResult {
  batch_id: string;
  format: ImportFormat;
  namespace: string;
  file_sha256: string;
  counts: {
    accepted: number;
    skipped: number;
    unchanged: number;
    invalid: number;
    conflict: number;
    review: number;
  };
  accepted: Array<{ external_id: string; activity_id: string }>;
  rows: ImportPreviewRow[];
  replayed: boolean;
}

/**
 * Revalidates under the ledger lock and imports the selected valid rows in one transaction.
 * Source ids are scoped to owner and namespace; repeats are no-ops; changed rows are refused.
 */
export async function commitImport(
  handle: TenantHandle,
  userId: string,
  req: ImportCommitRequest,
  deps: LedgerDeps,
): Promise<ImportResult> {
  if (!/^[A-Za-z0-9._:-]{8,100}$/.test(req.batch_key)) {
    throw new LedgerValidationError([issue('batch_key', 'invalid', 'A batch key is required.')]);
  }
  return handle.run(async (tx) => {
    await lockLedger(tx, handle.tenantId);
    const [prior] = await tx
      .select()
      .from(ledgerImportBatches)
      .where(
        and(
          eq(ledgerImportBatches.tenantId, handle.tenantId),
          eq(ledgerImportBatches.userId, userId),
          eq(ledgerImportBatches.batchKey, req.batch_key),
        ),
      );
    if (prior) return { ...(prior.result as ImportResult), replayed: true };
    const { preview, rows, existing, namespace, postingUrls } = await planRows(
      tx,
      handle.tenantId,
      userId,
      req,
    );
    const include = req.include ? new Set(req.include) : null;
    const selected = rows.filter(
      (r) =>
        (r.status === 'valid' || r.status === 'review') &&
        (include ? include.has(r.externalId) : r.status === 'valid'),
    );
    // A selected row that needs review is imported only with a confirmation for exactly the match
    // found now. A row that became a possible duplicate since the preview, or whose match changed,
    // is refused with the refreshed preview; nothing is written.
    const confirmed = new Set(
      (req.confirm_duplicates ?? []).map((d) => `${d.external_id}\u0000${d.match}`),
    );
    const undecided = selected.filter(
      (r) =>
        r.status === 'review' &&
        !(r.duplicateOf && confirmed.has(`${r.externalId}\u0000${r.duplicateOf.match}`)),
    );
    if (undecided.length) {
      throw new LedgerConflictError(
        'needs_review',
        'Some selected rows may duplicate an application already recorded. Check them again; nothing was imported.',
        { rows: undecided.map((r) => r.externalId), preview },
      );
    }
    const batchId = crypto.randomUUID();

    // Organizations, opportunities and subjects first (parents before children).
    const orgIds = new Map<string, string>();
    const orgFor = async (r: PlannedRow): Promise<string | null> => {
      if (!r.orgKey) return null;
      const mapped = req.organization_map?.[r.orgKey];
      if (mapped) return mapped;
      const known = orgIds.get(r.orgKey) ?? existing.orgs.get(r.orgKey)?.id;
      if (known) return known;
      const [o] = await tx
        .insert(ledgerOrganizations)
        .values({
          tenantId: handle.tenantId,
          userId,
          displayName: r.orgName ?? r.orgKey,
          normalizedName: normalizeName(r.orgName ?? r.orgKey),
          sourceNamespace: namespace,
          sourceKey: r.orgKey,
        })
        .returning({ id: ledgerOrganizations.id });
      orgIds.set(r.orgKey, o!.id);
      return o!.id;
    };
    const oppIds = new Map<string, string>();
    const oppFor = async (r: PlannedRow): Promise<string | null> => {
      if (!r.opportunityKey || !r.type) return null;
      const known = oppIds.get(r.opportunityKey) ?? existing.opps.get(r.opportunityKey)?.id;
      if (known) return known;
      const org = await orgFor(r);
      // The posting the preview derived from eligible rows (never a refused row's address).
      const url = postingUrls.get(r.opportunityKey) ?? null;
      const [o] = await tx
        .insert(ledgerOpportunities)
        .values({
          tenantId: handle.tenantId,
          userId,
          type: r.type,
          variant: r.variant,
          domain: domainOf(r.type),
          organizationId: org,
          label: r.label ?? r.roleTitle ?? 'Untitled',
          roleTitle: r.type === 'employment' ? r.roleTitle : null,
          sourceUrl: url,
          matchKey:
            r.type === 'employment' && url ? dedupeKey({ ats: null, atsJobId: null, url }) : null,
          sourceNamespace: namespace,
          sourceKey: r.opportunityKey,
        })
        .returning({ id: ledgerOpportunities.id });
      oppIds.set(r.opportunityKey, o!.id);
      return o!.id;
    };
    const subjectIds = new Map<string, string>();
    const subjectFor = async (key: string): Promise<string> => {
      const known = subjectIds.get(key) ?? existing.subjects.get(key)?.id;
      if (known) return known;
      const def = rows.find(
        (x) => x.subjectKey === key && x.status !== 'invalid' && x.subjectKind,
      )!;
      const parentKey = rows.find((x) => x.subjectKey === key && x.parentKey)?.parentKey ?? null;
      const parentId = parentKey ? await subjectFor(parentKey) : null;
      const opp = await oppFor(def);
      const [s] = await tx
        .insert(ledgerSubjects)
        .values({
          tenantId: handle.tenantId,
          userId,
          opportunityId: opp!,
          kind: def.subjectKind!,
          parentId,
          label: def.label,
          sourceNamespace: namespace,
          sourceKey: key,
        })
        .returning({ id: ledgerSubjects.id });
      subjectIds.set(key, s!.id);
      return s!.id;
    };

    const accepted: ImportResult['accepted'] = [];
    for (const r of selected) {
      const organizationId = await orgFor(r);
      const subjectId = r.subjectKey ? await subjectFor(r.subjectKey) : null;
      const opportunityId = subjectId ? null : await oppFor(r);
      const input = RecordActivityInput.parse({
        idempotency_key: `import-${batchId}-${accepted.length}`,
        status: 'recorded',
        classification: { type: r.type!, variant: r.variant },
        kind: r.kind!,
        subject_id: subjectId,
        opportunity_id: opportunityId,
        organization_id: organizationId,
        duplicate_decision: { confirm_new: true },
        facts: r.facts!,
      });
      const res = await recordInTx(tx, handle.tenantId, userId, input, deps, {
        actor: 'import',
        sourceNamespace: namespace,
        sourceKey: r.externalId,
        sourceHash: r.contentHash,
        importBatchId: batchId,
      });
      accepted.push({ external_id: r.externalId, activity_id: res.activity_id });
    }
    const acceptedIds = new Set(accepted.map((a) => a.external_id));
    const result: ImportResult = {
      batch_id: batchId,
      format: preview.format,
      namespace,
      file_sha256: preview.file_sha256,
      counts: {
        accepted: accepted.length,
        skipped: rows.filter(
          (r) => (r.status === 'valid' || r.status === 'review') && !acceptedIds.has(r.externalId),
        ).length,
        unchanged: preview.counts.unchanged,
        invalid: preview.counts.invalid,
        conflict: preview.counts.conflict,
        review: preview.counts.review,
      },
      accepted,
      rows: preview.rows,
      replayed: false,
    };
    await tx.insert(ledgerImportBatches).values({
      id: batchId,
      tenantId: handle.tenantId,
      userId,
      batchKey: req.batch_key,
      namespace,
      format: preview.format,
      fileSha256: preview.file_sha256,
      result,
    });
    return result;
  });
}
