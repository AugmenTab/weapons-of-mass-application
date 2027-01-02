import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { dedupeKey, sameJobKey } from '@wma/shared';
import type { Checked } from '@wma/shared/assessment';
import { ApiError, errorMessage, request } from '../api';
import { Loading } from '../components/Loading';
import { ledgerApi, newRequestKey } from './ledger/api';
import { usePersonalSession } from './PersonalLayout';

interface Opening {
  lead_id: string;
  key?: string | null;
  label: string;
  url: string | null;
  also: string[];
  source: string;
  employer: string | null;
  first_seen_at: string | null;
  read_through_search: boolean;
  gone: boolean;
  open?: 'listed_now' | 'recent' | 'old' | 'unknown';
  apply?: 'on_site' | 'employer_site' | 'not_stated';
  state: 'ranked' | 'excluded' | 'applied' | 'rejected' | 'repeat' | 'waiting';
  changed?: boolean;
  maybe_same?: { label: string; applied: boolean }[];
  rejected?: { reason: string; at: string } | null;
  recommendation: string | null;
  score: number | null;
  assessed_at: string | null;
  body: (Checked & { employer: string | null }) | null;
}
type Counts = Record<string, number>;
interface Step {
  step: string;
  status: string;
  detail: string | null;
  counts: Counts;
}
interface Work {
  openings: Opening[];
  passes: {
    id: string;
    started_at: string;
    finished_at: string | null;
    status: string;
    scheduled: boolean;
    steps: Step[];
  }[];
  sites: Record<string, Counts>;
  runs: {
    id: string;
    started_at: string;
    status: string;
    sources: { source: string; status: string; detail: string | null; counts: Counts }[];
  }[];
  employers: {
    name: string;
    domain: string | null;
    state: string;
    pages: number;
    statements: number;
  }[];
  researched: number;
  attempts: Counts;
  next: Record<'search' | 'applications' | 'discovery', string | null>;
}
const words = (s: string) => s.replaceAll('_', ' ');
const said = (c: Counts) =>
  Object.entries(c)
    .filter(([, n]) => n)
    .map(([k, n]) => `${n} ${words(k)}`)
    .join(', ') || 'nothing';
const at = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : 'never');
const SITE: Record<string, string> = {
  linkedin: 'LinkedIn',
  indeed: 'Indeed',
  greenhouse: 'Greenhouse',
  ashby: 'Ashby',
  lever: 'Lever',
  hn: 'Hacker News',
};
const siteOf = (u: string) =>
  /linkedin\.com/.test(u) ? 'LinkedIn' : /indeed\.com/.test(u) ? 'Indeed' : null;
/** The address on LinkedIn or Indeed first, then where else it is. */
const linksOf = (o: Opening): string[] =>
  [...(o.url ? [o.url] : []), ...o.also].sort((a, b) => Number(!siteOf(a)) - Number(!siteOf(b)));
const TABS = {
  pursue: 'Pursue',
  investigate: 'Look into',
  deprioritize: 'Low priority',
  excluded: 'Excluded',
  waiting: 'Not assessed yet',
  applied: 'Applied',
  rejected: 'Rejected',
  stale: 'May have expired',
  gone: 'Closed',
  repeat: 'Repeats',
} as const;
type Tab = keyof typeof TABS;
const tabOf = (o: Opening): Tab =>
  o.state === 'applied'
    ? 'applied'
    : o.state === 'rejected'
      ? 'rejected'
      : o.state === 'repeat'
        ? 'repeat'
        : o.gone
          ? 'gone'
          : o.state === 'excluded'
            ? 'excluded'
            : o.state === 'waiting'
              ? 'waiting'
              : // Worth it only while something shows that it is open.
                o.open === 'old' || o.open === 'unknown'
                ? 'stale'
                : o.recommendation === 'pursue' || o.recommendation === 'deprioritize'
                  ? o.recommendation
                  : 'investigate';

function List({ title, all }: { title: string; all: string[] | undefined }) {
  if (!all?.length) return null;
  return (
    <>
      <h4>{title}</h4>
      <ul>
        {all.map((x, i) => (
          <li key={i}>{x}</li>
        ))}
      </ul>
    </>
  );
}
const OPEN = {
  listed_now: 'Listed on the employer’s board now',
  recent: 'Posted in the last 30 days',
  old: 'Older than 30 days, probably expired',
  unknown: 'Nothing shows that it is still open',
} as const;
const RULE: Record<string, string> = {
  place: 'Place',
  pay: 'Pay',
  on_call: 'On-call',
  code: 'How code is written',
  client_contact: 'Client contact',
  leadership: 'Leadership',
  employer: 'Employer',
};
const STANDING: Record<string, string> = {
  fits: 'fits',
  conflicts: 'against your rules',
  unclear: 'unclear',
  not_stated: 'not stated',
};
const NEED: Record<string, string> = {
  shown: 'you have it',
  closely_related: 'you have something close',
  agents_do_it: 'agents write it',
  not_shown: 'not in your background',
};
/** Every rule with the words that answer it, so that each can be looked up in the posting. */
function Proof({ kept }: { kept: Checked['kept'] | undefined }) {
  if (!kept?.rules?.length) return null;
  return (
    <>
      <h4>Your rules, in the posting’s words</h4>
      <dl className="facts">
        {Object.entries(RULE).map(([k, name]) => {
          const r = kept.rules!.find((x) => x.rule === k);
          return (
            <div key={k} style={{ display: 'contents' }}>
              <dt>{name}</dt>
              <dd>
                <strong>{STANDING[r?.standing ?? 'not_stated']}</strong>
                {r?.posting_quote && `: “${r.posting_quote}”`}
              </dd>
            </div>
          );
        })}
      </dl>
      <List
        title="What the job is mostly about"
        all={kept.central?.map((c) => `${c.need}: ${NEED[c.standing]} (“${c.posting_quote}”)`)}
      />
    </>
  );
}
const nextStep = (o: Opening): string =>
  o.state === 'excluded'
    ? 'Nothing to do.'
    : o.body?.kept.owner_questions?.length
      ? 'Answer the question below, then open the posting and apply if it fits.'
      : o.recommendation === 'pursue'
        ? 'Open the posting and apply. WoMA applies by itself only when the opening is verified and your standing permission covers it.'
        : 'Read what is uncertain, then decide.';

/** The address by which the history knows the posting again: the one that has its number. */
const addressOf = (o: Opening): string | null => {
  const all = linksOf(o);
  const number = /^linkedin:(\d+)$/.exec(o.key ?? '')?.[1];
  // What the owner collected may be here with the employer's page alone.
  if (number) all.push(`https://www.linkedin.com/jobs/view/${number}`);
  return (
    all.find((u) => o.key && sameJobKey(dedupeKey({ ats: null, atsJobId: null, url: u }), o.key)) ??
    o.url ??
    all[0] ??
    null
  );
};
/** A label is the title, then the employer in brackets. */
const named = (o: Opening) => {
  const m = /^(.*\S)\s*\(([^()]+)\)$/.exec(o.label);
  return {
    role: m?.[1] ?? o.label,
    employer: o.employer ?? o.body?.employer ?? m?.[2] ?? null,
  };
};

/** Records that the owner applied by hand, today. The history can take it back. */
function Applied({ o, done }: { o: Opening; done: () => Promise<void> }) {
  const zone = usePersonalSession()?.timezone ?? 'America/Chicago';
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [alike, setAlike] = useState<string[] | null>(null);
  // Kept until an answer came, so that a second try after a lost answer records nothing twice.
  const key = useRef(newRequestKey());
  const { role, employer } = named(o);
  const url = addressOf(o);
  if (!url || !employer)
    return (
      <p>
        <Link to="/ledger/new">Record that you applied</Link>
      </p>
    );
  const save = async (another: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const known = (await ledgerApi.organizations(employer)).organizations.find(
        (x) => x.display_name.trim().toLowerCase() === employer.trim().toLowerCase(),
      );
      await ledgerApi.record({
        idempotency_key: key.current,
        status: 'recorded',
        classification: { type: 'employment', variant: 'primary' },
        kind: 'application',
        ...(known
          ? { organization_id: known.id }
          : { new_organization: { display_name: employer.trim() } }),
        new_opportunity: { role_title: role, url },
        duplicate_decision: another ? { confirm_new: true } : null,
        facts: {
          occurred: {
            precision: 'date',
            // Written as 2026-12-30, by the owner's clock.
            date: new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(new Date()),
            zone,
          },
          result: 'submitted',
          method: 'online',
          mode: 'personal',
          authorization_ref: null,
          role_title: role,
          posting_url: url,
          contact: { organization_name: employer.trim() },
          terms: null,
          acceptance_description: null,
          private_note: null,
        },
      });
      await done();
    } catch (e) {
      if (e instanceof ApiError) key.current = newRequestKey();
      if (e instanceof ApiError && e.code === 'possible_duplicate')
        setAlike(
          (
            (e.details as { detail?: { candidates?: { label: string }[] } } | null)?.detail
              ?.candidates ?? []
          ).map((c) => c.label),
        );
      else setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      {alike ? (
        <p role="alert" className="banner">
          Not recorded yet. Your history already has an application like this
          {alike.length > 0 && `: ${alike.join(', ')}`}.{' '}
          <button type="button" disabled={busy} onClick={() => void save(true)}>
            This is a different job, record it
          </button>
        </p>
      ) : (
        <button type="button" disabled={busy} onClick={() => void save(false)}>
          I applied
        </button>
      )}
      {error && (
        <p role="alert" className="banner error">
          Not recorded. {error}
        </p>
      )}
    </div>
  );
}

const decide = (o: Opening, reason: string | null) =>
  request('PUT', `/api/work/openings/${o.lead_id}/rejection`, { json: { reason } });

/** Turns an opening down, for a reason in the owner's own words. */
function Reject({ o, done }: { o: Opening; done: () => Promise<void> }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="danger" onClick={() => setOpen(true)}>
        Reject
      </button>
      {open && <RejectBox o={o} done={done} close={() => setOpen(false)} />}
    </>
  );
}
function RejectBox({
  o,
  done,
  close,
}: {
  o: Opening;
  done: () => Promise<void>;
  close: () => void;
}) {
  const box = useRef<HTMLDialogElement>(null);
  useEffect(() => box.current?.showModal(), []);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useId();
  const save = async () => {
    if (!reason.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await decide(o, reason.trim());
      await done();
      close();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <dialog ref={box} className="modal" onClose={close} aria-labelledby={`${id}-title`}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h3 id={`${id}-title`}>Reject this opening?</h3>
        <p>{o.label}</p>
        <label htmlFor={`${id}-reason`}>Reason</label>
        <textarea
          id={`${id}-reason`}
          required
          rows={5}
          maxLength={2000}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        {error && (
          <p role="alert" className="banner error">
            Not rejected. {error}
          </p>
        )}
        <div className="row">
          <button type="submit" className="danger" disabled={busy || !reason.trim()}>
            Reject opening
          </button>
          <button type="button" onClick={close}>
            Cancel
          </button>
        </div>
      </form>
    </dialog>
  );
}
function Rejected({ o, done }: { o: Opening; done: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const undo = async () => {
    setBusy(true);
    setError(null);
    try {
      await decide(o, null);
      await done();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const { reason, at: when } = o.rejected!;
  return (
    <div>
      <p>You rejected this on {new Date(when).toLocaleDateString()}:</p>
      <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{reason}</p>
      <button type="button" disabled={busy} onClick={() => void undo()}>
        Undo rejection
      </button>
      {error && (
        <p role="alert" className="banner error">
          Not undone. {error}
        </p>
      )}
    </div>
  );
}

function One({ o, fresh, done }: { o: Opening; fresh: boolean; done: () => Promise<void> }) {
  const k = o.body?.kept;
  const [link, ...others] = linksOf(o);
  return (
    <li className="card">
      <h3>
        {link ? (
          <a href={link} target="_blank" rel="noreferrer">
            {o.label}
          </a>
        ) : (
          o.label
        )}
      </h3>
      <p className="muted">
        {fresh && <strong>New · </strong>}
        {o.open && `${OPEN[o.open]} · `}
        {o.apply === 'on_site' && <strong>One-click apply · </strong>}
        {o.apply === 'employer_site' && 'Applies on the employer’s site · '}
        {SITE[o.source.replace(/-eu$/, '')] ?? o.source}
        {o.score !== null && ` · rank ${o.score}`}
        {k?.match && ` · ${words(k.match)}`}
        {o.first_seen_at && ` · found ${new Date(o.first_seen_at).toLocaleDateString()}`}
        {others.map((u) => (
          <span key={u}>
            {' · '}
            <a href={u} target="_blank" rel="noreferrer">
              also on {siteOf(u) ?? 'the employer’s board'}
            </a>
          </span>
        ))}
        {' · '}
        <Link to={`/leads/${o.lead_id}`}>record</Link>
      </p>
      {o.changed && o.state === 'waiting' && (
        <p>The posting has changed since it was assessed. The next batch assesses it again.</p>
      )}
      {!!o.maybe_same?.length && (
        <p className="banner">
          Possible duplicate. At this employer the same title is also on{' '}
          {o.maybe_same.map((x, i) => (
            <span key={i}>
              {i > 0 && ', '}“{x.label}”{x.applied && ' (you applied)'}
            </span>
          ))}
          .
        </p>
      )}
      {o.state === 'applied' ? (
        <p>
          You applied. A mistake can be taken back in your <Link to="/ledger">history</Link>.
        </p>
      ) : o.state === 'rejected' && o.rejected ? (
        <Rejected o={o} done={done} />
      ) : (
        <div className="row">
          <Applied o={o} done={done} />
          <Reject o={o} done={done} />
        </div>
      )}
      {k?.explanation && <p>{k.explanation}</p>}
      <Proof kept={k} />
      {o.state === 'excluded' && (
        <List
          title="Why it is excluded"
          all={
            o.body
              ? [
                  ...(k?.exclusions ?? [])
                    .filter((e) => o.body!.established.includes(e.ground))
                    .map((e) => `${words(e.ground)}: “${e.posting_quotes.join('” “')}”`),
                  ...o.body.independent.map((e) => `${words(e.ground)}: “${e.words}”`),
                ]
              : ['A fixed rule of yours. The record shows which one.']
          }
        />
      )}
      {o.body && (
        <details>
          <summary>Strengths, gaps and what is uncertain</summary>
          <p>
            <strong>Next:</strong> {nextStep(o)}
          </p>
          <List
            title="Strengths"
            all={k?.strengths?.map((s) => `${s.strength} (posting: “${s.posting_quote}”)`)}
          />
          <List
            title="Gaps"
            all={k?.gaps?.map((g) => `${g.gap} (${words(g.demand)}): ${g.significance}`)}
          />
          <List
            title="Uncertain"
            all={k?.uncertainties?.map((u) => `${u.matter}: ${u.would_change}`)}
          />
          <List title="Still to find out" all={k?.research} />
          <List title="Only you can say" all={k?.owner_questions?.map((q) => q.question)} />
          <List title="Notes of the check" all={o.body.notes} />
          {o.read_through_search && (
            <p className="muted">
              Read through a web search: the words are close to the page and no exact copy. Look at
              the posting before you rely on them.
            </p>
          )}
        </details>
      )}
    </li>
  );
}

/** Everything the unattended search found, the best first, and how its last passes went. */
export function OpeningsPage() {
  const [data, setData] = useState<Work | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>('pursue');
  const [most, setMost] = useState(40);
  const [onlyNew, setOnlyNew] = useState(false);
  const [oneClick, setOneClick] = useState(false);
  const load = () =>
    request<Work>('GET', '/api/work').then(setData, (e) => setError(errorMessage(e)));
  useEffect(() => void load(), []);
  const groups = useMemo(() => {
    const g = Object.fromEntries(Object.keys(TABS).map((k) => [k, []])) as unknown as Record<
      Tab,
      Opening[]
    >;
    for (const o of data?.openings ?? []) {
      g[tabOf(o)].push(o);
    }
    return g;
  }, [data]);
  if (error)
    return (
      <p role="alert" className="banner error">
        {error}
      </p>
    );
  if (!data) return <Loading />;
  const last = data.passes[0];
  const nextSearch = data.passes
    .flatMap((p) => p.steps.find((s) => s.step === 'next search')?.detail ?? [])
    .at(0);
  // Its detail is when the batch began.
  const batch = data.passes.flatMap((p) => p.steps.find((s) => s.step === 'batch') ?? []).at(0);
  const ready = last?.steps.some((s) => s.step === 'postings');
  const isNew = (o: Opening) =>
    !!batch?.detail && !!o.assessed_at && new Date(o.assessed_at) >= new Date(batch.detail);
  const shown = groups[tab].filter(
    (o) => (!onlyNew || isNew(o)) && (!oneClick || o.apply === 'on_site'),
  );
  const failed = [
    ...(last?.steps ?? [])
      .filter((s) => s.status !== 'ok' && s.step !== 'batch')
      .map((s) => `${s.step}: ${s.detail ?? words(s.status)}`),
    ...(data.runs.find((r) => r.sources.length > 2)?.sources ?? [])
      .filter((s) => s.status !== 'ok')
      .map((s) => `${s.source}: ${s.detail ?? words(s.status)}`),
  ];
  return (
    <div className="stack">
      <h1>Openings</h1>
      <section className="card" aria-labelledby="work-heading">
        <h2 id="work-heading">Unattended search</h2>
        <dl className="facts">
          <dt>Last pass</dt>
          <dd>
            {last
              ? `${at(last.started_at)}, ${last.status}${last.scheduled ? ', started by the schedule' : ', started by hand'}`
              : 'none yet'}
          </dd>
          {batch?.detail && (
            <>
              <dt>Batch of {at(batch.detail)}</dt>
              <dd>
                {batch.status === 'ok'
                  ? 'done'
                  : ready
                    ? 'every posting is read and assessed; employers are still being looked up'
                    : 'still reading and assessing'}
              </dd>
            </>
          )}
          <dt>Next batch</dt>
          <dd>
            {!data.next.search
              ? 'the search schedule is off'
              : nextSearch
                ? at(nextSearch)
                : 'when this pass is over'}
          </dd>
          {Object.entries(data.sites).map(([s, c]) => (
            <div key={s} style={{ display: 'contents' }}>
              <dt>{SITE[s] ?? s}</dt>
              <dd>{said(c)}</dd>
            </div>
          ))}
          <dt>Employers researched</dt>
          <dd>
            {data.researched} with pages on file, {data.employers.length} found by the search
          </dd>
          <dt>Application attempts</dt>
          <dd>
            {said(data.attempts)}. <Link to="/applications">Applications</Link>
          </dd>
        </dl>
        {failed.length > 0 && (
          <details>
            <summary>{failed.length} sources or steps did not go through as a whole</summary>
            <ul>
              {failed.map((f, i) => (
                <li key={i}>{f}</li>
              ))}
            </ul>
          </details>
        )}
      </section>
      <div className="tabs" role="group" aria-label="Which openings">
        {(Object.keys(TABS) as Tab[]).map((t) => (
          <button
            key={t}
            type="button"
            className={t === tab ? 'active' : ''}
            aria-pressed={t === tab}
            onClick={() => {
              setTab(t);
              setMost(40);
            }}
          >
            {TABS[t]} ({groups[t].length})
          </button>
        ))}
      </div>
      <label>
        <input type="checkbox" checked={onlyNew} onChange={(e) => setOnlyNew(e.target.checked)} />{' '}
        Only new in the last batch ({groups[tab].filter(isNew).length})
      </label>
      <label>
        <input type="checkbox" checked={oneClick} onChange={(e) => setOneClick(e.target.checked)} />{' '}
        Only one-click apply ({groups[tab].filter((o) => o.apply === 'on_site').length})
      </label>
      {!shown.length && <p>None.</p>}
      <ul className="stack" style={{ listStyle: 'none', padding: 0 }}>
        {shown.slice(0, most).map((o) => (
          <One key={o.lead_id} o={o} fresh={isNew(o)} done={load} />
        ))}
      </ul>
      {shown.length > most && (
        <button type="button" onClick={() => setMost(most + 40)}>
          Show more
        </button>
      )}
      <section className="card" aria-labelledby="employers-heading">
        <h2 id="employers-heading">Employers looked up</h2>
        {!data.employers.length && <p>None yet.</p>}
        <ul>
          {data.employers.map((e) => (
            <li key={e.name}>
              {e.name}
              {e.domain && ` (${e.domain})`}:{' '}
              {e.statements
                ? `${e.statements} statements from ${e.pages} pages`
                : e.pages
                  ? `${e.pages} pages, not read yet`
                  : e.state === 'found'
                    ? 'sources found, not collected yet'
                    : e.state === 'not_found'
                      ? 'no reliable source found'
                      : 'waiting'}
            </li>
          ))}
        </ul>
      </section>
      <section className="card" aria-labelledby="passes-heading">
        <h2 id="passes-heading">Last passes</h2>
        {data.passes.map((p) => (
          <details key={p.id}>
            <summary>
              {at(p.started_at)}: {p.status}
              {p.scheduled ? '' : ', by hand'}
            </summary>
            <ul>
              {p.steps.map((s) => (
                <li key={s.step}>
                  {s.step}: {s.status}, {said(s.counts)}
                  {s.detail && ` (${s.detail})`}
                </li>
              ))}
            </ul>
          </details>
        ))}
      </section>
    </div>
  );
}
