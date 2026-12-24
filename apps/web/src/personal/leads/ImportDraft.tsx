import { useState } from 'react';
import {
  compareDraft,
  uncoveredPassages,
  type Annotation,
  type Extraction,
  type MergeRow,
} from '@wma/shared/evaluation';
import { describe } from './facts';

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
  const [raw, setRaw] = useState('');
  const [draft, setDraft] = useState<Extraction | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [problems, setProblems] = useState<string[]>([]);
  const [checking, setChecking] = useState(false);
  async function check() {
    setChecking(true);
    setProblems([]);
    setDraft(null);
    const r = await onCheck(raw);
    setChecking(false);
    if ('problems' in r) return setProblems(r.problems);
    const rows = compareDraft(current, r.extraction);
    // One that differs from a recorded fact is never chosen for the owner, nor what it is joined to.
    const held = new Set(rows.flatMap((q) => (q.status === 'differs' && q.group ? [q.group] : [])));
    setChosen(
      new Set(
        rows
          .filter((q) => (q.status === 'new' || q.group) && !(q.group && held.has(q.group)))
          .filter((q) => q.status !== 'differs')
          .map((q) => q.fact.id),
      ),
    );
    setDraft(r.extraction);
  }
  const rows = draft ? compareDraft(current, draft) : [];
  const toggle = (row: MergeRow) =>
    setChosen((s) => {
      const n = new Set(s);
      const ids = row.group
        ? rows.filter((q) => q.group === row.group).map((q) => q.fact.id)
        : [row.fact.id];
      const on = !s.has(row.fact.id);
      for (const id of ids)
        if (on) n.add(id);
        else n.delete(id);
      return n;
    });
  const left = draft ? uncoveredPassages(text, draft) : [];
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
          <label htmlFor="draft">Draft</label>
          <textarea
            id="draft"
            rows={6}
            spellCheck={false}
            value={raw}
            onChange={(e) => setRaw(e.target.value)}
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
            <h4>{rows.length === 1 ? '1 claim' : `${rows.length} claims`}, none checked yet</h4>
            <p className="muted small">
              Each quote is in the text. That does not make the claim true: compare them.
            </p>
            <ul className="plain stack">
              {rows.map((row) => (
                <li key={row.fact.id} className="claim">
                  <label className="inline">
                    <input
                      type="checkbox"
                      checked={chosen.has(row.fact.id)}
                      disabled={row.status === 'recorded' && !row.group}
                      onChange={() => toggle(row)}
                    />
                    <span>{describe(row.fact)}</span>
                  </label>{' '}
                  <span className={row.status === 'differs' ? 'badge missing' : 'badge partial'}>
                    {STATUS[row.status]}
                  </span>
                  <Source text={text} fact={row.fact} />
                  {row.status === 'differs' && (
                    <p className="small">
                      You recorded: {describe(row.other!)}. It stays as it is.
                    </p>
                  )}
                  {row.group && (
                    <p className="muted small">
                      One of several alternatives. They are added together or not at all.
                    </p>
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
                disabled={!chosen.size}
                onClick={() => {
                  onAdd(draft, chosen);
                  setDraft(null);
                  setRaw('');
                }}
              >
                Add {chosen.size} to the recorded facts
              </button>
              <button type="button" onClick={() => setDraft(null)}>
                Leave them out
              </button>
            </div>
          </section>
        )}
      </div>
    </details>
  );
}
