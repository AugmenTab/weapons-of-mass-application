import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage } from '../api';
import { personalApi, type LocalStatus } from './api';
import { usePersonalSession } from './PersonalLayout';
import { DashboardPanel } from './reports/DashboardPanel';

const label = (v: string) =>
  v === 'ok' ? 'OK' : v === 'not_configured' ? 'Not configured' : 'Unavailable';

/** What may happen without the owner, as it was when the page was opened. */
function AutomationCard({ now }: { now: LocalStatus['automation'] }) {
  const word = (on: boolean) => (on ? (now!.stop ? 'On, but held by stop' : 'On') : 'Off');
  return (
    <section className="card" aria-labelledby="automation-heading">
      <h2 id="automation-heading">Runs beside this app</h2>
      {now ? (
        <dl className="facts">
          <dt>Stop</dt>
          <dd>{now.stop ? 'On: nothing is read or sent' : 'Off'}</dd>
          <dt>Reads job sources on a schedule</dt>
          <dd>{word(now.discovery)}</dd>
          <dt>Searches LinkedIn and Indeed on a schedule</dt>
          <dd>
            {word(now.search)}. See <Link to="/openings">Openings</Link>
          </dd>
          <dt>Applies on a schedule</dt>
          <dd>
            {word(now.applications)}
            {now.applications && !now.stop && (
              <>
                . It sends what your standing permission covers; see{' '}
                <Link to="/applications">Applications</Link>
              </>
            )}
          </dd>
        </dl>
      ) : (
        <p>No other service is known to this app.</p>
      )}
      <p className="muted">
        As of when this page was opened. In the folder <code>deploy/personal</code>,{' '}
        <code>docker compose run --rm admin status</code> shows it now.
      </p>
    </section>
  );
}

export function PersonalHomePage() {
  const session = usePersonalSession();
  const [status, setStatus] = useState<LocalStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    personalApi.localStatus().then(setStatus, (e) => setError(errorMessage(e)));
  }, []);

  return (
    <div className="stack">
      <h1>Record mode</h1>
      <p>
        This app keeps your records and shows them. By itself it contacts nobody. Reading job
        sources and applying are separate services beside it, and you turn each on or off.
      </p>
      <DashboardPanel />
      <section className="card" aria-labelledby="status-heading">
        <h2 id="status-heading">This instance</h2>
        <dl className="facts">
          <dt>Mode</dt>
          <dd>Record (this app itself takes no action outside)</dd>
          <dt>Time zone</dt>
          <dd>{session?.timezone ?? '…'}</dd>
          <dt>Health</dt>
          <dd>{status ? 'Server is running' : error ? 'Unknown' : 'Checking…'}</dd>
          <dt>Database</dt>
          <dd>{status ? label(status.database) : '…'}</dd>
          <dt>Local file storage</dt>
          <dd>{status ? label(status.storage) : '…'}</dd>
        </dl>
        {error && (
          <p role="alert" className="field-error">
            {error}
          </p>
        )}
      </section>
      {status && <AutomationCard now={status.automation} />}
      {status && (
        <section className="card" aria-labelledby="inactive-heading">
          <h2 id="inactive-heading">What this app never does itself</h2>
          <p className="muted">
            This is about the app you are looking at, not about the services above.
          </p>
          <ul>
            {status.inactive_services.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </section>
      )}
      <section className="card" aria-labelledby="local-heading">
        <h2 id="local-heading">Local commands</h2>
        <p className="muted">
          In the folder <code>deploy/personal</code>:
        </p>
        <ul>
          <li>
            <code>docker compose run --rm admin status</code> shows what runs, what is stopped and
            what may be sent.
          </li>
          <li>
            <code>docker compose run --rm admin backup</code> makes an encrypted backup of the
            database and files.
          </li>
          <li>
            <code>docker compose run --rm admin stop</code> keeps anything from being read or sent.
          </li>
          <li>
            <code>docker compose down</code> ends this instance and keeps its data.
          </li>
        </ul>
      </section>
    </div>
  );
}
