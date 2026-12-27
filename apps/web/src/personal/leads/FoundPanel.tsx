import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage } from '../../api';
import { leadsApi, type FoundRun } from './api';
import { Problem } from './shared';

const RUN: Record<string, string> = {
  running: 'Still going',
  finished: 'Finished',
  partial: 'Finished, but not every source could be read in full',
  stopped: 'Stopped before the end',
  failed: 'Failed',
  abandoned: 'Broke off',
};
const STATUS: Record<string, string> = {
  ok: 'Read',
  partial: 'Read in part',
  failed: 'Could not be read',
  stale: 'Nothing arrives',
  missing: 'Not there',
};
/** What a count is of, and for one if that reads differently. */
const COUNT: [string, string, string?][] = [
  ['new', 'new'],
  ['changed', 'changed'],
  ['missing', 'no longer listed'],
  ['unresolved', 'without their text', 'without its text'],
  ['held', 'not compared, read only in part'],
  ['unchanged', 'unchanged'],
  ['passed_over', 'other titles', 'other title'],
  ['links_without_a_job', 'links that name no job clearly', 'link that names no job clearly'],
];
const GROUPS: [string, string][] = [
  ['new', 'New'],
  ['changed', 'Changed since the last look'],
  ['missing', 'No longer listed. That alone does not prove they are closed'],
  ['unresolved', 'Named somewhere, text not available. Open them and paste it, or leave them'],
];
const NAMES: Record<string, string> = {
  'hn-thread': 'Hacker News hiring thread',
  'hn-jobs': 'Hacker News job stories',
  alerts: 'Job alerts',
};
const nameOf = (s: string) => {
  const m = /^(ashby|greenhouse|lever)(-eu)?:(.+)$/.exec(s);
  return m
    ? `${m[3]} (${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)}${m[2] ? ' EU' : ''})`
    : (NAMES[s] ?? s);
};
const when = (iso: string) => new Date(iso).toLocaleString();

/** What the last discovery run brought. Reads only: a run is started from the command line. */
export function FoundPanel() {
  const [runs, setRuns] = useState<FoundRun[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    leadsApi.found().then(
      (r) => setRuns(r.runs),
      (e) => setError(errorMessage(e)),
    );
  }, []);
  if (error) return <Problem text={error} />;
  if (!runs) return null;
  const [last, ...earlier] = runs;
  return (
    <section className="card stack" aria-label="Found automatically">
      <h2>Found automatically</h2>
      {!last ? (
        <p className="muted">
          No run yet. <code>pnpm personal:discover run</code> reads public job sources once.
        </p>
      ) : (
        <>
          <p>
            {RUN[last.status] ?? last.status}. Started {when(last.started_at)}.
          </p>
          {GROUPS.map(([what, title]) => {
            const items = last.sources.flatMap((s) => s.items.filter((i) => i.what === what));
            const one = [...new Map(items.map((i) => [i.lead_id, i])).values()];
            return one.length ? (
              <div key={what}>
                <h3>{title}</h3>
                <ul>
                  {one.map((i) => (
                    <li key={i.lead_id}>
                      <Link to={`/leads/${i.lead_id}`}>{i.label}</Link>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null;
          })}
          <table className="plain ledger-table">
            <thead>
              <tr>
                <th>Source</th>
                <th>Answer</th>
                <th>Openings</th>
              </tr>
            </thead>
            <tbody>
              {last.sources.map((s) => (
                <tr key={s.source}>
                  <td>{nameOf(s.source)}</td>
                  <td>
                    {STATUS[s.status] ?? s.status}
                    {s.detail && <span className="muted"> ({s.detail})</span>}
                  </td>
                  <td>
                    {COUNT.filter(([k]) => s.counts[k])
                      .map(
                        ([k, many, one = many]) =>
                          `${s.counts[k]} ${s.counts[k] === 1 ? one : many}`,
                      )
                      .join(', ') || 'None'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {earlier.length > 0 && (
            <details>
              <summary>Earlier runs</summary>
              <ul>
                {earlier.map((r) => (
                  <li key={r.id}>
                    {when(r.started_at)}: {RUN[r.status] ?? r.status}
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}
