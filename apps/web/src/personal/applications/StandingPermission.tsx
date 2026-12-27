import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { request } from '../../api';
import { explain, Problem } from '../leads/shared';
import type { Act } from './ApplicationsPage';

interface Item {
  section: 'facts' | 'answers';
  id: string;
}
export interface Grant {
  id: string;
  per_day: number;
  expires_at: string;
  /** False once the profile or the rules are not those it was given under. */
  covers: boolean;
  body: {
    employers: 'verified' | string[];
    items: Item[];
    resume: { display_name: string };
  };
}
export interface Pass {
  started_at: string;
  finished_at: string | null;
  counts: Record<string, number>;
}
/** An opening that a pass could not send, and why. */
export interface Waiting {
  lead_id: string;
  title: string;
  employer: string | null;
  result: string;
  why: string | null;
  asks: string[];
  at: string;
}
interface Options {
  /** Of what is on screen. Only for that the permission can be given. */
  version: string;
  resume: { evidence_id: string; display_name: string } | null;
  items: (Item & { asks: string; value: string })[];
}
const COUNT: Record<string, string> = {
  verified: 'verified openings',
  acknowledged: 'received',
  already_tried: 'tried before',
  needs_you: 'with a question for you',
  refused: 'not accepted',
  unknown: 'unclear',
  not_sent: 'not sent',
  not_prepared: 'that could not be prepared',
  left_for_next_time: 'left for the next pass',
  failed: 'failed',
};
const RESULT: Record<string, string> = {
  needs_you: 'It has a question for you',
  not_prepared: 'It could not be prepared',
  not_sent: 'It was not sent',
  failed: 'Something went wrong',
};
const WHY: Record<string, string> = {
  'item not covered': 'it asks for something you did not allow to be given away',
  'employer not covered': 'the employer is not one you named',
  'route not covered': 'the permission is not for this kind of form',
  'profile changed': 'your profile changed',
  'resume changed': 'your resume changed',
  'rules changed': 'the rules changed',
  'not authorized': 'the permission ended before it left',
  'daily limit': 'the limit for the day was reached',
  'not verified': 'the job is not verified any more',
};

/** Applying without being asked each time. Off until the owner turns it on here. */
export function StandingPermission({
  grant,
  pass,
  waiting,
  act,
}: {
  grant: Grant | null;
  pass: Pass | null;
  waiting: Waiting[];
  act: Act;
}) {
  return (
    <section className="card stack" aria-label="Standing permission">
      <h2>Apply without asking me each time</h2>
      {grant ? (
        <>
          <p>
            <strong>{grant.covers ? 'On' : 'Given, but it covers nothing now'}</strong>, until{' '}
            {new Date(grant.expires_at).toLocaleString()}. At most {grant.per_day} a day, to{' '}
            {grant.body.employers === 'verified'
              ? 'every verified employer'
              : grant.body.employers.join(', ')}
            , with {grant.body.resume.display_name} and {grant.body.items.length} of your facts and
            answers.
          </p>
          {!grant.covers && (
            <p>
              Your profile, your resume or the rules changed since. Look at it again and give it
              anew.
            </p>
          )}
          <p>
            <button type="button" onClick={() => act('/grant/revoke')}>
              Turn off
            </button>
          </p>
        </>
      ) : (
        <p>
          <strong>Off.</strong> Nothing is sent unless you approve that very application.
        </p>
      )}
      {!grant?.covers && <Give act={act} />}
      {pass && (
        <p>
          Last pass {new Date(pass.started_at).toLocaleString()}:{' '}
          {pass.finished_at
            ? Object.entries(pass.counts)
                .map(([k, n]) => `${n} ${COUNT[k] ?? k.replaceAll('_', ' ')}`)
                .join(', ') || 'no verified opening'
            : 'still going, or it broke off'}
          .
        </p>
      )}
      {waiting.length > 0 && (
        <>
          <h3 id="waiting">Waiting for you</h3>
          <ul aria-labelledby="waiting">
            {waiting.map((w) => (
              <li key={w.lead_id} className="break">
                <Link to={`/leads/${w.lead_id}`}>{w.title}</Link>
                {w.employer && `, ${w.employer}`}. {RESULT[w.result] ?? w.result}
                {w.why && `: ${WHY[w.why] ?? w.why}`}. {w.asks.map((a) => `“${a}”`).join(', ')}{' '}
                <span className="muted">{new Date(w.at).toLocaleString()}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

/** The same id in two sections is two items. */
const keyOf = (i: Item) => `${i.section}/${i.id}`;

function Give({ act }: { act: Act }) {
  const [can, setCan] = useState<Options | null>(null);
  const [error, setError] = useState<string | null>(null);
  const look = useCallback(
    () =>
      request<Options>('GET', '/api/sending/grant/options').then(setCan, (e) =>
        setError(explain(e)),
      ),
    [],
  );
  useEffect(() => void look(), [look]);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const named = String(f.get('employers') ?? '')
      .split(/[\s,]+/)
      .filter(Boolean);
    const items = (can?.items ?? [])
      .filter((i) => f.getAll('item').includes(keyOf(i)))
      .map(({ section, id }) => ({ section, id }));
    if (!items.length) return setError('Tick what may be given away.');
    if (f.get('who') === 'named' && !named.length) return setError('Name at least one employer.');
    setError(null);
    await act('/grant', {
      version: can!.version,
      employers: f.get('who') === 'named' ? named : 'verified',
      items,
      per_day: Number(f.get('per_day')),
      days: Number(f.get('days')),
    });
    // When it was refused because something changed, the new choices are decided on anew.
    await look();
  };
  return (
    <details>
      <summary>Turn it on</summary>
      <Problem text={error} />
      {can && !can.resume && <p>File your resume as evidence first, as a PDF.</p>}
      {can?.resume && (
        <form
          key={can.version}
          className="stack"
          onSubmit={submit}
          aria-label="Give standing permission"
        >
          <p>
            After each discovery run, WoMA may apply to openings that are verified by your rules. It
            attaches {can.resume.display_name}. Questions you have no approved answer to, and
            anything to agree to, still wait for you. A change to your profile or resume ends it.
          </p>
          <fieldset>
            <legend>To whom</legend>
            <label className="inline">
              <input type="radio" name="who" value="named" defaultChecked /> Only these employers,
              by their web domain
            </label>
            <textarea name="employers" aria-label="Employer domains" placeholder="example.com" />
            <label className="inline">
              <input type="radio" name="who" value="verified" /> Every employer that is verified
            </label>
          </fieldset>
          <fieldset>
            <legend>What may be given away</legend>
            {can.items.map((i) => (
              <label key={keyOf(i)} className="inline">
                <input type="checkbox" name="item" value={keyOf(i)} /> {i.asks}: {i.value}
              </label>
            ))}
          </fieldset>
          <label>
            At most this many a day{' '}
            <input type="number" name="per_day" min={1} max={5} defaultValue={1} required />
          </label>
          <label>
            For this many days{' '}
            <input type="number" name="days" min={1} max={30} defaultValue={7} required />
          </label>
          <button type="submit" className="primary">
            Allow it
          </button>
        </form>
      )}
    </details>
  );
}
