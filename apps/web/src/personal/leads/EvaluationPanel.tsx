import { useState } from 'react';
import { canWaive, pointOf, type Cite, type OwnerDecision } from '@wma/shared/evaluation';
import { words } from '../profile/fields';
import { lookName, newestText, type Evaluation, type Lead } from './api';
import { OUTCOME, question, reason, REASON } from './explain';

const EFFECT: Record<string, string> = {
  reject: 'Rejects',
  investigate: 'Look up',
  owner_choice: 'Your choice',
  verify: 'Verify later',
  note: 'Note',
};
const EFFECT_ORDER = Object.keys(EFFECT);

/** One evaluation, explained with the words it rests on. */
export function EvaluationPanel({
  lead,
  evaluation,
  onDecide,
  onOpen,
}: {
  lead: Lead;
  evaluation: Evaluation;
  onDecide?: (d: OwnerDecision) => Promise<boolean>;
  /** Opens the recorded facts of one text. */
  onOpen?: (observationId: string) => void;
}) {
  const [points, setPoints] = useState<Set<string>>(new Set());
  const [why, setWhy] = useState('');
  const [until, setUntil] = useState('');
  const { result, effective } = evaluation;
  const texts = new Map(
    lead.sources.flatMap((s) => s.observations.map((o) => [o.id, o.text ?? ''])),
  );
  const quote = (c: Pick<Cite, 'snapshot_id' | 'start' | 'end'>) =>
    texts.get(c.snapshot_id)?.slice(c.start, c.end) ?? '';
  const quotes = (cites: Pick<Cite, 'snapshot_id' | 'start' | 'end'>[]) =>
    cites.length > 0 && (
      <ul className="muted small">
        {cites.map((c) => (
          <li key={`${c.snapshot_id}-${c.start}-${c.end}`}>“{quote(c)}”</li>
        ))}
      </ul>
    );
  /** Where a reason rests on an earlier text, which is not the one the page shows first. */
  const from = (cites: Pick<Cite, 'snapshot_id'>[]) =>
    [...new Set(cites.map((c) => c.snapshot_id))].map((id) => {
      const s = lead.sources.find((q) => q.observations.some((o) => o.id === id));
      const o = s?.observations.find((q) => q.id === id);
      if (!s || !o || newestText(s) === o) return null;
      return (
        <div key={id} className="row small">
          <span className="muted">
            From an earlier text ({lookName(s, o)}).
            {o.extraction?.body.form === 'summary' && ' It is a summary, so it decides nothing.'}
          </span>
          {onOpen && (
            <button type="button" className="link" onClick={() => onOpen(id)}>
              Open its facts
            </button>
          )}
        </div>
      );
    });
  const send = async (decision: OwnerDecision['decision']) => {
    const ok = await onDecide!({
      decision,
      points: decision === 'waive' ? [...points] : [],
      rationale: why,
      expires_on: until || null,
    });
    if (ok) {
      setPoints(new Set());
      setWhy('');
    }
  };
  return (
    <section className="card stack" aria-label={`Evaluation ${evaluation.number}`}>
      <h3>{OUTCOME(effective)}</h3>
      <p className="muted small">
        Evaluation {evaluation.number}, as of {evaluation.as_of}. Nothing here allows contacting
        anyone.
      </p>
      {(effective.waived.length > 0 || effective.action === 'skipped') && (
        <p>
          The rules alone said:{' '}
          {OUTCOME({ action: result.action, review: result.review, waived: [] })}.
        </p>
      )}
      {result.duplicate && (
        <p className="banner">
          {result.duplicate.kind === 'submitted'
            ? 'You already applied to this one. Do not repeat it.'
            : 'Another lead has the same address.'}
        </p>
      )}
      {result.missing_approvals.length > 0 && (
        <p>
          Nothing approved yet for:{' '}
          {result.missing_approvals.map((s) => words(s).toLowerCase()).join(', ')}.
        </p>
      )}
      {result.question && (
        <p>
          <strong>Worth asking:</strong> {question(result.question)}
        </p>
      )}
      {result.sources.map((s, i) => {
        const source = lead.sources.find((q) => q.id === s.source_id);
        const early = [...(s.screening?.reasons ?? []), ...(s.screening?.unresolved ?? [])];
        const findings = [...s.findings].sort(
          (a, b) => EFFECT_ORDER.indexOf(a.effect) - EFFECT_ORDER.indexOf(b.effect),
        );
        return (
          <div key={s.source_id} className="stack">
            {result.sources.length > 1 && (
              <h4>
                {source?.url ?? `Pasted source ${i + 1}`}:{' '}
                {OUTCOME({ action: s.action, review: s.review, waived: [] })}
              </h4>
            )}
            <ul>
              {early.map((r) => (
                <li key={`02-${r.code}`}>
                  <span className="badge">Early screen</span> {REASON[r.code]}
                  {quotes(r.evidence.flatMap((e) => (e.kind === 'excerpt' ? [e] : [])))}
                  {from(r.evidence.flatMap((e) => (e.kind === 'excerpt' ? [e] : [])))}
                </li>
              ))}
              {findings.map((f, j) => {
                const p = pointOf(f);
                const waivable = onDecide && s.source_id === result.source_id && canWaive(f);
                return (
                  <li key={j}>
                    <span className="badge">
                      {effective.waived.includes(p) ? 'Waived' : EFFECT[f.effect]}
                    </span>{' '}
                    {reason(f)}
                    {quotes(f.evidence)}
                    {from(f.evidence)}
                    {waivable && (
                      <label className="inline small">
                        <input
                          type="checkbox"
                          checked={points.has(p)}
                          onChange={() =>
                            setPoints((v) => {
                              const n = new Set(v);
                              if (!n.delete(p)) n.add(p);
                              return n;
                            })
                          }
                        />
                        Waive this
                      </label>
                    )}
                  </li>
                );
              })}
            </ul>
            {s.requirements && s.requirements.leaves.length > 0 && (
              <details>
                <summary>Every requirement</summary>
                <table className="plain ledger-table">
                  <thead>
                    <tr>
                      <th>Requirement</th>
                      <th>Result</th>
                      <th>Months needed, proven, possible</th>
                    </tr>
                  </thead>
                  <tbody>
                    {s.requirements.leaves.map((l) => (
                      <tr key={l.id}>
                        <td>
                          {words(l.test)} ({l.strength})
                        </td>
                        <td>{l.status === 'not_blocking' ? 'Does not block' : words(l.status)}</td>
                        <td>
                          {l.months
                            ? `${l.months.needed}, ${l.months.proven}, ${l.months.possible}`
                            : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </details>
            )}
            {s.workflow && (
              <details>
                <summary>How AI is used</summary>
                <ul>
                  {Object.entries(s.workflow).map(([k, v]) => (
                    <li key={k}>
                      {words(k)}: {v}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <details>
              <summary>Checks that did not run</summary>
              <ul>
                {s.skipped.map((q) => (
                  <li key={q.check}>
                    {words(q.check)}: {q.because}
                  </li>
                ))}
              </ul>
            </details>
          </div>
        );
      })}
      {evaluation.decisions.length > 0 && (
        <div>
          <h4>Your decisions</h4>
          <ul>
            {evaluation.decisions.map((d) => (
              <li key={d.id}>
                {d.decided_on}: {d.decision === 'skip' ? 'skipped' : `waived ${d.points.length}`}.{' '}
                {d.rationale}
                {d.expires_on && ` Until ${d.expires_on}.`}
              </li>
            ))}
          </ul>
        </div>
      )}
      {onDecide && (
        <fieldset className="stack">
          <legend>Decide for yourself</legend>
          <div className="field">
            <label htmlFor="why">Why</label>
            <input id="why" value={why} onChange={(e) => setWhy(e.target.value)} />
          </div>
          <div className="field">
            <label htmlFor="until">Until (optional)</label>
            <input
              id="until"
              type="date"
              value={until}
              onChange={(e) => setUntil(e.target.value)}
            />
          </div>
          <div className="row">
            <button
              type="button"
              disabled={!why.trim() || !points.size}
              onClick={() => void send('waive')}
            >
              Waive {points.size || 'selected'}
            </button>
            <button type="button" disabled={!why.trim()} onClick={() => void send('skip')}>
              Skip this lead
            </button>
          </div>
        </fieldset>
      )}
    </section>
  );
}
