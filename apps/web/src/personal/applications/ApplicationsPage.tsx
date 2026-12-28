import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { request } from '../../api';
import { explain, Problem } from '../leads/shared';
import { StandingPermission, type Grant, type Pass, type Waiting } from './StandingPermission';

interface Entry {
  field_id: string;
  question: string;
  value: string | string[] | null;
  authority: { by: 'fact' | 'answer' | 'refusal_policy' | 'approved_resume' };
}
export interface Packet {
  id: string;
  lead_id: string;
  revision: number;
  sha256: string;
  /** Prepared by an earlier version. Its body may lack parts, so only its title is shown. */
  outdated: boolean;
  body: {
    employer: string;
    title: string;
    destination: string;
    form: { action: string; hidden: { name: string; value: string | null }[] };
    resume: { display_name: string; sha256: string; evidence_id: string };
    entries: Entry[];
    blank: string[];
    blocks: { code: string; question: string | null }[];
  };
  authorization: { id: string; expires_at: string } | null;
}
export interface Attempt {
  /** The standing permission it is under. Null: the owner approved this one. */
  grant_id: string | null;
  authorization_id: string;
  /** The owner took the approval back while this was under way. */
  taken_back: boolean;
  id: string;
  lead_id: string;
  employer: string;
  title: string;
  state: string;
  receipt: { receipt_id: string | null; at: string } | null;
  activity_id: string | null;
  receipt_missing: boolean;
  events: { state: string; detail: string | null; at: string }[];
}
interface Data {
  packets: Packet[];
  attempts: Attempt[];
  grant: Grant | null;
  last_pass: Pass | null;
  waiting: Waiting[];
}
const A = '/api/sending';
const post = (path: string, json: object) => request<unknown>('POST', `${A}${path}`, { json });

const FROM: Record<Entry['authority']['by'], string> = {
  fact: 'your approved facts',
  answer: 'your approved answer to this question',
  refusal_policy: 'declined, as always',
  approved_resume: 'the file you see here',
};
const BLOCK: Record<string, string> = {
  consent: 'It asks you to agree or certify. Only you can do that',
  no_approved_answer: 'You have no approved answer to this question',
  answer_not_offered: 'Your approved answer is not one of the choices',
  answer_too_long: 'Your approved answer is longer than the form allows',
  answers_disagree: 'You approved two different answers to this question',
  self_identification: 'It requires personal details that are never given',
  upload_not_approved: 'It requires another file',
  control_not_read: 'This part of the form could not be read',
  preset_value: 'The page has already chosen something here that you did not approve',
  no_resume_field: 'The form has no place for a resume',
};
const STATE: Record<string, string> = {
  reserved: 'Reserved, nothing sent',
  sending: 'Being sent',
  acknowledged: 'Received',
  refused: 'Not accepted',
  unknown: 'Unclear whether it arrived. It is not sent again',
  not_sent: 'Not sent',
};
/** Reasons that are kept as a code. The others are words already. */
const DETAIL: Record<string, string> = {
  not_authorized: 'the approval ended before it left',
  pass_lost: 'another run had taken over',
};
const when = (iso: string) => new Date(iso).toLocaleString();

export function ApplicationsPage() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState<string | null>(null);
  const newest = useRef(0);
  const load = useCallback(async () => {
    // Only the newest look counts. An older one may be from before the last change.
    const mine = ++newest.current;
    try {
      const seen = await request<Data>('GET', A);
      if (mine === newest.current) setData(seen);
    } catch (e) {
      if (mine === newest.current) setError(explain(e));
    }
  }, []);
  useEffect(() => void load(), [load]);
  const running = useRef(new Set<string>());
  const act = async (path: string, body: object = {}) => {
    // A second click does not say the same thing twice. Anything else goes through at once, above
    // all taking an approval back.
    if (running.current.has(path)) return;
    running.current.add(path);
    setError(null);
    try {
      await post(path, body);
    } catch (e) {
      setError(explain(e));
    }
    await load();
    running.current.delete(path);
  };
  return (
    <div className="stack">
      <h1>Applications</h1>
      <Problem text={error} />
      <section className="stack" aria-label="Prepared">
        <h2>Prepared</h2>
        {data?.packets.length === 0 && (
          <p className="muted">
            Nothing is prepared. <code>docker compose run --rm applications prepare LEAD_ID</code>{' '}
            opens the form of a verified lead and fills in nothing.
          </p>
        )}
        {data?.packets.map((p) =>
          p.outdated ? <OldPacket key={p.id} p={p} /> : <PacketCard key={p.id} p={p} act={act} />,
        )}
      </section>
      {data && (
        <StandingPermission
          grant={data.grant}
          pass={data.last_pass}
          waiting={data.waiting ?? []}
          act={act}
        />
      )}
      <section className="stack" aria-label="Attempts">
        <h2>Attempts</h2>
        {data?.attempts.length === 0 && <p className="muted">None yet.</p>}
        {data?.attempts.map((a) => (
          <AttemptCard key={a.id} a={a} grant={data.grant} act={act} />
        ))}
      </section>
    </div>
  );
}
export type Act = (path: string, body?: object) => Promise<void>;

function OldPacket({ p }: { p: Packet }) {
  return (
    <article className="card stack" aria-label={`${p.body.title}, ${p.body.employer}`}>
      <h3>
        <Link to={`/leads/${p.lead_id}`}>{p.body.title}</Link>, {p.body.employer}
      </h3>
      <p>
        An earlier version of WoMA prepared this, so it cannot be approved or sent. Prepare it
        again:{' '}
        <code className="break">docker compose run --rm applications prepare {p.lead_id}</code>
      </p>
    </article>
  );
}

function PacketCard({ p, act }: { p: Packet; act: Act }) {
  const b = p.body;
  return (
    <article className="card stack" aria-label={`${b.title}, ${b.employer}`}>
      <h3>
        <Link to={`/leads/${p.lead_id}`}>{b.title}</Link>, {b.employer}
      </h3>
      <p>
        Version {p.revision}. It would go to <code>{b.form.action}</code>
      </p>
      {b.blocks.length > 0 && (
        <div role="group" aria-label="Open points">
          <h4>Open points. It cannot be sent like this</h4>
          <ul>
            {b.blocks.map((x, i) => (
              <li key={i} className="break">
                {BLOCK[x.code] ?? x.code}
                {x.question && <>: “{x.question}”</>}
              </li>
            ))}
          </ul>
        </div>
      )}
      <table className="plain ledger-table">
        <thead>
          <tr>
            <th>Question on the form</th>
            <th>What would be sent</th>
            <th>From</th>
          </tr>
        </thead>
        <tbody>
          {b.entries.map((e) => (
            <tr key={e.field_id}>
              <td>{e.question}</td>
              <td>
                {e.value === null ? (
                  <a href={`/api/ledger/evidence/${b.resume.evidence_id}/download`}>
                    {b.resume.display_name}
                  </a>
                ) : (
                  [e.value].flat().join(', ')
                )}
              </td>
              <td>{FROM[e.authority.by]}</td>
            </tr>
          ))}
          {b.form.hidden.map((x, i) => (
            <tr key={`hidden-${i}`}>
              <td>
                Not shown on the form: <code className="break">{x.name}</code>
              </td>
              <td className="break">{x.value || (x.value === null ? 'nothing' : 'empty')}</td>
              <td>set by the page itself</td>
            </tr>
          ))}
        </tbody>
      </table>
      {b.blank.length > 0 && <p>Left empty: {b.blank.join('; ')}.</p>}
      {p.authorization ? (
        <p>
          You approved this version once, until {when(p.authorization.expires_at)}.{' '}
          <code>docker compose run --rm applications send</code> sends it.{' '}
          <button
            type="button"
            onClick={() => act(`/authorizations/${p.authorization!.id}/revoke`)}
          >
            Take back
          </button>
        </p>
      ) : (
        b.blocks.length === 0 && (
          <p>
            <button
              type="button"
              className="primary"
              onClick={() => act(`/packets/${p.id}/authorize`, { sha256: p.sha256 })}
            >
              Approve sending this version once
            </button>
          </p>
        )
      )}
    </article>
  );
}

function AttemptCard({ a, grant, act }: { a: Attempt; grant: Grant | null; act: Act }) {
  return (
    <article className="card stack" aria-label={`${a.title}, ${a.employer}`}>
      <h3>
        <Link to={`/leads/${a.lead_id}`}>{a.title}</Link>, {a.employer}
      </h3>
      <p>
        <strong>{STATE[a.state] ?? a.state}.</strong>
        {a.grant_id && ' Under your standing permission.'}
        {a.receipt && (
          <>
            {' '}
            Confirmed {when(a.receipt.at)}, receipt number {a.receipt.receipt_id ?? 'not given'}.
          </>
        )}{' '}
        {a.activity_id && <Link to={`/ledger/activities/${a.activity_id}`}>Entry in history</Link>}
      </p>
      {['reserved', 'sending'].includes(a.state) && <UnderWay a={a} grant={grant} act={act} />}
      <details>
        <summary>What happened</summary>
        <ul>
          {a.events.map((e, i) => (
            <li key={i}>
              {when(e.at)}: {STATE[e.state] ?? e.state}
              {e.detail && ` (${DETAIL[e.detail] ?? e.detail.replaceAll('_', ' ')})`}
            </li>
          ))}
        </ul>
      </details>
      {a.receipt_missing && (
        <p>
          The receipt is not filed with the entry yet.{' '}
          <button type="button" onClick={() => act(`/attempts/${a.id}/receipt`)}>
            File the receipt
          </button>
        </p>
      )}
      {a.state === 'unknown' && <Settle a={a} act={act} />}
    </article>
  );
}

/** What can still be done while it is filled in. Once the form has left, nothing calls it back. */
function UnderWay({ a, grant, act }: { a: Attempt; grant: Grant | null; act: Act }) {
  if (a.grant_id)
    // The one above may be another one by now, given while this was under way.
    return a.grant_id === grant?.id && grant.covers ? (
      <p>To stop it before it leaves, turn off the permission above.</p>
    ) : (
      <p>
        The permission it was under does not hold any more. Unless the form had already left, it is
        not sent.
      </p>
    );
  if (a.taken_back)
    return <p>You took your approval back. Unless the form had already left, it is not sent.</p>;
  return (
    <p>
      You can still stop it until the form leaves.{' '}
      <button type="button" onClick={() => act(`/authorizations/${a.authorization_id}/revoke`)}>
        Take back
      </button>
    </p>
  );
}

function Settle({ a, act }: { a: Attempt; act: Act }) {
  const [outcome, setOutcome] = useState('received');
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const said = (k: string) => String(f.get(k) ?? '').trim();
    const text = said('text');
    void act(
      `/attempts/${a.id}/settle`,
      f.get('outcome') === 'received'
        ? {
            outcome: 'received',
            at: new Date(said('at')).toISOString(),
            receipt_id: said('receipt_id') || null,
            text,
          }
        : { outcome: 'refused', text },
    );
  };
  return (
    <form className="stack" onSubmit={submit} aria-label="What you found out">
      <h4>Did you hear from them about this application?</h4>
      <label>
        They say it{' '}
        <select name="outcome" value={outcome} onChange={(e) => setOutcome(e.target.value)}>
          <option value="received">was received</option>
          <option value="refused">was not received or not accepted</option>
        </select>
      </label>
      {outcome === 'received' && (
        <>
          <label>
            When they said so <input type="datetime-local" name="at" required />
          </label>
          <label>
            Receipt number, if any <input name="receipt_id" maxLength={100} />
          </label>
        </>
      )}
      <label>
        What they said <textarea name="text" required minLength={3} maxLength={2000} />
      </label>
      <button type="submit">Save</button>
    </form>
  );
}
