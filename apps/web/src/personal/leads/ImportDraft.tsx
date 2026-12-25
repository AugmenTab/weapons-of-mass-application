import { useEffect, useId, useRef, useState } from 'react';
import {
  compareDraft,
  mergeDraft,
  plainAdditions,
  uncoveredPassages,
  type Annotation,
  type Extraction,
  type MergeRow,
  type MergeUnit,
} from '@wma/shared/evaluation';
import { describe, joinedWith, joinsOf } from './facts';

const EXAMPLE = `{
  "facts": [
    {
      "quote": "Company: Juniper Example",
      "fact": { "kind": "party", "role": "employer", "name": "Juniper Example" }
    }
  ],
  "alternatives": []
}`;
const STATUS: Record<MergeRow['status'], string> = {
  new: 'New',
  recorded: 'Already recorded',
  differs: 'Differs',
};

/** The words a claim rests on, inside the line they stand on. */
function Source({ text, fact }: { text: string; fact: Annotation }) {
  return fact.evidence.map((r) => {
    const from = text.lastIndexOf('\n', r.start - 1) + 1;
    const next = text.indexOf('\n', r.end);
    return (
      <blockquote key={r.start} className="small">
        {text.slice(from, r.start)}
        <mark className="cited">{text.slice(r.start, r.end)}</mark>
        {text.slice(r.end, next < 0 ? undefined : next)}
      </blockquote>
    );
  });
}

/** What choosing a unit would do to requirements that are already recorded. */
function Regrouping({
  current,
  draft,
  unit,
}: {
  current: Extraction;
  draft: Extraction;
  unit: MergeUnit;
}) {
  const after = mergeDraft(current, draft, new Set([unit.id]));
  const ids = joinedWith(
    current,
    unit.rows.flatMap((r) => (r.status === 'recorded' ? [r.other!.id] : [])),
  );
  const list = (x: Extraction) => (
    <ul>
      {joinsOf(x, ids).map((t) => (
        <li key={t}>{t}</li>
      ))}
    </ul>
  );
  return (
    <div className="banner small">
      <p>
        <strong>This changes how requirements you recorded belong together.</strong> It can turn a
        rejection into a pass, or the other way round. Choose it only if the text says so.
      </p>
      <p>Now</p>
      {list(current)}
      <p>If you choose it</p>
      {list(after)}
    </div>
  );
}

interface Preview {
  draft: Extraction;
  /** The recorded facts it was compared with. Any change to them asks for a new check. */
  annotations: Extraction['annotations'];
  groups: Extraction['groups'];
}

/** Paste a prepared draft, look at every claim beside its words, then add the ones that hold. */
export function ImportDraft({
  text,
  current,
  busy,
  onCheck,
  onAdd,
}: {
  text: string;
  current: Extraction;
  busy: boolean;
  /** Resolves to the checked draft, or to what is wrong with it. */
  onCheck: (draft: string) => Promise<{ extraction: Extraction } | { problems: string[] }>;
  onAdd: (draft: Extraction, chosen: Set<string>) => void;
}) {
  const box = useId();
  const [raw, setRaw] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [problems, setProblems] = useState<string[]>([]);
  const [checking, setChecking] = useState(false);
  const [dropped, setDropped] = useState(false);
  /** Counts what makes an answer that is still on its way obsolete. */
  const turn = useRef(0);
  const latest = useRef(current);
  useEffect(() => {
    latest.current = current;
  }, [current]);

  /** The preview, its choices and its problems belong to one exact draft. */
  function forget() {
    turn.current++;
    setPreview(null);
    setChosen(new Set());
    setProblems([]);
    setChecking(false);
  }
  async function check() {
    forget();
    setDropped(false);
    const mine = turn.current;
    setChecking(true);
    const r = await onCheck(raw);
    if (mine !== turn.current) return;
    setChecking(false);
    if ('problems' in r) return setProblems(r.problems);
    const { annotations, groups } = latest.current;
    setChosen(plainAdditions(compareDraft(latest.current, r.extraction)));
    setPreview({ draft: r.extraction, annotations, groups });
  }
  const moved =
    preview !== null &&
    (preview.annotations !== current.annotations || preview.groups !== current.groups);
  const draft = moved ? null : (preview?.draft ?? null);
  const units = draft ? compareDraft(current, draft) : [];
  const facts = units.flatMap((u) => (chosen.has(u.id) ? u.rows : []));
  const fresh = facts.filter((r) => r.status !== 'recorded').length;
  const regroups = units.filter((u) => u.status === 'regroups' && chosen.has(u.id)).length;
  const toggle = (id: string) =>
    setChosen((s) => {
      const n = new Set(s);
      if (!n.delete(id)) n.add(id);
      return n;
    });
  const left = draft ? uncoveredPassages(text, draft) : [];
  const total = units.reduce((n, u) => n + u.rows.length, 0);
  const row = (r: MergeRow) => (
    <>
      <span className={r.status === 'differs' ? 'badge missing' : 'badge partial'}>
        {STATUS[r.status]}
      </span>
      <Source text={text} fact={r.fact} />
      {r.status === 'differs' && (
        <p className="small">You recorded: {describe(r.other!)}. It stays as it is.</p>
      )}
    </>
  );
  return (
    <details className="card">
      <summary>Import a draft</summary>
      <div className="stack">
        <p className="muted small">
          For facts you already have in the draft format. They are compared with this text on your
          machine and nothing is sent anywhere. A draft is never taken as checked.
        </p>
        <details className="small">
          <summary>What a draft looks like</summary>
          <pre>{EXAMPLE}</pre>
          <p className="muted">
            Each quote has to be copied exactly and appear once in the text. “alternatives” joins
            requirements where one is enough, by their position, counting from 0. The full format is
            in docs/personal/evaluation.md.
          </p>
        </details>
        <div className="field">
          <label htmlFor={box}>Draft</label>
          <textarea
            id={box}
            rows={6}
            spellCheck={false}
            value={raw}
            onChange={(e) => {
              setRaw(e.target.value);
              setDropped(preview !== null || checking || (dropped && e.target.value !== ''));
              forget();
            }}
          />
        </div>
        <div className="row">
          <button
            type="button"
            disabled={busy || checking || !raw.trim()}
            onClick={() => void check()}
          >
            Check draft
          </button>
          {(dropped || moved) && (
            <span role="status" className="small">
              {moved
                ? 'Your recorded facts changed. Check the draft again.'
                : 'The draft changed. Check it again.'}
            </span>
          )}
        </div>
        {problems.length > 0 && (
          <div role="alert" className="banner error">
            <p>Nothing was imported. Your recorded facts are unchanged.</p>
            <ul>
              {problems.map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          </div>
        )}
        {draft && (
          <section className="stack" aria-label="Claims in the draft">
            <h4>{total === 1 ? '1 claim' : `${total} claims`}, none checked yet</h4>
            <p className="muted small">
              Each quote is in the text. That does not make the claim true: compare them.
            </p>
            <ul className="plain stack">
              {units.map((u) => (
                <li key={u.id} className="claim">
                  <label className="inline">
                    <input
                      type="checkbox"
                      checked={chosen.has(u.id)}
                      disabled={u.status === 'recorded'}
                      onChange={() => toggle(u.id)}
                    />
                    <span>
                      {u.group
                        ? `Any one of these ${u.rows.length} is enough, ${u.group.strength}`
                        : describe(u.rows[0]!.fact)}
                    </span>
                  </label>{' '}
                  {u.group ? (
                    <ul>
                      {u.rows.map((r) => (
                        <li key={r.fact.id}>
                          {describe(r.fact)} {row(r)}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    row(u.rows[0]!)
                  )}
                  {u.status === 'regroups' && (
                    <Regrouping current={current} draft={draft} unit={u} />
                  )}
                </li>
              ))}
            </ul>
            {left.length > 0 && (
              <details open>
                <summary>
                  The draft says nothing about {left.length}{' '}
                  {left.length === 1 ? 'passage' : 'passages'}
                </summary>
                <ul className="small">
                  {left.slice(0, 100).map((r) => (
                    <li key={r.start}>“{text.slice(r.start, r.end)}”</li>
                  ))}
                </ul>
              </details>
            )}
            <div className="row">
              <button
                type="button"
                disabled={!fresh && !regroups}
                onClick={() => {
                  onAdd(draft, chosen);
                  forget();
                  setRaw('');
                }}
              >
                {fresh || !regroups
                  ? `Add ${fresh} to the recorded facts${regroups ? ' and regroup' : ''}`
                  : 'Regroup the recorded facts'}
              </button>
              <button type="button" onClick={forget}>
                Leave them out
              </button>
            </div>
          </section>
        )}
      </div>
    </details>
  );
}
