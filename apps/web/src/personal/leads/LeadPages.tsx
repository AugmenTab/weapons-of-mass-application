import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  EMPTY_READING,
  type Extraction,
  type LeadContext,
  type PilotOutcome,
  type PilotScenario,
} from '@wma/shared/evaluation';
import { errorMessage } from '../../api';
import { Loading } from '../../components/Loading';
import { Choice } from '../profile/ItemForm';
import { words } from '../profile/fields';
import {
  leadsApi,
  lookName,
  newestText,
  type Lead,
  type LeadSummary,
  type Observation,
} from './api';
import { EvaluationPanel } from './EvaluationPanel';
import { byRank, placeOf } from './explain';
import { FactEditor } from './FactEditor';
import { FoundPanel } from './FoundPanel';
import { explain, explainAll, Problem } from './shared';
import { VerificationPanel } from './VerificationPanel';
import { whereItStands } from './verification';

const today = () => new Date().toLocaleDateString('en-CA');
const ROLES = [
  'self_hiring_employer',
  'recruiting_firm',
  'staffing_supplier',
  'job_board',
  'aggregator',
  'unknown',
];

export function LeadListPage() {
  const [leads, setLeads] = useState<LeadSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    leadsApi.list().then(
      (r) => setLeads(r.leads),
      (e) => setError(errorMessage(e)),
    );
  }, []);
  return (
    <div className="stack">
      <h1>Leads</h1>
      <p className="muted">
        Openings you add or a discovery run finds, judged on this machine. Leads are not activities
        and never appear in reports.
      </p>
      <div className="row">
        <Link to="/leads/new" className="button primary">
          Add a lead
        </Link>
        <Link to="/leads/pilot">Pilot calculator</Link>
      </div>
      <FoundPanel leads={leads} />
      <Problem text={error} />
      {!leads && !error && <Loading />}
      {leads && !leads.length && <p>No leads yet.</p>}
      {leads && leads.length > 0 && (
        <table className="plain ledger-table">
          <thead>
            <tr>
              <th>Lead</th>
              <th>Kind</th>
              <th>Where it stands</th>
              <th>Priority</th>
            </tr>
          </thead>
          <tbody>
            {[...leads]
              .sort((a, b) => byRank(a.latest?.priority, b.latest?.priority))
              .map((l) => (
                <tr key={l.id}>
                  <td>
                    <Link to={`/leads/${l.id}`}>{l.label}</Link>
                  </td>
                  <td>{words(l.context.type)}</td>
                  <td>
                    {whereItStands(l)}
                    {l.latest?.duplicate && ' (repeat)'}
                  </td>
                  <td>
                    {l.latest && l.latest.priority.level !== 'none'
                      ? [words(l.latest.priority.level), placeOf(l.latest.priority)]
                          .filter(Boolean)
                          .join(', ')
                      : ''}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

const VARIANTS: Record<string, string[]> = {
  employment: ['primary', 'supplemental'],
  deliverable: ['piecework', 'batch'],
};

function ContextFields({
  value,
  onChange,
}: {
  value: LeadContext;
  onChange: (c: LeadContext) => void;
}) {
  const variants = VARIANTS[value.type];
  return (
    <>
      <Choice
        label="Kind of work"
        value={value.type}
        options={[
          'employment',
          'consulting',
          'deliverable',
          'managed_service',
          'business_idea',
          'unclear',
        ]}
        onChange={(type) =>
          onChange({
            ...value,
            type: type as LeadContext['type'],
            variant: (VARIANTS[type]?.[0] ?? null) as LeadContext['variant'],
          })
        }
      />
      {variants && (
        <Choice
          label="Which"
          value={value.variant ?? ''}
          options={variants}
          onChange={(v) => onChange({ ...value, variant: v as LeadContext['variant'] })}
        />
      )}
      <Choice
        label="Engaged as"
        value={value.engagement}
        options={['employee', 'staff_placement', 'scoped_work', 'unclear']}
        onChange={(v) => onChange({ ...value, engagement: v as LeadContext['engagement'] })}
      />
      <Choice
        label="Came through"
        value={value.channel}
        options={['direct', 'agency', 'board', 'referral']}
        onChange={(v) => onChange({ ...value, channel: v as LeadContext['channel'] })}
      />
    </>
  );
}

export function NewLeadPage() {
  const navigate = useNavigate();
  const [context, setContext] = useState<LeadContext>({
    type: 'employment',
    variant: 'primary',
    engagement: 'employee',
    channel: 'direct',
  });
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [role, setRole] = useState('unknown');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  // One key per filled form, so a double click or a retry makes one lead.
  const key = useRef(crypto.randomUUID());
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const { id } = await leadsApi.create({
        request_key: key.current,
        label,
        context,
        source: { role, url: url.trim() || null },
        ...(text ? { text } : {}),
      });
      navigate(`/leads/${id}`);
    } catch (err) {
      key.current = crypto.randomUUID();
      setError(explain(err));
    }
  }
  return (
    <form className="stack" onSubmit={(e) => void submit(e)}>
      <h1>Add a lead</h1>
      <Problem text={error} />
      <div className="field">
        <label htmlFor="label">Name for your list</label>
        <input id="label" value={label} onChange={(e) => setLabel(e.target.value)} required />
      </div>
      <ContextFields value={context} onChange={setContext} />
      <div className="field">
        <label htmlFor="url">Address (optional)</label>
        <input id="url" value={url} onChange={(e) => setUrl(e.target.value)} />
        <span className="muted small">Kept as a reference. WoMA never opens it.</span>
      </div>
      <Choice label="Who published it" value={role} options={ROLES} onChange={setRole} />
      <div className="field">
        <label htmlFor="text">Full text</label>
        <textarea id="text" rows={14} value={text} onChange={(e) => setText(e.target.value)} />
        <span className="muted small">Paste all of it. An address alone cannot be judged.</span>
      </div>
      <button type="submit" className="primary">
        Save lead
      </button>
    </form>
  );
}

export function LeadPage() {
  const { id } = useParams();
  const [lead, setLead] = useState<Lead | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [compare, setCompare] = useState<string | null>(null);
  const [paste, setPaste] = useState<Record<string, string>>({});
  const [more, setMore] = useState({ url: '', role: 'unknown' });

  /** The text shown for each source, when it is not the newest one. */
  const [shown, setShown] = useState<Record<string, string>>({});
  /** Texts opened so far. Their editors stay, hidden, so moving between texts loses nothing. */
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  const [unsaved, setUnsaved] = useState<ReadonlySet<string>>(new Set());
  const [goTo, setGoTo] = useState<{ id: string } | null>(null);

  const load = useCallback(async () => {
    const next = await leadsApi.get(id!);
    const newest = next.sources.flatMap((s) => newestText(s)?.id ?? []);
    setOpened((was) => new Set([...was, ...newest]));
    setLead(next);
  }, [id]);
  useEffect(() => {
    if (goTo) document.getElementById(`reading-${goTo.id}`)?.focus();
  }, [goTo]);
  const show = (sourceId: string, textId: string) => {
    setOpened((was) => new Set([...was, textId]));
    setShown((was) => ({ ...was, [sourceId]: textId }));
  };
  useEffect(() => {
    load().catch((e) => setError(errorMessage(e)));
  }, [load]);
  async function act(work: () => Promise<string | void>): Promise<boolean> {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const message = await work();
      await load();
      if (message) setDone(message);
      return true;
    } catch (e) {
      setError(explain(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  if (!lead) return error ? <Problem text={error} /> : <Loading pad />;
  const latest = lead.evaluations[0];
  const older = lead.evaluations.find((e) => e.id === compare);
  const hasText = lead.sources.some((s) => s.observations.some((o) => o.text !== null));
  return (
    <div className="stack">
      <h1>{lead.label}</h1>
      <Problem text={error} />
      {done && <p role="status">{done}</p>}
      <p className="muted small">
        Postings that discovery found are read by fixed rules, and by Codex if you permitted it. You
        can record or correct what the text says below, or import a draft. What you save yourself
        comes first.
      </p>
      <div className="row">
        <button
          type="button"
          className="primary"
          disabled={busy || !hasText}
          onClick={() => void act(async () => void (await leadsApi.evaluate(lead.id, today())))}
        >
          Evaluate
        </button>
        {!hasText && <span>Paste the text first. An address alone cannot be judged.</span>}
      </div>
      {latest && (
        <EvaluationPanel
          key={latest.id}
          lead={lead}
          evaluation={latest}
          onDecide={(d) => act(async () => void (await leadsApi.decide(latest.id, d)))}
          onOpen={(textId) => {
            const s = lead.sources.find((q) => q.observations.some((o) => o.id === textId))!;
            show(s.id, textId);
            setGoTo({ id: textId });
          }}
        />
      )}
      {latest && (
        <section className="row" aria-label="Earlier evaluations">
          {lead.evaluations.length > 1 && (
            <div className="field">
              <label htmlFor="compare">Compare with</label>
              <select
                id="compare"
                value={compare ?? ''}
                onChange={(e) => setCompare(e.target.value || null)}
              >
                <option value="">Nothing</option>
                {lead.evaluations.slice(1).map((e) => (
                  <option key={e.id} value={e.id}>
                    Evaluation {e.number}, {e.as_of}
                  </option>
                ))}
              </select>
            </div>
          )}
          <button
            type="button"
            className="link"
            onClick={() =>
              void act(async () => {
                const e = older ?? latest;
                const { matches } = await leadsApi.reproduce(e.id);
                return matches
                  ? `Evaluation ${e.number} gives the same result when computed again.`
                  : `Evaluation ${e.number} gives a different result with this version of WoMA. The stored one is kept.`;
              })
            }
          >
            Compute evaluation {(older ?? latest).number} again
          </button>
        </section>
      )}
      {older && <EvaluationPanel lead={lead} evaluation={older} />}

      <details className="card">
        <summary>Kind of work: {words(lead.context.type)}</summary>
        <ContextEditor
          key={lead.version}
          value={lead.context}
          onSave={(c) =>
            void act(async () => {
              await leadsApi.setContext(lead.id, lead.version, c);
              return 'Saved. Evaluate again to use it.';
            })
          }
        />
      </details>

      {latest && <VerificationPanel lead={lead} onChange={load} />}

      <h2>Sources</h2>
      {lead.sources
        .filter((s) => s.purpose !== 'evidence')
        .map((s, i) => {
          const texts = s.observations.filter((o) => o.text !== null).reverse();
          const newest = texts[0];
          const text = texts.find((o) => o.id === shown[s.id]) ?? newest;
          const last = s.observations.at(-1);
          return (
            <section key={s.id} className="card stack" aria-label={`Source ${i + 1}`}>
              <h3>{s.url ?? `Pasted source ${i + 1}`}</h3>
              <p className="muted small">
                {words(s.role)}. {s.observations.length}{' '}
                {s.observations.length === 1 ? 'look' : 'looks'} recorded.
                {last?.outcome && ` The last one failed: ${words(last.outcome).toLowerCase()}.`}
              </p>
              {text && texts.length > 1 && (
                <div className="field">
                  <label htmlFor={`text-${s.id}`}>Text to read</label>
                  <select
                    id={`text-${s.id}`}
                    value={text.id}
                    onChange={(e) => show(s.id, e.target.value)}
                  >
                    {texts.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o === newest ? 'Newest' : 'Earlier'}: {lookName(s, o)}
                        {unsaved.has(o.id) ? ' (unsaved changes)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {texts
                .filter((o) => opened.has(o.id) || o === text)
                .map((o) => (
                  <div
                    key={o.id}
                    id={`reading-${o.id}`}
                    role="group"
                    aria-label={`Facts from ${lookName(s, o)}`}
                    tabIndex={-1}
                    className={o === text ? 'stack' : undefined}
                    hidden={o !== text}
                  >
                    {o !== newest && (
                      <p className="banner">
                        This is an earlier text ({lookName(s, o)}). A reason to reject that you
                        checked here counts until you correct it, or check a later complete text.
                      </p>
                    )}
                    <Reading
                      observation={o}
                      busy={busy}
                      onDirty={(dirty) =>
                        setUnsaved((was) => {
                          const next = new Set(was);
                          if (dirty) next.add(o.id);
                          else next.delete(o.id);
                          return next;
                        })
                      }
                      onSave={async (revision, x, evaluate) => {
                        let saved: number | null = null;
                        // Two steps: facts that were saved stay saved when evaluating fails.
                        await act(async () => {
                          saved = (await leadsApi.saveFacts(o.id, revision, x)).revision;
                          return x.reviewed
                            ? 'Facts saved. Evaluate again to use them.'
                            : 'Saved as a draft. It decides nothing until you check it.';
                        });
                        if (saved !== null && evaluate) {
                          await act(async () => {
                            await leadsApi.evaluate(lead.id, today());
                            return 'Facts saved and evaluated.';
                          });
                        }
                        return saved;
                      }}
                    />
                  </div>
                ))}
              <details>
                <summary>Record another look</summary>
                <div className="stack">
                  <div className="field">
                    <label htmlFor={`paste-${s.id}`}>Newer text</label>
                    <textarea
                      id={`paste-${s.id}`}
                      rows={6}
                      value={paste[s.id] ?? ''}
                      onChange={(e) => setPaste({ ...paste, [s.id]: e.target.value })}
                    />
                  </div>
                  <div className="row">
                    <button
                      type="button"
                      disabled={busy || !paste[s.id]?.trim()}
                      onClick={() =>
                        void act(async () => {
                          await leadsApi.observe(s.id, {
                            request_key: crypto.randomUUID(),
                            method: 'manual',
                            text: paste[s.id],
                          });
                          setPaste({ ...paste, [s.id]: '' });
                          // The new text is shown next. Work on the earlier one stays as it was.
                          setShown(({ ...was }) => {
                            delete was[s.id];
                            return was;
                          });
                          return 'Text saved. The earlier text is kept.';
                        })
                      }
                    >
                      Save newer text
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void act(async () => {
                          await leadsApi.observe(s.id, {
                            request_key: crypto.randomUUID(),
                            method: 'manual',
                            outcome: 'not_found',
                          });
                          return 'Recorded. The earlier text is kept.';
                        })
                      }
                    >
                      I could not open it
                    </button>
                  </div>
                </div>
              </details>
            </section>
          );
        })}
      <form
        className="card stack"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            await leadsApi.addSource(lead.id, more.role, more.url.trim() || null);
            setMore({ url: '', role: 'unknown' });
            return 'Source added.';
          });
        }}
      >
        <h3>Another listing of the same job</h3>
        <div className="field">
          <label htmlFor="more-url">Address (optional)</label>
          <input
            id="more-url"
            value={more.url}
            onChange={(e) => setMore({ ...more, url: e.target.value })}
          />
        </div>
        <Choice
          label="Who published this one"
          value={more.role}
          options={ROLES}
          onChange={(role) => setMore({ ...more, role })}
        />
        <button type="submit" disabled={busy}>
          Add source
        </button>
      </form>
    </div>
  );
}

/**
 * One text and its facts. Keeps unsaved work until it is saved or given up on purpose, even when
 * the rest of the page is loaded again or the facts were changed in another window.
 */
function Reading({
  observation: o,
  busy,
  onDirty,
  onSave,
}: {
  observation: Observation;
  busy: boolean;
  onDirty: (dirty: boolean) => void;
  onSave: (revision: number, x: Extraction, evaluate: boolean) => Promise<number | null>;
}) {
  const revision = o.extraction?.revision ?? 0;
  const [base, setBase] = useState({ revision, body: o.extraction?.body ?? EMPTY_READING });
  const [saving, setSaving] = useState(false);
  /** The revision our own last save made. Any other new one comes from somewhere else. */
  const [mine, setMine] = useState<number | null>(null);
  const take = () => setBase({ revision, body: o.extraction?.body ?? EMPTY_READING });
  const moved = revision !== base.revision && !saving;
  if (moved && mine === revision) take();
  return (
    <>
      {moved && mine !== revision && (
        <div className="banner" role="alert">
          These facts were changed somewhere else. What you see here is your unsaved version.{' '}
          <button type="button" onClick={take}>
            Drop mine and load the saved facts
          </button>
        </div>
      )}
      <FactEditor
        key={base.revision}
        text={o.text!}
        initial={base.body}
        busy={busy}
        onDirty={onDirty}
        onSave={(x, evaluate) => {
          setSaving(true);
          void onSave(base.revision, x, evaluate).then((made) => {
            if (made !== null) setMine(made);
            setSaving(false);
          });
        }}
        onCheckDraft={async (draft) => {
          try {
            return await leadsApi.checkDraft(o.id, {
              expected_revision: base.revision,
              sha256: o.sha256!,
              draft,
            });
          } catch (e) {
            return { problems: explainAll(e) };
          }
        }}
      />
    </>
  );
}

function ContextEditor({
  value,
  onSave,
}: {
  value: LeadContext;
  onSave: (c: LeadContext) => void;
}) {
  const [c, setC] = useState(value);
  return (
    <div className="stack">
      <ContextFields value={c} onChange={setC} />
      <button type="button" onClick={() => onSave(c)}>
        Save kind of work
      </button>
    </div>
  );
}

const ROWS: [string, string][] = [
  ['attempted', 'Units sent'],
  ['accepted', 'Units accepted and paid'],
  ['price_per_unit', 'Price per unit'],
  ['compute_per_attempt', 'Compute per attempt'],
  ['platform_fees', 'Platform fees'],
  ['rework_cost', 'Rework cost'],
  ['other_costs', 'Other costs'],
  ['hours.review_per_attempt', 'Hours of review per attempt'],
  ['hours.rework', 'Hours of rework'],
  ['hours.acquisition', 'Hours finding clients'],
  ['hours.support', 'Hours of support'],
  ['hours.maintenance', 'Hours of maintenance'],
  ['hours.setup', 'Hours to build it (first period)'],
];
const NAMES = ['Low', 'Base', 'High'];
const PROBLEM: Record<PilotOutcome['problems'][number], string> = {
  accepted_exceeds_attempted: 'More accepted than sent',
  no_hours: 'No hours to divide by',
  unknown_inputs: 'Some inputs are unknown',
};

export function PilotPage() {
  const [currency, setCurrency] = useState('USD');
  const [period, setPeriod] = useState('month');
  const [cells, setCells] = useState<Record<string, string>>({});
  const [outcomes, setOutcomes] = useState<PilotOutcome[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const at = (n: string, k: string) => cells[`${n}.${k}`]?.trim() || null;
    const scenarios = NAMES.filter((n) => ROWS.some(([k]) => at(n, k) !== null)).map((name) => {
      const s: Record<string, unknown> = { name, hours: {} };
      for (const [k] of ROWS) {
        const [a, b] = k.split('.');
        if (b) (s.hours as Record<string, unknown>)[b] = at(name, k);
        else s[a!] = at(name, k);
      }
      return s as unknown as PilotScenario;
    });
    try {
      setOutcomes((await leadsApi.pilot({ currency, period, scenarios })).outcomes);
    } catch (err) {
      setOutcomes(null);
      setError(explain(err));
    }
  }
  const money = (v: string | null) => (v === null ? 'Unknown' : `${v} ${currency}`);
  return (
    <form className="stack" onSubmit={(e) => void submit(e)}>
      <h1>Pilot calculator</h1>
      <p className="muted">
        A projection before taxes and before paying for your time. It is not saved and never counts
        as work or income. Leave a box empty when you do not know.
      </p>
      <Problem text={error} />
      <div className="row">
        <div className="field">
          <label htmlFor="currency">Currency</label>
          <input
            id="currency"
            value={currency}
            onChange={(e) => setCurrency(e.target.value.toUpperCase())}
          />
        </div>
        <div className="field">
          <label htmlFor="period">One period is a</label>
          <input id="period" value={period} onChange={(e) => setPeriod(e.target.value)} />
        </div>
      </div>
      <table className="plain ledger-table">
        <thead>
          <tr>
            <th>Per {period || 'period'}</th>
            {NAMES.map((n) => (
              <th key={n}>{n}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {ROWS.map(([k, label]) => (
            <tr key={k}>
              <td>{label}</td>
              {NAMES.map((n) => (
                <td key={n}>
                  <input
                    aria-label={`${label}, ${n}`}
                    inputMode="decimal"
                    value={cells[`${n}.${k}`] ?? ''}
                    onChange={(e) => setCells({ ...cells, [`${n}.${k}`]: e.target.value })}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <button type="submit" className="primary">
        Calculate
      </button>
      {outcomes && (
        <table className="plain ledger-table" aria-label="Projection">
          <thead>
            <tr>
              <th>Projection</th>
              {outcomes.map((o) => (
                <th key={o.name}>{o.name}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(
              [
                ['Left after costs', (o) => money(o.net)],
                ['Per hour, first period', (o) => money(o.first_period.per_hour)],
                ['Per hour, later periods', (o) => money(o.recurring.per_hour)],
                ['Hours, first period', (o) => o.first_period.hours ?? 'Unknown'],
                ['Hours, later periods', (o) => o.recurring.hours ?? 'Unknown'],
                ['To check', (o) => o.problems.map((p) => PROBLEM[p]).join('. ') || 'Nothing'],
              ] as [string, (o: PilotOutcome) => string][]
            ).map(([label, f]) => (
              <tr key={label}>
                <td>{label}</td>
                {outcomes.map((o) => (
                  <td key={o.name}>{f(o)}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </form>
  );
}
