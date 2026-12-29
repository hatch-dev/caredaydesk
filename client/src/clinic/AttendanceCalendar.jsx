// The attendance calendar: a day, a week, a month or a year, with totals and a CSV file of what is shown. `mine`: the
// person's own. Otherwise everyone in one grid, or one person's calendar once they are chosen.
import { useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { csvCell } from '../format.js';
import { useClinicMeta } from './ClinicLayout.jsx';
import { Empty, ListTable, Person, Seg, Tiles, Toolbar } from './pageKit.jsx';
import { fmtMinutes } from './WeekEditor.jsx';
import { DayStatus, dayLook, dayText, hoursText, timeIn } from './attendanceKit.jsx';
import { plural } from './ops/opsKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

const VIEWS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['year', 'Year']];
const STATUSES = [['present', 'Present'], ['half_day', 'Half day'], ['late', 'Late'], ['left_early', 'Left early'], ['absent', 'Absent'], ['leave', 'On leave'], ['no_check_out', 'No check-out'], ['away', 'Not on clinic internet']];
const LEGEND = [['present', 'P', 'Present'], ['late', 'LT', 'Late'], ['half', 'HD', 'Half day'], ['absent', 'A', 'Absent'], ['leave', 'L', 'On leave'], ['no_check_out', '!', 'No check-out']];

// Days are "2026-12-29" strings, worked with in UTC so no time zone can move them.
const utc = (date) => new Date(`${date}T00:00:00Z`);
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (date, n) => { const d = utc(date); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
/** The same day of another month, or that month's last. */
const inMonth = (y, m, day) => iso(new Date(Date.UTC(y, m, Math.min(day, new Date(Date.UTC(y, m + 1, 0)).getUTCDate()))));
const parts = (date) => date.split('-').map(Number);
const say = (date, opts) => utc(date).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
const daysFrom = (from, to) => { const list = []; for (let d = from; d <= to; d = addDays(d, 1)) list.push(d); return list; };
const isMonday = (date) => utc(date).getUTCDay() === 1;
const isSunday = (date) => utc(date).getUTCDay() === 0;

const step = (view, date, n) => {
  if (view === 'day') return addDays(date, n);
  if (view === 'week') return addDays(date, 7 * n);
  const [y, m, d] = parts(date);
  return view === 'month' ? inMonth(y, m - 1 + n, d) : inMonth(y + n, m - 1, d);
};
/** The first and last day shown, as the server works them out. */
const periodOf = (view, date) => {
  const [y, m] = parts(date);
  if (view === 'week') { const from = addDays(date, -((utc(date).getUTCDay() + 6) % 7)); return { view, from, to: addDays(from, 6) }; }
  if (view === 'month') return { view, from: inMonth(y, m - 1, 1), to: inMonth(y, m - 1, 31) };
  return view === 'year' ? { view, from: `${y}-01-01`, to: `${y}-12-31` } : { view, from: date, to: date };
};
const periodText = ({ view, from, to }) => {
  if (view === 'day') return say(from, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  if (view === 'week') return `${say(from, { day: 'numeric', month: 'short' })} – ${say(to, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  return view === 'month' ? say(from, { month: 'long', year: 'numeric' }) : from.slice(0, 4);
};

const timesText = (d, tz) => (d.firstIn ? `${timeIn(tz, d.firstIn)}–${d.lastOut ? timeIn(tz, d.lastOut) : ''}` : '');
const titleOf = (name, d, tz) => [`${dayText(d.date)}, ${name}: ${dayLook(d).text}`, timesText(d, tz), d.asked && 'correction asked for'].filter(Boolean).join(', ');
const byDate = (p) => new Map(p.days.map((d) => [d.date, d]));

const inHours = (minutes) => Math.round((minutes / 60) * 100) / 100;
/** The file: every record shown, then each person's totals. */
function csvText(r) {
  const totals = (t) => [t.workingDays, t.present, t.half_day, t.absent, t.late, t.left_early, t.leave, t.no_check_out, inHours(t.workedMinutes), inHours(t.expectedMinutes), inHours(t.overtimeMinutes)];
  return [
    ['Day', 'Name', 'Role', 'Expected', 'Check-ins', 'Hours worked', 'Status', 'Half day', 'Minutes late', 'Minutes left early', 'Not on clinic internet'],
    ...r.rows.map((d) => [d.date, d.name, d.role, hoursText(d.expected), d.times, inHours(d.workedMinutes), d.statusLabel, d.half ? 'Yes' : '', d.late || '', d.early || '', d.away ? 'Yes' : '']),
    [],
    [`Totals ${r.from} to ${r.to} (finished days, every status)`],
    ['Name', 'Role', 'Working days', 'Present', 'Half days', 'Absent', 'Late', 'Left early', 'On leave', 'No check-out', 'Hours worked', 'Hours expected', 'Overtime hours'],
    ...r.people.map((p) => [p.name, p.role, ...totals(p)]),
    ['Total', '', ...totals(r.totals)],
  ].map((l) => l.map(csvCell).join(',')).join('\r\n');
}

// ---------------------------------------------------------------- the views
/** One day as a small coloured square, for the grids. */
function Mark({ d, name, tz, onClick }) {
  const look = dayLook(d);
  return <button type="button" className={`ac-mark ${look.key}`} title={titleOf(name, d, tz)} aria-label={titleOf(name, d, tz)} onClick={onClick}>{look.code}{d.asked && <i className="ac-dot" />}</button>;
}

const totalsLine = ({ person, totals: t }) => (t.workingDays + t.present + t.leave === 0 ? person.role : [plural(t.present, 'day') + ' present', t.absent > 0 && `${t.absent} absent`].filter(Boolean).join(' · '));
const Who = ({ p, onPick }) => (
  <th scope="row" className="ac-who">
    <button type="button" className="tk-title" onClick={() => onPick(p.person.id)}>{p.person.name}</button>
    <span className="muted small block">{totalsLine(p)}</span>
  </th>
);

function DayView({ data, tz, onOpen }) {
  const rows = data.people.flatMap((p) => p.days.map((d) => ({ p, d })));
  if (!rows.length) return <Empty icon="calendar">Nothing recorded on this day.</Empty>;
  return (
    <ListTable className="at-table">
      <thead><tr><th>Name</th><th>Expected</th><th>In</th><th>Out</th><th>Worked</th><th>Status</th></tr></thead>
      <tbody>
        {rows.map(({ p, d }) => (
          <tr key={p.person.id}>
            <td><button type="button" className="tk-title" onClick={() => onOpen({ id: p.person.id, date: d.date })}>{p.person.name}</button><span className="muted small block">{p.person.role}</span></td>
            <td>{hoursText(d.expected) || null}</td><td>{timeIn(tz, d.firstIn) || null}</td><td>{timeIn(tz, d.lastOut) || null}</td><td>{d.workedMinutes || d.lastOut ? fmtMinutes(d.workedMinutes) : null}</td><td><DayStatus d={d} /></td>
          </tr>
        ))}
      </tbody>
    </ListTable>
  );
}

/** Everyone's week or month: a row per person, a column per day. */
function Grid({ data, tz, onOpen, onPick }) {
  const days = daysFrom(data.from, data.to);
  const off = new Map(data.holidays.map((h) => [h.day, h.name]));
  const week = data.view === 'week';
  const col = (d) => [off.has(d) || isSunday(d) ? 'is-off' : '', d === data.today ? 'is-today' : '', !week && isMonday(d) ? 'is-monday' : ''].filter(Boolean).join(' ');
  return (
    <div className="ac-scroll" tabIndex={0} role="region" aria-label="Attendance grid">
      <table className={`ac-grid by-${data.view}`}>
        <thead>
          <tr>
            <th scope="col" className="ac-who">Name</th>
            {days.map((d) => (
              <th key={d} scope="col" className={col(d)} title={off.get(d)}>
                <span>{say(d, { weekday: week ? 'short' : 'narrow' })}</span><b>{Number(d.slice(8))}</b>{week && off.has(d) && <small>{off.get(d)}</small>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {data.people.map((p) => {
            const on = byDate(p);
            return (
              <tr key={p.person.id}>
                <Who p={p} onPick={onPick} />
                {days.map((date) => {
                  const d = on.get(date);
                  const open = () => onOpen({ id: p.person.id, date });
                  return (
                    <td key={date} className={col(date)}>
                      {d && (week
                        ? <button type="button" className={`ac-day ${dayLook(d).key}`} aria-label={titleOf(p.person.name, d, tz)} onClick={open}><b>{dayLook(d).text}</b>{d.firstIn && <span>{timesText(d, tz)}</span>}{d.asked && <i className="ac-dot" />}</button>
                        : <Mark d={d} name={p.person.name} tz={tz} onClick={open} />)}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Everyone's year: how many days they came each month, and how many they were absent. */
function YearGrid({ data, onPick, onMonth }) {
  return (
    <div className="ac-scroll" tabIndex={0} role="region" aria-label="Attendance grid">
      <table className="ac-grid by-year">
        <thead><tr><th scope="col" className="ac-who">Name</th>{data.people[0].months.map((m) => <th key={m.month} scope="col"><b>{say(`${m.month}-01`, { month: 'short' })}</b></th>)}</tr></thead>
        <tbody>
          {data.people.map((p) => (
            <tr key={p.person.id}>
              <Who p={p} onPick={onPick} />
              {p.months.map((m) => {
                const any = m.workingDays + m.present + m.leave > 0;
                const month = say(`${m.month}-01`, { month: 'long' });
                return (
                  <td key={m.month}>
                    {any && (
                      <button type="button" className="ac-month" aria-label={`${month}, ${p.person.name}: present ${m.present} of ${m.workingDays} working days, ${m.absent} absent, ${m.leave} on leave`} onClick={() => onMonth(p.person.id, `${m.month}-01`)}>
                        <b>{m.present}<small>/{m.workingDays}</small></b>{m.absent > 0 && <span className="bad">{m.absent} absent</span>}{m.leave > 0 && <span>{m.leave} leave</span>}
                      </button>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const leading = (date) => Array.from({ length: (utc(date).getUTCDay() + 6) % 7 }, (_, i) => <span key={`x${i}`} className="ac-blank" />);

/** One person's week or month, as on a wall calendar. */
function PersonMonth({ data, p, tz, onOpen }) {
  const on = byDate(p);
  const off = new Map(data.holidays.map((h) => [h.day, h.name]));
  return (
    <div className={`ac-cal by-${data.view}`}>
      {WEEKDAYS.map((w) => <span key={w} className="ac-weekday">{w}</span>)}
      {leading(data.from)}
      {daysFrom(data.from, data.to).map((date) => {
        const d = on.get(date);
        const num = <span className="ac-num"><i>{say(date, { weekday: 'short' })} </i>{Number(date.slice(8))}</span>;
        const cls = `ac-cell${date === data.today ? ' is-today' : ''}`;
        if (!d) return <div key={date} className={`${cls} is-empty`}>{num}{off.has(date) && <span className="ac-note">{off.get(date)}</span>}</div>;
        const look = dayLook(d);
        return (
          <button key={date} type="button" className={`${cls} ${look.key}`} aria-label={titleOf(p.person.name, d, tz)} onClick={() => onOpen({ id: p.person.id, date })}>
            {num}<span className="ac-code" aria-hidden="true">{look.code}</span><b className="ac-text">{look.text}</b>
            {d.firstIn && <span className="ac-times">{timesText(d, tz)}</span>}{d.workedMinutes > 0 && <span className="ac-times">{fmtMinutes(d.workedMinutes)}</span>}{d.asked && <span className="ac-note">Correction asked for</span>}
          </button>
        );
      })}
    </div>
  );
}

/** One person's year: twelve small months. */
function PersonYear({ data, p, tz, onOpen, onMonth }) {
  const on = byDate(p);
  const year = Number(data.from.slice(0, 4));
  return (
    <div className="ac-year">
      {Array.from({ length: 12 }, (_, m) => {
        const from = inMonth(year, m, 1);
        const name = say(from, { month: 'long' });
        return (
          <section key={from} aria-label={name}>
            <h3>{from <= data.today ? <button type="button" className="tk-title" onClick={() => onMonth(p.person.id, from)}>{name}</button> : <span className="muted">{name}</span>}</h3>
            <div className="ac-mini">
              {WEEKDAYS.map((w) => <span key={w} className="ac-weekday" aria-hidden="true">{w[0]}</span>)}
              {leading(from)}
              {daysFrom(from, inMonth(year, m, 31)).map((date) => {
                const d = on.get(date);
                if (!d) return <span key={date} className="ac-mark blank">{Number(date.slice(8))}</span>;
                const title = titleOf(p.person.name, d, tz);
                return <button key={date} type="button" className={`ac-mark ${dayLook(d).key}`} title={title} aria-label={title} onClick={() => onOpen({ id: p.person.id, date })}>{Number(date.slice(8))}</button>;
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- the page
export default function AttendanceCalendar({ mine = false, onOpen }) {
  const { api } = useClinic();
  const { timezone } = useClinicMeta();
  const [params, setParams] = useSearchParams();
  const get = (k) => params.get(k) ?? '';
  const query = new URLSearchParams(['view', 'date', ...(mine ? [] : ['person', 'role']), 'status'].map((k) => [k, get(k)]).filter(([, v]) => v));
  if (mine) query.set('mine', '1');
  const { data, error, reload } = useClinicData(`/attendance/calendar?${query}`);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  // The address changes a moment after a choice: the next one builds on the choice, not on the address. A year and then a
  // month can so be chosen quickly.
  const latest = useRef(params);
  useEffect(() => { latest.current = params; }, [params]);
  const set = (changes) => {
    const n = new URLSearchParams(latest.current);
    for (const [k, v] of Object.entries(changes)) if (v) n.set(k, String(v)); else n.delete(k);
    latest.current = n;
    setParams(n, { replace: true });
  };
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;

  const { today, totals: t } = data;
  // The controls follow the address, not the answer still on its way.
  const view = VIEWS.some(([k]) => k === get('view')) ? get('view') : 'month';
  const dateIn = (p) => { const d = p.get('date') ?? ''; return /^\d{4}-\d{2}-\d{2}$/.test(d) && d <= today ? d : today; };
  const date = dateIn(params);
  const period = periodOf(view, date);
  const go = (to) => set({ date: to >= today ? '' : to });
  const [year, month] = parts(date);
  const thisYear = Number(today.slice(0, 4));
  const years = Array.from({ length: thisYear - Math.min(Number(data.first.slice(0, 4)), year) + 1 }, (_, i) => thisYear - i);
  const jump = ({ y, m }) => { const [y0, m0, d0] = parts(dateIn(latest.current)); go(inMonth(y ?? y0, (m ?? m0) - 1, d0)); };
  const move = (n) => go(step(view, dateIn(latest.current), n));
  const monthsOf = year === thisYear ? Number(today.slice(5, 7)) : 12;
  const now = period.from <= today && period.to >= today;
  const filtered = ['person', 'role', 'status'].some((k) => get(k) && !(mine && k !== 'status'));
  const openMonth = (person, date) => set({ ...(mine ? {} : { person }), view: 'month', date });
  const pickPerson = (person) => set({ person, role: '' });
  const pick = (k, label, all, options) => (
    <select className="input tk-person" aria-label={label} value={get(k)} onChange={(e) => set({ [k]: e.target.value })}>
      <option value="">{all}</option>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
  const save = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const r = await api(`/attendance/calendar/export?${query}`);
      const url = URL.createObjectURL(new Blob([csvText(r)], { type: 'text/csv' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = `attendance-${r.from}-to-${r.to}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setFailure(err);
    }
    setBusy(false);
  };

  const single = data.single ? data.people[0] : null;
  const none = data.people.length === 0 || (get('status') && data.people.every((p) => p.days && !p.days.length));
  const views = { tz: timezone, data, onOpen };
  return (
    <>
      <Toolbar className="ac-bar">
        <Seg label="View" options={VIEWS} value={view} onChange={(v) => set({ view: v === 'month' ? '' : v })} />
        <div className="pk-days">
          <button type="button" className="btn pk-step prev" aria-label={`Previous ${view}`} disabled={period.from <= data.first} onClick={() => move(-1)}><Icon name="chevron" size={16} /></button>
          <b className="pk-day" aria-live="polite">{periodText(period)}</b>
          <button type="button" className="btn pk-step" aria-label={`Next ${view}`} disabled={period.to >= today} onClick={() => move(1)}><Icon name="chevron" size={16} /></button>
          {!now && <button type="button" className="btn pk-today" onClick={() => go(today)}>Today</button>}
        </div>
        <button type="button" className="btn ac-export" disabled={busy} onClick={save}><Icon name="download" size={15} /> {busy ? 'Exporting…' : 'Export CSV'}</button>
        <div className="ac-filters">
          {view !== 'year' && (
            <select className="input ac-jump" aria-label="Month" value={month} onChange={(e) => jump({ m: Number(e.target.value) })}>
              {Array.from({ length: monthsOf }, (_, i) => <option key={i} value={i + 1}>{say(inMonth(year, i, 1), { month: 'long' })}</option>)}
            </select>
          )}
          <select className="input ac-jump" aria-label="Year" value={year} onChange={(e) => jump({ y: Number(e.target.value) })}>
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
          {data.options && pick('person', 'Staff member', 'Everyone', data.options.people.map((p) => [p.id, p.name]))}
          {data.options && pick('role', 'Role', 'All roles', data.options.roles.map((r) => [r.key, r.label]))}
          {pick('status', 'Status', 'Any status', STATUSES)}
          {filtered && <button type="button" className="linklike" onClick={() => set({ person: '', role: '', status: '' })}>Clear filters</button>}
        </div>
      </Toolbar>
      <ErrorBox error={failure} />
      <Tiles className="six ac-tiles" items={[
        { label: 'Working days', value: t.workingDays, sub: data.single || data.people.length < 2 ? null : `for ${data.people.length} staff`, icon: 'calendar' },
        { label: 'Present', value: t.present, sub: `${fmtMinutes(t.workedMinutes)} worked`, icon: 'check', tone: 'teal' },
        { label: 'Half days', value: t.half_day, sub: 'also in present', icon: 'sun', tone: 'amber' },
        { label: 'Absent', value: t.absent, icon: 'alert', tone: 'red' },
        { label: 'Late arrivals', value: t.late, sub: 'also in present', icon: 'clock', tone: 'amber' },
        { label: 'Leave days', value: t.leave, icon: 'sunrise', tone: 'violet' },
      ]} />
      <section className="card pk-list ac-card" aria-label="Attendance calendar">
        {single && !mine && <div className="ac-head"><Person name={single.person.name} sub={single.person.role} /></div>}
        {none ? <Empty icon="calendar">{filtered ? 'No attendance matches these filters.' : 'Nothing recorded in this period.'}</Empty>
          : data.view === 'day' ? <DayView {...views} />
            : single ? (data.view === 'year' ? <PersonYear {...views} p={single} onMonth={openMonth} /> : <PersonMonth {...views} p={single} />)
              : data.view === 'year' ? <YearGrid data={data} onPick={pickPerson} onMonth={openMonth} /> : <Grid {...views} onPick={pickPerson} />}
        {!none && data.view !== 'day' && !(data.view === 'year' && !single) && (
          <ul className="ac-legend" aria-label="What the colours mean">
            {LEGEND.map(([k, code, label]) => <li key={k}><span className={`ac-mark ${k}`} aria-hidden="true">{code}</span>{label}</li>)}
            {data.people.some((p) => p.days.some((d) => d.asked)) && <li><i className="ac-dot" aria-hidden="true" />Correction asked for</li>}
          </ul>
        )}
      </section>
      <p className="muted small mt-12">{now && 'Totals count up to yesterday. '}A half day is under {data.halfDay}% of the hours expected that day.</p>
    </>
  );
}
