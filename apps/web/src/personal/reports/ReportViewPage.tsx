import { CATEGORY_LABEL, type EmploymentMetrics, type ReportRow } from '@wma/shared';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { errorMessage } from '../../api';
import { KIND_LABEL, METHOD_LABEL, MODE_LABEL, RESULT_LABEL } from '../ledger/labels';
import { fileUrl, reportsApi, type ReportView } from './api';
import { ExportPanel } from './ExportPanel';
import { newKey, ReportsNav, showDay, showRange } from './period';

export const TYPE_TITLE: Record<string, string> = {
  employment: 'Employment history',
  weekly: 'Weekly work-search log',
  commercial: 'Commercial history (private)',
};

const METRICS: Array<[keyof EmploymentMetrics, string]> = [
  ['submitted', 'Applications submitted'],
  ['primary', '· primary'],
  ['supplemental', '· supplemental'],
  ['personal', '· by me'],
  ['assisted', '· assisted'],
  ['autonomous', '· autonomous'],
  ['unknown_mode', '· unknown who'],
  ['with_receipt', 'With an accessible receipt'],
  ['confirmations', 'Confirmations received'],
  ['interviews', 'Interviews completed'],
  ['invitations', 'Interview invitations'],
  ['employer_contacts', 'Employer contacts'],
  ['job_fairs', 'Job fairs'],
  ['other_actions', 'Other actions'],
  ['failed', 'Failed attempts'],
  ['unconfirmed', 'Unconfirmed attempts'],
  ['rejections', 'Rejections'],
  ['offers', 'Offers'],
  ['withdrawals', 'Withdrawals'],
  ['hired', 'Hired'],
];

function RowsTable(props: { rows: ReportRow[]; commercial?: boolean; caption: ReactNode }) {
  return (
    <table className="plain ledger-table">
      <caption className="sr-only">{props.caption}</caption>
      <thead>
        <tr>
          <th scope="col">Date</th>
          <th scope="col">{props.commercial ? 'Counterparty' : 'Employer'}</th>
          <th scope="col">{props.commercial ? 'Opportunity' : 'Role'}</th>
          <th scope="col">Action</th>
          {!props.commercial && <th scope="col">Method</th>}
          <th scope="col">Result</th>
          <th scope="col">{props.commercial ? 'Terms' : 'Evidence'}</th>
          {!props.commercial && <th scope="col">Who did it</th>}
        </tr>
      </thead>
      <tbody>
        {props.rows.map((r) => (
          <tr key={r.row_id}>
            <td data-label="Date">
              {r.date ? showDay(r.date) : 'Date unknown'}
              {r.time ? (
                <span className="muted small"> {r.time}</span>
              ) : r.date ? (
                <span className="muted small"> time unknown</span>
              ) : null}
            </td>
            <td data-label={props.commercial ? 'Counterparty' : 'Employer'}>
              {r.organization ?? '—'}
            </td>
            <td data-label={props.commercial ? 'Opportunity' : 'Role'}>{r.title ?? '—'}</td>
            <td data-label="Action">
              <Link to={`/ledger/activities/${r.activity_id}`}>
                {CATEGORY_LABEL[r.category] ?? KIND_LABEL[r.kind] ?? r.kind}
              </Link>
            </td>
            {!props.commercial && <td data-label="Method">{METHOD_LABEL[r.method] ?? r.method}</td>}
            <td data-label="Result">{r.result ? (RESULT_LABEL[r.result] ?? r.result) : '—'}</td>
            <td data-label={props.commercial ? 'Terms' : 'Evidence'}>
              {props.commercial ? (
                r.terms ? (
                  `${r.terms.amount} ${r.terms.currency} ${r.terms.basis.replace('_', ' ')}`
                ) : (
                  <span className="muted">Hidden or none</span>
                )
              ) : r.receipt === 'available' ? (
                <span className="badge connected">Receipt</span>
              ) : r.receipt === 'unavailable' ? (
                <span className="badge missing">Receipt file missing</span>
              ) : r.evidence_count ? (
                <span className="badge">
                  {r.evidence_count} file{r.evidence_count > 1 ? 's' : ''}
                </span>
              ) : (
                <span className="muted">None</span>
              )}
            </td>
            {!props.commercial && (
              <td data-label="Who did it">
                {MODE_LABEL[r.mode] ?? r.mode}
                {r.variant === 'supplemental' && (
                  <span className="muted small"> · supplemental</span>
                )}
              </td>
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function ReportViewPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const [view, setView] = useState<ReportView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setView(await reportsApi.get(id!));
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  if (error && !view) {
    return (
      <section className="stack reports">
        <ReportsNav />
        <p role="alert" className="banner error">
          {error}
        </p>
      </section>
    );
  }
  if (!view) return <p className="muted">Loading…</p>;
  const d = view.data;

  async function regenerate() {
    setBusy(true);
    try {
      const next = await reportsApi.regenerate(view!.id, newKey());
      navigate(`/reports/view/${next.id}`);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const latest = view.revisions[view.revisions.length - 1]!;
  return (
    <section className="stack reports">
      <h1>Reports</h1>
      <ReportsNav />
      <div className="row">
        <h2 className="grow">
          {TYPE_TITLE[view.type]}: {showRange(d.range.start, d.range.end)}
        </h2>
        <span className="muted">
          Revision {view.revision} of {view.revisions.length} · frozen{' '}
          {new Date(view.generated_at).toLocaleString()}
        </span>
      </div>
      {view.revisions.length > 1 && (
        <nav aria-label="Revisions" className="row small">
          {view.revisions.map((r) =>
            r.id === view.id ? (
              <strong key={r.id}>Revision {r.revision}</strong>
            ) : (
              <Link key={r.id} to={`/reports/view/${r.id}`}>
                Revision {r.revision}
              </Link>
            ),
          )}
        </nav>
      )}
      {error && (
        <p role="alert" className="banner error">
          {error}
        </p>
      )}
      {view.live_changed && (
        <div className="banner" role="status">
          Records changed after this report was frozen. It stays exactly as it was.{' '}
          {latest.id === view.id ? (
            <button type="button" onClick={regenerate} disabled={busy}>
              Prepare revision {view.revisions.length + 1}
            </button>
          ) : (
            <Link to={`/reports/view/${latest.id}`}>See the latest revision</Link>
          )}
        </div>
      )}
      {d.warnings.length > 0 && (
        <ul className="rows warnings" aria-label="Warnings">
          {d.warnings.map((w, i) => (
            <li key={i} className="banner">
              {w.message}
            </li>
          ))}
        </ul>
      )}

      {d.employment && (
        <table className="plain metrics">
          <caption>Counts by activity date</caption>
          <thead>
            <tr>
              <th scope="col">Measure</th>
              {d.weeks.map((w) => (
                <th scope="col" key={w.week_start}>
                  {showRange(w.slice_start, w.slice_end)}
                  {w.partial && <span className="muted small"> (partial week)</span>}
                </th>
              ))}
              <th scope="col">Whole period</th>
            </tr>
          </thead>
          <tbody>
            {METRICS.map(([k, label]) => (
              <tr key={k}>
                <th scope="row">{label}</th>
                {d.weeks.map((w) => (
                  <td key={w.week_start}>{w.metrics?.[k] ?? 0}</td>
                ))}
                <td>
                  <strong>{d.employment![k]}</strong>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {view.type === 'weekly' && (
        <table className="plain metrics">
          <caption>Selected actions per week</caption>
          <thead>
            <tr>
              <th scope="col">Week</th>
              <th scope="col">Selected</th>
              <th scope="col">Number you entered</th>
              <th scope="col">Difference</th>
            </tr>
          </thead>
          <tbody>
            {d.weeks.map((w) => (
              <tr key={w.week_start}>
                <th scope="row">
                  {showRange(w.week_start, w.week_end)}
                  {w.partial && (
                    <span className="muted small">
                      {' '}
                      (partial: {showRange(w.slice_start, w.slice_end)})
                    </span>
                  )}
                </th>
                <td>{w.selected}</td>
                <td>
                  {w.requirement?.status === 'value'
                    ? w.requirement.value
                    : w.requirement?.status === 'exempt'
                      ? 'Exempt'
                      : 'Unknown'}
                </td>
                <td>{w.difference ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {d.commercial && (
        <div className="card">
          <p>
            <strong>{d.commercial.events}</strong> events across{' '}
            <strong>{d.commercial.opportunities}</strong> opportunities.
          </p>
          <ul className="rows">
            {Object.entries(d.commercial.by_category).map(([k, n]) => (
              <li key={k}>
                {CATEGORY_LABEL[k] ?? k}: {n}
              </li>
            ))}
          </ul>
          {d.commercial.payments_by_currency && (
            <p>
              Payment observations by currency (never added across currencies):{' '}
              {Object.entries(d.commercial.payments_by_currency).length
                ? Object.entries(d.commercial.payments_by_currency)
                    .map(([c, a]) => `${a} ${c}`)
                    .join(' · ')
                : 'none'}
            </p>
          )}
        </div>
      )}

      <h3>{view.type === 'weekly' ? 'Actions in this log' : 'Activities'}</h3>
      {d.rows.length ? (
        <RowsTable
          rows={d.rows}
          commercial={view.type === 'commercial'}
          caption="Activities in this report"
        />
      ) : (
        <p className="muted">None.</p>
      )}

      {d.undated.length > 0 && (
        <details className="card">
          <summary>Undated ({d.undated.length}): not in any dated total</summary>
          <ul className="rows">
            {d.undated.map((r) => (
              <li key={r.row_id}>
                <Link to={`/ledger/activities/${r.activity_id}`}>
                  {r.organization ?? '—'} · {r.title ?? KIND_LABEL[r.kind]}
                </Link>{' '}
                <span className="muted small">Add the date if you can find it.</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {d.later.length > 0 && (
        <details className="card">
          <summary>Later, outside this period (not counted here)</summary>
          <RowsTable rows={d.later} caption="Later activity" />
        </details>
      )}
      {d.excluded.length > 0 && (
        <details className="card">
          <summary>Not in this log, and why (private)</summary>
          <ul className="rows">
            {d.excluded.map((x) => (
              <li key={x.reason}>
                {x.reason}: {x.count}
              </li>
            ))}
          </ul>
        </details>
      )}

      <ExportPanel view={view} onDone={load} />

      {view.files.length > 0 && (
        <section className="card" aria-labelledby="files-h">
          <h3 id="files-h">Saved files</h3>
          <ul className="rows">
            {view.files.map((f) => (
              <li key={f.id}>
                <a href={fileUrl(f.id)} download>
                  {f.file_name}
                </a>{' '}
                <span className="muted small">
                  {f.format.toUpperCase()} · {Math.max(1, Math.round(f.byte_count / 1024))} KB ·
                  SHA-256 {f.sha256.slice(0, 12)}…
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <NotesForm view={view} onSaved={setView} />
    </section>
  );
}

function NotesForm(props: { view: ReportView; onSaved: (v: ReportView) => void }) {
  const [filing, setFiling] = useState(props.view.filing_date ?? '');
  const [hold, setHold] = useState(props.view.hold);
  const [error, setError] = useState<string | null>(null);
  return (
    <details className="card">
      <summary>Keeping this report</summary>
      <p className="muted small">{props.view.retention.reason}</p>
      {props.view.retention.suggested_review_after && (
        <p>Earliest suggested review: {showDay(props.view.retention.suggested_review_after)}</p>
      )}
      <div className="row">
        <div className="field">
          <label htmlFor="filing">Filing date (optional)</label>
          <input
            id="filing"
            type="date"
            value={filing}
            onChange={(e) => setFiling(e.target.value)}
          />
        </div>
        <label className="inline">
          <input type="checkbox" checked={hold} onChange={(e) => setHold(e.target.checked)} />
          Keep: appeal, hold or open question
        </label>
        <button
          type="button"
          onClick={async () => {
            try {
              props.onSaved(
                await reportsApi.notes(props.view.id, { filing_date: filing || null, hold }),
              );
            } catch (e) {
              setError(errorMessage(e));
            }
          }}
        >
          Save
        </button>
      </div>
      {error && <p className="field-error">{error}</p>}
    </details>
  );
}

export function SavedPage() {
  const [items, setItems] = useState<Awaited<ReturnType<typeof reportsApi.list>>['reports'] | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    reportsApi.list().then(
      (r) => setItems(r.reports),
      (e) => setError(errorMessage(e)),
    );
  }, []);
  return (
    <section className="stack reports">
      <h1>Reports</h1>
      <ReportsNav />
      <h2>Saved reports and exports</h2>
      {error && (
        <p role="alert" className="banner error">
          {error}
        </p>
      )}
      {items && items.length === 0 && <p className="muted">No reports yet.</p>}
      {items && items.length > 0 && (
        <table className="plain ledger-table">
          <thead>
            <tr>
              <th scope="col">Report</th>
              <th scope="col">Period</th>
              <th scope="col">Revision</th>
              <th scope="col">Frozen</th>
              <th scope="col">Files</th>
            </tr>
          </thead>
          <tbody>
            {items.map((s) => (
              <tr key={s.id}>
                <td data-label="Report">
                  <Link to={`/reports/view/${s.id}`}>{TYPE_TITLE[s.type] ?? s.type}</Link>
                </td>
                <td data-label="Period">{showRange(s.range.start, s.range.end)}</td>
                <td data-label="Revision">
                  {s.revision}
                  {!s.latest_in_chain && <span className="muted small"> (newer exists)</span>}
                </td>
                <td data-label="Frozen">{new Date(s.generated_at).toLocaleString()}</td>
                <td data-label="Files">
                  {s.file_count || <span className="muted">Preview only</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
