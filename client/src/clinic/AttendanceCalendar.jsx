// The attendance calendar: a day, a week, a month or a year, with totals and a CSV file of what is shown. `mine`: the
// person's own. Otherwise everyone in one grid, or one person's calendar once they are chosen.
import { useState } from 'react';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { csvCell } from '../format.js';
import { useClinicMeta } from './ClinicLayout.jsx';
import { Empty, ListTable, Person, Tiles } from './pageKit.jsx';
import { fmtMinutes } from './WeekEditor.jsx';
import { DayStatus, dayLook, dayText, hoursText, timeIn } from './attendanceKit.jsx';
import { CalendarBar, ClearFilters, Legend, PeopleGrid, PickFilter, VIEWS as SHORT, WEEKDAYS, WallCalendar, calendarAt, columnClass, daysFrom, inMonth, leading, partsOf, say, useAddress } from './calendarKit.jsx';
import { plural } from './ops/opsKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

const VIEWS = [...SHORT, ['year', 'Year']];
const STATUSES = [['present', 'Present'], ['half_day', 'Half day'], ['late', 'Late'], ['left_early', 'Left early'], ['absent', 'Absent'], ['leave', 'On leave'], ['no_check_out', 'No check-out'], ['away', 'Not on clinic internet']];
const LEGEND = [['present', 'P', 'Present'], ['late', 'LT', 'Late'], ['half', 'HD', 'Half day'], ['absent', 'A', 'Absent'], ['leave', 'L', 'On leave'], ['no_check_out', '!', 'No check-out']];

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
function Grid({ data, tz, onOpen, onPick, onDay }) {
  const closed = new Map(data.holidays.map((h) => [h.day, h.name]));
  const week = data.view === 'week';
  return (
    <PeopleGrid label="Attendance grid" {...data} past onDay={onDay}>
      {data.people.map((p) => {
        const on = byDate(p);
        return (
          <tr key={p.person.id}>
            <Who p={p} onPick={onPick} />
            {daysFrom(data.from, data.to).map((date) => {
              const d = on.get(date);
              const open = () => onOpen({ id: p.person.id, date });
              return (
                <td key={date} className={columnClass(date, { ...data, closed })}>
                  {d && (week
                    ? <button type="button" className={`ac-day ${dayLook(d).key}`} aria-label={titleOf(p.person.name, d, tz)} onClick={open}><b>{dayLook(d).text}</b>{d.firstIn && <span>{timesText(d, tz)}</span>}{d.asked && <i className="ac-dot" />}</button>
                    : <Mark d={d} name={p.person.name} tz={tz} onClick={open} />)}
                </td>
              );
            })}
          </tr>
        );
      })}
    </PeopleGrid>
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

/** One person's week or month, as on a wall calendar. */
function PersonMonth({ data, p, tz, onOpen }) {
  const on = byDate(p);
  return (
    <WallCalendar {...data} cell={(date) => {
      const d = on.get(date);
      if (!d) return null;
      const look = dayLook(d);
      return {
        tone: look.key, code: look.code, text: look.text, lines: [timesText(d, tz), d.workedMinutes > 0 && fmtMinutes(d.workedMinutes)], note: d.asked && 'Correction asked for',
        label: titleOf(p.person.name, d, tz), onClick: () => onOpen({ id: p.person.id, date }),
      };
    }} />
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
  const address = useAddress();
  const { get, set } = address;
  const query = new URLSearchParams(['view', 'date', ...(mine ? [] : ['person', 'role']), 'status'].map((k) => [k, get(k)]).filter(([, v]) => v));
  if (mine) query.set('mine', '1');
  const { data, error, reload } = useClinicData(`/attendance/calendar?${query}`);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;

  const { today, totals: t } = data;
  // The controls follow the address, not the answer still on its way.
  const cal = calendarAt(address, today, { views: VIEWS, past: true });
  const { view, date, go } = cal;
  const [year, month] = partsOf(date);
  const thisYear = Number(today.slice(0, 4));
  const years = Array.from({ length: thisYear - Math.min(Number(data.first.slice(0, 4)), year) + 1 }, (_, i) => thisYear - i);
  const jump = ({ y, m }) => { const [y0, m0, d0] = partsOf(cal.latestDate()); go(inMonth(y ?? y0, (m ?? m0) - 1, d0)); };
  const monthsOf = year === thisYear ? Number(today.slice(5, 7)) : 12;
  const filtered = ['person', 'role', 'status'].some((k) => get(k) && !(mine && k !== 'status'));
  const openMonth = (person, date) => set({ ...(mine ? {} : { person }), view: 'month', date });
  const pickPerson = (person) => set({ person, role: '' });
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
  const views = { tz: timezone, data, onOpen, onDay: (d) => set({ view: 'day', date: d === today ? '' : d }) };
  return (
    <>
      <CalendarBar cal={cal} min={data.first} actions={<button type="button" className="btn" disabled={busy} onClick={save}><Icon name="download" size={15} /> {busy ? 'Exporting…' : 'Export CSV'}</button>}>
          {view !== 'year' && (
            <select className="input ac-jump" aria-label="Month" value={month} onChange={(e) => jump({ m: Number(e.target.value) })}>
              {Array.from({ length: monthsOf }, (_, i) => <option key={i} value={i + 1}>{say(inMonth(year, i, 1), { month: 'long' })}</option>)}
            </select>
          )}
          <select className="input ac-jump" aria-label="Year" value={year} onChange={(e) => jump({ y: Number(e.target.value) })}>
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
          {data.options && <PickFilter address={address} name="person" label="Staff member" all="Everyone" options={data.options.people.map((p) => [p.id, p.name])} />}
          {data.options && <PickFilter address={address} name="role" label="Role" all="All roles" options={data.options.roles.map((r) => [r.key, r.label])} />}
          <PickFilter address={address} name="status" label="Status" all="Any status" options={STATUSES} />
          <ClearFilters address={address} names={mine ? ['status'] : ['person', 'role', 'status']} />
      </CalendarBar>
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
          <Legend items={LEGEND}>
            {data.people.some((p) => p.days.some((d) => d.asked)) && <li><i className="ac-dot" aria-hidden="true" />Correction asked for</li>}
          </Legend>
        )}
      </section>
      <p className="muted small mt-12">{cal.now && 'Totals count up to yesterday. '}A half day is under {data.halfDay}% of the hours expected that day.</p>
    </>
  );
}
