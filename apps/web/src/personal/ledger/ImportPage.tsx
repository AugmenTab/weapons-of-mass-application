import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, request } from '../../api';
import { newRequestKey, ledgerApi, type Organization } from './api';
import { KIND_LABEL, showDate } from './labels';

type Format = 'legacy-jobs' | 'mixed-v2';
type Status = 'valid' | 'invalid' | 'unchanged' | 'conflict' | 'review';
interface Issue {
  field: string;
  code: string;
  message: string;
}
interface PreviewRow {
  line: number;
  external_id: string;
  status: Status;
  issues: Issue[];
  warnings: Issue[];
  kind: string | null;
  type: string | null;
  variant: string | null;
  date: string | null;
  organization: string | null;
  organization_key: string | null;
  label: string | null;
  /** On a review row: the application it may duplicate; a confirmation names this exact match. */
  duplicate_of: { match: string; description: string } | null;
}
interface Preview {
  format: Format;
  namespace: string;
  file_sha256: string;
  counts: Record<Status | 'total', number>;
  rows: PreviewRow[];
}
interface Result {
  batch_id: string;
  counts: Record<'accepted' | 'skipped' | 'unchanged' | 'invalid' | 'conflict' | 'review', number>;
  replayed: boolean;
}

const COLUMNS: Record<Format, string[]> = {
  'legacy-jobs': [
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
  ],
  'mixed-v2': [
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
  ],
};

const STATUS_LABEL: Record<Status, string> = {
  valid: 'Ready',
  invalid: 'Will not import',
  unchanged: 'Already imported',
  conflict: 'Changed since last import',
  review: 'Check first',
};

/** The header line of a CSV file (quoted names allowed). */
function headerOf(text: string): string[] {
  const src = text.replace(/^\uFEFF/, '');
  const out: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      out.push(cell.trim());
      cell = '';
    } else if (ch === '\n' || ch === '\r') break;
    else cell += ch;
  }
  out.push(cell.trim());
  return out;
}

/** The refreshed preview a commit returns when rows need a fresh decision (409 needs_review). */
function refreshedPreview(e: unknown): Preview | null {
  if (!(e instanceof ApiError) || e.code !== 'needs_review') return null;
  const d = e.details as { detail?: { preview?: Preview } } | undefined;
  return d?.detail?.preview ?? null;
}

const problem = (e: unknown) =>
  e instanceof ApiError ? e.message : 'The import service did not answer. Try again.';

export function ImportPage() {
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [format, setFormat] = useState<Format | ''>('');
  const [mapping, setMapping] = useState<Record<string, string> | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  /** Explicit "different application" decisions: external id -> the match that was reviewed. */
  const [confirmed, setConfirmed] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [orgs, setOrgs] = useState<Organization[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [needsMapping, setNeedsMapping] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [batchKey, setBatchKey] = useState(newRequestKey);

  useEffect(() => {
    ledgerApi
      .organizations()
      .then((r) => setOrgs(r.organizations))
      .catch(() => setOrgs([]));
  }, [result]);

  const header = useMemo(() => (file ? headerOf(file.text) : []), [file]);
  const orgKeys = useMemo(
    () => [
      ...new Map(
        (preview?.rows ?? [])
          .filter((r) => r.organization_key && r.status !== 'invalid')
          .map((r) => [r.organization_key!, r.organization]),
      ).entries(),
    ],
    [preview],
  );

  const body = () => ({
    csv: file!.text,
    format: format || null,
    mapping: needsMapping ? mapping : null,
    organization_map: Object.keys(links).length ? links : null,
  });

  async function onPreview(e?: FormEvent) {
    e?.preventDefault();
    if (!file) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const p = await request<Preview>('POST', '/api/ledger/import/preview', { json: body() });
      setPreview(p);
      setNeedsMapping(needsMapping && !!mapping);
      setSelected(new Set(p.rows.filter((r) => r.status === 'valid').map((r) => r.external_id)));
      setConfirmed({});
      setNotice(null);
    } catch (err) {
      setPreview(null);
      if (
        err instanceof ApiError &&
        (err.code === 'unknown_layout' || err.code === 'bad_mapping')
      ) {
        setNeedsMapping(true);
      }
      setError(problem(err));
    } finally {
      setBusy(false);
    }
  }

  async function onImport() {
    if (!file || !preview) return;
    setBusy(true);
    setError(null);
    try {
      const r = await request<Result>('POST', '/api/ledger/import/commit', {
        json: {
          ...body(),
          batch_key: batchKey,
          include: [...selected],
          confirm_duplicates: Object.entries(confirmed)
            .filter(([id]) => selected.has(id))
            .map(([external_id, match]) => ({ external_id, match })),
        },
      });
      setResult(r);
      setBatchKey(newRequestKey());
      setPreview(await request<Preview>('POST', '/api/ledger/import/preview', { json: body() }));
      setSelected(new Set());
      setConfirmed({});
      setNotice(null);
    } catch (err) {
      const fresh = refreshedPreview(err);
      if (fresh) {
        // Something changed since the preview: show the rows as they are now. A row stays
        // selected only if it is still ready, or still matches the duplicate that was confirmed.
        const keep = (r: PreviewRow) =>
          selected.has(r.external_id) &&
          (r.status === 'valid' ||
            (r.status === 'review' && confirmed[r.external_id] === r.duplicate_of?.match));
        setPreview(fresh);
        setSelected(new Set(fresh.rows.filter(keep).map((r) => r.external_id)));
        setConfirmed(
          Object.fromEntries(
            fresh.rows
              .filter(keep)
              .flatMap((r) =>
                r.status === 'review' ? [[r.external_id, r.duplicate_of!.match]] : [],
              ),
          ),
        );
        setNotice(
          'Nothing was imported: since the preview, some selected rows started to look like an application already recorded. They are no longer selected; check them below and confirm only those that are different applications.',
        );
      } else setError(problem(err));
    } finally {
      setBusy(false);
    }
  }

  function toggle(id: string) {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  }

  /** A possible duplicate is imported only with this explicit decision, bound to its match. */
  function confirmDifferent(r: PreviewRow, yes: boolean) {
    const next = { ...confirmed };
    const sel = new Set(selected);
    if (yes && r.duplicate_of) {
      next[r.external_id] = r.duplicate_of.match;
      sel.add(r.external_id);
    } else {
      delete next[r.external_id];
      sel.delete(r.external_id);
    }
    setConfirmed(next);
    setSelected(sel);
  }

  return (
    <section className="ledger-form ledger-import">
      <div className="row">
        <h1 className="grow">Import history</h1>
        <Link to="/ledger">Back to history</Link>
      </div>
      <p className="muted">
        A preview checks every row first and writes nothing. Only the rows you tick are imported;
        importing the same rows again changes nothing.
      </p>
      <p className="small">
        Templates (synthetic examples):{' '}
        <a href="/api/ledger/import/template/legacy-jobs" download>
          job applications
        </a>{' '}
        ·{' '}
        <a href="/api/ledger/import/template/mixed-v2" download>
          mixed employment and commercial
        </a>
      </p>

      <form onSubmit={onPreview}>
        <div className="row">
          <div className="field grow">
            <label htmlFor="import-file">CSV file</label>
            <input
              id="import-file"
              type="file"
              accept=".csv,text/csv"
              onChange={async (e) => {
                const f = e.target.files?.[0];
                setPreview(null);
                setResult(null);
                setError(null);
                setNeedsMapping(false);
                setMapping(null);
                setLinks({});
                setFile(f ? { name: f.name, text: await f.text() } : null);
              }}
            />
          </div>
          <div className="field">
            <label htmlFor="import-format">Layout</label>
            <select
              id="import-format"
              value={format}
              onChange={(e) => setFormat(e.target.value as Format | '')}
            >
              <option value="">Recognize from the header</option>
              <option value="legacy-jobs">Job applications (legacy)</option>
              <option value="mixed-v2">Mixed employment and commercial</option>
            </select>
          </div>
        </div>

        {needsMapping && file && (
          <fieldset className="field">
            <legend>Match the columns</legend>
            {!format ? (
              <p>Choose the layout above, then match each column. Nothing is guessed.</p>
            ) : (
              <div className="mapping">
                {COLUMNS[format].map((col) => (
                  <div className="field" key={col}>
                    <label htmlFor={`map-${col}`}>{col}</label>
                    <select
                      id={`map-${col}`}
                      value={mapping?.[col] ?? ''}
                      onChange={(e) => setMapping({ ...mapping, [col]: e.target.value })}
                    >
                      <option value="">Choose a column…</option>
                      {header.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            )}
          </fieldset>
        )}

        {orgKeys.length > 0 && (
          <details className="field">
            <summary>Link organizations to ones already in your records (optional)</summary>
            <p className="muted small">
              Link a source organization only when it is the same one. Otherwise a new one is
              created for this source.
            </p>
            {orgKeys.map(([key, name]) => (
              <div className="field" key={key}>
                <label htmlFor={`link-${key}`}>
                  {name ?? key} <span className="muted small">({key})</span>
                </label>
                <select
                  id={`link-${key}`}
                  value={links[key] ?? ''}
                  onChange={(e) => {
                    const next = { ...links };
                    if (e.target.value) next[key] = e.target.value;
                    else delete next[key];
                    setLinks(next);
                  }}
                >
                  <option value="">Keep separate</option>
                  {orgs.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.display_name}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </details>
        )}

        <div className="row">
          <button type="submit" disabled={!file || busy}>
            {preview ? 'Check again' : 'Preview'}
          </button>
        </div>
      </form>

      {error && (
        <p role="alert" className="banner error">
          {error}
        </p>
      )}
      {notice && (
        <p role="alert" className="banner">
          {notice}
        </p>
      )}
      {result && (
        <p role="status" className="banner ok">
          {result.replayed ? 'Already imported with this confirmation. ' : ''}
          Imported {result.counts.accepted} {result.counts.accepted === 1 ? 'row' : 'rows'}.
          {result.counts.unchanged > 0 && ` ${result.counts.unchanged} were already imported.`}
          {result.counts.invalid > 0 && ` ${result.counts.invalid} could not be imported.`}{' '}
          <Link to="/ledger">See history</Link>
        </p>
      )}

      {preview && (
        <>
          <h2>
            {file?.name}: {preview.counts.total} rows
          </h2>
          <p aria-live="polite">
            {preview.counts.valid} ready · {preview.counts.invalid} will not import ·{' '}
            {preview.counts.unchanged} already imported
            {preview.counts.conflict > 0 && ` · ${preview.counts.conflict} changed`}
            {preview.counts.review > 0 && ` · ${preview.counts.review} to check`}
          </p>
          <table className="plain ledger-table">
            <thead>
              <tr>
                <th scope="col">Import</th>
                <th scope="col">Line</th>
                <th scope="col">Row</th>
                <th scope="col">Date</th>
                <th scope="col">What</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {preview.rows.map((r) => {
                const can = r.status === 'valid' || r.status === 'review';
                return (
                  <tr
                    key={`${r.line}-${r.external_id}`}
                    className={r.status === 'invalid' ? 'refused' : undefined}
                  >
                    <td data-label="Import">
                      {r.status === 'review' ? (
                        // Not an ordinary selection: importing it needs the decision below.
                        <input
                          type="checkbox"
                          aria-label={`Import ${r.external_id}`}
                          checked={selected.has(r.external_id)}
                          disabled={!confirmed[r.external_id]}
                          onChange={() => toggle(r.external_id)}
                        />
                      ) : can ? (
                        <input
                          type="checkbox"
                          aria-label={`Import ${r.external_id}`}
                          checked={selected.has(r.external_id)}
                          onChange={() => toggle(r.external_id)}
                        />
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td data-label="Line">{r.line}</td>
                    <td data-label="Row">{r.external_id}</td>
                    <td data-label="Date">
                      {r.date ? showDate(r.date) : <span className="muted">Date unknown</span>}
                    </td>
                    <td data-label="What">
                      {r.kind ? (KIND_LABEL[r.kind as keyof typeof KIND_LABEL] ?? r.kind) : '—'}
                      {r.label && `: ${r.label}`}
                      {r.organization && <span className="muted small"> · {r.organization}</span>}
                    </td>
                    <td data-label="Status">
                      <span
                        className={`badge ${r.status === 'valid' || r.status === 'unchanged' ? 'connected' : 'missing'}`}
                      >
                        {STATUS_LABEL[r.status]}
                      </span>
                      {[...r.issues, ...r.warnings].map((i) => (
                        <div key={`${i.field}-${i.code}`} className="small">
                          {i.field}: {i.message}
                        </div>
                      ))}
                      {r.status === 'review' && r.duplicate_of && (
                        <label className="inline small">
                          <input
                            type="checkbox"
                            checked={confirmed[r.external_id] === r.duplicate_of.match}
                            onChange={(e) => confirmDifferent(r, e.target.checked)}
                          />{' '}
                          {`${r.external_id} is a different application: import it anyway`}
                        </label>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="row">
            <button
              type="button"
              className="primary"
              disabled={busy || selected.size === 0}
              onClick={onImport}
            >
              Import {selected.size} selected {selected.size === 1 ? 'row' : 'rows'}
            </button>
            <button
              type="button"
              onClick={() => {
                setPreview(null);
                setFile(null);
              }}
            >
              Cancel
            </button>
          </div>
        </>
      )}
    </section>
  );
}
