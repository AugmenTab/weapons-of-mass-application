import { useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { errorMessage } from '../../api';
import { KIND_LABEL, MODE_LABEL, TYPE_LABEL } from '../ledger/labels';
import { reportsApi } from './api';
import { newKey, PeriodFields, presetRange, ReportsNav, todayIn, type PresetId } from './period';

const EMPLOYMENT_KINDS = [
  'application',
  'attempt',
  'confirmation',
  'interview_invitation',
  'interview',
  'outcome',
  'employer_contact',
  'job_fair',
  'other',
];
const COMMERCIAL_TYPES = ['deliverable', 'consulting', 'managed_service', 'business_idea'];
const COMMERCIAL_KINDS = [
  'prospect',
  'proposal',
  'engagement',
  'delivery',
  'acceptance',
  'payment',
  'investigation',
  'experiment',
  'decision',
];

/** Period, filters and the "prepare" action for employment or commercial history. */
function ReportForm({ scope }: { scope: 'employment' | 'commercial' }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const today = todayIn();
  const preset = (params.get('period') as PresetId) ?? 'previous_week';
  const fallback = presetRange(preset, today) ?? presetRange('previous_week', today)!;
  const start = params.get('start') ?? fallback.start;
  const end = params.get('end') ?? fallback.end;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (k: string, v: string | null) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v);
    else next.delete(k);
    setParams(next, { replace: true });
  };
  const list = (k: string) => (params.get(k) ? params.get(k)!.split(',') : null);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const common = {
        version: 1 as const,
        request_key: newKey(),
        start,
        end,
        zone: 'America/Chicago',
        period_label: preset === 'custom' ? null : preset.replace('_', ' '),
      };
      const view =
        scope === 'employment'
          ? await reportsApi.create({
              ...common,
              type: 'employment',
              filters: {
                kinds: list('kinds'),
                modes: list('modes') as never,
                variant: (params.get('variant') as never) ?? null,
                evidence: (params.get('evidence') as never) ?? null,
                subject_id: params.get('subject') ?? null,
              },
            })
          : await reportsApi.create({
              ...common,
              type: 'commercial',
              filters: {
                opportunity_type: (params.get('otype') as never) ?? null,
                kinds: list('kinds'),
                opportunity_id: params.get('opportunity') ?? null,
              },
              include_terms: params.get('terms') === '1',
            });
      navigate(`/reports/view/${view.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="ledger-form">
      <PeriodFields
        preset={preset}
        start={start}
        end={end}
        today={today}
        onChange={(v) => {
          const next = new URLSearchParams(params);
          next.set('period', v.preset);
          next.set('start', v.start);
          next.set('end', v.end);
          setParams(next, { replace: true });
        }}
      />
      <fieldset className="field">
        <legend>Filters (optional)</legend>
        <div className="row">
          <div className="field">
            <label htmlFor="f-kind">Action</label>
            <select
              id="f-kind"
              value={params.get('kinds') ?? ''}
              onChange={(e) => set('kinds', e.target.value)}
            >
              <option value="">All actions</option>
              {(scope === 'employment' ? EMPLOYMENT_KINDS : COMMERCIAL_KINDS).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </div>
          {scope === 'employment' ? (
            <>
              <div className="field">
                <label htmlFor="f-mode">Who did it</label>
                <select
                  id="f-mode"
                  value={params.get('modes') ?? ''}
                  onChange={(e) => set('modes', e.target.value)}
                >
                  <option value="">Anyone</option>
                  {['personal', 'assisted', 'autonomous', 'unknown'].map((m) => (
                    <option key={m} value={m}>
                      {MODE_LABEL[m] ?? m}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label htmlFor="f-variant">Job type</label>
                <select
                  id="f-variant"
                  value={params.get('variant') ?? ''}
                  onChange={(e) => set('variant', e.target.value)}
                >
                  <option value="">Primary and supplemental</option>
                  <option value="primary">Primary only</option>
                  <option value="supplemental">Supplemental only</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="f-evidence">Evidence</label>
                <select
                  id="f-evidence"
                  value={params.get('evidence') ?? ''}
                  onChange={(e) => set('evidence', e.target.value)}
                >
                  <option value="">With or without</option>
                  <option value="with">With a file</option>
                  <option value="without">Without a file</option>
                </select>
              </div>
            </>
          ) : (
            <>
              <div className="field">
                <label htmlFor="f-otype">Opportunity type</label>
                <select
                  id="f-otype"
                  value={params.get('otype') ?? ''}
                  onChange={(e) => set('otype', e.target.value)}
                >
                  <option value="">All commercial types</option>
                  {COMMERCIAL_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {TYPE_LABEL[t] ?? t}
                    </option>
                  ))}
                </select>
              </div>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={params.get('terms') === '1'}
                  onChange={(e) => set('terms', e.target.checked ? '1' : null)}
                />
                Include amounts and terms (private)
              </label>
            </>
          )}
        </div>
        {params.get('subject') && (
          <p className="muted small">
            One application only.{' '}
            <button type="button" className="link" onClick={() => set('subject', null)}>
              Show all
            </button>
          </p>
        )}
      </fieldset>
      {error && (
        <p role="alert" className="banner error">
          {error}
        </p>
      )}
      <div className="row">
        <button type="submit" className="primary" disabled={busy || !start || !end}>
          {busy ? 'Preparing…' : 'Prepare report'}
        </button>
      </div>
      <p className="muted small">
        Preparing freezes what is recorded now. Later changes never alter it; you can prepare a new
        revision.
      </p>
    </form>
  );
}

export function OverviewPage() {
  return (
    <section className="stack reports">
      <h1>Reports</h1>
      <ReportsNav />
      <h2>Employment history</h2>
      <p className="muted">
        Everything you recorded for employment in a period: submissions, contacts, interviews,
        outcomes and unsuccessful attempts, counted separately.
      </p>
      <ReportForm scope="employment" />
    </section>
  );
}

export function CommercialPage() {
  return (
    <section className="stack reports">
      <h1>Reports</h1>
      <ReportsNav />
      <h2>Commercial history (private)</h2>
      <p className="muted">
        Prospects, proposals, engagements, deliveries, acceptances, payment observations and
        experiments. Kept apart from employment reports and the work-search log; amounts are hidden
        unless you include them.
      </p>
      <ReportForm scope="commercial" />
    </section>
  );
}
