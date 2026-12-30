import { addDays } from '@wma/shared';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage } from '../../api';
import { reportsApi, type Dashboard } from './api';
import { showDay, showRange, todayIn } from './period';

const STATE_LABEL: Record<string, string> = {
  overdue: 'Overdue',
  due: 'Due today',
  upcoming: 'Coming up',
  later: 'Later',
  snoozed: 'Snoozed',
  done: 'Done',
};

const KIND_LABEL: Record<string, string> = {
  filing: 'Filing',
  payment_request: 'Payment request',
  documentation: 'Records',
  retention: 'Keeping records',
  other: 'Other',
};

/**
 * Reminders you entered and the state of recent weeks. Nothing here is fetched from an agency:
 * dates and requirements are exactly what you typed. Re-checks when the local date changes.
 */
export function DashboardPanel() {
  const [data, setData] = useState<Dashboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [day, setDay] = useState(todayIn);

  const load = useCallback(async () => {
    try {
      setData(await reportsApi.dashboard());
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load, day]);
  useEffect(() => {
    const t = setInterval(() => {
      const now = todayIn();
      setDay((d) => (d === now ? d : now));
    }, 60_000);
    const onFocus = () => setDay(todayIn());
    window.addEventListener('focus', onFocus);
    return () => {
      clearInterval(t);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  async function act(id: string, body: { acknowledge?: boolean; snooze_until?: string | null }) {
    try {
      await reportsApi.updateReminder(id, body);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  const open = data?.reminders.filter((r) => r.state !== 'done') ?? [];
  return (
    <section className="card stack" aria-labelledby="dash-heading">
      <h2 id="dash-heading">This week</h2>
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
      {data && (
        <ul className="rows">
          {data.weeks.map((w) => (
            <li key={w.week_start}>
              <Link to={`/reports/weekly?period=custom&start=${w.week_start}&end=${w.week_end}`}>
                {w.in_progress ? 'Current week' : 'Last week'} (
                {showRange(w.week_start, w.week_end)})
              </Link>
              : {w.done} {w.done === 1 ? 'activity' : 'activities'}
              {w.requirement.status === 'value' && <> · you entered {w.requirement.value}</>}
              {w.incomplete && !w.in_progress && (
                <span className="badge missing"> Fewer than that</span>
              )}
            </li>
          ))}
        </ul>
      )}
      <h3>Reminders</h3>
      {data && open.length === 0 && <p className="muted">No open reminders.</p>}
      {open.length > 0 && (
        <ul className="rows" aria-label="Reminders">
          {open.map((r) => (
            <li key={r.id} className={`reminder ${r.state}`}>
              <strong>{STATE_LABEL[r.state]}</strong> · {KIND_LABEL[r.kind] ?? r.kind}: {r.title} ·{' '}
              {showDay(r.due_date)}
              {r.snoozed_until && (
                <span className="muted small"> (snoozed to {showDay(r.snoozed_until)})</span>
              )}{' '}
              <button type="button" onClick={() => act(r.id, { acknowledge: true })}>
                Done
              </button>{' '}
              <button
                type="button"
                onClick={() => act(r.id, { snooze_until: addDays(data!.today, 1) })}
              >
                Snooze a day
              </button>
            </li>
          ))}
        </ul>
      )}
      <ReminderForm onSaved={load} />
    </section>
  );
}

function ReminderForm({ onSaved }: { onSaved: () => void }) {
  const [kind, setKind] = useState('filing');
  const [title, setTitle] = useState('');
  const [due, setDue] = useState(todayIn);
  const [error, setError] = useState<string | null>(null);
  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      await reportsApi.addReminder({ kind: kind as never, title, due_date: due, note: null });
      setTitle('');
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  return (
    <details>
      <summary>Add a reminder</summary>
      <form onSubmit={onSubmit} className="row">
        <div className="field">
          <label htmlFor="rem-kind">Kind</label>
          <select id="rem-kind" value={kind} onChange={(e) => setKind(e.target.value)}>
            {Object.entries(KIND_LABEL).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        </div>
        <div className="field grow">
          <label htmlFor="rem-title">What</label>
          <input
            id="rem-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
            maxLength={200}
          />
        </div>
        <div className="field">
          <label htmlFor="rem-due">Date</label>
          <input
            id="rem-due"
            type="date"
            value={due}
            onChange={(e) => setDue(e.target.value)}
            required
          />
        </div>
        <button type="submit">Add</button>
        {error && <p className="field-error">{error}</p>}
      </form>
      <p className="muted small">Dates are what you enter; WoMA never looks them up.</p>
    </details>
  );
}
