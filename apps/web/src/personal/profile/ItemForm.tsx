import { useId, useState, type FormEvent, type ReactNode } from 'react';
import type { ProfileItem, SectionName } from '@wma/shared/owner-profile';
import type { Source } from './api';
import { UsState } from '@wma/shared/owner-profile';
import { KINDS, RELATIONS, STANCES, words, type Field } from './fields';

type Values = Record<string, unknown>;
type PeriodValue = { start: string; end: string | null };
const EMPTY: PeriodValue = { start: '', end: null };

const Labeled = ({
  label,
  help,
  children,
}: {
  label: string;
  help?: string;
  children: (id: string) => ReactNode;
}) => {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {help && <span className="muted small">{help}</span>}
    </div>
  );
};

export const Choice = ({
  label,
  value,
  options,
  onChange,
  help,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (v: string) => void;
  help?: string;
}) => (
  <Labeled label={label} help={help}>
    {(id) => (
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {!options.includes(value) && <option value={value}>Choose…</option>}
        {options.map((o) => (
          <option key={o} value={o}>
            {/^[A-Z]{2}$/.test(o) ? o : words(o)}
          </option>
        ))}
      </select>
    )}
  </Labeled>
);

export const Text = ({
  label,
  value,
  onChange,
  help,
  long,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  help?: string;
  long?: boolean;
}) => (
  <Labeled label={label} help={help}>
    {(id) =>
      long ? (
        <textarea id={id} rows={3} value={value} onChange={(e) => onChange(e.target.value)} />
      ) : (
        <input id={id} value={value} onChange={(e) => onChange(e.target.value)} />
      )
    }
  </Labeled>
);

function PeriodInput({
  label,
  value,
  onChange,
}: {
  label: string;
  value: PeriodValue;
  onChange: (v: PeriodValue) => void;
}) {
  return (
    <div className="row">
      <Text
        label={`${label}: from`}
        value={value.start}
        onChange={(start) => onChange({ ...value, start })}
        help="YYYY, YYYY-MM, YYYY-MM-DD or unknown"
      />
      <Text
        label={`${label}: until`}
        value={value.end ?? ''}
        onChange={(end) => onChange({ ...value, end: end || null })}
        help="First day after it ended. Empty: still going."
      />
    </div>
  );
}

/** A list of rows with add and remove. */
function Rows<T>({
  label,
  value,
  blank,
  onChange,
  children,
}: {
  label: string;
  value: T[];
  blank: T;
  onChange: (v: T[]) => void;
  children: (row: T, set: (v: T) => void, n: number) => ReactNode;
}) {
  return (
    <fieldset className="stack">
      <legend>{label}</legend>
      {value.map((row, i) => (
        <div key={i} className="stack">
          {children(row, (v) => onChange(value.map((x, j) => (j === i ? v : x))), i + 1)}
          <button
            type="button"
            className="link"
            onClick={() => onChange(value.filter((_, j) => j !== i))}
          >
            Remove {label.toLowerCase()} {i + 1}
          </button>
        </div>
      ))}
      <button type="button" onClick={() => onChange([...value, blank])}>
        Add {label.toLowerCase()}
      </button>
    </fieldset>
  );
}

export function FieldInput({
  field: f,
  value,
  onChange,
}: {
  field: Field;
  value: unknown;
  onChange: (v: unknown) => void;
}) {
  switch (f.type) {
    case 'choice':
      return (
        <Choice
          label={f.label}
          help={f.help}
          value={String(value ?? '')}
          options={f.options}
          onChange={onChange}
        />
      );
    case 'yesno':
      return (
        <Choice
          label={f.label}
          help={f.help}
          value={value ? 'yes' : 'no'}
          options={['yes', 'no']}
          onChange={(v) => onChange(v === 'yes')}
        />
      );
    case 'yesno-unknown':
      return (
        <Choice
          label={f.label}
          value={value === null ? 'unknown' : value ? 'yes' : 'no'}
          options={['yes', 'no', 'unknown']}
          onChange={(v) => onChange(v === 'unknown' ? null : v === 'yes')}
        />
      );
    case 'list':
      return (
        <Text
          label={f.label}
          help={f.help ?? 'Separate with commas.'}
          value={(value as string[]).join(', ')}
          onChange={(v) => onChange(v.split(',').map((x) => x.trimStart()))}
        />
      );
    case 'number':
      return (
        <Labeled label={f.label} help={f.help}>
          {(id) => (
            <input
              id={id}
              type="number"
              step="any"
              value={(value as number | null) ?? ''}
              onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
            />
          )}
        </Labeled>
      );
    case 'day':
      return (
        <Labeled label={f.label} help={f.help}>
          {(id) => (
            <input
              id={id}
              type="date"
              value={(value as string | null) ?? ''}
              onChange={(e) => onChange(e.target.value || (f.optional ? null : ''))}
            />
          )}
        </Labeled>
      );
    case 'money': {
      const m = (value as { amount: string; currency: string } | null) ?? {
        amount: '',
        currency: 'USD',
      };
      const set = (next: typeof m) => onChange(f.optional && !next.amount ? null : next);
      return (
        <div className="row">
          <Text label={f.label} value={m.amount} onChange={(amount) => set({ ...m, amount })} />
          <Text
            label={`${f.label}: currency`}
            value={m.currency}
            onChange={(currency) => set({ ...m, currency: currency.toUpperCase() })}
          />
        </div>
      );
    }
    case 'period':
      return (
        <PeriodInput
          label={f.label}
          value={(value as PeriodValue | null) ?? EMPTY}
          onChange={(v) => onChange(f.optional && !v.start && !v.end ? null : v)}
        />
      );
    case 'periods':
      return (
        <>
          <Rows
            label={f.label}
            value={(value as PeriodValue[] | null) ?? []}
            blank={EMPTY}
            onChange={(v) => onChange(f.optional && !v.length ? null : v)}
          >
            {(row, set, n) => <PeriodInput label={`${f.label} ${n}`} value={row} onChange={set} />}
          </Rows>
          {f.help && <span className="muted small">{f.help}</span>}
        </>
      );
    case 'away':
      return (
        <Rows
          label={f.label}
          value={value as { period: PeriodValue; reason: string }[]}
          blank={{ period: EMPTY, reason: 'furlough' }}
          onChange={onChange}
        >
          {(row, set, n) => (
            <>
              <PeriodInput
                label={`${f.label} ${n}`}
                value={row.period}
                onChange={(period) => set({ ...row, period })}
              />
              <Choice
                label={`${f.label} ${n}: reason`}
                value={row.reason}
                options={['furlough', 'paid_leave', 'other']}
                onChange={(reason) => set({ ...row, reason })}
              />
            </>
          )}
        </Rows>
      );
    case 'cities':
      return (
        <Rows
          label={f.label}
          value={(value ?? []) as { city: string; state: string | null }[]}
          blank={{ city: '', state: '' }}
          onChange={onChange}
        >
          {(row, set, n) => (
            <div className="row">
              <Text
                label={`City ${n}`}
                value={row.city}
                onChange={(city) => set({ ...row, city })}
                help={n === 1 ? 'The best one first.' : undefined}
              />
              <Choice
                label={`City ${n}: state`}
                value={row.state ?? ''}
                options={UsState.options}
                onChange={(state) => set({ ...row, state })}
              />
            </div>
          )}
        </Rows>
      );
    case 'rules':
      return (
        <Rows
          label={f.label}
          value={value as { relation: string; stance: string }[]}
          blank={{ relation: 'own_activity', stance: 'review' }}
          onChange={onChange}
        >
          {(row, set, n) => (
            <div className="row">
              <Choice
                label={`Rule ${n}: relation`}
                value={row.relation}
                options={RELATIONS}
                onChange={(relation) => set({ ...row, relation })}
              />
              <Choice
                label={`Rule ${n}: decision`}
                value={row.stance}
                options={STANCES}
                onChange={(stance) => set({ ...row, stance })}
              />
            </div>
          )}
        </Rows>
      );
    default:
      return (
        <Text
          label={f.label}
          help={f.help}
          long={f.type === 'long'}
          value={(value as string | null) ?? ''}
          onChange={(v) => onChange(v || (f.optional ? null : ''))}
        />
      );
  }
}

export function blankItem(section: SectionName, kind: string): ProfileItem {
  return {
    id: crypto.randomUUID(),
    kind,
    state: 'stated',
    confidence: 'remembered',
    sources: [],
    last_reviewed: null,
    private_note: null,
    ...KINDS[section][kind]!.blank,
  } as unknown as ProfileItem;
}

export function ItemForm({
  section,
  item,
  sources,
  today,
  onSave,
  onCancel,
}: {
  section: SectionName;
  item: ProfileItem;
  sources: Source[];
  today: string;
  onSave: (item: ProfileItem) => void;
  onCancel: () => void;
}) {
  const [v, setV] = useState<Values>(item as unknown as Values);
  const kind = KINDS[section][item.kind]!;
  const set = (key: string, value: unknown) => setV((x) => ({ ...x, [key]: value }));
  const refs = v.sources as { source_id: string }[];

  function submit(e: FormEvent) {
    e.preventDefault();
    const out = { ...v };
    for (const f of kind.fields) {
      if (f.type === 'list')
        out[f.key] = (out[f.key] as string[]).map((x) => x.trim()).filter(Boolean);
    }
    onSave(out as unknown as ProfileItem);
  }

  return (
    <form className="card stack" onSubmit={submit} aria-label={`Edit ${kind.label.toLowerCase()}`}>
      <h3>{kind.label}</h3>
      {kind.fields.map((f) => (
        <FieldInput key={f.key} field={f} value={v[f.key]} onChange={(x) => set(f.key, x)} />
      ))}
      <div className="row">
        <Choice
          label="State"
          value={String(v.state)}
          options={['stated', 'absent', 'unknown', 'disputed']}
          onChange={(x) => set('state', x)}
          help="Absent: I know I do not have this."
        />
        <Choice
          label="Confidence"
          value={String(v.confidence)}
          options={['documented', 'remembered', 'unverified']}
          onChange={(x) => set('confidence', x)}
        />
      </div>
      <fieldset>
        <legend>Sources</legend>
        {!sources.length && <p className="muted small">No sources yet. Add one above the list.</p>}
        {sources.map((s) => (
          <label key={s.id} className="inline">
            <input
              type="checkbox"
              checked={refs.some((r) => r.source_id === s.id)}
              onChange={(e) =>
                set(
                  'sources',
                  e.target.checked
                    ? [...refs, { source_id: s.id }]
                    : refs.filter((r) => r.source_id !== s.id),
                )
              }
            />
            {s.label}
          </label>
        ))}
      </fieldset>
      <Text
        label="Private note"
        long
        value={(v.private_note as string | null) ?? ''}
        onChange={(x) => set('private_note', x || null)}
        help="Never leaves this machine."
      />
      <label className="inline">
        <input
          type="checkbox"
          checked={v.last_reviewed === today}
          onChange={(e) => set('last_reviewed', e.target.checked ? today : item.last_reviewed)}
        />
        Reviewed today{item.last_reviewed ? ` (last on ${item.last_reviewed})` : ''}
      </label>
      <div className="row">
        <button type="submit" className="primary">
          Save to draft
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
