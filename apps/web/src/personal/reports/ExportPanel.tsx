import { useState } from 'react';
import { ApiError, errorMessage } from '../../api';
import { reportsApi, type ReportView } from './api';
import { newKey } from './period';

const LABEL: Record<string, string> = {
  receipt: 'Receipt',
  confirmation_page: 'Confirmation page',
  resume: 'Résumé',
  cover_letter: 'Cover letter',
  listing_snapshot: 'Listing snapshot',
  interview: 'Interview material',
  correspondence: 'Correspondence',
  other: 'Other file',
};

/**
 * Choose formats and, for a ZIP only, individual evidence files. The default is the minimal
 * export: files only, no attachments. What will be included is listed before anything is saved.
 */
export function ExportPanel({ view, onDone }: { view: ReportView; onDone: () => void }) {
  const d = view.data;
  const [formats, setFormats] = useState<Record<'pdf' | 'csv' | 'json', boolean>>({
    pdf: true,
    csv: false,
    json: false,
  });
  const [zip, setZip] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [acceptIncomplete, setAcceptIncomplete] = useState(false);
  const [requestKey, setRequestKey] = useState(newKey);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const chosen = (Object.keys(formats) as Array<'pdf' | 'csv' | 'json'>).filter((f) => formats[f]);
  const rowLabel = (rowId: string) => {
    const r = d.rows.find((x) => x.row_id === rowId);
    return r ? `${r.organization ?? '—'} · ${r.date}` : rowId;
  };

  async function onExport() {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const r = await reportsApi.exportFiles(view.id, {
        request_key: requestKey,
        formats: chosen,
        zip,
        evidence_link_ids: zip ? [...picked] : [],
        accept_incomplete: acceptIncomplete,
      });
      setDone(`Saved ${r.files.length} file${r.files.length === 1 ? '' : 's'}.`);
      setRequestKey(newKey());
      onDone();
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === 'evidence_changed'
          ? `${e.message} Prepare a fresh revision and choose again.`
          : errorMessage(e),
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card stack" aria-labelledby="export-h">
      <h3 id="export-h">Export</h3>
      <fieldset className="field">
        <legend>Files</legend>
        <div className="row">
          {(['pdf', 'csv', 'json'] as const).map((f) => (
            <label key={f} className="inline">
              <input
                type="checkbox"
                checked={formats[f]}
                onChange={(e) => setFormats({ ...formats, [f]: e.target.checked })}
              />
              {f.toUpperCase()}
            </label>
          ))}
          <label className="inline">
            <input type="checkbox" checked={zip} onChange={(e) => setZip(e.target.checked)} />
            Bundle in a ZIP
          </label>
        </div>
      </fieldset>
      {zip && (
        <fieldset className="field">
          <legend>Evidence to include (none by default)</legend>
          {d.evidence.length === 0 && <p className="muted">This report has no linked files.</p>}
          {d.evidence.map((e) => (
            <label key={e.link_id} className="inline evidence-choice">
              <input
                type="checkbox"
                disabled={!e.available}
                checked={picked.has(e.link_id)}
                onChange={(ev) => {
                  const next = new Set(picked);
                  if (ev.target.checked) next.add(e.link_id);
                  else next.delete(e.link_id);
                  setPicked(next);
                }}
              />
              {LABEL[e.label] ?? e.label}
              {e.redacted_copy ? ' (redacted copy)' : ''} for {rowLabel(e.row_id)}
              {!e.available && <span className="badge missing">File missing: cannot include</span>}
            </label>
          ))}
          <p className="muted small">
            Files are included exactly as stored; nothing inside them is scrubbed. Prefer a redacted
            copy where you made one. Choosing one copy never includes the other.
          </p>
        </fieldset>
      )}
      <div className="banner" aria-live="polite">
        Will save: {chosen.map((f) => f.toUpperCase()).join(', ') || 'nothing yet'}
        {zip ? `, in one ZIP with ${picked.size} evidence file${picked.size === 1 ? '' : 's'}` : ''}
        . Private notes, internal ids and other scopes are never included.
      </div>
      {d.incomplete && (
        <label className="inline">
          <input
            type="checkbox"
            checked={acceptIncomplete}
            onChange={(e) => setAcceptIncomplete(e.target.checked)}
          />
          This report is incomplete ({d.warnings.map((w) => w.message).join(' ')}). Export it
          labeled as a draft with these omissions listed.
          {chosen.includes('csv') &&
            (zip
              ? ' The CSV itself has rows only; the ZIP manifest lists the omissions.'
              : ' The CSV has rows only: it carries no draft label or omissions.')}
        </label>
      )}
      {error && (
        <p role="alert" className="banner error">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="banner ok">
          {done}
        </p>
      )}
      <button
        type="button"
        className="primary"
        disabled={busy || chosen.length === 0 || (d.incomplete && !acceptIncomplete)}
        onClick={onExport}
      >
        {busy ? 'Saving…' : 'Save export'}
      </button>
    </section>
  );
}
