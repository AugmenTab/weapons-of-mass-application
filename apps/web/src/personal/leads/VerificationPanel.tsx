import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { postingOf, tenantOf, type Topic } from '@wma/shared/verification';
import { errorMessage } from '../../api';
import { Choice, FieldInput, Text } from '../profile/ItemForm';
import { words } from '../profile/fields';
import { leadsApi, type Lead } from './api';
import { ResearchView } from './ResearchView';
import { explain, Problem } from './shared';
import {
  found,
  STANDING,
  STATE,
  TOPICS,
  verificationApi,
  type DecisionView,
  type Verification,
} from './verification';

const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('en-CA');
type Act = (work: () => Promise<string | void>) => Promise<boolean>;

/** Who is behind the lead, whether it is open and where it could go. Built only from saved text. */
export function VerificationPanel({
  lead,
  onChange,
}: {
  lead: Lead;
  onChange: () => Promise<void>;
}) {
  const [v, setV] = useState<Verification | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const load = useCallback(async () => setV(await verificationApi.get(lead.id)), [lead.id]);
  useEffect(() => {
    load().catch((e) => setError(errorMessage(e)));
  }, [load]);
  const act: Act = async (work) => {
    setError(null);
    setDone(null);
    try {
      const message = await work();
      await Promise.all([load(), onChange()]);
      if (message) setDone(message);
      return true;
    } catch (e) {
      setError(explain(e));
      return false;
    }
  };
  if (!v) return <Problem text={error} />;
  const listings = lead.sources.filter((s) => s.purpose !== 'evidence');
  const latest = v.decisions[0];
  const links = new Map(v.links.map((l) => [l.source_id, l.opening_id]));
  return (
    <section className="stack" aria-label="Verification">
      <h2>Verification</h2>
      <p className="muted">
        Built only from text you saved. WoMA opens no address, fills in no form and contacts nobody.
      </p>
      <Problem text={error} />
      {done && <p role="status">{done}</p>}
      <button
        type="button"
        className="primary"
        onClick={() => void act(async () => void (await verificationApi.decide(lead.id)))}
      >
        Verify
      </button>
      {latest && <DecisionCard lead={lead} v={v} decision={latest} act={act} />}
      {v.decisions.length > 1 && (
        <details>
          <summary>Earlier decisions</summary>
          <ul>
            {v.decisions.slice(1).map((d) => (
              <li key={d.id}>
                Decision {d.number}, {d.result.as_of}: {STANDING[d.result.outcome]}
              </li>
            ))}
          </ul>
        </details>
      )}
      <ResearchView v={v} />
      <Links lead={lead} v={v} listings={listings} links={links} act={act} />
      <EvidenceForm lead={lead} act={act} />
      <CheckForm lead={lead} v={v} links={links} act={act} />
      {v.organizations.length > 1 && <RelationForm lead={lead} v={v} act={act} />}
      <Records lead={lead} v={v} />
      <p className="muted small">
        {v.evidence.kept} texts kept, {v.evidence.failed_looks} failed looks recorded. Nothing is
        deleted.
        {v.evidence.damaged.length > 0 &&
          ` ${v.evidence.damaged.length} saved texts are damaged. Restore a backup.`}
        {v.evidence.unfinished_reads > 0 && ` ${v.evidence.unfinished_reads} reads did not finish.`}
      </p>
    </section>
  );
}

/** `verification/1` recorded it under another name, by rules that no longer count. */
function publisher(s: DecisionView['result']['sources'][number]): string {
  const { may_collect, submit_here } = s as { may_collect?: boolean; submit_here?: boolean };
  if (may_collect !== undefined)
    return may_collect
      ? 'The employer uses this publisher.'
      : 'Not shown to collect applications for the employer.';
  if (submit_here === undefined) return 'Whether the employer uses this publisher is not recorded.';
  return submit_here
    ? 'By earlier rules, the employer used this publisher.'
    : 'By earlier rules, not shown to collect applications for the employer.';
}

function DecisionCard({
  lead,
  v,
  decision,
  act,
}: {
  lead: Lead;
  v: Verification;
  decision: DecisionView;
  act: Act;
}) {
  const d = decision.result;
  // Only a decision that stands today, on an opening nobody applied to, says where to go.
  const open = decision.standing === 'verified' && d.duplicate?.kind !== 'submitted';
  const [why, setWhy] = useState('');
  const org = v.organizations.find((o) => o.id === d.organization_id);
  const opening = v.openings.find((o) => o.id === d.opening_id);
  const nameOf = (id: string) => lead.sources.find((s) => s.id === id)?.url ?? 'Pasted source';
  const quotes = (ids: string[]) =>
    v.checks
      .filter((c) => ids.includes(c.id))
      .flatMap((c) => c.check.evidence.map((e) => ({ ...e, key: `${c.id}-${e.quote}` })));
  return (
    <div className="card stack" aria-label={`Decision ${decision.number}`} role="group">
      <h3>{STANDING[decision.standing]}</h3>
      <p className="muted small">
        Decision {decision.number}, {d.as_of}. Good until {d.valid_until}. It does not allow
        contacting anyone.
      </p>
      {d.duplicate && (
        <p className="banner">
          {d.duplicate.kind === 'submitted'
            ? 'You already applied to this opening. Do not repeat it.'
            : 'Another lead is about the same opening.'}
        </p>
      )}
      <dl className="facts">
        <dt>Employer or client</dt>
        <dd>{org ? org.name : 'Not said yet'}</dd>
        <dt>Opening</dt>
        <dd>
          {opening
            ? [opening.title, opening.requisition].filter(Boolean).join(', ')
            : 'Not said yet'}
        </dd>
        <dt>Applications go to</dt>
        <dd>{(open && d.destination) || 'Nowhere right now'}</dd>
      </dl>
      {d.sources.map((s) => (
        <div key={s.source_id} className="stack">
          <h4>{nameOf(s.source_id)}</h4>
          <p className="small">
            {decision.standing === 'recheck' ? 'It was: ' : ''}
            {STANDING[s.outcome]}. {publisher(s)}{' '}
            {open && s.source_id === d.source_id && d.destination
              ? 'An application could go through here.'
              : 'Do not apply through here now.'}
          </p>
          {Object.keys(s.states).length > 0 && (
            <ul className="small">
              {Object.entries(s.states).map(([t, state]) => (
                <li key={t}>
                  {TOPICS[t as Topic].label}: {STATE[state]}
                </li>
              ))}
            </ul>
          )}
          <ul>
            {s.findings.map((f, i) => (
              <li key={i}>
                {found(f)}
                {quotes(f.check_ids).length > 0 && (
                  <ul className="muted small">
                    {quotes(f.check_ids).map((q) => (
                      <li key={q.key}>“{q.quote}”</li>
                    ))}
                  </ul>
                )}
                {f.question_key && f.effect === 'owner_choice' && s.source_id === d.source_id && (
                  <div className="row small">
                    {(['accept', 'exclude'] as const).map((answer) => (
                      <button
                        key={answer}
                        type="button"
                        disabled={!why.trim()}
                        onClick={() =>
                          void act(async () => {
                            await verificationApi.answer({
                              question_key: f.question_key!,
                              answer,
                              rationale: why,
                              expires_on: null,
                            });
                            return 'Answer kept for this evidence. Verify again to use it.';
                          })
                        }
                      >
                        {answer === 'accept' ? 'Accept' : 'Exclude'}
                      </button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
          {s.skipped.length > 0 && (
            <p className="muted small">
              Not checked: {s.skipped.map((q) => words(q.check).toLowerCase()).join(', ')}.{' '}
              {s.skipped[0]!.because}
            </p>
          )}
        </div>
      ))}
      {d.sources.some(
        (s) =>
          s.source_id === d.source_id &&
          s.findings.some((f) => f.effect === 'owner_choice' && f.question_key),
      ) && <Text label="Why you decide so" value={why} onChange={setWhy} />}
    </div>
  );
}

function Links({
  lead,
  v,
  listings,
  links,
  act,
}: {
  lead: Lead;
  v: Verification;
  listings: Lead['sources'];
  links: Map<string, string | null>;
  act: Act;
}) {
  const [org, setOrg] = useState({ name: '', domain: '' });
  const [opening, setOpening] = useState({
    organization_id: '',
    title: '',
    requisition: '',
    division: '',
  });
  const submit = (e: FormEvent, work: () => Promise<string>) => {
    e.preventDefault();
    void act(work);
  };
  return (
    <details className="card" open={listings.some((s) => !links.get(s.id))}>
      <summary>Organization and opening</summary>
      <div className="stack">
        {v.suggestions.map((m) => (
          <p key={`${m.source_id}-${m.other_id}`} className="small">
            {m.strength === 'same' ? 'Same posting' : 'Possibly the same opening'} as{' '}
            {m.other_lead_id === lead.id ? 'another listing here' : 'a listing on another lead'}, by{' '}
            {m.because}. Link both to one opening if you agree.
          </p>
        ))}
        {listings.map((s, i) => (
          <div key={s.id} className="field">
            <label htmlFor={`link-${s.id}`}>{s.url ?? `Pasted source ${i + 1}`} is about</label>
            <select
              id={`link-${s.id}`}
              value={links.get(s.id) ?? ''}
              onChange={(e) =>
                void act(async () => {
                  const to = e.target.value || null;
                  await verificationApi.link(
                    s.id,
                    to,
                    links.get(s.id) ?? null,
                    to ? 'Linked by the owner' : 'Unlinked by the owner',
                  );
                  return to
                    ? 'Linked.'
                    : 'No longer linked. The earlier link stays in the history.';
                })
              }
            >
              <option value="">No opening yet</option>
              {v.openings.map((o) => (
                <option key={o.id} value={o.id}>
                  {v.organizations.find((q) => q.id === o.organization_id)?.name}: {o.title}
                  {o.requisition && ` (${o.requisition})`}
                </option>
              ))}
            </select>
          </div>
        ))}
        <form
          className="stack"
          aria-label="New organization"
          onSubmit={(e) =>
            submit(e, async () => {
              const { id } = await verificationApi.organization({
                name: org.name,
                domain: org.domain.trim() || null,
              });
              setOrg({ name: '', domain: '' });
              setOpening((o) => ({ ...o, organization_id: id }));
              return 'Organization added.';
            })
          }
        >
          <Text
            label="Organization name"
            value={org.name}
            onChange={(name) => setOrg({ ...org, name })}
          />
          <Text
            label="Its own domain"
            value={org.domain}
            onChange={(domain) => setOrg({ ...org, domain })}
          />
          <button type="submit" disabled={!org.name.trim()}>
            Add organization
          </button>
        </form>
        {v.organizations.length > 0 && (
          <form
            className="stack"
            aria-label="New opening"
            onSubmit={(e) =>
              submit(e, async () => {
                await verificationApi.opening({
                  organization_id: opening.organization_id,
                  title: opening.title,
                  requisition: opening.requisition.trim() || null,
                  division: opening.division.trim() || null,
                });
                setOpening({ ...opening, title: '', requisition: '', division: '' });
                return 'Opening added.';
              })
            }
          >
            <div className="field">
              <label htmlFor="opening-org">Organization</label>
              <select
                id="opening-org"
                value={opening.organization_id}
                onChange={(e) => setOpening({ ...opening, organization_id: e.target.value })}
              >
                <option value="">Choose</option>
                {v.organizations.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
            </div>
            <Text
              label="Opening title"
              value={opening.title}
              onChange={(title) => setOpening({ ...opening, title })}
            />
            <Text
              label="Requisition number"
              value={opening.requisition}
              onChange={(requisition) => setOpening({ ...opening, requisition })}
            />
            <Text
              label="Division"
              value={opening.division}
              onChange={(division) => setOpening({ ...opening, division })}
            />
            <button type="submit" disabled={!opening.organization_id || !opening.title.trim()}>
              Add opening
            </button>
          </form>
        )}
        {v.links.length > 0 && (
          <details>
            <summary>Link history</summary>
            <ul className="small">
              {v.links.map((l, i) => (
                <li key={i}>
                  {l.at.slice(0, 10)}:{' '}
                  {l.opening_id
                    ? `linked to ${v.openings.find((o) => o.id === l.opening_id)?.title}`
                    : 'unlinked'}
                  . {l.reason}
                  {l.rule && ` (rule ${l.rule})`}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </details>
  );
}

function EvidenceForm({ lead, act }: { lead: Lead; act: Act }) {
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  return (
    <details className="card">
      <summary>Add a supporting page</summary>
      <form
        className="stack"
        aria-label="Supporting page"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            const s = await leadsApi.addSource(lead.id, 'unknown', url.trim(), 'evidence');
            await leadsApi.observe(s.id, {
              request_key: crypto.randomUUID(),
              method: 'manual',
              text,
            });
            setUrl('');
            setText('');
            return 'Page saved. Quote it in a check.';
          });
        }}
      >
        <p className="muted small">
          Paste the text of a page you opened yourself, such as the employer’s careers page.
        </p>
        <Text label="Page address" value={url} onChange={setUrl} />
        <div className="field">
          <label htmlFor="page-text">Page text</label>
          <textarea
            id="page-text"
            rows={6}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <button type="submit" disabled={!url.trim() || !text.trim()}>
          Save page
        </button>
      </form>
    </details>
  );
}

const BURDENS = ['essay', 'test', 'account', 'attachment', 'interview', 'other'];

function CheckForm({
  lead,
  v,
  links,
  act,
}: {
  lead: Lead;
  v: Verification;
  links: Map<string, string | null>;
  act: Act;
}) {
  const [topic, setTopic] = useState<Topic>('identity');
  const form = TOPICS[topic];
  const [values, setValues] = useState<Record<string, unknown>>(form.blank);
  const [scope, setScope] = useState('');
  const [role, setRole] = useState('');
  const [obs, setObs] = useState('');
  const [quote, setQuote] = useState('');
  const [confidence, setConfidence] = useState('high');
  const [expires, setExpires] = useState(inDays(90));
  const linked = [...new Set([...links.values()].filter((x): x is string => x !== null))];
  const openings = v.openings.filter((o) => linked.includes(o.id));
  const orgs = v.organizations.filter(
    (o) =>
      openings.some((q) => q.organization_id === o.id) ||
      v.relations.some((r) => r.from_id === o.id || r.to_id === o.id),
  );
  const listings = lead.sources.filter((s) => s.purpose !== 'evidence');
  const options =
    form.scope === 'organization_id'
      ? orgs.map((o) => ({ id: o.id, label: o.name }))
      : form.scope === 'opening_id'
        ? openings.map((o) => ({ id: o.id, label: o.title }))
        : listings.map((s) => ({ id: s.id, label: s.url ?? 'Pasted source' }));
  const about = options.some((o) => o.id === scope) ? scope : (options[0]?.id ?? '');
  // Whether a role contributes is a judgment about one opening, never about the organization.
  const roles = openings.filter((o) => o.organization_id === about);
  const judged = roles.some((o) => o.id === role) ? role : (roles[0]?.id ?? null);
  const texts = textsOf(lead);
  const from = texts.find((t) => t.id === obs) ?? texts[0];
  const items = (values.items ?? []) as {
    what: string;
    obligation: string;
    minutes: number | null;
    paid: string;
  }[];
  const setItem = (i: number, over: object) =>
    setValues({ ...values, items: items.map((x, j) => (j === i ? { ...x, ...over } : x)) });
  if (!openings.length)
    return <p className="muted">Link a listing to an opening to record checks.</p>;
  return (
    <details className="card" open>
      <summary>Record a check</summary>
      <form
        className="stack"
        aria-label="Check"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            await verificationApi.check({
              topic,
              ...values,
              ...(topic === 'conduct' && values.role_contributes !== 'unknown'
                ? { role_opening_id: judged }
                : {}),
              [form.scope]: about,
              evidence: [{ observation_id: from!.id, quote }],
              confidence,
              effective_from: null,
              effective_until: null,
              expires_on: expires,
              note: null,
            });
            setQuote('');
            return 'Check recorded. Verify again to use it.';
          });
        }}
      >
        <div className="field">
          <label htmlFor="check-topic">Check</label>
          <select
            id="check-topic"
            value={topic}
            onChange={(e) => {
              const t = e.target.value as Topic;
              const url = listings[0]?.url ?? null;
              setTopic(t);
              setValues(
                t === 'board'
                  ? { ...TOPICS[t].blank, tenant: (url && tenantOf(url)) ?? '' }
                  : t === 'job'
                    ? { ...TOPICS[t].blank, posting: (url && postingOf(url)) ?? '' }
                    : TOPICS[t].blank,
              );
            }}
          >
            {Object.entries(TOPICS).map(([k, t]) => (
              <option key={k} value={k}>
                {t.label}
              </option>
            ))}
          </select>
          <span className="muted small">{form.help}</span>
        </div>
        <div className="field">
          <label htmlFor="check-scope">About</label>
          <select id="check-scope" value={about} onChange={(e) => setScope(e.target.value)}>
            {options.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        {form.fields.map((f) => (
          <FieldInput
            key={`${topic}-${f.key}`}
            field={f}
            value={values[f.key] ?? null}
            onChange={(x) => setValues((q) => ({ ...q, [f.key]: x }))}
          />
        ))}
        {topic === 'conduct' && values.role_contributes !== 'unknown' && judged && (
          <div className="field">
            <label htmlFor="check-role">Judged for this opening</label>
            <select id="check-role" value={judged} onChange={(e) => setRole(e.target.value)}>
              {roles.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title}
                </option>
              ))}
            </select>
          </div>
        )}
        {topic === 'burden' && (
          <fieldset className="stack">
            <legend>Items asked for</legend>
            {items.map((x, i) => (
              <div key={i} className="stack" role="group" aria-label={`Item ${i + 1}`}>
                <Choice
                  label="Item"
                  value={x.what}
                  options={BURDENS}
                  onChange={(what) => setItem(i, { what })}
                />
                <Choice
                  label="Is it required"
                  value={x.obligation}
                  options={['required', 'optional', 'unclear']}
                  onChange={(obligation) => setItem(i, { obligation })}
                />
                <FieldInput
                  field={{ key: 'minutes', label: 'Minutes', type: 'number', optional: true }}
                  value={x.minutes}
                  onChange={(minutes) => setItem(i, { minutes })}
                />
                <Choice
                  label="Paid"
                  value={x.paid}
                  options={['not_stated', 'no', 'yes']}
                  onChange={(paid) => setItem(i, { paid })}
                />
              </div>
            ))}
            <button
              type="button"
              onClick={() =>
                setValues({
                  ...values,
                  items: [
                    ...items,
                    { what: 'essay', obligation: 'required', minutes: null, paid: 'not_stated' },
                  ],
                })
              }
            >
              Add item
            </button>
          </fieldset>
        )}
        <div className="field">
          <label htmlFor="check-from">Quoted from</label>
          <select id="check-from" value={from?.id ?? ''} onChange={(e) => setObs(e.target.value)}>
            {texts.map((t) => (
              <option key={t.id} value={t.id}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
        {from && (
          <details>
            <summary>Show the text</summary>
            <pre style={{ whiteSpace: 'pre-wrap' }}>{from.text}</pre>
          </details>
        )}
        <div className="field">
          <label htmlFor="check-quote">Exact words</label>
          <textarea
            id="check-quote"
            rows={2}
            value={quote}
            onChange={(e) => setQuote(e.target.value)}
          />
        </div>
        <Choice
          label="Confidence"
          value={confidence}
          options={['high', 'medium', 'low']}
          onChange={setConfidence}
        />
        <div className="field">
          <label htmlFor="check-expires">Check again on</label>
          <input
            id="check-expires"
            type="date"
            value={expires}
            onChange={(e) => setExpires(e.target.value)}
          />
        </div>
        <button type="submit" disabled={!from || quote.trim().length < 3}>
          Record check
        </button>
      </form>
    </details>
  );
}

const textsOf = (lead: Lead) =>
  lead.sources.flatMap((s) => {
    const last = [...s.observations].reverse().find((o) => o.text !== null);
    return last ? [{ id: last.id, label: s.url ?? 'Pasted source', text: last.text! }] : [];
  });

/** Dated ties between organizations. Findings about one are shown for the other, never copied. */
function RelationForm({ lead, v, act }: { lead: Lead; v: Verification; act: Act }) {
  const texts = textsOf(lead);
  const [r, setR] = useState({
    from: '',
    to: '',
    kind: 'parent_of',
    starts: '',
    ends: '',
    still: 'yes',
    obs: '',
    quote: '',
  });
  const set = (over: Partial<typeof r>) => setR({ ...r, ...over });
  const pick = (
    label: string,
    key: 'from' | 'to' | 'obs',
    options: { id: string; label: string }[],
  ) => (
    <div className="field">
      <label htmlFor={`rel-${key}`}>{label}</label>
      <select id={`rel-${key}`} value={r[key]} onChange={(e) => set({ [key]: e.target.value })}>
        <option value="">Choose</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
  const orgs = v.organizations.map((o) => ({ id: o.id, label: o.name }));
  const name = (id: string) => v.organizations.find((o) => o.id === id)?.name;
  return (
    <details className="card">
      <summary>Ties between organizations</summary>
      <ul className="small">
        {v.relations.map((q) => (
          <li key={q.id}>
            {name(q.from_id)} {q.kind.replaceAll('_', ' ')} {name(q.to_id)}, from {q.starts}{' '}
            {q.ends === null ? 'until now' : `to ${q.ends}`}
          </li>
        ))}
      </ul>
      <form
        className="stack"
        aria-label="Tie"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            await verificationApi.relation({
              from_id: r.from,
              to_id: r.to,
              kind: r.kind as 'parent_of',
              starts: r.starts.trim() || 'unknown',
              ends: r.still === 'yes' ? null : r.ends.trim() || 'unknown',
              evidence: [{ observation_id: r.obs, quote: r.quote }],
            });
            set({ quote: '' });
            return 'Tie recorded. Verify again to use it.';
          });
        }}
      >
        {pick('This organization', 'from', orgs)}
        <Choice
          label="Tie"
          value={r.kind}
          options={['parent_of', 'renamed_to', 'spun_off', 'acquired', 'successor_of']}
          onChange={(kind) => set({ kind })}
        />
        {pick('That organization', 'to', orgs)}
        <Text
          label="Since"
          value={r.starts}
          onChange={(starts) => set({ starts })}
          help="YYYY, YYYY-MM or YYYY-MM-DD. Empty: unknown."
        />
        <Choice
          label="Still so"
          value={r.still}
          options={['yes', 'no']}
          onChange={(still) => set({ still })}
        />
        {r.still === 'no' && (
          <Text
            label="Ended"
            value={r.ends}
            onChange={(ends) => set({ ends })}
            help="Empty: unknown."
          />
        )}
        {pick('Words come from', 'obs', texts)}
        <Text label="Words that say so" value={r.quote} onChange={(quote) => set({ quote })} />
        <button
          type="submit"
          disabled={!r.from || !r.to || r.from === r.to || !r.obs || r.quote.trim().length < 3}
        >
          Record tie
        </button>
      </form>
    </details>
  );
}

function Records({ lead, v }: { lead: Lead; v: Verification }) {
  if (!v.checks.length) return null;
  const seen = new Map(
    lead.sources.flatMap((s) =>
      s.observations.map((o) => [o.id, { url: s.url, at: o.observed_at }]),
    ),
  );
  return (
    <details className="card">
      <summary>{v.checks.length} recorded checks</summary>
      <table className="plain ledger-table">
        <thead>
          <tr>
            <th>Check</th>
            <th>It shows</th>
            <th>Words and source</th>
            <th>Recorded by</th>
            <th>Until</th>
          </tr>
        </thead>
        <tbody>
          {[...v.checks].reverse().map(({ id, check: c }) => (
            <tr key={id}>
              <td>{TOPICS[c.topic].label}</td>
              <td>
                {words(
                  'says' in c
                    ? c.says
                    : 'relation' in c
                      ? c.relation
                      : c.items.length === 1
                        ? '1 item'
                        : `${c.items.length} items`,
                )}
              </td>
              <td>
                {c.evidence.map((e) => (
                  <div key={e.observation_id + e.quote}>
                    “{e.quote}”{' '}
                    <span className="muted small">
                      {seen.get(e.observation_id)?.url ?? 'Another lead'},{' '}
                      {seen.get(e.observation_id)?.at.slice(0, 10)}
                    </span>
                  </div>
                ))}
              </td>
              <td>{c.rule ? `Rule ${c.rule}` : 'You'}</td>
              <td>{c.expires_on}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}
