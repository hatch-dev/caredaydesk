// What the attendance, leave and shift calendars share: working with days, the period kept in the page's address, the bar
// to move through it (view, back, a date picker, forward, Today) with the filters under it, the grid with a row per
// person, one person's wall calendar, and the key to the colours (styles: "The attendance calendar" and calendar-kit.css).
import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';
import Icon from '../components/Icon.jsx';
import { Avatar, Seg, Toolbar } from './pageKit.jsx';
import '../styles/calendar-kit.css';

// ---------------------------------------------------------------- days
// Days are "2026-12-29" strings, worked with in UTC so no time zone can move them.
export const utc = (date) => new Date(`${date}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
export const addDays = (date, n) => { const d = utc(date); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
/** The same day of another month, or that month's last. */
export const inMonth = (y, m, day) => iso(new Date(Date.UTC(y, m, Math.min(day, new Date(Date.UTC(y, m + 1, 0)).getUTCDate()))));
export const partsOf = (date) => date.split('-').map(Number);
export const say = (date, opts) => utc(date).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
export const daysFrom = (from, to) => { const list = []; for (let d = from; d <= to; d = addDays(d, 1)) list.push(d); return list; };
export const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(utc(s).getTime()) && iso(utc(s)) === s;
const isMonday = (date) => utc(date).getUTCDay() === 1;
const isSunday = (date) => utc(date).getUTCDay() === 0;

const stepOf = (view, date, n) => {
  if (view === 'day') return addDays(date, n);
  if (view === 'week') return addDays(date, 7 * n);
  const [y, m, d] = partsOf(date);
  return view === 'month' ? inMonth(y, m - 1 + n, d) : inMonth(y + n, m - 1, d);
};
/** The first and last day shown, as the server works them out. */
const periodOf = (view, date) => {
  const [y, m] = partsOf(date);
  if (view === 'week') { const from = addDays(date, -((utc(date).getUTCDay() + 6) % 7)); return { view, from, to: addDays(from, 6) }; }
  if (view === 'month') return { view, from: inMonth(y, m - 1, 1), to: inMonth(y, m - 1, 31) };
  return view === 'year' ? { view, from: `${y}-01-01`, to: `${y}-12-31` } : { view, from: date, to: date };
};
export const periodText = ({ view, from, to }) => {
  if (view === 'day') return say(from, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  if (view === 'week') return `${say(from, { day: 'numeric', ...(from.slice(0, 7) === to.slice(0, 7) ? {} : { month: 'short' }) })} – ${say(to, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return view === 'month' ? say(from, { month: 'long', year: 'numeric' }) : from.slice(0, 4);
};

// ---------------------------------------------------------------- the period in the address
/**
 * The page's address. It changes a moment after a choice: the next choice builds on the last one (`latest`), not on the
 * address, so a year and then a month can be chosen quickly.
 */
export function useAddress() {
  const [params, setParams] = useSearchParams();
  const latest = useRef(params);
  useEffect(() => { latest.current = params; }, [params]);
  const set = (changes) => {
    const n = new URLSearchParams(latest.current);
    for (const [k, v] of Object.entries(changes)) if (v) n.set(k, String(v)); else n.delete(k);
    latest.current = n;
    setParams(n, { replace: true });
  };
  return { get: (k) => params.get(k) ?? '', params, latest, set };
}

export const VIEWS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month']];
/** The view and period in the address. `past`: nothing after today. `week`: how links from before the calendars name a date. */
export function calendarAt(address, today, { views = VIEWS, fallback = 'month', past = false } = {}) {
  const dateIn = (p) => { const d = [p.get('date') ?? '', p.get('week') ?? ''].find(isDate); return d && !(past && d > today) ? d : today; };
  const view = views.some(([k]) => k === address.get('view')) ? address.get('view') : fallback;
  const date = dateIn(address.params);
  const period = periodOf(view, date);
  const go = (to) => address.set({ week: '', date: to === today || (past && to > today) ? '' : to });
  return {
    views, view, date, today, period, past, go, now: period.from <= today && period.to >= today,
    latestDate: () => dateIn(address.latest.current),
    setView: (v) => address.set({ view: v === fallback ? '' : v }),
    move: (n) => go(stepOf(view, dateIn(address.latest.current), n)),
  };
}

/** The bar above a calendar. `min`: the first day there is anything; `actions`: on the right; children: the filters. */
export function CalendarBar({ cal, min, actions, children }) {
  const picker = useRef(null);
  const { view, period } = cal;
  return (
    <Toolbar className="ac-bar">
      <Seg label="View" options={cal.views} value={view} onChange={cal.setView} />
      <div className="pk-days">
        <button type="button" className="btn pk-step prev" aria-label={`Previous ${view}`} disabled={!!min && period.from <= min} onClick={() => cal.move(-1)}><Icon name="chevron" size={16} /></button>
        {/* Opens the app's date picker: the day chosen opens its day, week, month or year. */}
        <span className="ck-pick">
          <button type="button" className="ck-date" title="Choose a date" onClick={() => picker.current.click()}><b className="pk-day" aria-live="polite">{periodText(period)}</b><Icon name="calendar" size={16} /></button>
          <input ref={picker} type="date" required tabIndex={-1} aria-label="Choose a date" min={min} max={cal.past ? cal.today : undefined} value={cal.date} onChange={(e) => isDate(e.target.value) && cal.go(e.target.value)} />
        </span>
        <button type="button" className="btn pk-step" aria-label={`Next ${view}`} disabled={cal.past && period.to >= cal.today} onClick={() => cal.move(1)}><Icon name="chevron" size={16} /></button>
        {!cal.now && <button type="button" className="btn pk-today" onClick={() => cal.go(cal.today)}>Today</button>}
      </div>
      {actions && <div className="ck-actions">{actions}</div>}
      {children && <div className="ac-filters">{children}</div>}
    </Toolbar>
  );
}

/** One filter under the bar, kept in the address under `name`. `options`: [value, label]. */
export function PickFilter({ address, name, label, all, options }) {
  return (
    <select className="input tk-person" aria-label={label} value={address.get(name)} onChange={(e) => address.set({ [name]: e.target.value })}>
      <option value="">{all}</option>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
}
export function ClearFilters({ address, names }) {
  return names.some((k) => address.get(k)) ? <button type="button" className="linklike" onClick={() => address.set(Object.fromEntries(names.map((k) => [k, ''])))}>Clear filters</button> : null;
}
/** The person and department filters of the leave and shift calendars, and the people they leave. */
export function PeopleFilters({ address, people, children, names = [] }) {
  const departments = [...new Set(people.map((p) => p.department).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  return (
    <>
      <PickFilter address={address} name="person" label="Staff member" all="Everyone" options={people.map((p) => [p.id, p.name])} />
      {departments.length > 0 && <PickFilter address={address} name="department" label="Department" all="All departments" options={departments.map((d) => [d, d])} />}
      {children}
      <ClearFilters address={address} names={['person', 'department', ...names]} />
    </>
  );
}
export const peopleShown = (address, people) => people.filter((p) => (!address.get('person') || p.id === address.get('person')) && (!address.get('department') || p.department === address.get('department')));

// ---------------------------------------------------------------- the calendars
/** What a day's column looks like: closed days, today, and where a week starts in a month. */
export const columnClass = (date, { today, view, closed }) => [closed.has(date) || isSunday(date) ? 'is-off' : '', date === today ? 'is-today' : '', view !== 'week' && isMonday(date) ? 'is-monday' : ''].filter(Boolean).join(' ');

/** A row per person and a column per day. `holidays`: [{ day, name }]; `last`: the heading of a last column; `onDay`: opens a day
 * (`past`: not one still to come); children: the rows. */
export function PeopleGrid({ label, className = '', view, from, to, today, holidays, last, onDay, past = false, children }) {
  const closed = new Map(holidays.map((h) => [h.day, h.name]));
  const week = view === 'week';
  const box = useRef(null);
  // Today's column comes into view where the days scroll.
  useEffect(() => {
    const at = box.current?.querySelector('thead .is-today');
    const names = box.current?.querySelector('.ac-who');
    if (at && at.offsetLeft + at.offsetWidth > box.current.clientWidth) box.current.scrollLeft = at.offsetLeft - names.offsetWidth - 8;
  }, [from, view]);
  return (
    <div ref={box} className="ac-scroll" tabIndex={0} role="region" aria-label={label}>
      <table className={`ac-grid by-${view} ${className}`}>
        <thead>
          <tr>
            <th scope="col" className="ac-who">Name</th>
            {daysFrom(from, to).map((d) => {
              const text = <><span>{say(d, { weekday: week ? 'short' : 'narrow' })}</span><b>{Number(d.slice(8))}</b>{week && closed.has(d) && <small>{closed.get(d)}</small>}</>;
              return (
                <th key={d} scope="col" className={columnClass(d, { today, view, closed })} title={closed.get(d)}>
                  {onDay && !(past && d > today) ? <button type="button" className="ck-daylink" aria-label={`Open ${say(d, { weekday: 'long', day: 'numeric', month: 'long' })}`} onClick={() => onDay(d)}>{text}</button> : <span className="ck-daylink">{text}</span>}
                </th>
              );
            })}
            {last && <th scope="col" className="ck-last">{last}</th>}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

/** Who a row of the grid is about. Pressing the name shows only them, or everyone again. */
export const WhoCell = ({ p, onPick }) => (
  <th scope="row" className="ac-who">
    <span className="ck-person"><Avatar name={p.name} /><span><button type="button" className="tk-title" onClick={() => onPick(p.id)}>{p.name}</button><span className="muted small block">{p.role}</span></span></span>
  </th>
);
/** The last row: how many people each day. `countOn(date)`: a number, or null for a day that doesn't count. */
export const CountRow = ({ label, days, countOn, classOf, last }) => (
  <tr className="hr-count"><th scope="row" className="ac-who">{label}</th>{days.map((d) => { const n = countOn(d); return <td key={d} className={classOf(d)}>{n != null && <b>{n}</b>}</td>; })}{last && <td className="ck-last" />}</tr>
);

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const leading = (date) => Array.from({ length: (utc(date).getUTCDay() + 6) % 7 }, (_, i) => <span key={`x${i}`} className="ac-blank" />);

/**
 * One person's days, as on a wall calendar. `cell(date)`: { tone, code (a letter or two, for phones), text, lines, note,
 * label (for screen readers), onClick }, or null for an empty day.
 */
export function WallCalendar({ view, from, to, today, holidays, cell }) {
  const closed = new Map(holidays.map((h) => [h.day, h.name]));
  return (
    <div className={`ac-cal by-${view}`}>
      {view !== 'day' && WEEKDAYS.map((w) => <span key={w} className="ac-weekday">{w}</span>)}
      {view !== 'day' && leading(from)}
      {daysFrom(from, to).map((date) => {
        const c = cell(date) ?? {};
        const note = c.note ?? (c.tone ? null : closed.get(date));
        const cls = `ac-cell${date === today ? ' is-today' : ''}${c.tone ? ` ${c.tone}` : ' is-empty'}`;
        const inside = (
          <>
            <span className="ac-num"><i>{say(date, { weekday: view === 'day' ? 'long' : 'short' })} </i>{Number(date.slice(8))}</span>
            {c.code && <span className="ac-code" aria-hidden="true">{c.code}</span>}{c.text && <b className="ac-text">{c.text}</b>}
            {(c.lines ?? []).filter(Boolean).map((l) => <span key={l} className="ac-times">{l}</span>)}{note && <span className="ac-note">{note}</span>}
            {c.dot && <i className="ac-dot" aria-hidden="true" />}
          </>
        );
        return c.onClick ? <button key={date} type="button" className={cls} aria-label={c.label} onClick={c.onClick}>{inside}{!c.tone && <span className="ck-add" aria-hidden="true"><Icon name="plus" size={14} /></span>}</button>
          : <div key={date} className={cls}>{inside}</div>;
      })}
    </div>
  );
}

/** What the colours mean. Each is [tone, code, label]. */
export function Legend({ items, children }) {
  return (
    <ul className="ac-legend" aria-label="What the colours mean">
      {items.map(([tone, code, label]) => <li key={label}><span className={`ac-mark ${tone}`} aria-hidden="true">{code}</span>{label}</li>)}
      {children}
    </ul>
  );
}

/** The colour of the nth shift or type of leave. */
export const toneAt = (i) => `tone-${(i % 6) + 1}`;
/** A short code for each name, for the small squares of a month: its first letter, or two where that is taken. */
export function codesFor(names) {
  const used = new Set();
  return names.map((n) => {
    const letters = n.replace(/[^\p{L}\p{N}]/gu, '');
    const code = [letters.slice(0, 1).toUpperCase(), ...[...letters.slice(1)].map((x) => letters[0].toUpperCase() + x.toLowerCase())].find((c) => c && !used.has(c)) ?? letters.slice(0, 2);
    used.add(code);
    return code;
  });
}
