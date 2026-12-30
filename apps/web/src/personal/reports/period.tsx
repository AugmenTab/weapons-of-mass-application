import { addDays, weekStart } from '@wma/shared';
import { NavLink } from 'react-router-dom';

export const ZONE = 'America/Chicago';

/** Today's date in the report zone (never the browser's). */
export function todayIn(zone = ZONE, now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone }).format(now);
}

export type PresetId =
  'this_week' | 'previous_week' | 'rolling_30' | 'rolling_60' | 'rolling_90' | 'benefit' | 'custom';

export const PRESETS: Array<{ id: PresetId; label: string }> = [
  { id: 'this_week', label: 'This week' },
  { id: 'previous_week', label: 'Previous week' },
  { id: 'rolling_30', label: 'Last 30 days' },
  { id: 'rolling_60', label: 'Last 60 days' },
  { id: 'rolling_90', label: 'Last 90 days' },
  { id: 'benefit', label: 'Benefit period (enter dates)' },
  { id: 'custom', label: 'Custom range' },
];

/** Inclusive local dates; rolling ranges include today. */
export function presetRange(id: PresetId, today: string): { start: string; end: string } | null {
  const sunday = weekStart(today);
  switch (id) {
    case 'this_week':
      return { start: sunday, end: addDays(sunday, 6) };
    case 'previous_week':
      return { start: addDays(sunday, -7), end: addDays(sunday, -1) };
    case 'rolling_30':
      return { start: addDays(today, -29), end: today };
    case 'rolling_60':
      return { start: addDays(today, -59), end: today };
    case 'rolling_90':
      return { start: addDays(today, -89), end: today };
    default:
      return null;
  }
}

const fmt = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
export const showDay = (d: string) => (d ? fmt.format(new Date(`${d}T00:00:00Z`)) : 'Date unknown');
export const showRange = (a: string, b: string) =>
  a === b ? showDay(a) : `${showDay(a)} – ${showDay(b)}`;

export function ReportsNav() {
  return (
    <nav aria-label="Reports" className="tabs">
      <NavLink to="/reports" end>
        Overview
      </NavLink>
      <NavLink to="/reports/weekly">Work-search log</NavLink>
      <NavLink to="/reports/commercial">Commercial (private)</NavLink>
      <NavLink to="/reports/saved">Past reports</NavLink>
    </nav>
  );
}

export function PeriodFields(props: {
  preset: PresetId;
  start: string;
  end: string;
  today: string;
  onChange: (v: { preset: PresetId; start: string; end: string }) => void;
}) {
  const { preset, start, end, today, onChange } = props;
  return (
    <fieldset className="field">
      <legend>Period</legend>
      <div className="row">
        <div className="field">
          <label htmlFor="period-preset">Show</label>
          <select
            id="period-preset"
            value={preset}
            onChange={(e) => {
              const p = e.target.value as PresetId;
              const r = presetRange(p, today);
              onChange({ preset: p, start: r?.start ?? start, end: r?.end ?? end });
            }}
          >
            {PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="period-start">From</label>
          <input
            id="period-start"
            type="date"
            value={start}
            onChange={(e) =>
              onChange({
                preset: preset === 'benefit' ? 'benefit' : 'custom',
                start: e.target.value,
                end,
              })
            }
          />
        </div>
        <div className="field">
          <label htmlFor="period-end">To (inclusive)</label>
          <input
            id="period-end"
            type="date"
            value={end}
            onChange={(e) =>
              onChange({
                preset: preset === 'benefit' ? 'benefit' : 'custom',
                start,
                end: e.target.value,
              })
            }
          />
        </div>
      </div>
      <p className="muted small">
        {start && end ? showRange(start, end) : 'Choose both dates.'} · dates in {ZONE}
      </p>
    </fieldset>
  );
}

export const newKey = () =>
  `ui-${typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(36).slice(2)}`;
