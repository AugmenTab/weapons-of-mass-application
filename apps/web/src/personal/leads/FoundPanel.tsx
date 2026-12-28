import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { errorMessage } from '../../api';
import { leadsApi, type FoundRun, type LeadSummary } from './api';
import { REASON } from './explain';
import { Problem } from './shared';
import { found, STANDING, whereItStands } from './verification';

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
  ['verified', 'Verified by fixed rules'],
  ['yours', 'Waiting for you'],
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
/** What judging came to, and then what it could not settle, most frequent first. */
const JUDGED: [string, string, string?][] = [
  ['verified', 'verified'],
  ['eligible', 'suitable, not verified'],
  ['open', 'with open points'],
  ['rejected', 'ruled out'],
  ['done', 'applied to or skipped'],
  [
    'not_read',
    'left as they were, because their source could not be read in full',
    'left as it was, because its source could not be read in full',
  ],
  ['not_judged', 'not judged because of an error'],
];
const NEEDS: Record<string, string> = {
  employer_not_set_up: 'The employer is not in your settings',
  employer_differs: 'The posting does not name the employer in your settings',
  link_is_yours:
    'What this listing is about is for you to say: you linked it yourself, or took the link back',
  your_text_differs: 'The text you saved is not what the board says now',
};
const need = (code: string) =>
  NEEDS[code] ??
  REASON[code] ??
  found({ topic: code.replace(/_(?:conflicting|stale|unverified)$/, ''), code, subject: null });
function Judged({ s }: { s: FoundRun['sources'][number] }) {
  const open = Object.entries(s.counts)
    .filter(([k, n]) => k.startsWith('needs.') && n > 0)
    .sort(([a, m], [b, n]) => n - m || a.localeCompare(b));
  return (
    <div role="group" aria-label="Judged by fixed rules">
      <h3>Judged by fixed rules</h3>
      <p>
        {JUDGED.filter(([k]) => s.counts[k])
          .map(([k, many, one = many]) => `${s.counts[k]} ${s.counts[k] === 1 ? one : many}`)
          .join(', ')}
        .{s.detail && ` ${s.detail}.`} The run called no model.
      </p>
      {open.length > 0 && (
        <details>
          <summary>What the rules could not settle</summary>
          <ul>
            {open.map(([k, n]) => (
              <li key={k}>
                {need(k.slice('needs.'.length))}: {n}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
/** The run verified it. Says so where that is no longer so. */
function Since({ lead }: { lead: LeadSummary | undefined }) {
  const now = lead && whereItStands(lead);
  return now && now !== STANDING.verified ? <span className="muted"> (now: {now})</span> : null;
}
const nameOf = (s: string) => {
  const m = /^(ashby|greenhouse|lever)(-eu)?:(.+)$/.exec(s);
  return m
    ? `${m[3]} (${m[1]![0]!.toUpperCase()}${m[1]!.slice(1)}${m[2] ? ' EU' : ''})`
    : (NAMES[s] ?? s);
};
const when = (iso: string) => new Date(iso).toLocaleString();

/** What the last discovery run brought. Reads only: a run is started from the command line. */
export function FoundPanel({ leads }: { leads: LeadSummary[] | null }) {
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
  const judged = last?.sources.find((s) => s.source === 'judged');
  return (
    <section className="card stack" aria-label="Found automatically">
      <h2>Found automatically</h2>
      {!last ? (
        <p className="muted">
          No run yet. <code>docker compose run --rm discovery run</code> reads public job sources
          once.
        </p>
      ) : (
        <>
          <p>
            {RUN[last.status] ?? last.status}. Started {when(last.started_at)}.
          </p>
          {judged && <Judged s={judged} />}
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
                      {what === 'verified' && (
                        <Since lead={leads?.find((l) => l.id === i.lead_id)} />
                      )}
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
              {last.sources
                .filter((s) => s !== judged)
                .map((s) => (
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
