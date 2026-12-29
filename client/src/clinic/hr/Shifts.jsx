// Shifts: everyone's working times by day, week or month to plan, the shifts themselves and requests to change one (HR
// portal), and my own calendar with asking for a change or a swap (the HR page everyone has).
import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { CardHead, Empty, ListTable } from '../pageKit.jsx';
import { CalendarBar, Legend, PeopleFilters, PeopleGrid, WallCalendar, addDays, calendarAt, codesFor, columnClass, peopleShown, toneAt, useAddress } from '../calendarKit.jsx';
import { fmtMinutes } from '../WeekEditor.jsx';
import { dayText, hoursText } from '../attendanceKit.jsx';
import { Ask, PageHead, Said, plural, useAct } from '../ops/opsKit.jsx';
import { FormModal, HrGate, nameOptions, useFields } from './hrKit.jsx';

const REQUEST_TONE = { colleague: 'warn', waiting: 'warn', approved: 'ok', declined: 'danger', withdrawn: 'muted' };

/** What a day is now: "usual", "off", a shift's id, or "own" (times agreed in a swap, or a shift since removed). */
const valueOf = (d, shifts) => (!d.planned ? 'usual' : !d.sessions.length ? 'off' : shifts.some((s) => s.id === d.shiftId) ? d.shiftId : 'own');
/** How a day looks once it is set to `value`: { tone, code, text, sessions (null: not known until it is saved) }. */
function lookOf(d, value, shifts, codes) {
  if (d.kind === 'leave') return { tone: 'leave', code: 'L', text: 'Leave', sessions: [] };
  if (d.kind === 'holiday') return { tone: 'holiday', code: 'H', text: 'Holiday', sessions: [] };
  const i = shifts.findIndex((s) => s.id === value);
  if (i >= 0) return { tone: toneAt(i), code: codes[i], text: shifts[i].name, sessions: value === d.shiftId ? d.sessions : [shifts[i]] };
  if (value === 'off') return { tone: 'off', code: '–', text: 'Day off', sessions: [] };
  if (value === valueOf(d, shifts)) return d.sessions.length ? { tone: value === 'own' ? 'own' : 'usual', code: value === 'own' ? 'S' : '•', text: value === 'own' ? 'Changed hours' : 'Usual hours', sessions: d.sessions } : { tone: 'off', code: '–', text: 'Day off', sessions: [] };
  return { tone: 'usual', code: '•', text: 'Usual hours', sessions: null };
}
const legendOf = (shifts, codes) => [...shifts.map((s, i) => [toneAt(i), codes[i], `${s.name} ${s.from}–${s.to}`]), ['usual', '•', 'Usual hours'], ['off', '–', 'Day off'], ['leave', 'L', 'Leave'], ['holiday', 'H', 'Holiday']];
const fixed = (d, today) => d.date < today || d.kind === 'leave' || d.kind === 'holiday';

/** The list that opens on a day of the plan. It lies over the coloured day, so the whole day can be pressed. */
function DayChoice({ p, d, value, shifts, title, onSet }) {
  const now = valueOf(d, shifts);
  return (
    <select className="hr-choice" aria-label={`${p.name}, ${dayText(d.date)}`} title={title} value={value} onChange={(e) => onSet(p, d, e.target.value)}>
      <option value="usual">{now === 'usual' ? (d.sessions.length ? `Usual hours, ${hoursText(d.sessions)}` : 'Usual day off') : 'Usual hours'}</option>
      {now === 'own' && <option value="own">{hoursText(d.sessions)}</option>}
      {shifts.map((s) => <option key={s.id} value={s.id}>{s.name}, {s.from}–{s.to}</option>)}
      <option value="off">Day off</option>
    </select>
  );
}

const Who = ({ p, onPick }) => (
  <th scope="row" className="ac-who"><button type="button" className="tk-title" onClick={() => onPick(p.id)}>{p.name}</button><span className="muted small block">{p.role}</span></th>
);

/** The week or month of everyone shown. */
function PlanGrid({ data, people, codes, changes, onSet, onPick, onDay }) {
  const { shifts, today } = data;
  const holidays = data.days.filter((d) => d.holiday).map((d) => ({ day: d.date, name: d.holiday }));
  const closed = new Map(holidays.map((h) => [h.day, h.name]));
  const week = data.view === 'week';
  return (
    <PeopleGrid label="Schedule" {...data} holidays={holidays} last="Hours" onDay={onDay}>
      {people.map((p) => (
        <tr key={p.id}>
          <Who p={p} onPick={onPick} />
          {p.days.map((d) => {
            const value = changes[`${p.id} ${d.date}`] ?? valueOf(d, shifts);
            const look = lookOf(d, value, shifts, codes);
            const changed = value !== valueOf(d, shifts);
            const times = look.sessions?.length ? hoursText(look.sessions) : '';
            const title = [look.text, times].filter(Boolean).join(', ');
            return (
              <td key={d.date} className={columnClass(d.date, { ...data, closed })}>
                <span className={`${week ? 'ac-day' : 'ac-mark'} hr-plan ${look.tone}${changed ? ' is-changed' : ''}${d.date < today ? ' is-past' : ''}`} title={fixed(d, today) ? title : undefined}>
                  {week ? <><b>{look.tone === 'usual' && times ? times : look.text}</b>{times && look.tone !== 'usual' && <span>{times}</span>}</> : <span aria-hidden="true">{look.code}</span>}
                  {!week && fixed(d, today) && <span className="sr-only">{title}</span>}
                  {!fixed(d, today) && <DayChoice p={p} d={d} value={value} shifts={shifts} title={title} onSet={onSet} />}
                </span>
              </td>
            );
          })}
          <td className="ck-last">{fmtMinutes(p.minutes)}</td>
        </tr>
      ))}
    </PeopleGrid>
  );
}

const minutesAt = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** One day hour by hour: who is in, and when. */
function DayPlan({ data, people, codes, changes, onSet, onPick }) {
  const { shifts, today } = data;
  const rows = people.map((p) => { const d = p.days[0]; const value = changes[`${p.id} ${d.date}`] ?? valueOf(d, shifts); return { p, d, value, look: lookOf(d, value, shifts, codes) }; });
  const spans = rows.flatMap((r) => r.look.sessions ?? []).map((s) => [minutesAt(s.from), minutesAt(s.to) > minutesAt(s.from) ? minutesAt(s.to) : 1440]);
  const from = Math.floor(Math.min(480, ...spans.map((s) => s[0])) / 120) * 2;
  const to = Math.ceil(Math.max(1080, ...spans.map((s) => s[1])) / 120) * 2;
  const at = (m) => `${((m - from * 60) / ((to - from) * 60)) * 100}%`;
  return (
    <div className="hr-day" style={{ '--slots': (to - from) / 2 }}>
      <div className="hr-day-row hr-day-head" aria-hidden="true"><span /><span className="hr-day-hours">{Array.from({ length: (to - from) / 2 }, (_, i) => <i key={i}>{String(from + i * 2).padStart(2, '0')}:00</i>)}</span></div>
      <ul>
        {rows.map(({ p, d, value, look }) => (
          <li key={p.id} className="hr-day-row">
            <span className="hr-day-who"><button type="button" className="tk-title" onClick={() => onPick(p.id)}>{p.name}</button><span className="muted small block">{p.role}</span></span>
            <span className={`hr-day-track${value !== valueOf(d, shifts) ? ' is-changed' : ''}`}>
              {look.sessions?.length ? look.sessions.map((s, i) => {
                const [a, b] = [minutesAt(s.from), minutesAt(s.to) > minutesAt(s.from) ? minutesAt(s.to) : 1440];
                return <span key={s.from} className={`hr-day-bar ${look.tone}`} style={{ left: at(a), width: `calc(${at(b)} - ${at(a)})` }}>{i === 0 && look.tone !== 'usual' && <b>{look.text}</b>}<span>{s.from}–{s.to}</span></span>;
              }) : <span className="hr-day-none">{look.text}</span>}
              {!fixed(d, today) && <DayChoice p={p} d={d} value={value} shifts={shifts} onSet={onSet} />}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ShiftsDialog({ shifts, onClose, onDone }) {
  const [edit, setEdit] = useState(null);
  const act = useAct();
  const f = useFields({ name: '', from: '09:00', to: '17:00' }, act);
  const start = (s) => { f.setV(s ? { name: s.name, from: s.from, to: s.to } : { name: '', from: '09:00', to: '17:00' }); act.setErrors({}); setEdit(s ?? 'new'); };
  const save = async () => { if (await act.run('save', edit === 'new' ? '/hr/shifts' : `/hr/shifts/${edit.id}`, f.v, { method: edit === 'new' ? 'POST' : 'PUT' })) { setEdit(null); onDone(); } };
  if (edit) {
    return (
      <FormModal title={edit === 'new' ? 'Add a shift' : 'Change the shift'} act={act} button="Save" onSubmit={save} onClose={() => setEdit(null)}>
        <div className="form-grid">
          {f.input('name', 'Name', { maxLength: 40, placeholder: 'e.g. Morning', className: 'full' })}
          {f.input('from', 'From', { type: 'time' })}
          {f.input('to', 'To', { type: 'time', hint: f.v.to && f.v.to < f.v.from ? 'The next morning' : null })}
        </div>
        {edit !== 'new' && <p className="muted small mt-8">Days already planned keep their times.</p>}
      </FormModal>
    );
  }
  return (
    <Modal title="Shifts" onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Close</button><button type="button" className="btn primary" onClick={() => start(null)}>Add a shift</button></>}>
      {shifts.length === 0 ? <p className="muted">No shifts yet. Add the ones your clinic works, such as Morning and Evening.</p> : (
        <ul className="hr-rows">
          {shifts.map((s) => (
            <li key={s.id} className="hr-row"><span><b>{s.name}</b> · {s.from}–{s.to}</span>
              <span className="hr-row-do">
                <button type="button" className="btn sm" onClick={() => start(s)} aria-label={`Change ${s.name}`}>Change</button>
                <button type="button" className="btn sm" disabled={!!act.busy} onClick={async () => { if (await act.run(s.id, `/hr/shifts/${s.id}`, undefined, { method: 'DELETE' })) onDone(); }} aria-label={`Remove ${s.name}`}>Remove</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

function Requests({ rows, act, onDone }) {
  const { api } = useClinic();
  const [declining, setDeclining] = useState(null);
  if (!rows.length) return null;
  const say = (r) => { onDone(r.outside ? `${r.message} ${plural(r.outside, 'booking')} no longer fit: see Appointments.` : r.message); };
  return (
    <section className="card desk-card mb-16" aria-labelledby="sr-title">
      <CardHead id="sr-title" icon="transfer" tone="amber" title="Changes to approve"><span className="seg-count">{rows.length}</span></CardHead>
      <ul className="hr-asks">
        {rows.map((r) => (
          <li key={r.id} className="hr-ask">
            <div><p><b>{r.person}</b> · {dayText(r.day)}</p><p>{r.wants}</p><p className="muted small">“{r.reason}”</p></div>
            {r.can.decide ? (
              <div className="hr-ask-do">
                <button type="button" className="btn sm" onClick={() => setDeclining(r)} aria-label={`Decline ${r.person}’s change`}>Decline</button>
                <button type="button" className="btn sm primary" disabled={!!act.busy} aria-label={`Approve ${r.person}’s change`} onClick={async () => { const x = await act.run(r.id, `/hr/shift-requests/${r.id}/decide`, { approve: true }); if (x) say(x); }}>Approve</button>
              </div>
            ) : <span className="muted small">Someone else decides this</span>}
          </li>
        ))}
      </ul>
      {declining && <Ask title={`Decline ${declining.person}’s change`} text={`${dayText(declining.day)}: ${declining.wants}`} label="Reason" field="answer" button="Decline" danger onClose={() => setDeclining(null)}
        onSend={async (answer) => { const r = await api(`/hr/shift-requests/${declining.id}/decide`, { method: 'POST', body: { approve: false, answer } }); setDeclining(null); say(r); }} />}
    </section>
  );
}

export default function HrShifts() {
  return <HrGate need={['hr.shifts']}><Schedule /></HrGate>;
}
function Schedule() {
  const { api } = useClinic();
  const address = useAddress();
  const { get, set } = address;
  const query = new URLSearchParams(['view', 'date', 'week'].map((k) => [k, get(k)]).filter(([, v]) => v));
  const { data, error, reload } = useClinicData(`/hr/schedule?${query}`);
  // "person day" → what it is set to. Kept while moving to other weeks, until saved or undone.
  const [changes, setChanges] = useState({});
  const [managing, setManaging] = useState(false);
  const act = useAct();
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const cal = calendarAt(address, data.today, { fallback: 'week' });
  const people = peopleShown(address, data.people);
  const codes = codesFor(data.shifts.map((s) => s.name));
  const n = Object.keys(changes).length;
  const setDay = (p, d, value) => {
    act.setNotice(null);
    setChanges((c) => { const next = { ...c }; if (value === valueOf(d, data.shifts)) delete next[`${p.id} ${d.date}`]; else next[`${p.id} ${d.date}`] = value; return next; });
  };
  const save = async () => {
    const r = await act.run('save', '/hr/schedule', { changes: Object.entries(changes).map(([k, v]) => ({ person: k.split(' ')[0], day: k.split(' ')[1], set: v })) }, { method: 'PUT' });
    if (!r) return;
    setChanges({});
    await reload({ background: true });
    act.setNotice(`Saved. ${plural(r.people, 'person', 'people')} told.${r.outside ? ` ${plural(r.outside, 'booking')} no longer fit: see Appointments.` : ''}`);
  };
  const copyLast = async () => {
    try {
      const last = await api(`/hr/schedule?week=${addDays(data.from, -7)}`);
      const next = {};
      for (const p of people) {
        const before = last.people.find((x) => x.id === p.id);
        p.days.forEach((d, i) => {
          if (fixed(d, data.today) || !before || ['leave', 'holiday'].includes(before.days[i].kind)) return;
          const v = valueOf(before.days[i], data.shifts);
          if (v !== 'own' && v !== valueOf(d, data.shifts)) next[`${p.id} ${d.date}`] = v;
        });
      }
      setChanges((c) => ({ ...c, ...next }));
      act.setNotice(Object.keys(next).length ? 'Copied. Check it, then save.' : 'Last week was the same.');
    } catch (err) { act.setFailure(err); }
  };
  const shared = { data, people, codes, changes, onSet: setDay, onPick: (id) => set({ person: get('person') === id ? '' : id }) };
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Shifts"><button type="button" className="btn" onClick={() => setManaging(true)}><Icon name="sliders" size={15} /> Manage shifts</button></PageHead>
      <Said act={act} />
      <Requests rows={data.requests} act={act} onDone={async (m) => { await reload({ background: true }); act.setNotice(m); }} />
      <CalendarBar cal={cal} actions={n > 0 ? <><button type="button" className="btn" onClick={() => setChanges({})}>Undo</button><button type="button" className="btn primary" disabled={!!act.busy} onClick={save}>{act.busy === 'save' ? 'Saving…' : `Save ${plural(n, 'change')}`}</button></>
        : data.view === 'week' && data.to >= data.today ? <button type="button" className="btn" onClick={copyLast}><Icon name="copy" size={15} /> Copy last week</button> : null}>
        <PeopleFilters address={address} people={data.people} />
      </CalendarBar>
      <section className="card pk-list ac-card" aria-label="Shift calendar">
        {people.length === 0 ? <Empty icon="users">Nobody matches these filters.</Empty> : data.view === 'day' ? <DayPlan {...shared} /> : <PlanGrid {...shared} onDay={(d) => set({ view: 'day', week: '', date: d === data.today ? '' : d })} />}
        <Legend items={legendOf(data.shifts, codes)} />
      </section>
      {managing && <ShiftsDialog shifts={data.shifts} onClose={() => setManaging(false)} onDone={() => reload({ background: true })} />}
    </div>
  );
}

// ---------------------------------------------------------------- my own
function AskDialog({ data, day, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ day, kind: data.shifts.length ? 'shift' : 'off', shift: '', with: '', reason: '' }, act);
  const send = async () => { const r = await act.run('ask', '/my-hr/shifts/requests', f.v); if (r) onDone(r.message); };
  return (
    <FormModal title="Ask for a change" act={act} button="Send request" onSubmit={send} onClose={onClose}>
      <div className="form-grid">
        {f.input('day', 'Day', { type: 'date', min: data.today })}
        {f.select('kind', 'I want', [...(data.shifts.length ? [['shift', 'Another shift']] : []), ['swap', 'To swap with a colleague'], ['off', 'The day off']])}
        {f.v.kind === 'shift' && f.select('shift', 'Shift', data.shifts.map((s) => [s.id, `${s.name}, ${s.from}–${s.to}`]), { empty: 'Choose…', className: 'full' })}
        {f.v.kind === 'swap' && f.select('with', 'Colleague', nameOptions(data.colleagues), { empty: 'Choose…', className: 'full', hint: 'They agree first, then it goes for approval.' })}
        {f.input('reason', 'Reason', { maxLength: 300, className: 'full' })}
      </div>
    </FormModal>
  );
}

export function MyShifts() {
  const address = useAddress();
  const query = new URLSearchParams(['view', 'date', 'week'].map((k) => [k, address.get(k)]).filter(([, v]) => v));
  const { data, error, reload } = useClinicData(`/my-hr/shifts?${query}`);
  const [asking, setAsking] = useState(null); // the day, or '' to choose one
  const act = useAct();
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const me = data.people[0];
  const cal = calendarAt(address, data.today, { fallback: 'week' });
  const codes = codesFor(data.shifts.map((s) => s.name));
  const asked = new Map(data.requests.filter((r) => r.me && ['colleague', 'waiting'].includes(r.status)).map((r) => [r.day, r]));
  const done = async (m) => { setAsking(null); await reload({ background: true }); act.setNotice(m); };
  const send = async (r, path, body) => { const x = await act.run(r.id, `/my-hr/shifts/requests/${r.id}/${path}`, body); if (x) done(x.message); };
  const cell = (date) => {
    const d = me.days.find((x) => x.date === date);
    if (!d) return null;
    const look = lookOf(d, valueOf(d, data.shifts), data.shifts, codes);
    const holiday = data.days.find((x) => x.date === date)?.holiday;
    const times = d.sessions.map((s) => `${s.from}–${s.to}`);
    const may = !fixed(d, data.today) && !asked.has(date);
    return {
      tone: `${look.tone}${date < data.today ? ' is-past' : ''}`, code: look.code, text: holiday ?? look.text, lines: times, note: asked.has(date) && 'Change asked for', dot: asked.has(date),
      onClick: may ? () => setAsking(date) : undefined, label: `${[dayText(date), look.text, ...times].join(', ')}. Ask for a change`,
    };
  };
  return (
    <>
      <Said act={act} />
      <CalendarBar cal={cal} actions={<button type="button" className="btn primary" onClick={() => setAsking('')}>Ask for a change</button>} />
      <section className="card pk-list ac-card" aria-label="My shifts">
        <div className="ac-head hr-sum"><h2>My shifts</h2><span>{fmtMinutes(me?.minutes ?? 0)} planned</span></div>
        {me ? <WallCalendar {...data} holidays={[]} cell={cell} /> : <Empty icon="clock">No shifts.</Empty>}
        <Legend items={legendOf(data.shifts, codes)}>{asked.size > 0 && <li><i className="ac-dot" aria-hidden="true" />Change asked for</li>}</Legend>
      </section>
      {data.requests.length > 0 && (
        <section className="card pk-list mt-16" aria-label="Requests">
          <div className="ac-head"><h2>Requests</h2></div>
          <ListTable>
            <thead><tr><th>Day</th><th>Request</th><th>Status</th><th><span className="sr-only">Answer</span></th></tr></thead>
            <tbody>
              {data.requests.map((r) => (
                <tr key={r.id}>
                  <td><b>{dayText(r.day)}</b></td>
                  <td>{r.me ? r.wants : `${r.person} asks to swap with you`}<span className="muted small block">{r.reason}</span></td>
                  <td><span className={`badge ${REQUEST_TONE[r.status]}`}>{r.can.agree ? 'Waiting for you' : r.statusLabel}</span>{r.answer && <span className="muted small block">{r.decidedBy}: {r.answer}</span>}</td>
                  <td>
                    <span className="at-decide">
                      {r.can.agree && <><button type="button" className="btn sm" disabled={!!act.busy} onClick={() => send(r, 'answer', { agree: false })}>Decline</button><button type="button" className="btn sm primary" disabled={!!act.busy} onClick={() => send(r, 'answer', { agree: true })}>Agree</button></>}
                      {r.can.withdraw && <button type="button" className="btn sm" disabled={!!act.busy} onClick={() => send(r, 'withdraw')}>Take back</button>}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        </section>
      )}
      {asking !== null && <AskDialog data={data} day={asking} onClose={() => setAsking(null)} onDone={done} />}
    </>
  );
}
