import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  Annotation,
  detach,
  FORMS_READER,
  readByModel,
  mergeDraft,
  Strength,
  uncoveredPassages,
  type Extraction,
  type Range,
  type RequirementGroup,
} from '@wma/shared/evaluation';
import { Choice, FieldInput } from '../profile/ItemForm';
import { describe, describePart, FACTS, finish, getPath, setPath, shows, startOf } from './facts';
import { ImportDraft } from './ImportDraft';
import { PostingText } from './PostingText';

type Values = Record<string, unknown>;
/** The fields that repeat a name from the text. Filled with the selected words when they are short. */
const NAMED: Record<string, string> = {
  party: 'name',
  technology: 'name',
  skill: 'needs.competency',
  interest: 'needs.competency',
  credential: 'needs.name',
};

function FactForm({
  start,
  name,
  words,
  onSave,
  onCancel,
}: {
  start: { form: string; values: Values } | null;
  name: string;
  /** What was selected, to copy a name from. */
  words?: string;
  onSave: (v: Values) => void;
  onCancel: () => void;
}) {
  const blank = (form: string): Values => {
    const v = FACTS[form]!.blank;
    const key = NAMED[form];
    const short = words !== undefined && /^\S+( \S+){0,3}$/.test(words) && words.length <= 40;
    return key && short ? setPath(v, key, words) : v;
  };
  const [form, setForm] = useState(start?.form ?? 'title');
  const [values, setValues] = useState<Values>(start?.values ?? blank('title'));
  const [problem, setProblem] = useState<string | null>(null);
  const kind = useId();
  function submit(e: FormEvent) {
    e.preventDefault();
    const v = finish(values);
    const ok = Annotation.safeParse({ ...v, id: 'x', evidence: [{ start: 0, end: 1 }] });
    if (ok.success) return onSave(v);
    const paths = ok.error.issues.map((i) => i.path.join('.'));
    const wrong = FACTS[form]!.fields.filter((f) =>
      paths.some((p) => p === f.key || p.startsWith(`${f.key}.`) || p === f.key.split('.')[0]),
    );
    setProblem(`Check: ${wrong.map((f) => f.label).join(', ') || 'every field'}.`);
  }
  return (
    <form className="card stack" onSubmit={submit} aria-label={name}>
      <div className="field">
        <label htmlFor={kind}>Fact</label>
        <select
          id={kind}
          value={form}
          onChange={(e) => {
            setForm(e.target.value);
            setValues(blank(e.target.value));
            setProblem(null);
          }}
        >
          {Object.entries(FACTS).map(([k, f]) => (
            <option key={k} value={k}>
              {f.label}
            </option>
          ))}
        </select>
      </div>
      {FACTS[form]!.fields.filter((f) => shows(f, values)).map((f) => (
        <FieldInput
          key={f.key}
          field={f}
          value={getPath(values, f.key) ?? (f.type === 'list' ? [] : null)}
          onChange={(x) => setValues((v) => setPath(v, f.key, x))}
        />
      ))}
      {problem && (
        <p role="alert" className="field-error">
          {problem}
        </p>
      )}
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

interface Editing {
  /** Where the form is shown: a line, the selected words, or one recorded fact. */
  at: number | 'words' | 'fact';
  range: Range;
  fact: Annotation | null;
}
const overlaps = (a: Range, b: Range) => a.start < b.end && a.end > b.start;
const passages = (n: number) => (n === 1 ? '1 passage' : `${n} passages`);

/**
 * Records what one text says. Nothing is guessed: the owner selects words and says what they state,
 * or checks a prepared draft. A fact accounts for its own words only.
 */
export function FactEditor({
  text,
  initial,
  busy,
  onSave,
  onCheckDraft,
  onDirty,
}: {
  text: string;
  initial: Extraction;
  busy: boolean;
  onSave: (x: Extraction, evaluate: boolean) => void;
  onCheckDraft: (draft: string) => Promise<{ extraction: Extraction } | { problems: string[] }>;
  /** Told when there is unsaved work, and when there is none any more. */
  onDirty: (dirty: boolean) => void;
}) {
  const [x, setX] = useState(initial);
  const [past, setPast] = useState<Extraction[]>([]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [picked, setPicked] = useState<Range | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [show, setShow] = useState<Range | null>(null);
  const [rest, setRest] = useState<Set<number> | null>(null);
  const [joined, setJoined] = useState<Set<string>>(new Set());
  /** Chosen by the owner for the group being made. Otherwise its members decide, if they agree. */
  const [firm, setFirm] = useState<string | null>(null);
  const dirty = x !== initial;
  const help = useId();
  const tell = useRef(onDirty);
  useEffect(() => {
    tell.current = onDirty;
  }, [onDirty]);
  useEffect(() => tell.current(dirty), [dirty]);
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const lines = useMemo(() => {
    let start = 0;
    return text.split('\n').map((raw) => {
      const at = { start, end: start + raw.replace(/\r$/, '').length };
      start += raw.length + 1;
      return { raw, at };
    });
  }, [text]);
  const cited = useMemo(() => x.annotations.flatMap((a) => a.evidence), [x]);
  const unread = useMemo(() => uncoveredPassages(text, x), [text, x]);
  const quote = (r: Range) => text.slice(r.start, r.end);

  const put = (change: Extraction) => {
    if (change === x) return;
    // What the owner cites or sets aside is read now, also where a claim of a model was lost.
    const had = new Set([...cited, ...x.ignored]);
    const fresh = [...change.annotations.flatMap((a) => a.evidence), ...change.ignored].filter(
      (r) => !had.has(r),
    );
    const { unread: open, ...rest } = change;
    const still = open?.filter((u) => !fresh.some((r) => overlaps(r, u)));
    const next = still?.length ? { ...rest, unread: still } : rest;
    setPast((p) => [...p.slice(-49), x]);
    setX(next);
    setRest(null);
  };
  const change = (over: Partial<Extraction>) => put({ ...x, reviewed: false, ...over });
  const setAside = (ranges: Range[]) => change({ ignored: [...x.ignored, ...ranges] });

  function keep(v: Values) {
    const { range, fact } = editing!;
    let evidence = fact?.evidence ?? [range];
    if (v.kind === 'original_link' && !fact) {
      const m = /https?:\/\/[^\s<>"')]+/.exec(quote(range));
      if (m)
        evidence = [{ start: range.start + m.index, end: range.start + m.index + m[0].length }];
    }
    const id = fact?.id ?? crypto.randomUUID();
    const next = { ...v, id, evidence } as Annotation;
    change({
      annotations: fact
        ? x.annotations.map((a) => (a.id === id ? next : a))
        : [...x.annotations, next],
      ignored: x.ignored.filter((r) => !evidence.some((e) => overlaps(r, e))),
      // A fact that stops being a requirement leaves its alternatives.
      groups: next.kind === 'requirement' ? x.groups : without(id),
    });
    setEditing(null);
  }
  const without = (id: string) => detach(x.groups, new Set([id]));
  const drop = (id: string) =>
    change({ annotations: x.annotations.filter((a) => a.id !== id), groups: without(id) });
  const alsoCite = (a: Annotation, r: Range) =>
    change({
      annotations: x.annotations.map((q) =>
        q.id === a.id ? ({ ...q, evidence: [...q.evidence, r] } as Annotation) : q,
      ),
      ignored: x.ignored.filter((i) => !overlaps(i, r)),
    });
  const loose = x.annotations.filter(
    (a) => a.kind === 'requirement' && !x.groups.some((g) => g.members.includes(a.id)),
  );
  const picks = loose.filter((a) => joined.has(a.id));
  const agreed = new Set(picks.map((a) => (a.kind === 'requirement' ? a.strength : 'unclear')));
  const strength = firm ?? (agreed.size === 1 ? [...agreed][0]! : '');
  const asked = (id: string, v: string) =>
    change({
      groups: x.groups.map((g) =>
        g.id === id ? { ...g, strength: v as RequirementGroup['strength'] } : g,
      ),
    });
  const form = (at: Editing['at'], name: string, words?: string) =>
    editing?.at === at && (
      <FactForm
        key={editing.fact?.id ?? 'new'}
        name={name}
        words={words}
        start={editing.fact && startOf(editing.fact)}
        onSave={keep}
        onCancel={() => setEditing(null)}
      />
    );

  return (
    <div className="stack reading">
      <p id={help} className="muted small">
        Select words with the mouse, or with Shift and the arrow keys, and say what they state.
        Facts you recorded are marked; what you set aside is faded.
      </p>
      <PostingText
        help={help}
        text={text}
        cited={cited}
        aside={x.ignored}
        show={show}
        onSelect={(r, problem) => {
          setPicked(r);
          setRefused(problem ?? null);
        }}
      />
      {refused && (
        <p role="alert" className="field-error">
          {refused}
        </p>
      )}
      <div className="row" role="group" aria-label="Selected words">
        <button
          type="button"
          className="primary"
          disabled={!picked}
          onClick={() => setEditing({ at: 'words', range: picked!, fact: null })}
        >
          Record a fact
        </button>
        <button type="button" disabled={!picked} onClick={() => setAside([picked!])}>
          Nothing relevant here
        </button>
        <button
          type="button"
          disabled={!past.length}
          onClick={() => {
            setX(past.at(-1)!);
            setPast((p) => p.slice(0, -1));
            setRest(null);
            setEditing(null);
          }}
        >
          Undo
        </button>
        <span className="small">
          {picked
            ? `Selected: “${quote(picked).slice(0, 160)}${picked.end - picked.start > 160 ? '…' : ''}”`
            : 'Nothing selected.'}
        </span>
      </div>
      {editing?.at === 'words' && (
        <>
          <blockquote className="small">
            <mark className="cited">{quote(editing.range)}</mark>
          </blockquote>
          {form('words', 'Fact in the selected words', quote(editing.range))}
        </>
      )}

      <section className="stack" aria-label="Recorded facts">
        <h4>Recorded facts ({x.annotations.length})</h4>
        {!x.annotations.length && <p className="muted small">None yet.</p>}
        <ul className="plain">
          {x.annotations.map((a) => (
            <li key={a.id} className="claim">
              <strong>{describe(a)}</strong>
              {/^d[0-9a-f]{10}-/.test(a.id) && <span className="badge partial">From a draft</span>}
              {a.evidence.map((r) => (
                <blockquote key={r.start} className="small">
                  <mark className="cited">{quote(r)}</mark>
                </blockquote>
              ))}
              <div className="row small">
                <button
                  type="button"
                  className="link"
                  onClick={() => setShow({ ...a.evidence[0]! })}
                >
                  Show in text
                </button>
                <button
                  type="button"
                  className="link"
                  onClick={() => setEditing({ at: 'fact', range: a.evidence[0]!, fact: a })}
                >
                  Change
                </button>
                <button type="button" className="link" onClick={() => drop(a.id)}>
                  Remove
                </button>
                {picked &&
                  a.evidence.length < 10 &&
                  !a.evidence.some((r) => overlaps(r, picked)) && (
                    <button type="button" className="link" onClick={() => alsoCite(a, picked)}>
                      Also cite the selected words
                    </button>
                  )}
              </div>
              {editing?.fact?.id === a.id && form('fact', 'Change this fact')}
            </li>
          ))}
        </ul>
      </section>

      {(loose.length > 1 || x.groups.length > 0) && (
        <fieldset className="stack">
          <legend>Alternatives</legend>
          <p className="muted small">Join requirements when any one of them is enough.</p>
          {x.groups.map((g, i) => (
            <div key={g.id} className="stack small" role="group" aria-label={`Group ${i + 1}`}>
              <span>{describePart(x, g.id)}</span>
              <Choice
                label={`Group ${i + 1}: how firmly it is asked`}
                value={g.strength}
                options={Strength.options}
                onChange={(v) => asked(g.id, v)}
              />
              <div className="row">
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
            </div>
          ))}
          {loose.map((a) => (
            <label key={a.id} className="inline small">
              <input
                type="checkbox"
                checked={joined.has(a.id)}
                onChange={() => {
                  setFirm(null);
                  setJoined((s) => {
                    const n = new Set(s);
                    if (!n.delete(a.id)) n.add(a.id);
                    return n;
                  });
                }}
              />
              {describe(a)}
            </label>
          ))}
          {picks.length > 1 && (
            <Choice
              label="How firmly is one of them asked?"
              value={strength}
              options={Strength.options}
              onChange={setFirm}
              help={
                strength
                  ? 'Preferred: having none of them does not count against the job.'
                  : 'They are not asked equally firmly, so this is for you to say.'
              }
            />
          )}
          <button
            type="button"
            disabled={picks.length < 2 || !strength}
            onClick={() => {
              change({
                groups: [
                  ...x.groups,
                  {
                    id: crypto.randomUUID(),
                    op: 'any',
                    strength: strength as RequirementGroup['strength'],
                    members: picks.map((a) => a.id),
                  },
                ],
              });
              setJoined(new Set());
              setFirm(null);
            }}
          >
            Any one of these is enough
          </button>
        </fieldset>
      )}

      <ImportDraft
        text={text}
        current={x}
        busy={busy}
        onCheck={onCheckDraft}
        onAdd={(draft, chosen) => put(mergeDraft(x, draft, chosen))}
      />

      <details className="card">
        <summary>Work line by line</summary>
        <ol className="plain">
          {lines.map(({ raw, at }, i) => {
            const facts = x.annotations.filter((a) => a.evidence.some((r) => overlaps(r, at)));
            const left = unread.filter((r) => overlaps(r, at));
            const ignored = x.ignored.some((r) => overlaps(r, at));
            if (!raw.trim()) return null;
            return (
              <li key={i} className="stack" aria-label={`Line ${i + 1}`}>
                <div className="row">
                  <span className={ignored && !facts.length ? 'muted' : undefined}>{raw}</span>
                  {left.length > 0 && (
                    <span className="badge">
                      {facts.length || ignored ? 'Partly read' : 'Not read'}
                    </span>
                  )}
                </div>
                {facts.map((a) => (
                  <span key={a.id} className="small">
                    {describe(a)}
                  </span>
                ))}
                <div className="row small">
                  <button
                    type="button"
                    className="link"
                    onClick={() => setEditing({ at: i + 1, range: at, fact: null })}
                  >
                    Add fact to line {i + 1}
                  </button>
                  {left.length > 0 ? (
                    <button type="button" className="link" onClick={() => setAside(left)}>
                      {facts.length ? 'Nothing else relevant' : 'Nothing relevant'}
                    </button>
                  ) : (
                    ignored && (
                      <button
                        type="button"
                        className="link"
                        onClick={() =>
                          change({ ignored: x.ignored.filter((r) => !overlaps(r, at)) })
                        }
                      >
                        Read it again
                      </button>
                    )
                  )}
                </div>
                {form(i + 1, `Fact on line ${i + 1}`)}
              </li>
            );
          })}
        </ol>
      </details>

      <section className="stack" aria-label="What is left">
        <h4>
          {unread.length ? `${passages(unread.length)} not read yet` : 'Every passage is read'}
        </h4>
        <p className="muted small">
          One checked fact that rules the job out is enough to reject it. To clear a job, every
          passage has to be read or set aside, and the text complete.
        </p>
        {unread.length > 0 && !rest && (
          <div className="row">
            <button type="button" onClick={() => setRest(new Set(unread.map((r) => r.start)))}>
              Go through what is left
            </button>
          </div>
        )}
        {rest && (
          <fieldset className="stack">
            <legend>Is any of this relevant?</legend>
            <p className="muted small">Untick what you still want to record a fact for.</p>
            {unread.map((r) => (
              <label key={r.start} className="inline small">
                <input
                  type="checkbox"
                  checked={rest.has(r.start)}
                  onChange={() =>
                    setRest((s) => {
                      const n = new Set(s);
                      if (!n.delete(r.start)) n.add(r.start);
                      return n;
                    })
                  }
                />
                {quote(r)}
              </label>
            ))}
            <div className="row">
              <button
                type="button"
                disabled={!rest.size}
                onClick={() => setAside(unread.filter((r) => rest.has(r.start)))}
              >
                Set {passages(rest.size)} aside as not relevant
              </button>
              <button type="button" onClick={() => setRest(null)}>
                Not now
              </button>
            </div>
          </fieldset>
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
        <div className="row">
          <button
            type="button"
            className="primary"
            disabled={busy || !x.reviewed}
            onClick={() => onSave(x, true)}
          >
            Save and evaluate
          </button>
          <button type="button" disabled={busy} onClick={() => onSave(x, false)}>
            Save facts
          </button>
          {!x.reviewed && (
            <span className="muted small">
              {!dirty && x.producer === FORMS_READER
                ? 'Read by fixed rules, not checked by you. These facts count until you save your own.'
                : !dirty && readByModel(x.producer)
                  ? 'Read by fixed rules and by Codex, not checked by you. These facts count until you save your own.'
                  : 'Facts you have not checked never decide anything.'}
            </span>
          )}
        </div>
      </section>
    </div>
  );
}
