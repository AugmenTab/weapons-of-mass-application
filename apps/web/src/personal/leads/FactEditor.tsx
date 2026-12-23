import { useMemo, useState, type FormEvent } from 'react';
import {
  unmappedLines,
  type Annotation,
  type Extraction,
  type Range,
} from '@wma/shared/evaluation';
import { Choice, FieldInput } from '../profile/ItemForm';
import { describe, FACTS, finish, formOf, getPath, setPath } from './facts';

export const EMPTY: Extraction = {
  schema: 'woma.extraction/1',
  method: 'manual',
  producer: null,
  reviewed: false,
  form: 'listing',
  completeness: 'partial',
  annotations: [],
  groups: [],
  ignored: [],
};

type Values = Record<string, unknown>;

function FactForm({
  start,
  line,
  onSave,
  onCancel,
}: {
  start: { form: string; values: Values } | null;
  line: number;
  onSave: (v: Values) => void;
  onCancel: () => void;
}) {
  const [form, setForm] = useState(start?.form ?? 'title');
  const [values, setValues] = useState<Values>(start?.values ?? FACTS.title!.blank);
  function submit(e: FormEvent) {
    e.preventDefault();
    onSave(finish(values));
  }
  return (
    <form className="card stack" onSubmit={submit} aria-label={`Fact on line ${line}`}>
      <div className="field">
        <label htmlFor="fact-kind">Fact</label>
        <select
          id="fact-kind"
          value={form}
          onChange={(e) => {
            setForm(e.target.value);
            setValues(FACTS[e.target.value]!.blank);
          }}
        >
          {Object.entries(FACTS).map(([k, f]) => (
            <option key={k} value={k}>
              {f.label}
            </option>
          ))}
        </select>
      </div>
      {FACTS[form]!.fields.map((f) => (
        <FieldInput
          key={f.key}
          field={f}
          value={getPath(values, f.key) ?? (f.type === 'list' ? [] : null)}
          onChange={(x) => setValues((v) => setPath(v, f.key, x))}
        />
      ))}
      <div className="row">
        <button type="submit" className="primary">
          Keep fact
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Reads one text line by line. Every fact cites its line; every line is read or set aside. */
export function FactEditor({
  text,
  initial,
  busy,
  onSave,
  onSuggest,
}: {
  text: string;
  initial: Extraction;
  busy: boolean;
  onSave: (x: Extraction) => void;
  onSuggest: () => Promise<Extraction | null>;
}) {
  const [x, setX] = useState(initial);
  const [editing, setEditing] = useState<{
    line: number;
    range: Range;
    fact: Annotation | null;
  } | null>(null);
  const [joined, setJoined] = useState<Set<string>>(new Set());
  const lines = useMemo(() => {
    let start = 0;
    return text.split('\n').map((raw) => {
      const at = { start, end: start + raw.replace(/\r$/, '').length };
      start += raw.length + 1;
      return { raw, at };
    });
  }, [text]);
  const unread = unmappedLines(text, x);
  const overlaps = (a: Range, b: Range) => a.start < b.end && a.end > b.start;
  const change = (over: Partial<Extraction>) =>
    setX((v) => ({ ...v, method: 'manual', producer: null, reviewed: false, ...over }));

  function keep(v: Values) {
    const { range, fact } = editing!;
    let evidence = fact?.evidence ?? [range];
    if (v.kind === 'original_link' && !fact) {
      const m = /https?:\/\/[^\s<>"')]+/.exec(text.slice(range.start, range.end));
      if (m)
        evidence = [{ start: range.start + m.index, end: range.start + m.index + m[0].length }];
    }
    const id = fact?.id ?? crypto.randomUUID();
    const next = { ...v, id, evidence } as Annotation;
    change({
      annotations: fact
        ? x.annotations.map((a) => (a.id === id ? next : a))
        : [...x.annotations, next],
      ignored: x.ignored.filter((r) => !overlaps(r, range)),
    });
    setEditing(null);
  }
  const drop = (id: string) =>
    change({
      annotations: x.annotations.filter((a) => a.id !== id),
      groups: x.groups
        .map((g) => ({ ...g, members: g.members.filter((m) => m !== id) }))
        .filter((g) => g.members.length > 0),
    });
  const loose = x.annotations.filter(
    (a) => a.kind === 'requirement' && !x.groups.some((g) => g.members.includes(a.id)),
  );

  return (
    <div className="stack">
      <div className="row">
        <button
          type="button"
          disabled={busy}
          onClick={() => void onSuggest().then((s) => s && setX(s))}
        >
          Suggest facts
        </button>
        <span className="muted small">
          Plain rules, no model. Replaces what is below. Check every line.
        </span>
      </div>
      <ol className="plain">
        {lines.map(({ raw, at }, i) => {
          const facts = x.annotations.filter((a) => a.evidence.some((r) => overlaps(r, at)));
          const ignored = x.ignored.some((r) => overlaps(r, at));
          if (!raw.trim()) return null;
          return (
            <li key={i} className="stack" aria-label={`Line ${i + 1}`}>
              <div className="row">
                <span className={ignored && !facts.length ? 'muted' : undefined}>{raw}</span>
                {unread.some((r) => overlaps(r, at)) && <span className="badge">Not read</span>}
              </div>
              {facts.map((a) => (
                <div key={a.id} className="row small">
                  <strong>{describe(a)}</strong>
                  <button
                    type="button"
                    className="link"
                    onClick={() => setEditing({ line: i + 1, range: at, fact: a })}
                  >
                    Change
                  </button>
                  <button type="button" className="link" onClick={() => drop(a.id)}>
                    Remove
                  </button>
                </div>
              ))}
              <div className="row small">
                <button
                  type="button"
                  className="link"
                  onClick={() => setEditing({ line: i + 1, range: at, fact: null })}
                >
                  Add fact to line {i + 1}
                </button>
                {!facts.length && (
                  <button
                    type="button"
                    className="link"
                    onClick={() =>
                      change({
                        ignored: ignored
                          ? x.ignored.filter((r) => !overlaps(r, at))
                          : [...x.ignored, at],
                      })
                    }
                  >
                    {ignored ? 'Read it again' : 'Nothing relevant'}
                  </button>
                )}
              </div>
              {editing?.line === i + 1 && (
                <FactForm
                  key={editing.fact?.id ?? 'new'}
                  line={i + 1}
                  start={
                    editing.fact && {
                      form: formOf(editing.fact),
                      values: Object.fromEntries(
                        Object.entries(editing.fact).filter(
                          ([k]) => k !== 'id' && k !== 'evidence',
                        ),
                      ),
                    }
                  }
                  onSave={keep}
                  onCancel={() => setEditing(null)}
                />
              )}
            </li>
          );
        })}
      </ol>

      {(loose.length > 1 || x.groups.length > 0) && (
        <fieldset className="stack">
          <legend>Alternatives</legend>
          <p className="muted small">Join requirements when any one of them is enough.</p>
          {x.groups.map((g) => (
            <div key={g.id} className="row small">
              {g.op === 'any' ? 'Any of: ' : 'All of: '}
              {g.members
                .map((m) => x.annotations.find((a) => a.id === m))
                .map((a) => (a ? describe(a) : 'another group'))
                .join(' / ')}
              <button
                type="button"
                className="link"
                onClick={() =>
                  change({
                    groups: x.groups.filter((q) => q.id !== g.id && !q.members.includes(g.id)),
                  })
                }
              >
                Separate
              </button>
            </div>
          ))}
          {loose.map((a) => (
            <label key={a.id} className="inline small">
              <input
                type="checkbox"
                checked={joined.has(a.id)}
                onChange={() =>
                  setJoined((s) => {
                    const n = new Set(s);
                    if (!n.delete(a.id)) n.add(a.id);
                    return n;
                  })
                }
              />
              {describe(a)}
            </label>
          ))}
          <button
            type="button"
            disabled={joined.size < 2}
            onClick={() => {
              change({
                groups: [
                  ...x.groups,
                  {
                    id: crypto.randomUUID(),
                    op: 'any',
                    strength: 'required',
                    members: [...joined],
                  },
                ],
              });
              setJoined(new Set());
            }}
          >
            Any one of these is enough
          </button>
        </fieldset>
      )}

      {unread.length > 0 && (
        <button type="button" onClick={() => change({ ignored: [...x.ignored, ...unread] })}>
          Nothing relevant in the {unread.length} other lines
        </button>
      )}
      <Choice
        label="How much of the listing is this?"
        value={x.completeness}
        options={['complete', 'partial', 'conflicting']}
        onChange={(v) => change({ completeness: v as Extraction['completeness'] })}
      />
      <label className="inline">
        <input
          type="checkbox"
          checked={x.reviewed}
          onChange={(e) => setX({ ...x, reviewed: e.target.checked })}
        />
        I checked these facts against the text
      </label>
      <button type="button" className="primary" disabled={busy} onClick={() => onSave(x)}>
        Save facts
      </button>
    </div>
  );
}
