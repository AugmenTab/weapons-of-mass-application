import type { DownloadFormat } from '@wma/shared';
import { useState } from 'react';
import { ApiError, errorMessage } from '../../api';
import { reportsApi, type ReportView } from './api';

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
 * Each button draws its file from the report and hands it to the browser. A ZIP can carry evidence
 * files, chosen one by one; none is chosen beforehand.
 */
export function DownloadPanel({ view }: { view: ReportView }) {
  const d = view.data;
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [acceptIncomplete, setAcceptIncomplete] = useState(false);
  const [busy, setBusy] = useState<DownloadFormat | null>(null);
  const [error, setError] = useState<string | null>(null);
  const rowLabel = (rowId: string) => {
    const r = d.rows.find((x) => x.row_id === rowId);
    return r ? `${r.organization ?? '—'} · ${r.date}` : rowId;
  };

  async function onDownload(format: DownloadFormat) {
    setBusy(format);
    setError(null);
    try {
      await reportsApi.download(view.id, {
        format,
        evidence_link_ids: format === 'zip' ? [...picked] : [],
        accept_incomplete: acceptIncomplete,
      });
    } catch (e) {
      setError(
        e instanceof ApiError && e.code === 'evidence_changed'
          ? `${e.message} Prepare a fresh revision and choose again.`
          : errorMessage(e),
      );
    } finally {
      setBusy(null);
    }
  }
  const button = (format: DownloadFormat) => (
    <button
      type="button"
      className={format === 'pdf' ? 'primary' : undefined}
      disabled={busy !== null || (d.incomplete && !acceptIncomplete)}
      onClick={() => void onDownload(format)}
    >
      {busy === format ? 'Preparing…' : `Download ${format.toUpperCase()}`}
    </button>
  );

  return (
    <section className="card stack" aria-labelledby="download-h">
      <h3 id="download-h">Download</h3>
      {d.incomplete && (
        <label className="inline">
          <input
            type="checkbox"
            checked={acceptIncomplete}
            onChange={(e) => setAcceptIncomplete(e.target.checked)}
          />
          This report is incomplete ({d.warnings.map((w) => w.message).join(' ')}). Download it
          labeled as a draft with these omissions listed. A CSV has rows only: it carries no draft
          label or omissions.
        </label>
      )}
      <div className="row">
        {button('pdf')}
        {view.type !== 'weekly' && button('csv')}
        {view.type !== 'weekly' && button('json')}
      </div>
      {view.type !== 'weekly' && (
        <details>
          <summary>With receipts or other files (ZIP)</summary>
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
                {!e.available && (
                  <span className="badge missing">File missing: cannot include</span>
                )}
              </label>
            ))}
            <p className="muted small">
              The ZIP holds the PDF, CSV and JSON beside them. Files are included exactly as stored;
              nothing inside them is scrubbed. Prefer a redacted copy where you made one. Choosing
              one copy never includes the other.
            </p>
          </fieldset>
          {button('zip')}
        </details>
      )}
      {error && (
        <p role="alert" className="banner error">
          {error}
        </p>
      )}
    </section>
  );
}
