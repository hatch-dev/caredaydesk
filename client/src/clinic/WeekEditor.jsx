// A week of hours: each day open or closed, with up to three sessions (e.g. 09:00–13:00 and 17:00–20:00).
// Used for the clinic's opening hours and for each practitioner's working hours (with a room per session).
import Icon from '../components/Icon.jsx';

export const DAY_KEYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const MAX = 3;

export const emptyWeek = () => Object.fromEntries(DAY_KEYS.map((d) => [d, []]));
export const copyWeek = (week) => Object.fromEntries(DAY_KEYS.map((d) => [d, (week?.[d] ?? []).map((s) => ({ ...s }))]));
export const span = (s) => `${s.from}–${s.to}`;
const mins = (t) => (/^\d\d:\d\d$/.test(t ?? '') ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3)) : 0);
/** Minutes open across a day's sessions (sessions that end before they start count as nothing). */
export const dayMinutes = (list = []) => list.reduce((n, s) => n + Math.max(0, mins(s.to) - mins(s.from)), 0);
/** "8 h", "7 h 30 min", "45 min". */
export const fmtMinutes = (m) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);

/** The next session to add on a day: after the last one, or a morning session. */
function nextSession(list, withRoom) {
  const last = list[list.length - 1];
  const base = last ? { from: last.to < '17:00' ? '17:00' : last.to, to: last.to < '17:00' ? '20:00' : '21:00' } : { from: '09:00', to: '13:00' };
  return withRoom ? { ...base, roomId: last?.roomId ?? null } : base;
}

const pad = (n) => String(n).padStart(2, '0');
// Every quarter hour of the day, for the time menus.
const QUARTERS = Array.from({ length: 96 }, (_, i) => `${pad(Math.floor(i / 4))}:${pad((i % 4) * 15)}`);

/** A time picked from a menu of quarter hours (a saved time off the grid stays in the list). */
function TimeSelect({ value, onChange, label, disabled }) {
  const options = QUARTERS.includes(value) || !value ? QUARTERS : [...QUARTERS, value].sort();
  return (
    <select className="select week-time" value={value} disabled={disabled} aria-label={label} onChange={(e) => onChange(e.target.value)}>
      {options.map((t) => <option key={t} value={t}>{t}</option>)}
    </select>
  );
}

/** The same sessions (times only), e.g. a practitioner's day that matches the clinic's. */
const sameTimes = (a = [], b = []) => a.length === b.length && a.every((s, i) => s.from === b[i].from && s.to === b[i].to);

/**
 * compact: one row per day (sessions side by side, the day's total under its name). With limits (the clinic's hours,
 * for a practitioner), a day that differs from them says what the clinic's are.
 */
export default function WeekEditor({ id, days, value, onChange, errors = {}, rooms, limits, disabled, compact = false }) {
  const withRoom = !!rooms;
  const setDay = (day, list) => onChange({ ...value, [day]: list });
  const setSession = (day, i, patch) => setDay(day, value[day].map((s, j) => (j === i ? { ...s, ...patch } : s)));

  return (
    <div className={`week${compact ? ' compact' : ''}`} id={id}>
      {days.map(({ key, label }) => {
        const list = value[key] ?? [];
        const open = list.length > 0;
        const clinicClosed = limits && !(limits[key]?.length);
        return (
          <div key={key} className={`week-day${open ? '' : ' closed'}${errors[key] ? ' invalid' : ''}`} role="group" aria-label={label}>
            <div className="week-head">
              <label className="week-toggle">
                <input
                  type="checkbox"
                  checked={open}
                  disabled={disabled || (clinicClosed && !open)}
                  onChange={(e) => setDay(key, e.target.checked ? [nextSession([], withRoom)] : [])}
                />
                <span className="week-day-name">{label}</span>
              </label>
              {compact && <small className="week-total">{open ? fmtMinutes(dayMinutes(list)) : 'Closed'}</small>}
            </div>
            <div className="week-sessions">
              {!open && <span className="week-closed">{clinicClosed ? 'Clinic closed' : limits ? 'Day off' : compact ? 'Tick the day to open it' : 'Closed'}</span>}
              {list.map((s, i) => (
                <div key={i} className="week-session">
                  {compact ? (
                    <>
                      <TimeSelect value={s.from} disabled={disabled} label={`${label} session ${i + 1} start`} onChange={(v) => setSession(key, i, { from: v })} />
                      <span className="week-dash" aria-hidden="true">–</span>
                      <TimeSelect value={s.to} disabled={disabled} label={`${label} session ${i + 1} end`} onChange={(v) => setSession(key, i, { to: v })} />
                    </>
                  ) : (
                    <>
                      <input
                        type="time"
                        className="input"
                        step={300}
                        value={s.from}
                        disabled={disabled}
                        aria-label={`${label} session ${i + 1} start`}
                        onChange={(e) => setSession(key, i, { from: e.target.value })}
                      />
                      <span className="week-dash" aria-hidden="true">–</span>
                      <input
                        type="time"
                        className="input"
                        step={300}
                        value={s.to}
                        disabled={disabled}
                        aria-label={`${label} session ${i + 1} end`}
                        onChange={(e) => setSession(key, i, { to: e.target.value })}
                      />
                    </>
                  )}
                  {withRoom && (
                    <select
                      className="select week-room"
                      value={s.roomId ?? ''}
                      disabled={disabled}
                      aria-label={`${label} session ${i + 1} room`}
                      onChange={(e) => setSession(key, i, { roomId: e.target.value || null })}
                    >
                      <option value="">Any room</option>
                      {rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                    </select>
                  )}
                  {!disabled && (
                    <button
                      type="button"
                      className="btn sm ghost icon-only"
                      aria-label={`Remove ${label} session ${i + 1}`}
                      title="Remove"
                      onClick={() => setDay(key, list.filter((_, j) => j !== i))}
                    >
                      <Icon name="close" size={16} />
                    </button>
                  )}
                </div>
              ))}
              {open && list.length < MAX && !disabled && (
                <button
                  type="button"
                  className={compact ? 'btn sm ghost icon-only week-add-icon' : 'linklike week-add'}
                  title={compact ? 'Add a session (e.g. after a break)' : undefined}
                  onClick={() => setDay(key, [...list, nextSession(list, withRoom)])}
                >
                  <Icon name="plus" size={compact ? 16 : 14} />
                  <span className={compact ? 'sr-only' : undefined}> Add a session</span>
                  <span className="sr-only"> on {label}</span>
                </button>
              )}
              {limits && limits[key]?.length > 0 && !(compact && sameTimes(list, limits[key])) && (
                <span className="week-limit">Clinic open {limits[key].map(span).join(', ')}</span>
              )}
              {errors[key] && <span className="error week-error">{errors[key]}</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
