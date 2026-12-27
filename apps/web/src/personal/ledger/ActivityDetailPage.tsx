import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ApiError, errorMessage } from '../../api';
import { Loading } from '../../components/Loading';
import { usePersonalSession } from '../PersonalLayout';
import {
  fieldIssues,
  ledgerApi,
  newRequestKey,
  type ActivityDetail,
  type Facts,
  type Revision,
} from './api';
import { EVIDENCE_LABEL_TEXT, EvidencePicker } from './EvidencePicker';
import { uploadAndLink, uploadEvidence, linkEvidence, type PendingFile } from './evidence-upload';
import {
  KIND_LABEL,
  METHOD_LABEL,
  MODE_LABEL,
  RESULT_LABEL,
  resultsFor,
  showDate,
  TYPE_LABEL,
} from './labels';
import { request } from '../../api';
import type { ActivityKind } from '@wma/shared';

const FOLLOW_UPS: Record<string, Array<{ kind: string; label: string; parent?: boolean }>> = {
  candidacy: [
    { kind: 'confirmation', label: 'Add confirmation' },
    { kind: 'interview_invitation', label: 'Add interview invitation' },
    { kind: 'interview', label: 'Add interview' },
    { kind: 'outcome', label: 'Add outcome' },
    { kind: 'attempt', label: 'Add unfinished attempt' },
  ],
  proposal: [{ kind: 'engagement', label: 'Record engagement', parent: true }],
  engagement: [
    { kind: 'delivery', label: 'Record delivery', parent: true },
    { kind: 'payment', label: 'Record payment observed', parent: true },
  ],
  delivery: [{ kind: 'acceptance', label: 'Record acceptance', parent: true }],
};

function describeTime(r: Revision): string {
  return r.time_precision === 'unknown'
    ? 'Date unknown'
    : showDate(r.local_date, r.occurred_at, r.zone);
}

const FACT_LABEL: Record<string, string> = {
  occurred: 'When',
  result: 'Result',
  mode: 'Who did it',
  method: 'How',
  authorization_ref: 'Authorization',
  evidence_claim: 'Source evidence claim',
  role_title: 'Role',
  posting_url: 'Posting address',
  contact: 'Contact',
  description: 'Description',
  terms: 'Terms',
  acceptance_description: 'Acceptance',
  private_note: 'Private note',
};

function show(v: unknown): string {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    if ('precision' in o) {
      if (o.precision === 'unknown') return 'Date unknown';
      if (o.precision === 'date') return String(o.date);
      if (o.precision === 'local') return `${o.date} ${o.time} (${o.zone})`;
      return String(o.instant);
    }
    if ('amount' in o) return `${o.currency} ${o.amount} ${String(o.basis).replace('_', ' ')}`;
    return (
      Object.entries(o)
        .filter(([, x]) => x)
        .map(([k, x]) => `${k.replace('_', ' ')}: ${x}`)
        .join('; ') || '—'
    );
  }
  return String(v);
}

function diff(prev: Facts | null, cur: Facts): Array<[string, string, string]> {
  if (!prev) return [];
  return Object.keys(FACT_LABEL)
    .filter((k) => JSON.stringify((prev as never)[k]) !== JSON.stringify((cur as never)[k]))
    .map((k) => [FACT_LABEL[k]!, show((prev as never)[k]), show((cur as never)[k])]);
}

export function ActivityDetailPage() {
  const { id = '' } = useParams();
  const location = useLocation();
  const flash = (location.state ?? null) as { saved?: string; warnings?: string[] } | null;
  const session = usePersonalSession();
  const zone = session?.timezone ?? 'America/Chicago';
  const [detail, setDetail] = useState<ActivityDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(() => {
    ledgerApi
      .detail(id)
      .then(setDetail)
      .catch((e) =>
        setError(
          e instanceof ApiError && e.status === 404
            ? 'This activity does not exist.'
            : errorMessage(e),
        ),
      );
  }, [id]);
  useEffect(load, [load]);

  if (error)
    return (
      <p role="alert" className="banner error">
        {error} <Link to="/ledger">Back to history</Link>
      </p>
    );
  if (!detail) return <Loading pad />;
  const a = detail.activity;
  const current = detail.revisions[detail.revisions.length - 1]!;
  // Only this app records as the agent. An imported file may call itself anything.
  const sentHere = a.source_namespace === 'application' && detail.revisions[0]!.actor === 'agent';
  const typeParam = a.opportunity_type
    ? a.opportunity_variant
      ? `${a.opportunity_type}:${a.opportunity_variant}`
      : a.opportunity_type
    : 'unclassified';
  const forLabel = [a.organization_name, a.title].filter(Boolean).join(' · ');
  const followUps = detail.subject ? (FOLLOW_UPS[detail.subject.kind] ?? []) : [];

  return (
    <section className="ledger-detail">
      <p>
        <Link
          to={-1 as never}
          onClick={(e) => {
            e.preventDefault();
            history.back();
          }}
        >
          ← Back
        </Link>
      </p>
      {flash?.saved && (
        <p className="banner ok" role="status">
          {flash.saved === 'draft' ? 'Draft saved.' : 'Activity recorded.'}
        </p>
      )}
      {(flash?.warnings ?? []).map((w) => (
        <p key={w} className="banner">
          {w}
        </p>
      ))}
      {notice && (
        <p className="banner ok" role="status">
          {notice}
        </p>
      )}
      <h1>
        {KIND_LABEL[a.kind] ?? a.kind}: {a.title ?? 'Untitled'}
      </h1>
      <dl className="facts">
        <dt>History</dt>
        <dd>
          {a.domain === 'unclassified'
            ? 'Not classified yet (outside every report)'
            : `${a.domain === 'employment' ? 'Employment' : 'Commercial'} · ${TYPE_LABEL[a.opportunity_type ?? ''] ?? ''}${a.opportunity_variant ? ` (${a.opportunity_variant})` : ''}`}
        </dd>
        <dt>{a.domain === 'commercial' ? 'Client' : 'Employer'}</dt>
        <dd>{a.organization_name ?? '—'}</dd>
        <dt>When</dt>
        <dd>{describeTime(current)}</dd>
        <dt>Result</dt>
        <dd>
          {a.voided
            ? 'Voided'
            : a.status === 'draft'
              ? `Draft${a.result ? ` (${RESULT_LABEL[a.result]})` : ''}`
              : (RESULT_LABEL[a.result ?? ''] ?? '—')}
        </dd>
        <dt>How</dt>
        <dd>{METHOD_LABEL[current.facts.method] ?? current.facts.method}</dd>
        <dt>Who did it</dt>
        <dd>
          {sentHere && current.facts.mode === 'autonomous'
            ? 'WoMA, with your approval'
            : (MODE_LABEL[current.facts.mode] ?? current.facts.mode)}
          {current.facts.authorization_ref
            ? ` · authorization ${current.facts.authorization_ref}`
            : ''}
        </dd>
        {current.facts.terms && (
          <>
            <dt>Terms</dt>
            <dd>{show(current.facts.terms)}</dd>
          </>
        )}
        {current.facts.posting_url && (
          <>
            <dt>Posting</dt>
            <dd className="break">{current.facts.posting_url}</dd>
          </>
        )}
        {current.facts.private_note && (
          <>
            <dt>Private note</dt>
            <dd>{current.facts.private_note}</dd>
          </>
        )}
        {a.source_key && (
          <>
            <dt>{sentHere ? 'Sent as' : 'Imported from'}</dt>
            <dd>
              {sentHere ? 'attempt' : a.source_namespace} · {a.source_key}
            </dd>
          </>
        )}
      </dl>

      {!a.voided && (followUps.length > 0 || a.organization_id) && (
        <nav aria-label="Add to this history" className="row">
          {followUps.map((f) => {
            const q = new URLSearchParams({
              kind: f.kind,
              type: typeParam,
              for: forLabel || (KIND_LABEL[a.kind] ?? ''),
            });
            if (f.parent) {
              q.set('opportunity_id', a.opportunity_id!);
              q.set('parent_subject_id', detail.subject!.id);
            } else q.set('subject_id', detail.subject!.id);
            return (
              <Link key={f.kind} className="button" to={`/ledger/new?${q}`}>
                {f.label}
              </Link>
            );
          })}
          {a.domain === 'employment' && a.organization_id && (
            <Link
              className="button"
              to={`/ledger/new?${new URLSearchParams({ kind: 'employer_contact', type: typeParam, organization_id: a.organization_id, for: a.organization_name ?? '' })}`}
            >
              Add employer contact
            </Link>
          )}
        </nav>
      )}

      {detail.timeline.length > 1 && (
        <section className="card">
          <h2>Timeline</h2>
          <ol className="rows">
            {detail.timeline.map((t) => (
              <li key={t.activity_id}>
                <span>{showDate(t.local_date, t.occurred_at, t.zone)}</span>
                {t.activity_id === a.activity_id ? (
                  <strong>{KIND_LABEL[t.kind]}</strong>
                ) : (
                  <Link to={`/ledger/activities/${t.activity_id}`}>{KIND_LABEL[t.kind]}</Link>
                )}
                <span>
                  {t.voided
                    ? 'Voided'
                    : t.status === 'draft'
                      ? 'Draft'
                      : RESULT_LABEL[t.result ?? '']}
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <EvidenceSection detail={detail} onChange={load} />
      <CorrectionSection
        detail={detail}
        zone={zone}
        onDone={(m) => {
          setNotice(m);
          load();
        }}
      />

      <section className="card">
        <h2>Revision history</h2>
        <ol className="rows">
          {detail.revisions.map((r, i) => {
            const changes = diff(i > 0 ? detail.revisions[i - 1]!.facts : null, r.facts);
            return (
              <li key={r.event_id} className="revision">
                <div>
                  <strong>
                    {r.revision}.{' '}
                    {r.op === 'record'
                      ? 'Recorded'
                      : r.op === 'correct'
                        ? 'Corrected'
                        : r.op === 'void'
                          ? 'Voided'
                          : 'Restored'}
                  </strong>{' '}
                  <span className="muted small">
                    {new Date(r.recorded_at).toLocaleString('en-US', { timeZone: zone })} ·{' '}
                    {r.actor === 'import' ? 'import' : r.actor === 'agent' ? 'WoMA' : 'you'}
                    {r.status === 'draft' ? ' · draft' : ''}
                  </span>
                </div>
                {r.reason && <div>Reason: {r.reason}</div>}
                {changes.length > 0 && (
                  <table className="plain">
                    <thead>
                      <tr>
                        <th scope="col">Field</th>
                        <th scope="col">Before</th>
                        <th scope="col">After</th>
                      </tr>
                    </thead>
                    <tbody>
                      {changes.map(([f, b, c]) => (
                        <tr key={f}>
                          <td>{f}</td>
                          <td>{b}</td>
                          <td>{c}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </li>
            );
          })}
        </ol>
      </section>
    </section>
  );
}

function EvidenceSection({ detail, onChange }: { detail: ActivityDetail; onChange: () => void }) {
  const a = detail.activity;
  const [files, setFiles] = useState<PendingFile[]>([]);
  const [problems, setProblems] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const redactRef = useRef<HTMLInputElement>(null);
  const [redactFor, setRedactFor] = useState<{
    evidenceId: string;
    purpose: 'confirmation' | 'supporting';
    attestation: string | null;
  } | null>(null);

  async function attach() {
    const missing = files.find((f) => f.purpose === 'confirmation' && !f.attestation.trim());
    if (missing) {
      setProblems([`Say what ${missing.file.name} shows, or mark it as supporting material.`]);
      return;
    }
    setBusy(true);
    const p = await uploadAndLink(a.activity_id, a.domain, files);
    setProblems(p);
    setFiles([]);
    setBusy(false);
    onChange();
  }

  async function remove(linkId: string) {
    try {
      await request('POST', `/api/ledger/evidence-links/${linkId}/remove`, { json: { reason } });
      setRemoving(null);
      setReason('');
      onChange();
    } catch (e) {
      setProblems([errorMessage(e)]);
    }
  }

  async function redacted(file: File) {
    if (!redactFor) return;
    try {
      const up = await uploadEvidence(file, a.domain, 'other', redactFor.evidenceId);
      await linkEvidence(
        a.activity_id,
        up.evidence_id,
        redactFor.purpose,
        redactFor.attestation ? `${redactFor.attestation} (redacted copy)` : null,
      );
      onChange();
    } catch (e) {
      setProblems([errorMessage(e)]);
    } finally {
      setRedactFor(null);
    }
  }

  return (
    <section className="card">
      <h2>Evidence</h2>
      {detail.evidence.length === 0 && (
        <p className="muted">
          No files linked.
          {a.kind === 'application'
            ? ' The application still counts as self-recorded; a receipt makes it stronger.'
            : ''}
        </p>
      )}
      <ul className="rows">
        {detail.evidence.map((e) => (
          <li key={e.link_id} className={e.removed_at ? 'removed' : undefined}>
            <span>
              {e.blob_state === 'available' && !e.removed_at ? (
                <a href={`/api/ledger/evidence/${e.evidence_id}/download`} download>
                  {e.display_name}
                </a>
              ) : (
                e.display_name
              )}{' '}
              <span className="muted small">
                {EVIDENCE_LABEL_TEXT[e.label] ?? e.label} ·{' '}
                {e.purpose === 'confirmation' ? 'shows this happened' : 'supporting'} · linked{' '}
                {new Date(e.linked_at).toLocaleDateString('en-US')}
                {e.redaction_of ? ' · redacted copy' : ''}
              </span>
              {e.attestation && <span className="small"> — “{e.attestation}”</span>}
              {e.blob_state !== 'available' && (
                <span className="badge missing">File {e.blob_state}</span>
              )}
              {e.removed_at && <span className="muted small"> (removed: {e.removed_reason})</span>}
            </span>
            {!e.removed_at &&
              (removing === e.link_id ? (
                <span className="row">
                  <label>
                    Reason
                    <input value={reason} onChange={(x) => setReason(x.target.value)} autoFocus />
                  </label>
                  <button
                    type="button"
                    onClick={() => void remove(e.link_id)}
                    disabled={reason.trim().length < 3}
                  >
                    Remove link
                  </button>
                  <button type="button" onClick={() => setRemoving(null)}>
                    Keep
                  </button>
                </span>
              ) : (
                <span className="row">
                  <button type="button" onClick={() => setRemoving(e.link_id)}>
                    Remove…
                  </button>
                  {!e.redaction_of && (
                    <button
                      type="button"
                      onClick={() => {
                        setRedactFor({
                          evidenceId: e.evidence_id,
                          purpose: e.purpose,
                          attestation: e.attestation,
                        });
                        redactRef.current?.click();
                      }}
                    >
                      Add redacted copy…
                    </button>
                  )}
                </span>
              ))}
          </li>
        ))}
      </ul>
      <input
        ref={redactRef}
        type="file"
        hidden
        aria-label="Redacted copy"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void redacted(f);
        }}
      />
      {problems.map((p) => (
        <p key={p} role="alert" className="banner error">
          {p}
        </p>
      ))}
      {!a.voided && (
        <>
          <EvidencePicker files={files} onChange={setFiles} />
          {files.length > 0 && (
            <button type="button" className="primary" onClick={() => void attach()} disabled={busy}>
              Attach {files.length} file{files.length === 1 ? '' : 's'}
            </button>
          )}
        </>
      )}
    </section>
  );
}

function CorrectionSection({
  detail,
  zone,
  onDone,
}: {
  detail: ActivityDetail;
  zone: string;
  onDone: (m: string) => void;
}) {
  const a = detail.activity;
  const cur = detail.revisions[detail.revisions.length - 1]!.facts;
  const occ = cur.occurred;
  const [open, setOpen] = useState(false);
  const [dateMode, setDateMode] = useState<'date' | 'time' | 'unknown'>(
    occ.precision === 'unknown' ? 'unknown' : occ.precision === 'date' ? 'date' : 'time',
  );
  const [date, setDate] = useState(
    'date' in occ ? occ.date : (detail.revisions.at(-1)!.local_date ?? ''),
  );
  const [time, setTime] = useState(occ.precision === 'local' ? occ.time : '');
  const [result, setResult] = useState(cur.result ?? '');
  const [method, setMethod] = useState(cur.method);
  const [mode, setMode] = useState(cur.mode);
  const [note, setNote] = useState(cur.private_note ?? '');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [stale, setStale] = useState<Facts | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const key = useRef(newRequestKey());

  async function correct(e: FormEvent, finalize = false) {
    e.preventDefault();
    setErrors({});
    const occurred =
      dateMode === 'unknown'
        ? { precision: 'unknown' as const, zone }
        : dateMode === 'time' && time
          ? { precision: 'local' as const, date, time, zone }
          : { precision: 'date' as const, date, zone };
    const changes: Record<string, unknown> = {};
    if (JSON.stringify(occurred) !== JSON.stringify({ ...occ, zone: occ.zone }))
      changes.occurred = occurred;
    if ((result || null) !== cur.result) changes.result = result || null;
    if (method !== cur.method) changes.method = method;
    if (mode !== cur.mode) changes.mode = mode;
    if ((note.trim() || null) !== cur.private_note) changes.private_note = note.trim() || null;
    try {
      await ledgerApi.correct(a.activity_id, {
        idempotency_key: key.current,
        expected_revision: a.revision,
        reason: reason || (finalize ? 'Recorded the draft' : ''),
        changes,
        finalize,
      });
      key.current = newRequestKey();
      setOpen(false);
      setReason('');
      onDone(
        finalize
          ? 'Draft recorded.'
          : 'Correction saved; the earlier version stays in the history.',
      );
    } catch (err) {
      if (err instanceof ApiError && err.code === 'stale_revision') {
        setStale(
          ((err.details as { detail?: { current?: Facts } })?.detail?.current ??
            null) as Facts | null,
        );
      } else if (err instanceof ApiError && (err.status === 400 || err.status === 422)) {
        setErrors({ ...fieldIssues(err), form: err.message });
      } else setErrors({ form: errorMessage(err) });
      key.current = newRequestKey();
    }
  }

  async function voidOrRestore(op: 'void' | 'restore') {
    setErrors({});
    try {
      await ledgerApi[op](a.activity_id, {
        idempotency_key: newRequestKey(),
        expected_revision: a.revision,
        reason: voidReason,
      });
      setVoidReason('');
      onDone(op === 'void' ? 'Activity voided. You can restore it later.' : 'Activity restored.');
    } catch (err) {
      setErrors({ void: errorMessage(err) });
    }
  }

  return (
    <section className="card">
      <h2>Corrections</h2>
      {a.status === 'draft' && !a.voided && (
        <form onSubmit={(e) => void correct(e, true)} className="row">
          <p className="grow">This is a draft. It stays out of every count until you record it.</p>
          <button type="submit" className="primary">
            Record it now
          </button>
        </form>
      )}
      {!open ? (
        <button type="button" onClick={() => setOpen(true)}>
          Correct this activity…
        </button>
      ) : (
        <form onSubmit={(e) => void correct(e)}>
          {stale && (
            <div role="alert" className="banner">
              It changed since you opened it. Current values: when {show(stale.occurred)}, result{' '}
              {show(stale.result)}. Your edits are kept below;{' '}
              <button type="button" className="link" onClick={() => window.location.reload()}>
                reload the current version
              </button>{' '}
              to apply them on top of it.
            </div>
          )}
          {errors.form && (
            <p role="alert" className="banner error">
              {errors.form}
            </p>
          )}
          <fieldset className="field">
            <legend>When</legend>
            <div className="row">
              {(['date', 'time', 'unknown'] as const).map((m) => (
                <label key={m} className="inline">
                  <input
                    type="radio"
                    name="corr-when"
                    checked={dateMode === m}
                    onChange={() => setDateMode(m)}
                  />
                  {m === 'date' ? 'On a date' : m === 'time' ? 'At a time' : 'Date unknown'}
                </label>
              ))}
            </div>
            {dateMode !== 'unknown' && (
              <div className="row">
                <label>
                  Date
                  <input type="date" value={date} onChange={(e) => setDate(e.target.value)} />
                </label>
                {dateMode === 'time' && (
                  <label>
                    Time ({zone})
                    <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                  </label>
                )}
              </div>
            )}
            {errors.occurred && <span className="field-error">{errors.occurred}</span>}
          </fieldset>
          <div className="row">
            <label>
              Result
              <select value={result} onChange={(e) => setResult(e.target.value)}>
                <option value="">—</option>
                {resultsFor(a.kind as ActivityKind).map((r) => (
                  <option key={r} value={r}>
                    {RESULT_LABEL[r] ?? r}
                  </option>
                ))}
              </select>
              {errors.result && <span className="field-error">{errors.result}</span>}
            </label>
            <label>
              How
              <select value={method} onChange={(e) => setMethod(e.target.value)}>
                {Object.entries(METHOD_LABEL).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Who did it
              <select value={mode} onChange={(e) => setMode(e.target.value)}>
                {Object.entries(MODE_LABEL).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Private note
            <textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
          </label>
          <label>
            Reason for the correction (required)
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              required
              minLength={3}
            />
            {errors.reason && <span className="field-error">{errors.reason}</span>}
          </label>
          <div className="row">
            <button type="submit" className="primary">
              Save correction
            </button>
            <button type="button" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      <div className="row void-row">
        <label>
          {a.voided ? 'Reason to restore' : 'Reason to void'}
          <input value={voidReason} onChange={(e) => setVoidReason(e.target.value)} />
        </label>
        <button
          type="button"
          className={a.voided ? '' : 'danger'}
          disabled={voidReason.trim().length < 3}
          onClick={() => void voidOrRestore(a.voided ? 'restore' : 'void')}
        >
          {a.voided ? 'Restore' : 'Void'}
        </button>
        {errors.void && (
          <span role="alert" className="field-error">
            {errors.void}
          </span>
        )}
      </div>
    </section>
  );
}
