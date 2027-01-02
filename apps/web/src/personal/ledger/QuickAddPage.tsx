import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AmountBasis,
  KIND_SUBJECT,
  UNLINKED_EMPLOYMENT_KINDS,
  type ActivityKind,
  type RecordActivityRequest,
} from '@wma/shared';
import { ApiError, errorMessage } from '../../api';
import { usePersonalSession } from '../PersonalLayout';
import { todayIn } from '../reports/period';
import { fieldIssues, ledgerApi, newRequestKey, type Organization } from './api';
import {
  KIND_LABEL,
  kindsFor,
  METHOD_LABEL,
  MODE_LABEL,
  parseTypeChoice,
  RESULT_LABEL,
  resultsFor,
  TYPE_CHOICES,
} from './labels';
import { uploadAndLinkAll, type PendingFile } from './evidence-upload';
import { EvidencePicker } from './EvidencePicker';

interface Candidate {
  subject_id: string;
  label: string;
  organization: string | null;
  reason: 'same_posting' | 'same_employer_and_title';
}

/**
 * One compact screen. Defaults: a job application, done by me. Only the fields that apply to the
 * chosen type and action are shown, and only those are sent (hidden values are dropped).
 */
export function QuickAddPage() {
  const session = usePersonalSession();
  const zone = session?.timezone ?? 'America/Chicago';
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const ctx = {
    subjectId: params.get('subject_id'),
    opportunityId: params.get('opportunity_id'),
    organizationId: params.get('organization_id'),
    parentSubjectId: params.get('parent_subject_id'),
    label: params.get('for'),
  };
  const linked = Boolean(ctx.subjectId || ctx.opportunityId);

  const [typeChoice, setTypeChoice] = useState(params.get('type') ?? 'employment:primary');
  const parsed = parseTypeChoice(typeChoice);
  const domain = parsed
    ? parsed.type === 'employment'
      ? 'employment'
      : 'commercial'
    : 'unclassified';
  const kinds = kindsFor(parsed?.type ?? null);
  const [kind, setKind] = useState<ActivityKind>(
    (params.get('kind') as ActivityKind) ?? 'application',
  );
  useEffect(() => {
    if (!kinds.includes(kind)) setKind(kinds[0]!);
  }, [typeChoice]);

  const [employer, setEmployer] = useState('');
  const [orgMatches, setOrgMatches] = useState<Organization[]>([]);
  const [forceNewOrg, setForceNewOrg] = useState(false);
  const [role, setRole] = useState('');
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [dateMode, setDateMode] = useState<'date' | 'time' | 'unknown'>('date');
  const [date, setDate] = useState(() => todayIn(zone));
  const [time, setTime] = useState('');
  const [result, setResult] = useState('');
  const [method, setMethod] = useState(() =>
    // How an interview was held is asked and not assumed: the work-search log says it.
    params.get('kind') === 'interview' ? 'unknown' : 'online',
  );
  const [mode, setMode] = useState('personal');
  const [authRef, setAuthRef] = useState('');
  const [contact, setContact] = useState<Record<string, string>>({});
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [basis, setBasis] = useState('fixed');
  const [volume, setVolume] = useState('');
  const [unit, setUnit] = useState('');
  const [acceptance, setAcceptance] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<PendingFile[]>([]);

  const [errors, setErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [busy, setBusy] = useState(false);
  const requestKey = useRef(newRequestKey());

  const results = resultsFor(kind);
  useEffect(() => {
    if (!results.includes(result)) setResult(results.length === 1 ? results[0]! : '');
  }, [kind]);

  // Organization suggestions: a suggestion is never applied without the owner seeing it.
  useEffect(() => {
    const q = employer.trim();
    if (!q || ctx.organizationId) {
      setOrgMatches([]);
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      ledgerApi
        .organizations(q)
        .then((r) => live && setOrgMatches(r.organizations))
        .catch(() => undefined);
    }, 200);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [employer, ctx.organizationId]);
  const exactOrg = useMemo(
    () =>
      orgMatches.find(
        (o) => o.display_name.trim().toLowerCase() === employer.trim().toLowerCase(),
      ) ?? null,
    [orgMatches, employer],
  );
  const useExisting = exactOrg && !forceNewOrg ? exactOrg : null;

  const isCommercial = domain === 'commercial';
  const needsOpportunity = !linked && (KIND_SUBJECT[kind] !== null || isCommercial);
  const unlinkedEmployment = domain === 'employment' && UNLINKED_EMPLOYMENT_KINDS.includes(kind);
  const showRole = domain !== 'commercial' && !linked;
  const showUrl = domain === 'employment' && !linked && !unlinkedEmployment;

  function buildRequest(
    status: 'draft' | 'recorded',
    decision: RecordActivityRequest['duplicate_decision'],
  ): RecordActivityRequest {
    const occurred =
      dateMode === 'unknown'
        ? { precision: 'unknown' as const, zone }
        : dateMode === 'time'
          ? { precision: 'local' as const, date, time, zone }
          : { precision: 'date' as const, date, zone };
    const cleanContact = Object.fromEntries(
      Object.entries({ ...contact, organization_name: employer || null }).map(([k, v]) => [
        k,
        v?.trim() ? v.trim() : null,
      ]),
    );
    const orgPart = ctx.organizationId
      ? { organization_id: ctx.organizationId }
      : useExisting
        ? { organization_id: useExisting.id }
        : employer.trim()
          ? { new_organization: { display_name: employer.trim() } }
          : {};
    const oppPart = ctx.subjectId
      ? { subject_id: ctx.subjectId }
      : ctx.opportunityId
        ? { opportunity_id: ctx.opportunityId, parent_subject_id: ctx.parentSubjectId }
        : needsOpportunity && parsed
          ? {
              new_opportunity: isCommercial
                ? { label: label.trim() || null }
                : { role_title: role.trim() || null, url: url.trim() || null },
            }
          : {};
    return {
      idempotency_key: requestKey.current,
      status,
      classification: parsed
        ? { type: parsed.type, variant: parsed.variant as never }
        : 'unclassified',
      kind,
      ...orgPart,
      ...(parsed ? oppPart : {}),
      duplicate_decision: decision,
      facts: {
        occurred,
        result: result || null,
        method: method as never,
        mode: mode as never,
        authorization_ref: mode === 'assisted' ? authRef || null : null,
        role_title: showRole ? role.trim() || null : null,
        posting_url: showUrl ? url.trim() || null : null,
        contact: cleanContact,
        terms:
          isCommercial && amount.trim()
            ? {
                amount: amount.trim(),
                currency: currency.trim().toUpperCase(),
                basis: basis as never,
                volume: volume.trim() || null,
                unit: unit.trim() || null,
              }
            : null,
        acceptance_description: isCommercial ? acceptance.trim() || null : null,
        private_note: note.trim() || null,
      },
    };
  }

  async function save(
    status: 'draft' | 'recorded',
    decision: RecordActivityRequest['duplicate_decision'] = null,
  ) {
    const unexplained = files.find((f) => f.purpose === 'confirmation' && !f.attestation.trim());
    if (unexplained) {
      setErrors({
        evidence: `Say what ${unexplained.file.name} shows, or mark it as supporting material.`,
      });
      setFormError('Check the highlighted fields. Nothing was saved.');
      return;
    }
    setBusy(true);
    setErrors({});
    setFormError(null);
    try {
      const r = await ledgerApi.record(buildRequest(status, decision));
      const linked = files.length
        ? await uploadAndLinkAll(r.activity_id, domain, files)
        : { problems: [], confirmations: 0 };
      const warnings = r.warnings
        .filter((w) => !(w.code === 'no_receipt' && linked.confirmations > 0))
        .map((w) => w.message);
      requestKey.current = newRequestKey();
      navigate(`/ledger/activities/${r.activity_id}`, {
        state: { saved: status, warnings: [...warnings, ...linked.problems] },
      });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'possible_duplicate') {
        setCandidates(
          ((e.details as { detail?: { candidates?: Candidate[] } })?.detail?.candidates ??
            []) as Candidate[],
        );
        requestKey.current = newRequestKey();
      } else if (e instanceof ApiError && (e.status === 400 || e.status === 422)) {
        setErrors(fieldIssues(e));
        setFormError('Check the highlighted fields. Nothing was saved.');
        requestKey.current = newRequestKey();
      } else {
        // Network or server trouble: keep the same request key so a retry cannot duplicate.
        setFormError(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void save('recorded');
  }

  const err = (k: string) =>
    errors[k] ? (
      <span className="field-error" id={`err-${k}`}>
        {errors[k]}
      </span>
    ) : null;
  const described = (k: string) => (errors[k] ? `err-${k}` : undefined);

  return (
    <section className="ledger-form">
      <h1>{linked ? 'Add to this history' : 'Record an activity'}</h1>
      {ctx.label && <p className="banner ok">For: {ctx.label}</p>}
      {formError && (
        <p role="alert" className="banner error">
          {formError}
        </p>
      )}
      {candidates && (
        <div role="alert" className="banner">
          <p>This looks like something you already recorded. Nothing was saved yet.</p>
          <ul className="rows">
            {candidates.map((c) => (
              <li key={c.subject_id}>
                <span>
                  {c.label}
                  {c.organization ? ` · ${c.organization}` : ''} (
                  {c.reason === 'same_posting' ? 'same posting' : 'same employer and title'})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setCandidates(null);
                    setKind(kind === 'application' ? 'confirmation' : kind);
                    void save('recorded', { link_to_subject_id: c.subject_id });
                  }}
                  disabled={busy || kind === 'application'}
                  title={
                    kind === 'application'
                      ? 'An application to the same role is already recorded; add a confirmation or other step on it instead.'
                      : undefined
                  }
                >
                  Add to that one
                </button>
                <Link to={`/ledger?subject=${c.subject_id}`}>View</Link>
              </li>
            ))}
          </ul>
          <button
            type="button"
            onClick={() => void save('recorded', { confirm_new: true })}
            disabled={busy}
          >
            It is a different role: record it separately
          </button>
        </div>
      )}
      <form onSubmit={onSubmit} noValidate>
        {!linked && (
          <div className="field">
            <label htmlFor="la-type">What was it for?</label>
            <select
              id="la-type"
              value={typeChoice}
              onChange={(e) => setTypeChoice(e.target.value)}
              aria-describedby={described('classification') ?? described('variant')}
            >
              {TYPE_CHOICES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
            {err('classification')}
            {err('variant')}
          </div>
        )}
        <div className="field">
          <label htmlFor="la-kind">What happened?</label>
          <select
            id="la-kind"
            value={kind}
            onChange={(e) => setKind(e.target.value as ActivityKind)}
            aria-describedby={described('kind')}
          >
            {kinds.map((k) => (
              <option key={k} value={k}>
                {KIND_LABEL[k]}
              </option>
            ))}
          </select>
          {err('kind')}
        </div>

        {!ctx.organizationId && !linked && (
          <div className="field">
            <label htmlFor="la-org">
              {isCommercial ? 'Client or counterparty (optional)' : 'Employer'}
            </label>
            <input
              id="la-org"
              value={employer}
              onChange={(e) => {
                setEmployer(e.target.value);
                setForceNewOrg(false);
              }}
              list="la-org-list"
              autoComplete="off"
            />
            <datalist id="la-org-list">
              {orgMatches.map((o) => (
                <option key={o.id} value={o.display_name} />
              ))}
            </datalist>
            {exactOrg && (
              <label className="inline">
                <input
                  type="checkbox"
                  checked={forceNewOrg}
                  onChange={(e) => setForceNewOrg(e.target.checked)}
                />
                {forceNewOrg
                  ? 'A different organization with this name'
                  : `Uses your existing ${exactOrg.display_name}${exactOrg.roles.length ? ` (${exactOrg.roles.join(' and ')})` : ''}. Tick if it is a different one.`}
              </label>
            )}
            {err('organization_id')}
          </div>
        )}

        {isCommercial && needsOpportunity && (
          <div className="field">
            <label htmlFor="la-label">Opportunity label</label>
            <input
              id="la-label"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              aria-describedby={described('label')}
            />
            {err('label')}
          </div>
        )}
        {showRole && (
          <div className="field">
            <label htmlFor="la-role">Role</label>
            <input id="la-role" value={role} onChange={(e) => setRole(e.target.value)} />
          </div>
        )}
        {showUrl && (
          <div className="field">
            <label htmlFor="la-url">Posting address (optional)</label>
            <input
              id="la-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              inputMode="url"
            />
          </div>
        )}

        <fieldset className="field">
          <legend>When</legend>
          <div className="row">
            {(['date', 'time', 'unknown'] as const).map((m) => (
              <label key={m} className="inline">
                <input
                  type="radio"
                  name="la-when"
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
                <input
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                  aria-describedby={described('occurred')}
                />
              </label>
              {dateMode === 'time' && (
                <label>
                  Time ({zone})
                  <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
                </label>
              )}
            </div>
          )}
          {dateMode === 'unknown' && (
            <p className="muted small">It stays out of dated totals until you add the date.</p>
          )}
          {err('occurred')}
        </fieldset>

        <div className="row">
          <div className="field">
            <label htmlFor="la-result">Result</label>
            <select
              id="la-result"
              value={result}
              onChange={(e) => setResult(e.target.value)}
              aria-describedby={described('result')}
            >
              <option value="">Choose…</option>
              {results.map((r) => (
                <option key={r} value={r}>
                  {RESULT_LABEL[r] ?? r}
                </option>
              ))}
            </select>
            {err('result')}
          </div>
          <div className="field">
            <label htmlFor="la-method">How</label>
            <select id="la-method" value={method} onChange={(e) => setMethod(e.target.value)}>
              {Object.entries(METHOD_LABEL).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="la-mode">Who did it</label>
            <select id="la-mode" value={mode} onChange={(e) => setMode(e.target.value)}>
              {Object.entries(MODE_LABEL).map(([v, l]) => (
                <option key={v} value={v}>
                  {l}
                </option>
              ))}
            </select>
          </div>
        </div>
        {mode === 'assisted' && (
          <div className="field">
            <label htmlFor="la-auth">Authorization reference</label>
            <input id="la-auth" value={authRef} onChange={(e) => setAuthRef(e.target.value)} />
          </div>
        )}

        {isCommercial && (
          <fieldset className="field">
            <legend>Terms (optional)</legend>
            <div className="row">
              <label>
                Amount
                <input
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  inputMode="decimal"
                  aria-describedby={described('terms') ?? described('amount')}
                />
              </label>
              <label>
                Currency
                <input
                  value={currency}
                  onChange={(e) => setCurrency(e.target.value)}
                  maxLength={3}
                />
              </label>
              <label>
                Basis
                <select value={basis} onChange={(e) => setBasis(e.target.value)}>
                  {AmountBasis.options
                    .filter((b) => (kind === 'payment' ? b === 'payment' : b !== 'payment'))
                    .map((b) => (
                      <option key={b} value={b}>
                        {b === 'payment' ? 'Amount paid' : b.replace('_', ' ')}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Volume
                <input
                  value={volume}
                  onChange={(e) => setVolume(e.target.value)}
                  inputMode="decimal"
                />
              </label>
              <label>
                Unit
                <input value={unit} onChange={(e) => setUnit(e.target.value)} />
              </label>
            </div>
            {err('terms')}
            {err('basis')}
            {err('amount')}
            <label>
              Acceptance, in plain words
              <input value={acceptance} onChange={(e) => setAcceptance(e.target.value)} />
            </label>
          </fieldset>
        )}

        <details className="field">
          <summary>Contact details</summary>
          <div className="row">
            {[
              ['person', 'Person'],
              ['street', 'Street or internet address'],
              ['city', 'City'],
              ['state', 'State'],
              ['postal_code', 'ZIP'],
              ['phone', 'Phone'],
              ['email', 'Email'],
              ['fax', 'Fax'],
              ['web_address', 'Website'],
              ['intermediary', 'Posted through (job board or agency)'],
            ].map(([k, l]) => (
              <label key={k}>
                {l}
                <input
                  value={contact[k!] ?? ''}
                  onChange={(e) => setContact({ ...contact, [k!]: e.target.value })}
                />
              </label>
            ))}
          </div>
        </details>

        <EvidencePicker files={files} onChange={setFiles} />
        {err('evidence')}

        <div className="field">
          <label htmlFor="la-note">Private note (never exported)</label>
          <textarea id="la-note" value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
        </div>

        <div className="row">
          <button type="submit" className="primary" disabled={busy}>
            Record activity
          </button>
          <button type="button" onClick={() => void save('draft')} disabled={busy}>
            Save draft
          </button>
          <Link to="/ledger">Cancel</Link>
        </div>
      </form>
    </section>
  );
}
