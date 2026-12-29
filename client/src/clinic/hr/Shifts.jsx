// Shifts: a week of everyone's working times to plan, the shifts themselves and requests to change one (HR portal), and
// my own week with asking for a change or a swap (My HR).
import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { CardHead, Empty, ListTable } from '../pageKit.jsx';
import { fmtMinutes } from '../WeekEditor.jsx';
import { dayText, hoursText } from '../attendanceKit.jsx';
import { Ask, PageHead, Said, plural, shortDay, useAct, useFilter } from '../ops/opsKit.jsx';
import { FormModal, HrGate, nameOptions, useFields } from './hrKit.jsx';

const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const REQUEST_TONE = { colleague: 'warn', waiting: 'warn', approved: 'ok', declined: 'danger', withdrawn: 'muted' };

function WeekNav({ data, setWeek, disabled = false }) {
  const { monday, today } = data;
  const now = today >= monday && today <= addDays(monday, 6);
  return (
    <div className="pk-days">
      <button type="button" className="btn pk-step prev" aria-label="Previous week" disabled={disabled} onClick={() => setWeek(addDays(monday, -7))}><Icon name="chevron" size={16} /></button>
      <b className="pk-day">{shortDay(monday).replace(/ \d{4}$/, '')} – {shortDay(addDays(monday, 6))}</b>
      <button type="button" className="btn pk-step" aria-label="Next week" disabled={disabled} onClick={() => setWeek(addDays(monday, 7))}><Icon name="chevron" size={16} /></button>
      {!now && <button type="button" className="btn pk-today" disabled={disabled} onClick={() => setWeek('')}>This week</button>}
    </div>
  );
}

/** What a day is now: "usual", "off", a shift's id, or "own" (times agreed in a swap, or a shift since removed). */
const valueOf = (d, shifts) => (!d.planned ? 'usual' : !d.sessions.length ? 'off' : shifts.some((s) => s.id === d.shiftId) ? d.shiftId : 'own');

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
      <ul className="hr-rows">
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
  const [week, setWeek] = useFilter('week', '');
  const { data, error, reload } = useClinicData(`/hr/schedule?week=${week}`);
  const [changes, setChanges] = useState({}); // "person day" → what it is set to
  const [managing, setManaging] = useState(false);
  const act = useAct();
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const n = Object.keys(changes).length;
  const set = (p, d, value) => {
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
      const last = await api(`/hr/schedule?week=${addDays(data.monday, -7)}`);
      const next = {};
      for (const p of data.people) {
        const before = last.people.find((x) => x.id === p.id);
        p.days.forEach((d, i) => {
          if (d.date < data.today || d.kind === 'leave' || d.kind === 'holiday' || !before || ['leave', 'holiday'].includes(before.days[i].kind)) return;
          const v = valueOf(before.days[i], data.shifts);
          if (v !== 'own' && v !== valueOf(d, data.shifts)) next[`${p.id} ${d.date}`] = v;
        });
      }
      setChanges(next);
      act.setNotice(Object.keys(next).length ? 'Copied. Check it, then save.' : 'Last week was the same.');
    } catch (err) { act.setFailure(err); }
  };
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Shifts"><button type="button" className="btn" onClick={() => setManaging(true)}>Manage shifts</button></PageHead>
      <Said act={act} />
      <Requests rows={data.requests} act={act} onDone={async (m) => { await reload({ background: true }); act.setNotice(m); }} />
      <div className="pk-toolbar">
        <WeekNav data={data} setWeek={setWeek} disabled={n > 0} />
        <span className="hr-bar-do">
          {n > 0 ? <><button type="button" className="btn" onClick={() => setChanges({})}>Undo</button><button type="button" className="btn primary" disabled={!!act.busy} onClick={save}>{act.busy === 'save' ? 'Saving…' : `Save ${plural(n, 'change')}`}</button></>
            : <button type="button" className="btn" disabled={addDays(data.monday, 6) < data.today} onClick={copyLast}>Copy last week</button>}
        </span>
      </div>
      {data.shifts.length > 0 && <p className="muted small hr-legend">{data.shifts.map((s) => `${s.name} ${s.from}–${s.to}`).join(' · ')}</p>}
      <section className="card flush" aria-label="Schedule">
        <div className="table-wrap hr-grid-wrap">
          <table className="table hr-grid">
            <thead><tr><th scope="col">Name</th>{data.days.map((d) => <th key={d.date} scope="col" className={d.date === data.today ? 'today' : ''}>{dayText(d.date)}</th>)}<th scope="col" className="num">Hours</th></tr></thead>
            <tbody>
              {data.people.map((p) => (
                <tr key={p.id}>
                  <th scope="row"><b>{p.name}</b><span className="muted small block">{p.role}</span></th>
                  {p.days.map((d) => {
                    const now = valueOf(d, data.shifts);
                    const value = changes[`${p.id} ${d.date}`] ?? now;
                    const changed = value !== now;
                    if (d.kind === 'leave' || d.kind === 'holiday') return <td key={d.date}><span className="hr-cell away">{d.kind === 'leave' ? 'Leave' : 'Holiday'}</span></td>;
                    const text = d.sessions.length ? hoursText(d.sessions) : 'Off';
                    if (d.date < data.today) return <td key={d.date}><span className="hr-cell past">{text}</span></td>;
                    return (
                      <td key={d.date}>
                        <select className={`hr-cell${changed ? ' changed' : ''}${value === 'off' || (value === 'usual' && !d.sessions.length) ? ' off' : value !== 'usual' ? ' planned' : ''}`} aria-label={`${p.name}, ${dayText(d.date)}`} title={value === now ? text : undefined} value={value} onChange={(e) => set(p, d, e.target.value)}>
                          <option value="usual">{now === 'usual' ? text : 'Usual hours'}</option>
                          {now === 'own' && <option value="own">{text}</option>}
                          {data.shifts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                          <option value="off">Day off</option>
                        </select>
                      </td>
                    );
                  })}
                  <td className="num">{fmtMinutes(p.minutes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {managing && <ShiftsDialog shifts={data.shifts} onClose={() => setManaging(false)} onDone={() => reload({ background: true })} />}
    </div>
  );
}

// ---------------------------------------------------------------- my own
function AskDialog({ data, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ day: '', kind: data.shifts.length ? 'shift' : 'off', shift: '', with: '', reason: '' }, act);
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
  const [week, setWeek] = useFilter('week', '');
  const { data, error, reload } = useClinicData(`/my-hr/shifts?week=${week}`);
  const [asking, setAsking] = useState(false);
  const act = useAct();
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const me = data.people[0];
  const done = async (m) => { setAsking(false); await reload({ background: true }); act.setNotice(m); };
  const send = async (r, path, body) => { const x = await act.run(r.id, `/my-hr/shifts/requests/${r.id}/${path}`, body); if (x) done(x.message); };
  return (
    <>
      <Said act={act} />
      <section className="card desk-card" aria-labelledby="ms-title">
        <CardHead id="ms-title" icon="clock" title="My shifts"><button type="button" className="btn primary ml-auto" onClick={() => setAsking(true)}>Ask for a change</button></CardHead>
        <WeekNav data={data} setWeek={setWeek} />
        <ul className="hr-rows hr-myweek">
          {me?.days.map((d, i) => (
            <li key={d.date} className={d.date === data.today ? 'today' : ''}>
              <b>{dayText(d.date)}</b>
              <span className={d.kind === 'work' ? '' : 'muted'}>{d.kind === 'leave' ? 'Leave' : d.kind === 'holiday' ? data.days[i].holiday ?? 'Holiday' : d.sessions.length ? hoursText(d.sessions) : 'Off'}</span>
              <span className="muted small">{d.kind === 'work' && d.shift}</span>
            </li>
          ))}
        </ul>
      </section>
      {data.requests.length > 0 && (
        <section className="card pk-list mt-16" aria-label="Requests">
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
      {!me && <Empty icon="clock">No shifts.</Empty>}
      {asking && <AskDialog data={data} onClose={() => setAsking(false)} onDone={done} />}
    </>
  );
}
