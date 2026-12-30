import { addDays, weekStart } from '@wma/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { errorMessage } from '../../api';
import { KIND_LABEL, MODE_LABEL, RESULT_LABEL } from '../ledger/labels';
import { reportsApi, type Requirement, type WeekCandidate } from './api';
import { newKey, ReportsNav, showDay, showRange, todayIn } from './period';

const STATE_TEXT: Record<WeekCandidate['state'], string> = {
  selectable: '',
  needs_review: 'Assisted: review it individually to select',
  not_creditable: 'Autonomous or unknown: kept out of the log',
  not_an_action: 'Not a work-search action',
  outside_week: 'Now dated outside this week',
};

export function WeeklyPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const today = todayIn();
  const week = params.get('week') ?? addDays(weekStart(today), -7);
  const [data, setData] = useState<{
    candidates: WeekCandidate[];
    requirement: { status: string; value: number | null };
    claimant_name?: string | null;
  } | null>(null);
  const [requirements, setRequirements] = useState<Requirement[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // The name of the profile, until another one is typed.
  const [typed, setClaimant] = useState<string | null>(null);
  const claimant = typed ?? data?.claimant_name ?? '';
  const [reviewed, setReviewed] = useState<Record<string, boolean>>({});

  const load = useCallback(async () => {
    try {
      const [w, q] = await Promise.all([reportsApi.week(week), reportsApi.requirements()]);
      setData(w);
      setRequirements(q.requirements);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [week]);
  useEffect(() => {
    void load();
  }, [load]);

  const go = (w: string) => setParams({ week: w }, { replace: false });

  async function toggle(c: WeekCandidate) {
    setBusy(c.activity_id);
    setError(null);
    const deselect = c.selected && !c.stale;
    // Show the choice at once; the reload below confirms it (or the error restores it).
    setData((d) =>
      d
        ? {
            ...d,
            candidates: d.candidates.map((x) =>
              x.activity_id === c.activity_id ? { ...x, selected: !deselect, stale: false } : x,
            ),
          }
        : d,
    );
    try {
      if (deselect) await reportsApi.deselect(week, c.activity_id);
      else
        await reportsApi.select({
          week_start: week,
          activity_id: c.activity_id,
          revision: c.revision,
          reviewed_assisted: c.mode === 'assisted' ? !!reviewed[c.activity_id] : false,
        });
      await load();
    } catch (e) {
      setError(errorMessage(e));
      await load();
    } finally {
      setBusy(null);
    }
  }

  async function prepare() {
    setBusy('prepare');
    setError(null);
    try {
      const view = await reportsApi.create({
        version: 1,
        request_key: newKey(),
        type: 'weekly',
        start: week,
        end: addDays(week, 6),
        zone: 'America/Chicago',
        period_label: 'week',
        claimant_name: claimant.trim() || null,
      });
      navigate(`/reports/view/${view.id}`);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  }

  const selected = data?.candidates.filter((c) => c.selected && !c.stale).length ?? 0;
  const req = data?.requirement;
  return (
    <section className="stack reports">
      <h1>Reports</h1>
      <ReportsNav />
      <h2>Weekly work-search log</h2>
      <p className="muted">
        Choose exactly which actions belong in this week&apos;s log. Nothing is selected for you,
        and the log never says whether a week meets any requirement.
      </p>
      <div className="row week-nav">
        <button type="button" onClick={() => go(addDays(week, -7))}>
          ← Previous week
        </button>
        <strong className="grow" aria-live="polite">
          Week of {showRange(week, addDays(week, 6))}
        </strong>
        <button type="button" onClick={() => go(addDays(week, 7))}>
          Next week →
        </button>
      </div>
      {error && (
        <p role="alert" className="banner error">
          {error}
        </p>
      )}
      <p className="banner">
        Selected: <strong>{selected}</strong>
        {req?.status === 'value' && (
          <>
            {' '}
            · Number you entered: <strong>{req.value}</strong>
            {req.value! > selected && <> · {req.value! - selected} more to reach it</>}
          </>
        )}
        {req?.status === 'unknown' && <> · Required number: unknown</>}
        {req?.status === 'exempt' && <> · You marked this week exempt</>}
        {req?.status === 'none' && <> · No required number entered</>}
      </p>
      {data && data.candidates.length === 0 && (
        <p className="muted">
          Nothing is recorded in this week. <Link to="/ledger/new">Record an activity</Link>
        </p>
      )}
      {data && data.candidates.length > 0 && (
        <table className="plain ledger-table">
          <thead>
            <tr>
              <th scope="col">In the log</th>
              <th scope="col">Date</th>
              <th scope="col">Action</th>
              <th scope="col">Employer · role</th>
              <th scope="col">Who did it</th>
            </tr>
          </thead>
          <tbody>
            {data.candidates.map((c) => {
              const can = c.state === 'selectable' || c.state === 'needs_review';
              return (
                <tr key={c.activity_id}>
                  <td data-label="In the log">
                    {can || c.selected ? (
                      <input
                        type="checkbox"
                        aria-label={`Include ${KIND_LABEL[c.kind] ?? c.kind}: ${c.organization ?? ''}`}
                        checked={c.selected && !c.stale}
                        disabled={
                          busy !== null ||
                          (c.state === 'needs_review' && !c.selected && !reviewed[c.activity_id])
                        }
                        onChange={() => toggle(c)}
                      />
                    ) : (
                      <span className="muted">—</span>
                    )}
                    {c.stale && (
                      <div>
                        <span className="badge missing">Changed since selected</span>{' '}
                        <button type="button" onClick={() => toggle(c)} disabled={busy !== null}>
                          Reconfirm
                        </button>
                      </div>
                    )}
                  </td>
                  <td data-label="Date">
                    {showDay(c.date)}
                    {c.time && <span className="muted small"> {c.time}</span>}
                  </td>
                  <td data-label="Action">
                    <Link to={`/ledger/activities/${c.activity_id}`}>
                      {KIND_LABEL[c.kind] ?? c.kind}
                    </Link>
                    {c.result && (
                      <span className="muted small"> · {RESULT_LABEL[c.result] ?? c.result}</span>
                    )}
                  </td>
                  <td data-label="Employer · role">
                    {c.organization ?? '—'}
                    {c.title && <span className="muted small"> · {c.title}</span>}
                  </td>
                  <td data-label="Who did it">
                    {MODE_LABEL[c.mode] ?? c.mode}
                    {STATE_TEXT[c.state] && (
                      <div className="muted small">{STATE_TEXT[c.state]}</div>
                    )}
                    {c.state === 'needs_review' && !c.selected && (
                      <label className="inline small">
                        <input
                          type="checkbox"
                          checked={!!reviewed[c.activity_id]}
                          onChange={(e) =>
                            setReviewed({ ...reviewed, [c.activity_id]: e.target.checked })
                          }
                        />
                        I reviewed this entry
                      </label>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="card stack">
        <div className="field">
          <label htmlFor="claimant">Your name, as the log prints it</label>
          <input
            id="claimant"
            value={claimant}
            onChange={(e) => setClaimant(e.target.value)}
            autoComplete="name"
          />
          <p className="muted small">
            From your profile, and printed as it stands here. ID numbers are never asked for; leave
            them for the printed form.
          </p>
        </div>
        <button type="button" className="primary" onClick={prepare} disabled={busy !== null}>
          Prepare this week&apos;s log
        </button>
      </div>
      <RequirementEditor week={week} requirements={requirements} onSaved={load} />
    </section>
  );
}

function RequirementEditor(props: {
  week: string;
  requirements: Requirement[];
  onSaved: () => void;
}) {
  const [status, setStatus] = useState<'value' | 'unknown' | 'exempt'>('value');
  const [value, setValue] = useState('');
  const [from, setFrom] = useState(props.week);
  const [until, setUntil] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setFrom(props.week), [props.week]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await reportsApi.addRequirement({
        effective_sunday: from,
        end_sunday: until || null,
        status,
        value: status === 'value' ? Number(value) : null,
        note: note.trim() || null,
      });
      setValue('');
      setNote('');
      props.onSaved();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <details className="card">
      <summary>Weekly requirement you were given (optional)</summary>
      <p className="muted small">
        Enter the number you were told, or mark it unknown or exempt. Later entries apply from their
        Sunday; earlier entries are kept as history.
      </p>
      <form onSubmit={onSubmit} className="ledger-form">
        <div className="row">
          <div className="field">
            <label htmlFor="req-status">Requirement</label>
            <select
              id="req-status"
              value={status}
              onChange={(e) => setStatus(e.target.value as never)}
            >
              <option value="value">A number of searches</option>
              <option value="unknown">Unknown</option>
              <option value="exempt">Exempt</option>
            </select>
          </div>
          {status === 'value' && (
            <div className="field">
              <label htmlFor="req-value">Number per week</label>
              <input
                id="req-value"
                type="number"
                min={0}
                max={50}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                required
              />
            </div>
          )}
          <div className="field">
            <label htmlFor="req-from">From the week of (Sunday)</label>
            <input
              id="req-from"
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="req-until">Until the week of (optional)</label>
            <input
              id="req-until"
              type="date"
              value={until}
              onChange={(e) => setUntil(e.target.value)}
            />
          </div>
        </div>
        <div className="field">
          <label htmlFor="req-note">Private note (never exported)</label>
          <input id="req-note" value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
        {error && (
          <p role="alert" className="field-error">
            {error}
          </p>
        )}
        <button type="submit">Save requirement</button>
      </form>
      {props.requirements.length > 0 && (
        <ul className="rows small">
          {props.requirements.map((q) => (
            <li key={q.id}>
              From {showDay(q.effective_sunday)}
              {q.end_sunday ? ` through the week of ${showDay(q.end_sunday)}` : ''}:{' '}
              {q.status === 'value' ? `${q.value} per week` : q.status}
              <span className="muted">
                {' '}
                · entered {new Date(q.created_at).toLocaleDateString()}
              </span>
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
