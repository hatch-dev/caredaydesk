// Staff attendance. Everyone sees their own month and can ask for a day to be corrected. Whoever may see everyone also
// gets Today (who is in) and Records (every day, with filters); those who may correct it, Requests. A day opens with each
// check-in and check-out, its corrections, and Correct for those who may.
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import Icon from '../components/Icon.jsx';
import { Checkbox, ErrorBox, Field, Loading, Modal } from '../components/ui.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { useClinicMeta } from './ClinicLayout.jsx';
import { Empty, ListTable, Person, Seg, Tiles, Toolbar } from './pageKit.jsx';
import { fmtMinutes } from './WeekEditor.jsx';
import { DayStatus, dayText, hoursText, timeIn } from './attendanceKit.jsx';
import { Ask, Facts, PageHead, Said, plural, rangeOf, useAct, useFilter, useWhen } from './ops/opsKit.jsx';

// Cells without a value stay empty: a dash on wide screens, left out of the cards on phones (.at-table).
const worked = (d) => (d.workedMinutes || d.lastOut ? fmtMinutes(d.workedMinutes) : null);
const outText = (d, tz) => timeIn(tz, d.lastOut) || null;
const nextMonth = (m, n) => { const [y, mm] = m.split('-').map(Number); return new Date(Date.UTC(y, mm - 1 + n, 1)).toISOString().slice(0, 7); };
const monthText = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

// ---------------------------------------------------------------- one day
let rowKey = 0;
const blank = (e = {}) => ({ key: ++rowKey, in: e.in ?? '', out: e.out ?? '' });

/** The day's times, to correct them. `ask`: their own day, sent as a request to whoever may correct it. */
function Correct({ day, ask = false, onBack, onDone }) {
  const [rows, setRows] = useState(() => (day.entries.length ? day.entries : day.marked ? [] : [{}]).map(blank));
  const [leave, setLeave] = useState(day.marked);
  const [reason, setReason] = useState('');
  const act = useAct();
  const set = (i, k, v) => { setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r))); act.setErrors({}); };
  const working = day.entries.some((e) => !e.out && !e.missed);
  const save = async (e) => {
    e.preventDefault();
    if (ask) {
      const sent = await act.run('save', '/attendance/requests', { day: day.date, entries: rows.map((x) => ({ in: x.in, out: x.out })), reason });
      if (sent) onDone(`Your request for ${dayText(day.date)} is sent.`);
      return;
    }
    const r = await act.run('save', `/attendance/people/${day.person.id}/days/${day.date}`, { entries: leave ? [] : rows.map((x) => ({ in: x.in, out: x.out })), leave, reason }, { method: 'PUT' });
    if (r) onDone(`${day.person.name}’s attendance of ${dayText(day.date)} is corrected.`);
  };
  return (
    <Modal title={`${ask ? 'Ask to correct' : 'Correct'} ${dayText(day.date)}`} onClose={onBack} actions={(
      <>
        <button type="button" className="btn" onClick={onBack}>Back</button>
        <button type="submit" form="at-correct" className="btn primary" disabled={!!act.busy}>{ask ? (act.busy ? 'Sending…' : 'Send request') : act.busy ? 'Saving…' : 'Save correction'}</button>
      </>
    )}>
      <form id="at-correct" onSubmit={save} noValidate>
        <p className="muted">{ask ? 'Enter the times you really worked.' : day.person.name}{day.expected.length > 0 && ` ${ask ? 'Expected' : '· expected'} ${hoursText(day.expected)}${ask ? '.' : ''}`}{ask && working && ' Leave the check-out empty while you are still working.'}</p>
        {!leave && (
          <div className="mt-12 at-rows">
            {rows.map((r, i) => (
              <div key={r.key} role="group" aria-label={`Check-in ${i + 1}`}>
                <div className="week-session">
                  <input type="time" className="input" value={r.in} aria-label={`Check-in ${i + 1}`} onChange={(e) => set(i, 'in', e.target.value)} />
                  <span className="week-dash" aria-hidden="true">–</span>
                  <input type="time" className="input" value={r.out} aria-label={`Check-out ${i + 1}`} onChange={(e) => set(i, 'out', e.target.value)} />
                  <button type="button" className="btn sm ghost icon-only" aria-label={`Remove check-in ${i + 1}`} onClick={() => { setRows(rows.filter((_, j) => j !== i)); act.setErrors({}); }}><Icon name="close" size={16} /></button>
                </div>
                {act.errors[`entries.${i}`] && <span className="error" role="alert">{act.errors[`entries.${i}`]}</span>}
              </div>
            ))}
            {rows.length < 10 && <button type="button" className="linklike week-add" onClick={() => setRows([...rows, blank()])}><Icon name="plus" size={14} /> Add a check-in</button>}
          </div>
        )}
        {act.errors.entries && <span className="error" role="alert">{act.errors.entries}</span>}
        {!ask && day.date < day.today && !day.onLeave && <div className="mt-12"><Checkbox checked={leave} onChange={(v) => { setLeave(v); act.setErrors({}); }} title="They were on leave" /></div>}
        {act.errors.leave && <span className="error">{act.errors.leave}</span>}
        <Field className="mt-12" label="Reason *" htmlFor="at-reason" error={act.errors.reason}>
          <input id="at-reason" className="input" maxLength={300} placeholder="e.g. Forgot to check out" value={reason} onChange={(e) => { setReason(e.target.value.replace(/^\s+/, '')); act.clear('reason'); }} />
        </Field>
        {act.errors._ && <p className="error mt-8" role="alert">{act.errors._}</p>}
        <ErrorBox error={act.failure} />
      </form>
    </Modal>
  );
}

function DayDialog({ id, date, edit = false, onClose, onDone }) {
  const { data: day, error } = useClinicData(`/attendance/people/${id}/days/${date}`);
  const when = useWhen();
  const [editing, setEditing] = useState(edit);
  const act = useAct();
  const close = <button type="button" className="btn" onClick={onClose}>Close</button>;
  if (error) return <Modal title="Attendance" onClose={onClose} actions={close}><ErrorBox error={error} /></Modal>;
  if (!day) return <Modal title="Attendance" onClose={onClose}><Loading /></Modal>;
  if (editing && (day.canCorrect || day.canAsk)) return <Correct day={day} ask={!day.canCorrect} onBack={() => (edit ? onClose() : setEditing(false))} onDone={onDone} />;
  const asked = day.request;
  const takeBack = async () => { if (await act.run('back', `/attendance/requests/${asked.id}/withdraw`)) onDone(`Your request for ${dayText(day.date)} is taken back.`); };
  return (
    <Modal title={`${day.person.me ? 'You' : day.person.name} · ${dayText(day.date)}`} onClose={onClose} actions={<>{close}{day.canCorrect && <button type="button" className="btn primary" onClick={() => setEditing(true)}>Correct</button>}{day.canAsk && <button type="button" className="btn primary" onClick={() => setEditing(true)}>Ask for a correction</button>}</>}>
      <DayStatus d={day} />
      <div className="mt-12">
        <Facts rows={[
          ['Expected', day.expected.length ? [hoursText(day.expected), fmtMinutes(day.expectedMinutes)] : null],
          ...day.entries.flatMap((e, i) => [
            [day.entries.length > 1 ? `Check-in ${i + 1}` : 'Check-in', [e.in, [e.away && 'Not on clinic internet', e.from].filter(Boolean).join(' · ')]],
            [day.entries.length > 1 ? `Check-out ${i + 1}` : 'Check-out', [e.out ? `${e.out}${e.nextDay ? ' the next day' : ''}` : e.missed ? 'Missing' : 'Still working', e.to]],
          ]),
          ['Worked', day.entries.length ? fmtMinutes(day.workedMinutes) : null],
          [asked?.status === 'waiting' ? 'Asked for' : 'Declined', asked && [asked.times, asked.status === 'waiting' ? asked.reason : `${asked.who ?? 'Former staff'}: ${asked.answer}`]],
        ]} />
      </div>
      {asked?.status === 'waiting' && day.person.me && <button type="button" className="linklike mt-12" disabled={!!act.busy} onClick={takeBack}>Take back the request</button>}
      <ErrorBox error={act.failure} />
      {day.history.length > 0 && (
        <>
          <h3 className="tk-h3">Corrections</h3>
          <ol className="tk-history" aria-label="Corrections">
            {day.history.map((h) => <li key={h.id}><b>{h.from}</b> → <b>{h.to}</b><span className="small block">{h.reason}</span><span className="muted small block">{h.who} · {when(h.at)}</span></li>)}
          </ol>
        </>
      )}
    </Modal>
  );
}

/** Someone who came and never checked in has no row to open: choose who and which day. */
function PickDay({ people, today, onClose, onPick }) {
  const [id, setId] = useState('');
  const [date, setDate] = useState(today);
  return (
    <Modal title="Add a missing check-in" onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!id || !date} onClick={() => onPick({ id, date, edit: true })}>Next</button>
      </>
    )}>
      <div className="form-grid">
        <Field label="Who" htmlFor="at-who">
          <select id="at-who" className="input" value={id} onChange={(e) => setId(e.target.value)}>
            <option value="">Choose one person…</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </Field>
        <Field label="Day" htmlFor="at-day"><input id="at-day" type="date" className="input" max={today} value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- the three lists
function Mine({ onOpen }) {
  const { timezone } = useClinicMeta();
  const [month, setMonth] = useFilter('month', '');
  const { data, error, reload } = useClinicData(`/attendance/people/me?month=${month}`);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const t = data.totals;
  const now = data.today.slice(0, 7);
  const go = (n) => { const m = nextMonth(data.month, n); setMonth(m === now ? '' : m); };
  return (
    <>
      <Toolbar>
        <div className="pk-days">
          <button type="button" className="btn pk-step prev" aria-label="Previous month" onClick={() => go(-1)}><Icon name="chevron" size={16} /></button>
          <b className="pk-day">{monthText(data.month)}</b>
          <button type="button" className="btn pk-step" aria-label="Next month" disabled={data.month >= now} onClick={() => go(1)}><Icon name="chevron" size={16} /></button>
        </div>
      </Toolbar>
      <Tiles items={[
        { label: 'Days worked', value: t.present, sub: [t.leave > 0 && plural(t.leave, 'day') + ' on leave', t.no_check_out > 0 && plural(t.no_check_out, 'missing check-out')].filter(Boolean).join(' · ') || null, icon: 'check', tone: 'teal' },
        { label: 'Hours worked', value: fmtMinutes(t.workedMinutes), sub: `of ${fmtMinutes(t.expectedMinutes)} expected, up to yesterday`, icon: 'clock' },
        { label: 'Late', value: t.late, sub: t.left_early > 0 ? `left early ${plural(t.left_early, 'time')}` : null, icon: 'alert', tone: 'amber' },
        { label: 'Absent', value: t.absent, icon: 'calendar', tone: 'red' },
      ]} />
      <section className="card pk-list" aria-label="My attendance">
        {!data.days.length ? <Empty icon="clock">Nothing recorded in {monthText(data.month)}.</Empty> : (
          <ListTable className="at-table">
            <thead><tr><th>Day</th><th>In</th><th>Out</th><th>Worked</th><th>Status</th></tr></thead>
            <tbody>
              {data.days.map((d) => (
                <tr key={d.date}>
                  <td><button type="button" className="tk-title" onClick={() => onOpen({ id: data.person.id, date: d.date })}>{dayText(d.date)}</button></td>
                  <td>{timeIn(timezone, d.firstIn) || null}</td><td>{outText(d, timezone)}</td><td>{worked(d)}</td><td><DayStatus d={d} />{d.asked && <span className="muted small block">Correction asked for</span>}</td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        )}
      </section>
    </>
  );
}

function Today({ onOpen }) {
  const { timezone } = useClinicMeta();
  const { data, error, reload } = useClinicData('/attendance/today');
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const c = data.counts;
  return (
    <>
      <Tiles items={[
        { label: 'Working now', value: c.working, icon: 'users', tone: 'teal' }, { label: 'Not in yet', value: c.notIn, icon: 'clock', tone: 'amber' },
        { label: 'Finished', value: c.finished, icon: 'check' }, { label: 'On leave', value: c.leave, icon: 'calendar', tone: 'violet' },
      ]} />
      <section className="card pk-list" aria-label="Today">
        <ListTable className="at-table">
          <thead><tr><th>Name</th><th>Expected</th><th>In</th><th>Out</th><th>Worked</th><th>Status</th></tr></thead>
          <tbody>
            {data.rows.map((d) => (
              <tr key={d.person.id}>
                <td><Person name={d.person.name} sub={d.person.role} /></td>
                <td>{hoursText(d.expected) || null}</td>
                <td>{d.firstIn || d.openSince ? <button type="button" className="tk-title" onClick={() => onOpen({ id: d.person.id, date: d.date })}>{timeIn(timezone, d.firstIn ?? d.openSince)}{d.sinceYesterday && !d.firstIn ? ' yesterday' : ''}</button> : null}</td>
                <td>{outText(d, timezone)}</td><td>{worked(d)}</td><td><DayStatus d={d} /></td>
              </tr>
            ))}
          </tbody>
        </ListTable>
      </section>
    </>
  );
}

function Records({ canCorrect, onOpen, onAdd }) {
  const { timezone } = useClinicMeta();
  const [params, setParams] = useSearchParams();
  const get = (k) => params.get(k) ?? '';
  const query = new URLSearchParams(['from', 'to', 'person', 'role', 'status', 'page'].map((k) => [k, get(k)]).filter(([, v]) => v));
  const { data, error, reload } = useClinicData(`/attendance/records?${query}`);
  const set = (changes) => setParams((p) => {
    const n = new URLSearchParams(p);
    n.delete('page');
    for (const [k, v] of Object.entries(changes)) if (v) n.set(k, String(v)); else n.delete(k);
    return n;
  }, { replace: true });
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const pick = (k, label, all, options) => (
    <select className="input tk-person" aria-label={label} value={get(k)} onChange={(e) => set({ [k]: e.target.value })}>
      <option value="">{all}</option>
      {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
    </select>
  );
  return (
    <>
      <Toolbar>
        <input type="date" className="input at-date" aria-label="From" max={data.today} value={data.from} onChange={(e) => e.target.value && set(rangeOf(e.target.value, data.to, 'from'))} />
        <input type="date" className="input at-date" aria-label="To" max={data.today} value={data.to} onChange={(e) => e.target.value && set(rangeOf(data.from, e.target.value, 'to'))} />
        {pick('person', 'Person', 'Everyone', data.people.map((p) => [p.id, p.name]))}
        {pick('role', 'Role', 'All roles', data.roles.map((r) => [r.key, r.label]))}
        {pick('status', 'Status', 'Any status', data.statuses)}
        {canCorrect && <button type="button" className="btn" onClick={() => onAdd(data)}>Add a missing check-in</button>}
      </Toolbar>
      <section className="card pk-list" aria-label="Records">
        {!data.rows.length ? <Empty icon="clock">No attendance matches.</Empty> : (
          <ListTable className="at-table">
            <thead><tr><th>Day</th><th>Name</th><th>In</th><th>Out</th><th>Worked</th><th>Status</th></tr></thead>
            <tbody>
              {data.rows.map((d) => (
                <tr key={`${d.person.id}${d.date}`}>
                  <td><button type="button" className="tk-title" aria-label={`${dayText(d.date)}, ${d.person.name}`} onClick={() => onOpen({ id: d.person.id, date: d.date })}>{dayText(d.date)}</button></td>
                  <td><b>{d.person.name}</b><span className="muted small block">{d.person.role}</span></td>
                  <td>{timeIn(timezone, d.firstIn) || null}</td><td>{outText(d, timezone)}</td><td>{worked(d)}</td><td><DayStatus d={d} /></td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        )}
      </section>
      {data.pages > 1 && (
        <div className="at-pages">
          <button type="button" className="btn" disabled={data.page <= 1} onClick={() => set({ page: data.page - 1 })}>Newer</button>
          <span className="muted small">Page {data.page} of {data.pages}</span>
          <button type="button" className="btn" disabled={data.page >= data.pages} onClick={() => set({ page: data.page + 1 })}>Older</button>
        </div>
      )}
    </>
  );
}

/** Corrections staff asked for that this person may decide. `data` is loaded by the page, for the count on the tab. */
function Requests({ requests, onOpen, onDone }) {
  const { data, error, reload } = requests;
  const { api } = useClinic();
  const when = useWhen();
  const act = useAct();
  const [declining, setDeclining] = useState(null);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const said = (r, word) => onDone(`${r.person.name}’s request for ${dayText(r.date)} is ${word}.`);
  const accept = async (r) => { if (await act.run(r.id, `/attendance/requests/${r.id}/decide`, { accept: true })) said(r, 'accepted'); else reload({ background: true }); };
  return (
    <>
      <Said act={act} />
      <section className="card pk-list" aria-label="Requests">
        {!data.rows.length ? <Empty icon="check">No corrections to decide.</Empty> : (
          <ListTable className="at-table">
            <thead><tr><th>Name</th><th>Day</th><th>Recorded</th><th>Asked for</th><th>Reason</th><th><span className="sr-only">Decide</span></th></tr></thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id}>
                  <td><b>{r.person.name}</b><span className="muted small block">{when(r.at)}</span></td>
                  <td><button type="button" className="tk-title" aria-label={`${dayText(r.date)}, ${r.person.name}`} onClick={() => onOpen({ id: r.person.id, date: r.date })}>{dayText(r.date)}</button></td>
                  <td>{r.recorded}</td><td><b>{r.asked}</b></td><td>{r.reason}</td>
                  <td>
                    <span className="at-decide">
                      <button type="button" className="btn sm" disabled={!!act.busy} onClick={() => setDeclining(r)}>Decline</button>
                      <button type="button" className="btn sm primary" disabled={!!act.busy} onClick={() => accept(r)}>{act.busy === r.id ? 'Saving…' : 'Accept'}</button>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        )}
      </section>
      {declining && (
        <Ask title={`Decline ${declining.person.name}’s request`} text={`${dayText(declining.date)}: ${declining.asked}`} label="Reason" field="answer" button="Decline" danger onClose={() => setDeclining(null)}
          onSend={async (answer) => { await api(`/attendance/requests/${declining.id}/decide`, { method: 'POST', body: { accept: false, answer } }); said(declining, 'declined'); }} />
      )}
    </>
  );
}

const LISTS = { mine: Mine, today: Today, records: Records, requests: Requests };
export default function Attendance() {
  const { user } = useClinic();
  const { modules } = useClinicMeta();
  const [params, setParams] = useSearchParams();
  const [tab] = useFilter('tab', 'mine');
  // ?day=: from a notification about the person's own day.
  const day = params.get('day');
  const [picked, setOpen] = useState(null);
  const open = picked ?? (day ? { id: user.id, date: day } : null);
  const [adding, setAdding] = useState(null);
  const [version, setVersion] = useState(0);
  const act = useAct();
  const level = user.permissions?.['attendance.staff'];
  const all = level === 'view' || level === 'manage';
  const decides = level === 'manage';
  const requests = useClinicData(modules?.attendance && decides ? '/attendance/requests' : null);
  const key = all && LISTS[tab] && (tab !== 'requests' || decides) ? tab : 'mine';
  const List = LISTS[key];
  if (!modules?.attendance) return <div className="page"><PageHead title="Attendance" /><section className="card"><Empty icon="clock">Attendance is turned off for this clinic.</Empty></section></div>;
  const show = (d) => { act.setNotice(null); setAdding(null); setOpen(d); };
  const close = () => { setOpen(null); if (day) setParams((p) => { const n = new URLSearchParams(p); n.delete('day'); return n; }, { replace: true }); };
  const done = (m) => { close(); setVersion((v) => v + 1); requests.reload({ background: true }); act.setNotice(m); };
  return (
    <div className="page desk-page pk-page op-page">
      <PageHead title="Attendance" sub={all ? null : 'Check in and out on your Dashboard.'} />
      <Said act={act} />
      {all && <div className="mb-16"><Seg label="Attendance" options={[['mine', 'My attendance'], ['today', 'Today'], ['records', 'Records'], ...(decides ? [['requests', 'Requests', requests.data?.rows.length || null]] : [])]} value={key} onChange={(k) => { act.setNotice(null); setParams(k === 'mine' ? {} : { tab: k }, { replace: true }); }} /></div>}
      <List key={`${key}${version}`} canCorrect={decides} requests={requests} onOpen={show} onAdd={setAdding} onDone={done} />
      {adding && <PickDay people={adding.people} today={adding.today} onClose={() => setAdding(null)} onPick={show} />}
      {open && <DayDialog key={`${open.id}${open.date}`} {...open} onClose={close} onDone={done} />}
    </div>
  );
}
