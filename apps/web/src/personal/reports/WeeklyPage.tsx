import { weekStart } from '@wma/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { errorMessage } from '../../api';
import { KIND_LABEL, RESULT_LABEL } from '../ledger/labels';
import { reportsApi, type LogCandidate, type Requirement } from './api';
import {
  newKey,
  PeriodFields,
  presetRange,
  ReportsNav,
  showDay,
  todayIn,
  type PresetId,
} from './period';

const STATE_TEXT: Record<LogCandidate['state'], string> = {
  selectable: '',
  needs_review: 'Not recorded as done by you: tick it if it belongs in the log',
  not_an_action: 'Not a work-search action',
};

/** Any period. What you did in it is in the log, unless you take something out. */
export function WeeklyPage() {
  const [params, setParams] = useSearchParams();
  const today = todayIn();
  const preset = (params.get('period') as PresetId) ?? 'this_week';
  const fallback = presetRange(preset, today) ?? presetRange('this_week', today)!;
  const start = params.get('start') ?? fallback.start;
  const end = params.get('end') ?? fallback.end;
  const valid = !!start && !!end && start <= end;
  const [data, setData] = useState<Awaited<ReturnType<typeof reportsApi.log>> | null>(null);
  const [requirements, setRequirements] = useState<Requirement[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** What the file just downloaded still lacks. Null until there is one. */
  const [blank, setBlank] = useState<string[] | null>(null);
  // The name of the profile, until another one is typed.
  const [typed, setTyped] = useState<string | null>(null);
  const claimant = typed ?? data?.claimant_name ?? '';
  /** Only what was ticked or unticked by hand. */
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const listed = (c: LogCandidate) =>
    c.state === 'selectable'
      ? (ticks[c.activity_id] ?? true)
      : c.state === 'needs_review' && !!ticks[c.activity_id];

  const load = useCallback(async () => {
    if (!valid) return setData(null);
    try {
      const [w, q] = await Promise.all([reportsApi.log(start, end), reportsApi.requirements()]);
      setData(w);
      setRequirements(q.requirements);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, [start, end, valid]);
  useEffect(() => {
    void load();
  }, [load]);

  async function download() {
    setBusy(true);
    setBlank(null);
    setError(null);
    const of = (state: LogCandidate['state'], on: boolean) =>
      data!.candidates.filter((c) => c.state === state && listed(c) === on);
    try {
      const view = await reportsApi.create({
        version: 1,
        request_key: newKey(),
        type: 'weekly',
        start,
        end,
        zone: 'America/Chicago',
        claimant_name: claimant.trim() || null,
        leave_out: of('selectable', false).map((c) => c.activity_id),
        reviewed: of('needs_review', true).map((c) => c.activity_id),
      });
      await reportsApi.download(view.id, { format: 'pdf' });
      setBlank(view.data.warnings.map((w) => w.message));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  const count = data?.candidates.filter(listed).length ?? 0;
  const req = data?.requirement;
  return (
    <section className="stack reports">
      <h1>Reports</h1>
      <ReportsNav />
      <h2>Work-search log</h2>
      <p className="muted">
        Everything you did in these dates to find work. Untick what should not be in the log. It
        never says whether you met a requirement.
      </p>
      <PeriodFields
        preset={preset}
        start={start}
        end={end}
        today={today}
        onChange={(v) =>
          setParams({ period: v.preset, start: v.start, end: v.end }, { replace: true })
        }
      />
      {error && (
        <p role="alert" className="banner error">
          {error}
        </p>
      )}
      <p className="banner">
        In the log: <strong>{count}</strong>
        {req?.status === 'value' && (
          <>
            {' '}
            · Number you entered: <strong>{req.value}</strong> per week
          </>
        )}
        {req?.status === 'exempt' && <> · You marked this period exempt</>}
        {req?.status === 'varies' && <> · The number you entered differs from week to week</>}
        {(req?.status === 'unknown' || req?.status === 'none') && <> · Required number: unknown</>}
      </p>
      {data && data.candidates.length === 0 && (
        <p className="muted">
          Nothing is recorded in this period. <Link to="/ledger/new">Record an activity</Link>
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
            </tr>
          </thead>
          <tbody>
            {data.candidates.map((c) => (
              <tr key={c.activity_id}>
                <td data-label="In the log">
                  {c.state === 'selectable' || c.state === 'needs_review' ? (
                    <input
                      type="checkbox"
                      aria-label={`Include ${KIND_LABEL[c.kind] ?? c.kind}: ${c.organization ?? ''}`}
                      checked={listed(c)}
                      disabled={busy}
                      onChange={(e) => setTicks({ ...ticks, [c.activity_id]: e.target.checked })}
                    />
                  ) : (
                    <span className="muted">—</span>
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
                  {STATE_TEXT[c.state] && <div className="muted small">{STATE_TEXT[c.state]}</div>}
                </td>
                <td data-label="Employer · role">
                  {c.organization ?? '—'}
                  {c.title && <span className="muted small"> · {c.title}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="card stack">
        <div className="field">
          <label htmlFor="claimant">Your name, as the log prints it</label>
          <input
            id="claimant"
            value={claimant}
            onChange={(e) => setTyped(e.target.value)}
            autoComplete="name"
          />
          <p className="muted small">
            From your profile. The PDF has a box for your Social Security number: fill it in there
            and save the file. WoMA never has it.
          </p>
        </div>
        <button
          type="button"
          className="primary"
          onClick={() => void download()}
          disabled={busy || !data}
        >
          {busy ? 'Preparing…' : 'Download PDF'}
        </button>
        {blank && (
          <div role="status" className="banner ok">
            Downloaded.
            {blank.length > 0 && (
              <ul className="rows">
                {blank.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      {valid && (
        <RequirementEditor week={weekStart(start)} requirements={requirements} onSaved={load} />
      )}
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
      <summary>Number of searches you were told to make (optional)</summary>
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
