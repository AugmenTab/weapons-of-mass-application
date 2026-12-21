import { useEffect, useState } from 'react';
import { errorMessage } from '../api';
import { personalApi, type LocalStatus } from './api';
import { usePersonalSession } from './PersonalLayout';
import { DashboardPanel } from './reports/DashboardPanel';

const label = (v: string) =>
  v === 'ok' ? 'OK' : v === 'not_configured' ? 'Not configured' : 'Unavailable';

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
        This workspace records what you did by hand. It never applies, sends email, contacts
        employers or clients, fetches postings, calls a model or runs background work.
      </p>
      <DashboardPanel />
      <section className="card" aria-labelledby="status-heading">
        <h2 id="status-heading">This instance</h2>
        <dl className="facts">
          <dt>Mode</dt>
          <dd>Record (external actions are turned off on the server)</dd>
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
      {status && (
        <section className="card" aria-labelledby="inactive-heading">
          <h2 id="inactive-heading">Inactive here</h2>
          <ul>
            {status.inactive_services.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </section>
      )}
      <section className="card" aria-labelledby="local-heading">
        <h2 id="local-heading">Local commands</h2>
        <ul>
          <li>
            <code>pnpm personal:status</code> shows health, listeners and storage.
          </li>
          <li>
            <code>pnpm personal:backup</code> writes an encrypted backup of the database and files.
          </li>
          <li>
            <code>pnpm personal:down</code> stops this instance and keeps its data.
          </li>
        </ul>
      </section>
    </div>
  );
}
