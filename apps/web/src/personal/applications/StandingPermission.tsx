import { useEffect, useState, type FormEvent } from 'react';
import { request } from '../../api';
import { explain, Problem } from '../leads/shared';
import type { Act } from './ApplicationsPage';

export interface Grant {
  per_day: number;
  expires_at: string;
  /** False once the profile or the rules are not those it was given under. */
  covers: boolean;
  body: {
    employers: 'verified' | string[];
    item_ids: string[];
    resume: { display_name: string };
  };
}
export interface Pass {
  started_at: string;
  finished_at: string | null;
  counts: Record<string, number>;
}
interface Options {
  resume: { evidence_id: string; display_name: string } | null;
  items: { id: string; asks: string; value: string }[];
}
const COUNT: Record<string, string> = {
  verified: 'verified openings',
  acknowledged: 'received',
  already_tried: 'tried before',
  needs_you: 'with a question for you',
  refused: 'not accepted',
  unknown: 'unclear',
  not_sent: 'stopped before sending',
  left_for_next_time: 'left for the next pass',
  failed: 'failed',
};
const counted = (k: string) => {
  const [what, why] = k.split('.');
  return why ? `not sent: ${why}` : (COUNT[what!] ?? what!);
};

/** Applying without being asked each time. Off until the owner turns it on here. */
export function StandingPermission({
  grant,
  pass,
  act,
}: {
  grant: Grant | null;
  pass: Pass | null;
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
            , with {grant.body.resume.display_name} and {grant.body.item_ids.length} of your facts
            and answers.
          </p>
          {!grant.covers && (
            <p>Your profile or the rules changed since. Look at it again and give it anew.</p>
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
                .map(([k, n]) => `${n} ${counted(k)}`)
                .join(', ') || 'no verified opening'
            : 'still going, or it broke off'}
          .
        </p>
      )}
    </section>
  );
}

function Give({ act }: { act: Act }) {
  const [can, setCan] = useState<Options | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    request<Options>('GET', '/api/sending/grant/options').then(setCan, (e) => setError(explain(e)));
  }, []);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const named = String(f.get('employers') ?? '')
      .split(/[\s,]+/)
      .filter(Boolean);
    const item_ids = f.getAll('item').map(String);
    if (!item_ids.length) return setError('Tick what may be given away.');
    if (f.get('who') === 'named' && !named.length) return setError('Name at least one employer.');
    setError(null);
    void act('/grant', {
      employers: f.get('who') === 'named' ? named : 'verified',
      item_ids,
      per_day: Number(f.get('per_day')),
      days: Number(f.get('days')),
    });
  };
  return (
    <details>
      <summary>Turn it on</summary>
      <Problem text={error} />
      {can && !can.resume && <p>File your resume as evidence first, as a PDF.</p>}
      {can?.resume && (
        <form className="stack" onSubmit={submit} aria-label="Give standing permission">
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
              <label key={i.id} className="inline">
                <input type="checkbox" name="item" value={i.id} /> {i.asks}: {i.value}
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
