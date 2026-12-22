/**
 * CSV, JSON and ZIP outputs from the same frozen population as the PDF.
 */
import { createHash } from 'node:crypto';
import { strToU8, unzipSync, zipSync, type Zippable } from 'fflate';
import type { ReportData } from '@wma/shared';
import { publicFilters, publicRow, publicWarnings, type PublicRow } from './project';

// ---------------------------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------------------------

/**
 * Spreadsheet formula neutralization: a cell whose first non-whitespace character is = + - @
 * (or that starts with a tab or carriage return) gets one leading apostrophe. Reversible for
 * display: remove one leading apostrophe when what follows, after optional whitespace, starts
 * with one of those characters. Stored text is never changed.
 */
export function neutralize(cell: string): string {
  return /^[\t\r]/.test(cell) || /^\s*[=+\-@]/.test(cell) ? `'${cell}` : cell;
}

const quote = (cell: string) => `"${neutralize(cell).replace(/"/g, '""')}"`;

const EMPLOYMENT_HEADERS: Array<[string, (r: PublicRow) => string | number | null]> = [
  ['row_id', (r) => r.row_id],
  ['date', (r) => r.date],
  ['time', (r) => r.time],
  ['action', (r) => r.action],
  ['employer', (r) => r.organization],
  ['role', (r) => r.title],
  ['address', (r) => r.address],
  ['method', (r) => r.method],
  ['result', (r) => r.result],
  ['who', (r) => r.mode],
  ['job_type', (r) => r.job_type],
  ['receipt', (r) => r.receipt],
  ['evidence_files', (r) => r.evidence_files],
];

const WEEKLY_HEADERS: Array<[string, (r: PublicRow, week: string) => string | number | null]> = [
  ['week_start', (_r, w) => w],
  ['date', (r) => r.date],
  ['activity', (r) => r.action],
  ['type_of_job', (r) => r.title],
  ['employer_service_or_agency', (r) => r.organization],
  [
    'street_or_internet_address',
    (r) => r.contact?.street ?? r.address ?? r.contact?.web_address ?? null,
  ],
  ['city', (r) => r.contact?.city ?? null],
  ['state', (r) => r.contact?.state ?? null],
  ['zip', (r) => r.contact?.postal_code ?? null],
  ['phone', (r) => r.contact?.phone ?? null],
  ['person_contacted', (r) => r.contact?.person ?? null],
  ['contact_method', (r) => r.method],
  ['email', (r) => r.contact?.email ?? null],
  ['fax', (r) => r.contact?.fax ?? null],
  ['intermediary', (r) => r.contact?.intermediary ?? null],
  ['result', (r) => r.result],
];

const COMMERCIAL_HEADERS = (
  terms: boolean,
): Array<[string, (r: PublicRow) => string | number | null]> => [
  ['row_id', (r) => r.row_id],
  ['date', (r) => r.date],
  ['action', (r) => r.action],
  ['counterparty', (r) => r.organization],
  ['opportunity', (r) => r.title],
  ['opportunity_type', (r) => r.opportunity_type],
  ['result', (r) => r.result],
  ...(terms
    ? ([
        ['amount', (r: PublicRow) => r.terms?.amount ?? null],
        ['currency', (r: PublicRow) => r.terms?.currency ?? null],
        ['basis', (r: PublicRow) => r.terms?.basis ?? null],
      ] as Array<[string, (r: PublicRow) => string | null]>)
    : []),
];

export function renderCsv(data: ReportData): Uint8Array {
  const lines: string[] = [];
  const cell = (v: string | number | null) => quote(v === null || v === undefined ? '' : String(v));
  if (data.type === 'weekly') {
    lines.push(WEEKLY_HEADERS.map(([h]) => h).join(','));
    const rows = new Map(data.rows.map((r) => [r.row_id, publicRow('weekly', r, false)]));
    for (const w of data.weeks) {
      for (const id of w.row_ids)
        lines.push(
          WEEKLY_HEADERS.map(([, get]) => cell(get(rows.get(id)!, w.week_start))).join(','),
        );
    }
  } else if (data.type === 'employment') {
    lines.push(EMPLOYMENT_HEADERS.map(([h]) => h).join(','));
    for (const r of data.rows)
      lines.push(
        EMPLOYMENT_HEADERS.map(([, get]) => cell(get(publicRow('employment', r, false)))).join(','),
      );
  } else {
    const terms = !!data.include_terms;
    const headers = COMMERCIAL_HEADERS(terms);
    lines.push(headers.map(([h]) => h).join(','));
    for (const r of data.rows)
      lines.push(headers.map(([, get]) => cell(get(publicRow('commercial', r, terms)))).join(','));
  }
  return strToU8(lines.join('\r\n') + '\r\n');
}

// ---------------------------------------------------------------------------------------------
// JSON
// ---------------------------------------------------------------------------------------------

export const JSON_SCHEMA = 'woma.report/1';

export function reportJson(data: ReportData, revision: number) {
  const terms = data.type === 'commercial' && !!data.include_terms;
  const rows = data.rows.map((r) => publicRow(data.type, r, terms));
  return {
    schema: JSON_SCHEMA,
    type: data.type,
    template: data.template,
    revision,
    generated_at: data.generated_at,
    range: {
      start: data.range.start,
      end: data.range.end,
      zone: data.range.zone,
      label: data.range.label ?? null,
    },
    filters: publicFilters(data.filters),
    ...(data.type === 'weekly' ? { claimant_name: data.claimant_name ?? null } : {}),
    ...(data.type === 'commercial' ? { include_terms: terms } : {}),
    counts:
      data.type === 'commercial'
        ? (data.commercial ?? null)
        : data.type === 'employment'
          ? (data.employment ?? null)
          : null,
    weeks: data.weeks.map((w) => ({
      week_start: w.week_start,
      week_end: w.week_end,
      slice_start: w.slice_start,
      slice_end: w.slice_end,
      partial: w.partial,
      row_ids: w.row_ids,
      ...(w.metrics ? { counts: w.metrics } : {}),
      ...(data.type === 'weekly'
        ? {
            requirement: w.requirement ?? null,
            selected: w.selected ?? 0,
            difference: w.difference ?? null,
          }
        : {}),
    })),
    rows,
    undated: data.type === 'weekly' ? [] : data.undated.map((r) => publicRow(data.type, r, terms)),
    later: data.later.map((r) => publicRow(data.type, r, terms)),
    warnings: publicWarnings(data).map((w) => ({
      code: w.code,
      message: w.message,
      row_id: w.row_id ?? null,
    })),
    incomplete: data.incomplete,
    included_row_ids: rows.map((r) => r.row_id),
  };
}

export const renderJson = (data: ReportData, revision: number): Uint8Array =>
  strToU8(JSON.stringify(reportJson(data, revision), null, 2) + '\n');

// ---------------------------------------------------------------------------------------------
// ZIP packet
// ---------------------------------------------------------------------------------------------

const EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'text/plain': 'txt',
  'message/rfc822': 'eml',
};

export interface PacketEvidence {
  row_id: string;
  label: string;
  media_type: string;
  sha256: string;
  bytes: Uint8Array;
}

const sha = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

/**
 * A ZIP with the selected report files, the selected evidence under generated names and a
 * manifest (which does not list or hash itself). Verified by unpacking before it is returned.
 */
export function renderZip(
  data: ReportData,
  revision: number,
  reportFiles: Array<{ name: string; bytes: Uint8Array }>,
  evidence: PacketEvidence[],
): Uint8Array {
  const mtime = new Date(data.generated_at);
  const entries: Zippable = {};
  const listed: Array<{
    path: string;
    sha256: string;
    bytes: number;
    role: 'report' | 'evidence';
    row_id: string | null;
    label: string | null;
    media_type: string | null;
  }> = [];
  for (const f of reportFiles) {
    entries[f.name] = [f.bytes, { mtime }];
    listed.push({
      path: f.name,
      sha256: sha(f.bytes),
      bytes: f.bytes.byteLength,
      role: 'report',
      row_id: null,
      label: null,
      media_type: null,
    });
  }
  evidence.forEach((e, i) => {
    const path = `evidence/${String(i + 1).padStart(2, '0')}-${e.label.replace(/[^a-z_]/g, '')}.${EXT[e.media_type] ?? 'bin'}`;
    entries[path] = [e.bytes, { mtime }];
    listed.push({
      path,
      sha256: e.sha256,
      bytes: e.bytes.byteLength,
      role: 'evidence',
      row_id: e.row_id,
      label: e.label,
      media_type: e.media_type,
    });
  });
  const byRow = new Map<string, string[]>();
  for (const f of listed)
    if (f.row_id) byRow.set(f.row_id, [...(byRow.get(f.row_id) ?? []), f.path]);
  const manifest = {
    schema: 'woma.packet/1',
    report: {
      type: data.type,
      template: data.template,
      revision,
      generated_at: data.generated_at,
      range: { start: data.range.start, end: data.range.end, zone: data.range.zone },
    },
    files: listed,
    rows: [...byRow.entries()].map(([row_id, files]) => ({ row_id, files })),
    omissions: [
      ...publicWarnings(data).map((w) => w.message),
      ...(data.evidence.length > evidence.length
        ? [
            `${data.evidence.length - evidence.length} linked file(s) were not selected for this packet.`,
          ]
        : []),
    ],
    notice:
      'Evidence files are included exactly as stored; nothing inside them was scrubbed or verified by WoMA.',
  };
  entries['manifest.json'] = [strToU8(JSON.stringify(manifest, null, 2) + '\n'), { mtime }];
  const zip = zipSync(entries, { level: 6 });
  // Integrity: unpack and compare every listed file.
  const back = unzipSync(zip);
  for (const f of listed) {
    const got = back[f.path];
    if (!got || sha(got) !== f.sha256) throw new Error(`zip integrity check failed for ${f.path}`);
  }
  return zip;
}
