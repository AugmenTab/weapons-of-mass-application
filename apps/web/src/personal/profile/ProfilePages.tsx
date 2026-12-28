import { useCallback, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useParams } from 'react-router-dom';
import { SECTIONS, SectionName, type ProfileItem } from '@wma/shared/owner-profile';
import { ApiError, errorMessage } from '../../api';
import { Loading } from '../../components/Loading';
import {
  profileApi,
  type Preview,
  type Revision,
  type SectionOverview,
  type SectionView,
  type Source,
  type TimeWorked,
} from './api';
import { fieldLabel, inWords, KINDS, lines, SECTION_LABEL, titleOf, words } from './fields';
import { blankItem, ItemForm } from './ItemForm';

const today = () => new Date().toLocaleDateString('en-CA');
const same = (a: ProfileItem, b: ProfileItem | undefined) => !!b && sorted(a) === sorted(b);
const sorted = (v: unknown): string =>
  JSON.stringify(v, (_, x: unknown) =>
    x && typeof x === 'object' && !Array.isArray(x)
      ? Object.fromEntries(Object.entries(x).sort())
      : x,
  );
const Problem = ({ text }: { text: string | null }) =>
  text ? (
    <p role="alert" className="banner error">
      {text}
    </p>
  ) : null;

/** Which field a refused save was about, when the server says. */
const explain = (e: unknown): string => {
  const issues =
    e instanceof ApiError
      ? (e.details as { issues?: { field: string; message: string }[] } | undefined)?.issues
      : undefined;
  if (!issues?.length) return errorMessage(e);
  return issues
    .map((i) => {
      const field = i.field.split('.').filter((x) => x !== 'items' && !/^\d+$/.test(x));
      return field.length ? `${words(field.join(' '))}: ${i.message}` : i.message;
    })
    .join(' ');
};

export function ProfileLayout() {
  return (
    <div className="stack">
      <h1>Profile</h1>
      <p className="muted">Private to this machine. Nothing here is used until you approve it.</p>
      <nav aria-label="Profile" className="row">
        <NavLink to="/profile" end>
          Overview
        </NavLink>
        {SECTIONS.map((s) => (
          <NavLink key={s} to={`/profile/${s}`}>
            {SECTION_LABEL[s]}
          </NavLink>
        ))}
        <NavLink to="/profile/import">Import résumé</NavLink>
      </nav>
      <Outlet />
    </div>
  );
}

const count = (n: number) => (n === 1 ? '1 item' : `${n} items`);
const months = (p: { proven_months: number; possible_months: number }) =>
  p.possible_months >= 1200
    ? `${p.proven_months} proven, dates missing`
    : p.proven_months === p.possible_months
      ? `${p.proven_months}`
      : `${p.proven_months} proven, up to ${p.possible_months} possible`;

export function ProfileOverviewPage() {
  const [sections, setSections] = useState<SectionOverview[] | null>(null);
  const [time, setTime] = useState<TimeWorked | null>(null);
  const [pub, setPub] = useState<Awaited<ReturnType<typeof profileApi.publicView>> | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const failed = (e: unknown) => setError(errorMessage(e));
    profileApi.overview().then((r) => setSections(r.sections), failed);
    profileApi.tenure(today(), 'approved').then(setTime, failed);
    profileApi.publicView(today()).then(setPub, failed);
  }, []);
  return (
    <>
      <Problem text={error} />
      <section className="card stack" aria-labelledby="sections">
        <h2 id="sections">Sections</h2>
        {!sections && !error && <Loading />}
        <table className="plain ledger-table">
          <thead>
            <tr>
              <th>Section</th>
              <th>Approved</th>
              <th>Draft</th>
            </tr>
          </thead>
          <tbody>
            {(sections ?? []).map((s) => (
              <tr key={s.section}>
                <td>
                  <Link to={`/profile/${s.section}`}>{SECTION_LABEL[s.section]}</Link>
                </td>
                <td>
                  {s.approved
                    ? `Version ${s.approved.number}, ${count(s.approved.item_count)}`
                    : 'Nothing approved'}
                </td>
                <td>{s.pending ? 'Has changes to review' : 'No changes'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      <section className="card stack" aria-labelledby="time">
        <h2 id="time">Time worked, from approved facts</h2>
        <p className="muted small">
          Complete months as of {time?.as_of ?? 'today'}. Overlaps count once and nothing is rounded
          up.
        </p>
        {time && (
          <table className="plain ledger-table">
            <thead>
              <tr>
                <th>Work</th>
                <th>Paid months</th>
                <th>Without an agent</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Engineering for pay</td>
                <td>{months(time.engineering)}</td>
                <td />
              </tr>
              {time.competencies.map((c) => (
                <tr key={c.name}>
                  <td>{c.name}</td>
                  <td>{c.paid.known === 'absent' ? 'None (a known gap)' : months(c.paid)}</td>
                  <td>{words(c.independent)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      <section className="card stack" aria-labelledby="public">
        <h2 id="public">What a draft could use</h2>
        <p className="muted small">
          Exactly this and nothing else: approved wording of public facts, and client-approved
          evidence for proposals.
        </p>
        {pub && !pub.profile.entries.length && !pub.proposal.entries.length && (
          <p>Nothing is public.</p>
        )}
        <ul>
          {pub?.profile.entries.map((e, i) => (
            <li key={`f${i}`}>
              {e.text} {e.authorship && <span className="badge">{words(e.authorship)}</span>}
            </li>
          ))}
          {pub?.proposal.entries.map((e, i) => (
            <li key={`p${i}`}>
              {e.text} <span className="badge">Proposals</span>
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}

export function ProfileSectionPage() {
  const parsed = SectionName.safeParse(useParams().section);
  return parsed.success ? (
    <SectionEditor key={parsed.data} section={parsed.data} />
  ) : (
    <p>There is no such section.</p>
  );
}

function SectionEditor({ section }: { section: SectionName }) {
  const [view, setView] = useState<SectionView | null>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [editing, setEditing] = useState<ProfileItem | null>(null);
  const [kind, setKind] = useState(Object.keys(KINDS[section])[0]!);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [old, setOld] = useState<Revision | null>(null);
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [v, s] = await Promise.all([profileApi.section(section), profileApi.sources()]);
    setView(v);
    setSources(s.sources);
    setPicked(new Set());
  }, [section]);
  useEffect(() => {
    load().catch((e) => setError(errorMessage(e)));
  }, [load]);

  async function act(work: () => Promise<unknown>, message: string) {
    setError(null);
    setDone(null);
    try {
      await work();
      await load();
      setDone(message);
      return true;
    } catch (e) {
      setError(explain(e));
      return false;
    }
  }
  if (!view) return error ? <Problem text={error} /> : <Loading pad />;

  const approved = new Map((view.approved?.items ?? []).map((i) => [i.id, i]));
  const draftIds = new Set(view.draft.items.map((i) => i.id));
  const gone = [...approved.values()].filter((i) => !draftIds.has(i.id));
  const save = (items: ProfileItem[], message: string) =>
    act(() => profileApi.save(section, view.draft.version, items), message);
  const toggle = (id: string) =>
    setPicked((p) => {
      const next = new Set(p);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <>
      <h2>{SECTION_LABEL[section]}</h2>
      <Problem text={error} />
      {done && <p role="status">{done}</p>}
      {editing ? (
        <ItemForm
          section={section}
          item={editing}
          sources={sources}
          today={today()}
          onCancel={() => setEditing(null)}
          onSave={async (item) => {
            const known = view.draft.items.some((i) => i.id === item.id);
            const items = known
              ? view.draft.items.map((i) => (i.id === item.id ? item : i))
              : [...view.draft.items, item];
            if (await save(items, 'Saved to the draft. It is not approved yet.')) setEditing(null);
          }}
        />
      ) : (
        <>
          <div className="row">
            <div className="field">
              <label htmlFor="kind">Kind</label>
              <select id="kind" value={kind} onChange={(e) => setKind(e.target.value)}>
                {Object.entries(KINDS[section]).map(([k, d]) => (
                  <option key={k} value={k}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
            <button type="button" onClick={() => setEditing(blankItem(section, kind))}>
              Add
            </button>
          </div>
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault();
              void act(() => profileApi.addSource('document', label), 'Source added.').then(
                (ok) => ok && setLabel(''),
              );
            }}
          >
            <div className="field">
              <label htmlFor="source">New source</label>
              <input
                id="source"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="Offer letter, 2020"
              />
            </div>
            <button type="submit" disabled={!label.trim()}>
              Add source
            </button>
          </form>

          {!view.draft.items.length && !gone.length && <p>Nothing here yet.</p>}
          {view.draft.items.map((item) => {
            const was = approved.get(item.id);
            const status = !was ? 'New' : same(item, was) ? 'Approved' : 'Changed';
            const now = lines(section, item);
            const before = was ? new Map(lines(section, was)) : null;
            return (
              <article key={item.id} className="card stack" aria-label={titleOf(item)}>
                <div className="row">
                  <label className="inline">
                    {status !== 'Approved' && (
                      <input
                        type="checkbox"
                        checked={picked.has(item.id)}
                        onChange={() => toggle(item.id)}
                        aria-label={`Approve ${titleOf(item)}`}
                      />
                    )}
                    <strong>{titleOf(item)}</strong>
                  </label>
                  <span className="badge">{status}</span>
                  {item.state !== 'stated' && <span className="badge">{words(item.state)}</span>}
                </div>
                <dl className="facts">
                  {now.map(([k, v]) => (
                    <div key={k} style={{ display: 'contents' }}>
                      <dt>{k}</dt>
                      <dd>
                        {v}
                        {before && before.get(k) !== v && (
                          <span className="muted"> (approved: {before.get(k)})</span>
                        )}
                      </dd>
                    </div>
                  ))}
                  <dt>Sources</dt>
                  <dd>
                    {item.sources
                      .map((s) => sources.find((x) => x.id === s.source_id)?.label ?? 'Unknown')
                      .join(', ') || 'None'}
                  </dd>
                  <dt>Last review</dt>
                  <dd>{item.last_reviewed ?? 'Never'}</dd>
                  <dt>Id</dt>
                  <dd className="muted small">{item.id}</dd>
                </dl>
                <div className="row">
                  <button type="button" onClick={() => setEditing(item)}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="link"
                    onClick={() =>
                      void save(
                        view.draft.items.filter((i) => i.id !== item.id),
                        'Removed from the draft.',
                      )
                    }
                  >
                    Remove from draft
                  </button>
                </div>
              </article>
            );
          })}
          {gone.map((item) => (
            <article key={item.id} className="card" aria-label={titleOf(item)}>
              <label className="inline">
                <input
                  type="checkbox"
                  checked={picked.has(item.id)}
                  onChange={() => toggle(item.id)}
                />
                <span>
                  Stop approving <strong>{titleOf(item)}</strong>. It is no longer in the draft.
                </span>
              </label>
            </article>
          ))}
          <button
            type="button"
            className="primary"
            disabled={!picked.size}
            onClick={() =>
              void act(
                () =>
                  profileApi.approve(section, {
                    expected_version: view.draft.version,
                    expected_revision_id: view.approved?.id ?? null,
                    item_ids: [...picked].filter((id) => draftIds.has(id)),
                    remove_ids: [...picked].filter((id) => !draftIds.has(id)),
                  }),
                'Approved as a new version.',
              )
            }
          >
            Approve {picked.size || 'selected'}
          </button>
        </>
      )}

      <section className="card stack" aria-labelledby="history">
        <h2 id="history">Versions</h2>
        {!view.revisions.length && <p>Nothing has been approved.</p>}
        <ul className="plain">
          {view.revisions.map((r, i) => (
            <li key={r.id} className="row">
              Version {r.number}, {new Date(r.approved_at).toLocaleString()}, {count(r.item_count)}
              {r.revoked_at ? (
                <span className="badge">Revoked: {r.revoke_reason}</span>
              ) : (
                i === 0 && <span className="badge">In use</span>
              )}
              <button
                type="button"
                className="link"
                onClick={() =>
                  void profileApi.revision(r.id).then(setOld, (e) => setError(errorMessage(e)))
                }
              >
                Open version {r.number}
              </button>
              {i === 0 && !r.revoked_at && (
                <Revoke
                  onRevoke={(reason) =>
                    act(
                      () => profileApi.revoke(r.id, reason),
                      'Revoked. Earlier decisions still open.',
                    )
                  }
                />
              )}
            </li>
          ))}
        </ul>
        {old && (
          <section aria-label={`Version ${old.number}`}>
            <h3>Version {old.number}, as approved</h3>
            {old.items.map((i) => (
              <p key={i.id}>
                <strong>{titleOf(i)}</strong>:{' '}
                {lines(section, i)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join('. ')}
              </p>
            ))}
          </section>
        )}
      </section>
    </>
  );
}

function Revoke({ onRevoke }: { onRevoke: (reason: string) => Promise<unknown> }) {
  const [reason, setReason] = useState<string | null>(null);
  if (reason === null)
    return (
      <button type="button" className="link" onClick={() => setReason('')}>
        Revoke
      </button>
    );
  return (
    <form
      className="row"
      onSubmit={(e) => {
        e.preventDefault();
        void onRevoke(reason);
      }}
    >
      <input
        aria-label="Why revoke it"
        value={reason}
        onChange={(e) => setReason(e.target.value)}
      />
      <button type="submit" disabled={!reason.trim()}>
        Stop using it
      </button>
    </form>
  );
}

type Action = 'skip' | 'add' | 'amend' | 'dispute' | 'replace';
const FOUND = {
  new: 'New',
  duplicate: 'Already there',
  amend: 'Fills a blank',
  conflict: 'Disagrees with your draft',
};
const OUTCOME = { add: 'Fills a blank', conflict: 'Disagrees', retain: 'Kept: not in the text' };

export function ProfileImportPage() {
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [choices, setChoices] = useState<Record<string, Action>>({});
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function look() {
    setError(null);
    setDone(null);
    try {
      const p = await profileApi.preview(text);
      setPreview(p);
      setChoices(
        Object.fromEntries(
          p.suggestions.map((s) => [s.item.id, s.status === 'new' ? 'add' : 'skip']),
        ),
      );
    } catch (e) {
      setError(explain(e));
    }
  }
  async function add() {
    setError(null);
    try {
      const amended = Object.values(choices).filter((a) => a === 'amend' || a === 'replace').length;
      const r = await profileApi.importText({
        text,
        label: `Résumé pasted ${today()}`,
        expected_version: preview!.draft_version,
        choices: Object.entries(choices).flatMap(([id, action]) =>
          action === 'skip' ? [] : [{ id, action }],
        ),
      });
      setPreview(null);
      setDone(
        amended
          ? `Took ${r.added} into the draft, ${amended} of them into facts you already had. Nothing is approved yet.`
          : `Added ${r.added} to the draft. Nothing is approved yet.`,
      );
    } catch (e) {
      setError(explain(e));
    }
  }
  return (
    <section className="card stack">
      <h2>Import résumé text</h2>
      <Problem text={error} />
      {done && (
        <p role="status">
          {done} <Link to="/profile/facts">Review the facts</Link>
        </p>
      )}
      <div className="field">
        <label htmlFor="cv">Résumé text</label>
        <textarea
          id="cv"
          rows={12}
          value={text}
          onChange={(e) => (setText(e.target.value), setPreview(null))}
        />
        <span className="muted small">
          Read on this machine by plain rules, without a model. Check every date afterwards. An
          exact last day is stored as an end on the day after it.
        </span>
      </div>
      <button type="button" className="primary" disabled={!text.trim()} onClick={() => void look()}>
        Preview
      </button>
      {preview && (
        <>
          <h3>Found</h3>
          {!preview.suggestions.length && <p>No facts were recognized.</p>}
          {preview.suggestions.map((s) => (
            <div key={s.item.id} className="stack">
              <div className="row">
                <span>
                  Line {s.line}: <strong>{titleOf(s.item)}</strong>
                  {s.item.kind === 'employment' &&
                    ` (${s.item.employed.start} to ${s.item.employed.end ?? 'now'})`}
                  {s.status === 'new' &&
                    s.says
                      .filter((f) => f !== 'employed' && f !== 'value')
                      .map((f) => ` · ${inWords((s.item as Record<string, unknown>)[f])}`)}
                </span>
                <span className="badge">{FOUND[s.status]}</span>
                {s.status !== 'duplicate' && (
                  <select
                    aria-label={`What to do with line ${s.line}, ${titleOf(s.item)}`}
                    value={choices[s.item.id]}
                    onChange={(e) =>
                      setChoices((c) => ({ ...c, [s.item.id]: e.target.value as Action }))
                    }
                  >
                    <option value="skip">Skip</option>
                    {s.status === 'new' && <option value="add">Add to draft</option>}
                    {s.status === 'amend' && <option value="amend">Fill the blank</option>}
                    {s.status === 'conflict' && (
                      <option value="dispute">Keep both as disputed</option>
                    )}
                    {s.status === 'conflict' && <option value="replace">Use the new value</option>}
                  </select>
                )}
              </div>
              {s.changes.length > 0 && (
                <ul className="small">
                  {s.changes.map((c) => (
                    <li key={c.field}>
                      {fieldLabel('facts', s.item.kind, c.field)}: {inWords(c.current)}
                      {c.outcome !== 'retain' && ` → ${inWords(c.found)}`}{' '}
                      <span className="badge">{OUTCOME[c.outcome]}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
          {preview.untouched.length > 0 && (
            <>
              <h3>In your draft, not in this text</h3>
              <p className="muted small">These stay as they are.</p>
              <ul>
                {preview.untouched.map((i) => (
                  <li key={i.id}>{titleOf(i)}</li>
                ))}
              </ul>
            </>
          )}
          <h3>Not recognized</h3>
          <ul>
            {preview.unmapped.map((u) => (
              <li key={u.line}>
                Line {u.line}: {u.text}
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="primary"
            disabled={!Object.values(choices).some((a) => a !== 'skip')}
            onClick={() => void add()}
          >
            Add to draft
          </button>
        </>
      )}
    </section>
  );
}
