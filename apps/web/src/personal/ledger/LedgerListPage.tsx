import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { errorMessage } from '../../api';
import { Loading } from '../../components/Loading';
import { ledgerApi, type LedgerListItem } from './api';
import {
  KIND_LABEL,
  kindsFor,
  MISSING_LABEL,
  MODE_LABEL,
  RESULT_LABEL,
  showDate,
  TYPE_LABEL,
} from './labels';

const FILTERS = ['domain', 'q', 'from', 'to', 'kind', 'status', 'evidence', 'undated'] as const;
type Filters = Partial<Record<(typeof FILTERS)[number], string>>;

const DOMAIN_TABS: Array<{ value: string; label: string }> = [
  { value: 'employment', label: 'Employment' },
  { value: 'commercial', label: 'Commercial' },
  { value: 'unclassified', label: 'Needs classification' },
];

/**
 * Employment and commercial histories are separate views (employment first). Filters live in the
 * address, so returning from a detail page keeps them.
 */
export function LedgerListPage() {
  const [params, setParams] = useSearchParams();
  const filters: Filters = Object.fromEntries(
    FILTERS.map((f) => [f, params.get(f) ?? undefined]).filter(([, v]) => v),
  );
  const domain = filters.domain ?? 'employment';
  const [items, setItems] = useState<LedgerListItem[] | null>(null);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState(filters.q ?? '');
  const key = params.toString();

  useEffect(() => {
    let live = true;
    setItems(null);
    setError(null);
    ledgerApi
      .list({ ...filters, domain })
      .then((r) => {
        if (!live) return;
        setItems(r.items);
        setNext(r.next_cursor);
      })
      .catch((e) => live && setError(errorMessage(e)));
    return () => {
      live = false;
    };
  }, [key]);

  function set(patch: Filters) {
    const nextParams = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v) nextParams.set(k, v);
      else nextParams.delete(k);
    }
    setParams(nextParams);
  }

  async function more() {
    if (!next) return;
    try {
      const r = await ledgerApi.list({ ...filters, domain, cursor: next });
      setItems([...(items ?? []), ...r.items]);
      setNext(r.next_cursor);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  function onSearch(e: FormEvent) {
    e.preventDefault();
    set({ q: q.trim() || undefined });
  }

  const kinds =
    domain === 'employment'
      ? kindsFor('employment')
      : domain === 'commercial'
        ? kindsFor('deliverable').concat(['investigation', 'experiment', 'decision'])
        : [];

  return (
    <section>
      <div className="row">
        <h1 className="grow">History</h1>
        <Link className="button" to="/ledger/import">
          Import
        </Link>
        <Link className="button primary" to="/ledger/new">
          Record an activity
        </Link>
      </div>
      <nav aria-label="History" className="tabs">
        {DOMAIN_TABS.map((t) => (
          <button
            key={t.value}
            type="button"
            aria-pressed={domain === t.value}
            className={domain === t.value ? 'active' : ''}
            onClick={() =>
              set({ domain: t.value === 'employment' ? undefined : t.value, kind: undefined })
            }
          >
            {t.label}
          </button>
        ))}
      </nav>
      <form className="filters row" onSubmit={onSearch} role="search">
        <label>
          {domain === 'commercial' ? 'Client or label' : 'Employer or role'}
          <input value={q} onChange={(e) => setQ(e.target.value)} />
        </label>
        <label>
          From
          <input
            type="date"
            value={filters.from ?? ''}
            onChange={(e) => set({ from: e.target.value || undefined })}
          />
        </label>
        <label>
          To
          <input
            type="date"
            value={filters.to ?? ''}
            onChange={(e) => set({ to: e.target.value || undefined })}
          />
        </label>
        {kinds.length > 0 && (
          <label>
            Action
            <select
              value={filters.kind ?? ''}
              onChange={(e) => set({ kind: e.target.value || undefined })}
            >
              <option value="">Any</option>
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          Status
          <select
            value={filters.status ?? ''}
            onChange={(e) => set({ status: e.target.value || undefined })}
          >
            <option value="">Recorded and drafts</option>
            <option value="recorded">Recorded</option>
            <option value="draft">Drafts</option>
            <option value="voided">Voided</option>
          </select>
        </label>
        <label>
          Evidence
          <select
            value={filters.evidence ?? ''}
            onChange={(e) => set({ evidence: e.target.value || undefined })}
          >
            <option value="">Any</option>
            <option value="with">With files</option>
            <option value="without">Without files</option>
          </select>
        </label>
        <label className="inline">
          <input
            type="checkbox"
            checked={filters.undated === '1'}
            onChange={(e) => set({ undated: e.target.checked ? '1' : undefined })}
          />
          Only undated
        </label>
        <button type="submit">Search</button>
      </form>

      {error && (
        <p role="alert" className="banner error">
          {error}
        </p>
      )}
      {!items && !error && <Loading pad />}
      {items && items.length === 0 && (
        <p className="muted">Nothing recorded matches these filters.</p>
      )}
      {items && items.length > 0 && (
        <table className="plain ledger-table">
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">{domain === 'commercial' ? 'Client' : 'Employer'}</th>
              <th scope="col">{domain === 'commercial' ? 'Opportunity' : 'Role'}</th>
              <th scope="col">Action</th>
              <th scope="col">Result</th>
              <th scope="col">Evidence</th>
              <th scope="col">Mode</th>
            </tr>
          </thead>
          <tbody>
            {items.map((i) => (
              <tr key={i.activity_id} className={i.voided ? 'voided' : undefined}>
                <td>{showDate(i.local_date)}</td>
                <td>{i.organization_name ?? <span className="muted">—</span>}</td>
                <td>
                  <Link to={`/ledger/activities/${i.activity_id}`}>{i.title ?? 'Untitled'}</Link>
                  {i.opportunity_type && i.opportunity_type !== 'employment' && (
                    <span className="muted small"> · {TYPE_LABEL[i.opportunity_type]}</span>
                  )}
                  {i.opportunity_variant === 'supplemental' && (
                    <span className="muted small"> · supplemental</span>
                  )}
                </td>
                <td>{KIND_LABEL[i.kind] ?? i.kind}</td>
                <td>
                  {i.voided
                    ? 'Voided'
                    : i.status === 'draft'
                      ? 'Draft'
                      : (RESULT_LABEL[i.result ?? ''] ?? i.result)}
                </td>
                <td>
                  {i.evidence_count > 0 ? (
                    <span className="badge connected">
                      {i.evidence_count} file{i.evidence_count === 1 ? '' : 's'}
                    </span>
                  ) : (
                    <span className="muted">None</span>
                  )}
                  {i.missing
                    .filter((m) => m !== 'date')
                    .map((m) => (
                      <span key={m} className="badge missing">
                        {MISSING_LABEL[m] ?? m}
                      </span>
                    ))}
                </td>
                <td>{MODE_LABEL[i.mode] ?? i.mode}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {next && (
        <button type="button" onClick={() => void more()}>
          Show more
        </button>
      )}
    </section>
  );
}
