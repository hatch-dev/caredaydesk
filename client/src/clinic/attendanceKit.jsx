// Shared pieces of the attendance card and page: times in the clinic's zone, a day's status, hours in words.
import { fmtMinutes } from './WeekEditor.jsx';

export const timeIn = (timeZone, iso) => (iso ? new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(new Date(iso)) : '');
export const dateIn = (timeZone, iso) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(iso));
export const hoursText = (sessions) => sessions.map((s) => `${s.from}–${s.to}`).join(', ');
/** "Mon, 28 Dec" from 2026-12-28. */
export const dayText = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

const TONE = { working: 'info', present: 'ok', no_check_out: 'danger', absent: 'danger', leave: 'muted', holiday: 'muted', off: 'muted', not_counted: 'muted' };
/** What the day came to. Late or left early says so instead of Present. */
export function DayStatus({ d }) {
  const only = d.status === 'present' && (d.late > 0 || d.early > 0 || d.half);
  return (
    <span className="op-badges">
      {!only && <span className={`badge ${d.status === 'not_in' ? (d.overdue ? 'warn' : 'muted') : TONE[d.status]}`}>{d.statusLabel}</span>}
      {d.half && <span className="badge warn">Half day</span>}
      {d.late > 0 && <span className="badge warn">Late {fmtMinutes(d.late)}</span>}
      {d.away && <span className="badge warn">Not on clinic internet</span>}
      {d.early > 0 && <span className="badge warn">Left {fmtMinutes(d.early)} early</span>}
    </span>
  );
}

const CODE = { working: 'W', present: 'P', no_check_out: '!', not_in: '–', absent: 'A', leave: 'L', holiday: 'H', off: '–', not_counted: '–' };
/** A day in the calendar: { key (its colour), code (a letter or two), text }. */
export function dayLook(d) {
  if (d.status === 'present' && d.half) return { key: 'half', code: 'HD', text: 'Half day' };
  if (d.late > 0 && ['present', 'working'].includes(d.status)) return { key: 'late', code: 'LT', text: `Late ${fmtMinutes(d.late)}` };
  return { key: d.status, code: CODE[d.status], text: d.statusLabel };
}
