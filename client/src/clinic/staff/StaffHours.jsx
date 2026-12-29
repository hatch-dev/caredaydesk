// Someone's working hours and leave: the weekly hours, leave or changed hours on given dates. For practitioners the hours
// are inside the clinic's opening hours, with rooms and a preview of the slots patients would see on an example day; for
// everyone else they are what attendance expects.
import { useEffect, useMemo, useState } from 'react';
import OutsideList from '../OutsideList.jsx';
import { Link, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Field, Loading, Modal } from '../../components/ui.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { SaveMessage, useSaver } from '../SetupKit.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import WeekEditor, { DAY_KEYS, copyWeek, dayMinutes, fmtMinutes } from '../WeekEditor.jsx';
import { Crumbs } from './staffKit.jsx';
import { fmtRange } from './StaffDetail.jsx';
import { ListTable } from '../pageKit.jsx';

const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dayKeyOf = (iso) => DAY_KEYS[(new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7];
const fmtExample = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const span = (s) => `${s.from}–${s.to}`;
const sameWeek = (a, b) => JSON.stringify(copyWeek(a)) === JSON.stringify(copyWeek(b));
const anyRoom = (week) => DAY_KEYS.some((d) => (week[d] ?? []).some((s) => s.roomId));
const withoutRooms = (week) => Object.fromEntries(DAY_KEYS.map((d) => [d, (week[d] ?? []).map((s) => ({ ...s, roomId: null }))]));

/** Start times patients could book: each session filled with the service's length plus its buffer. */
function slotsFor(sessions, service) {
  const out = [];
  for (const s of sessions) {
    const end = mins(s.to);
    for (let t = mins(s.from); t + service.durationMin <= end; t += service.durationMin + service.bufferMin) out.push(hhmm(t));
  }
  return out;
}

/** Sessions cut to a clinic holiday's shorter hours; none when the clinic is closed that day. */
function withinHoliday(sessions, holiday) {
  if (!holiday) return sessions;
  if (!holiday.from) return [];
  return sessions
    .map((s) => ({ ...s, from: mins(s.from) < mins(holiday.from) ? holiday.from : s.from, to: mins(s.to) > mins(holiday.to) ? holiday.to : s.to }))
    .filter((s) => mins(s.from) < mins(s.to));
}

/**
 * The first day from tomorrow on which they work, with that day's sessions (leave, changed hours and the clinic's
 * holidays applied).
 */
function exampleDay(week, leave, holidays, today) {
  for (let i = 1; i <= 28; i++) {
    const date = addDays(today, i);
    const entry = leave.find((l) => l.startDate <= date && date <= l.endDate);
    const holiday = holidays.find((h) => h.date === date);
    const sessions = withinHoliday(entry ? (entry.kind === 'leave' ? [] : entry.sessions) : week[dayKeyOf(date)] ?? [], holiday);
    if (sessions.length) return { date, sessions, changed: entry?.kind === 'hours' || !!holiday };
  }
  return null;
}

function SlotsPreview({ practitionerId, week, leave, holidays = [], services, today, dirty }) {
  const { api, to, user } = useClinic();
  const [serviceId, setServiceId] = useState(services[0]?.id ?? '');
  const service = services.find((s) => s.id === serviceId) ?? services[0];
  const example = useMemo(() => exampleDay(week, leave, holidays, today), [week, leave, holidays, today]);
  // Saved hours: the booking engine's own times (bookings, rooms and holds included); unsaved: worked out here.
  const [engine, setEngine] = useState(null);
  const date = example?.date;
  useEffect(() => {
    setEngine(null);
    if (dirty || !service || !date) return undefined;
    let live = true;
    api(`/staff/${practitionerId}/slots?serviceId=${service.id}&date=${date}`).then((r) => live && setEngine(r)).catch(() => {});
    return () => { live = false; };
  }, [api, practitionerId, service, date, dirty]);
  const slots = engine ? engine.times : service && example ? slotsFor(example.sessions, service).map((time) => ({ time, free: true })) : [];
  return (
    <section className="card staff-card slots-card" aria-labelledby="slots-title">
      <h2 id="slots-title">Slots patients see</h2>
      {!services.length ? (
        <p className="muted small">No services ticked yet. {user.canManageStaff ? <Link to={to(`staff/${practitionerId}/profile`)}>Tick their services</Link> : 'Ask a manager to tick your services'} to see the slots patients would get.</p>
      ) : (
        <>
          <select className="select" value={service.id} onChange={(e) => setServiceId(e.target.value)} aria-label="Service">
            {services.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.durationMin} min</option>)}
          </select>
          {example ? (
            <>
              <p className="slots-day"><b>{fmtExample(example.date)}</b> example{example.changed ? ' (changed hours)' : ''}</p>
              {slots.length ? (
                <ul className="slot-chips" aria-label={`Slots on ${fmtExample(example.date)}`}>
                  {slots.map((t) => <li key={t.time} className={t.free ? undefined : 'taken'} title={t.free ? undefined : 'Booked'}>{t.time}{t.free ? '' : <span className="sr-only"> (booked)</span>}</li>)}
                </ul>
              ) : (
                <p className="muted small">No {service.durationMin}-minute slot fits in {example.sessions.map(span).join(', ')}.</p>
              )}
            </>
          ) : (
            <p className="muted small mt-8">No working day in the next four weeks.</p>
          )}
          <p className="slots-note">
            {dirty
              ? <>From the unsaved hours, minus leave and clinic holidays ({service.durationMin} min visits, {service.bufferMin} min between). Save to see booked times too.</>
              : <>From the saved hours, minus leave and clinic holidays ({service.durationMin} min visits, {service.bufferMin} min between). Booked times are struck through.</>}
            {' '}Visit lengths and gaps are set in {user.canManageSetup ? <Link to={to('setup/services')}>Clinic setup</Link> : 'Clinic setup'}.
          </p>
        </>
      )}
    </section>
  );
}

/** `hoursOnly`: on their own page someone changes hours here; their leave is a request in My HR. */
function LeaveDialog({ practitionerId, bookable, entry, today, hoursOnly = false, onClose, onSaved }) {
  const { api } = useClinic();
  const [kind, setKind] = useState(entry?.kind ?? (hoursOnly ? 'hours' : 'leave'));
  const [startDate, setStart] = useState(entry?.startDate ?? today);
  const [endDate, setEnd] = useState(entry?.endDate ?? today);
  const [sessions, setSessions] = useState(entry?.sessions?.length ? entry.sessions : [{ from: '09:00', to: '13:00' }]);
  const [note, setNote] = useState(entry?.note ?? '');
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const setSession = (i, patch) => setSessions(sessions.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  const call = async (fn) => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await fn());
    } catch (err) {
      setErrors(err.fields ?? {});
      setError(err);
      setBusy(false);
    }
  };
  const save = (e) => {
    e.preventDefault();
    const body = { kind, startDate, endDate, sessions: kind === 'hours' ? sessions : [], note };
    call(() => (entry ? api(`/staff/${practitionerId}/leave/${entry.id}`, { method: 'PUT', body }) : api(`/staff/${practitionerId}/leave`, { method: 'POST', body })));
  };

  return (
    <Modal title={hoursOnly ? 'Change hours on a date' : entry ? 'Change leave or hours' : 'Add leave or change a date'} onClose={onClose}>
      <form onSubmit={save} noValidate className="grid">
        {!hoursOnly && <fieldset className="leave-kinds">
          <legend className="sr-only">Type</legend>
          <label className={`role-choice${kind === 'leave' ? ' on' : ''}`}>
            <input type="radio" name="kind" checked={kind === 'leave'} onChange={() => setKind('leave')} />
            <span className="role-choice-text"><b>Leave</b><span>{bookable ? 'Not bookable on these dates.' : 'Not expected on these dates.'}</span></span>
          </label>
          <label className={`role-choice${kind === 'hours' ? ' on' : ''}`}>
            <input type="radio" name="kind" checked={kind === 'hours'} onChange={() => setKind('hours')} />
            <span className="role-choice-text"><b>Changed hours</b><span>Only these hours on these dates.</span></span>
          </label>
        </fieldset>}
        <div className="form-grid">
          <Field label="From *" htmlFor="leave-from" error={errors.startDate}>
            <input id="leave-from" type="date" className="input" value={startDate} min={entry ? undefined : today} onChange={(e) => { setStart(e.target.value); if (endDate < e.target.value) setEnd(e.target.value); }} />
          </Field>
          <Field label="To *" htmlFor="leave-to" error={errors.endDate}>
            <input id="leave-to" type="date" className="input" value={endDate} min={startDate} onChange={(e) => setEnd(e.target.value)} />
          </Field>
        </div>
        {kind === 'hours' && (
          <div className="field">
            <span className="field-label">Hours on these dates *</span>
            {sessions.map((s, i) => (
              <div key={i} className="week-session leave-session">
                <input type="time" className="input" step={300} value={s.from} aria-label={`Session ${i + 1} start`} onChange={(e) => setSession(i, { from: e.target.value })} />
                <span className="week-dash" aria-hidden="true">–</span>
                <input type="time" className="input" step={300} value={s.to} aria-label={`Session ${i + 1} end`} onChange={(e) => setSession(i, { to: e.target.value })} />
                {sessions.length > 1 && (
                  <button type="button" className="btn sm ghost icon-only" aria-label={`Remove session ${i + 1}`} onClick={() => setSessions(sessions.filter((_, j) => j !== i))}>
                    <Icon name="close" size={16} />
                  </button>
                )}
              </div>
            ))}
            {sessions.length < 3 && (
              <button type="button" className="linklike week-add" onClick={() => setSessions([...sessions, { from: '17:00', to: '20:00' }])}>
                <Icon name="plus" size={14} /> Add a session
              </button>
            )}
            {errors.sessions && <span className="error">{errors.sessions}</span>}
          </div>
        )}
        <Field label="Note (optional)" htmlFor="leave-note" error={errors.note} hint="For your team, e.g. Conference in Pune.">
          <input id="leave-note" className="input" value={note} maxLength={200} onChange={(e) => setNote(e.target.value.replace(/^\s+/, ''))} />
        </Field>
        {error && !Object.keys(error.fields ?? {}).length && <div className="alert error" role="alert">{error.message}</div>}
        <div className="actions">
          {entry && (
            <button type="button" className="btn danger" style={{ marginRight: 'auto' }} disabled={busy} onClick={() => call(() => api(`/staff/${practitionerId}/leave/${entry.id}`, { method: 'DELETE' }))}>
              Remove
            </button>
          )}
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : entry ? 'Save changes' : 'Add'}</button>
        </div>
      </form>
    </Modal>
  );
}

function Hours({ data, onLeave, onOutside }) {
  const { api, user, to } = useClinic();
  const meta = useClinicMeta();
  const p = data.practitioner;
  // Where the clinic uses the HR portal, their own leave is asked for in My HR.
  const asks = p.id === user.id && !!meta.modules?.hr && user.role !== 'owner';
  // Not saved yet: start from the clinic's opening hours.
  const clinicWeek = () => copyWeek(withoutRooms(data.hours));
  const initial = useMemo(() => copyWeek(p.schedule ?? withoutRooms(data.hours)), [p.schedule, data.hours]);
  const [saved, setSaved] = useState(initial);
  const [week, setWeek] = useState(initial);
  const [errors, setErrors] = useState({});
  const [dialog, setDialog] = useState(null);
  const saver = useSaver();
  const dirty = !sameWeek(week, saved);
  const workDays = DAY_KEYS.filter((d) => week[d]?.length).length;
  const total = DAY_KEYS.reduce((n, d) => n + dayMinutes(week[d]), 0);
  // A room per session is rarely needed: its menus show only when asked for (or when a session already has one).
  const [byRoom, setByRoom] = useState(() => anyRoom(initial));
  const rooms = p.bookable && data.rooms.length && byRoom ? data.rooms : undefined;

  const submit = async (e) => {
    e.preventDefault();
    const r = await saver.run(() => api(`/staff/${p.id}/hours`, { method: 'PUT', body: { schedule: week } }), setErrors);
    if (r) {
      setSaved(copyWeek(week));
      onOutside(r.outside);
    }
  };

  return (
    <>
      <div className={`hours-layout${p.bookable ? '' : ' one'}`}>
        <div className="hours-main">
          <form id="hours-form" onSubmit={submit} noValidate>
            <section className="card staff-card hours-card" aria-labelledby="weekly-title">
              <div className="staff-card-head">
                <h2 id="weekly-title">Weekly hours</h2>
                <button type="button" className="btn sm ghost" disabled={sameWeek(week, clinicWeek())} onClick={() => { setWeek(clinicWeek()); setByRoom(false); setErrors({}); }}>
                  Reset to clinic hours
                </button>
              </div>
              <p className="staff-card-sub">Repeats every week. Untick a day for a day off; the gap between two sessions is a break.</p>
              {!p.schedule && data.hours && <div className="alert info mb-12" role="note">Working the clinic’s opening hours. Change what differs and save.</div>}
              <WeekEditor id="weekly-hours" days={meta.days} value={week} onChange={setWeek} errors={errors} rooms={rooms} limits={data.hours} compact />
              {p.bookable && data.rooms.length > 0 && (
                <label className="check mt-12">
                  <input
                    type="checkbox"
                    checked={byRoom}
                    onChange={(e) => { setByRoom(e.target.checked); if (!e.target.checked) setWeek(withoutRooms(week)); }}
                  />
                  <span>Set a room for each session <span className="muted">(otherwise any free room is used)</span></span>
                </label>
              )}
              {errors._ && <p className="error-text mt-8" role="alert">{errors._}</p>}
              <div className="hours-foot">
                <p className="hours-summary" aria-live="polite">
                  {saver.error || saver.message
                    ? <SaveMessage saver={saver} />
                    : dirty
                      ? <span className="hours-dirty">Unsaved changes to the weekly hours.</span>
                      : <><b>{workDays ? `Works ${workDays} ${workDays === 1 ? 'day' : 'days'} a week` : 'No working days'}</b>{total > 0 && <span> · {fmtMinutes(total)} in total</span>}</>}
                </p>
                <button type="button" className="btn" disabled={!dirty || saver.busy} onClick={() => { setWeek(copyWeek(saved)); setErrors({}); saver.clear(); }}>Cancel</button>
                <button type="submit" className="btn primary" disabled={saver.busy}>{saver.busy ? 'Saving…' : 'Save hours'}</button>
              </div>
            </section>
          </form>

          <section className="card staff-card" aria-labelledby="leave-title">
            <div className="staff-card-head">
              <h2 id="leave-title">Leave and date changes</h2>
              <div className="head-actions">
                {asks && <Link className="btn sm primary" to={to('my-hr?tab=leave')}>Ask for leave</Link>}
                <button type="button" className="btn sm" onClick={() => setDialog({})}><Icon name="plus" size={14} /> {asks ? 'Change hours on a date' : 'Add leave or change a date'}</button>
              </div>
            </div>
            {data.leave.length ? (
              <ListTable className="compact leave-table">
                <thead><tr><th>Dates</th><th>Type</th><th>Effect</th><th><span className="sr-only">Edit</span></th></tr></thead>
                <tbody>
                  {data.leave.map((l) => (
                    <tr key={l.id}>
                      <td className="nowrap">{fmtRange(l.startDate, l.endDate)}{l.note && <div className="meta">{l.note}</div>}</td>
                      <td>{l.kind === 'leave' ? 'Leave' : 'Changed hours'}</td>
                      <td className="muted">{l.kind === 'leave' ? (p.bookable ? 'Not bookable' : 'Not expected') : `${l.sessions.map(span).join(', ')} only`}</td>
                      <td className="staff-action act">
                        {asks && l.kind === 'leave' ? <Link className="btn sm" to={to('my-hr?tab=leave')}>Open in My HR</Link>
                          : <button type="button" className="btn sm" onClick={() => setDialog(l)} aria-label={`Edit ${fmtRange(l.startDate, l.endDate)}`}>Edit</button>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </ListTable>
            ) : (
              <p className="muted small">No leave or date changes coming up.</p>
            )}
          </section>
        </div>
        {p.bookable && (
          <aside className="hours-side">
            <SlotsPreview practitionerId={p.id} dirty={dirty} week={week} leave={data.leave} holidays={data.holidays} services={data.services} today={data.today} />
          </aside>
        )}
      </div>

      {dialog && (
        <LeaveDialog
          practitionerId={p.id}
          bookable={p.bookable}
          entry={dialog.id ? dialog : null}
          today={data.today}
          hoursOnly={asks}
          onClose={() => setDialog(null)}
          onSaved={(r) => { setDialog(null); onLeave(r.leave, r.outside); }}
        />
      )}
    </>
  );
}

export default function StaffHours({ own = false }) {
  const params = useParams();
  const { to, user } = useClinic();
  const id = own ? user.id : params.id;
  const { data, error, reload, setData } = useClinicData(`/staff/${id}/hours`);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const p = data.practitioner;
  return (
    <div className="page staff-page">
      {!own && <Crumbs items={[['Staff & roles', 'staff'], [p.name, `staff/${p.id}`], ['Working hours']]} />}
      <div className="page-head">
        <div>
          <h1>{own ? 'My hours and leave' : 'Working hours and leave'}</h1>
          <p className="sub">{[p.displayName, p.bookable ? p.specialtyLabel : p.roleLabel].filter(Boolean).join(' · ')}{p.status === 'invited' ? ' · invite not accepted yet' : ''}</p>
        </div>
      </div>
      {!data.hours && p.bookable ? (
        <div className="card empty-state">
          <span className="empty-icon" aria-hidden="true"><Icon name="clock" size={22} /></span>
          <h2>Set the clinic’s opening hours first</h2>
          <p className="muted">Working hours have to fit inside the clinic’s opening hours.</p>
          {user.canManageSetup && <Link to={to('setup/profile')} className="btn primary mt-12">Set opening hours <Icon name="arrow" size={15} /></Link>}
        </div>
      ) : (
        <>
          <Hours data={data} onLeave={(leave, outside) => setData({ ...data, leave, outside })} onOutside={(outside) => setData({ ...data, outside })} />
          <OutsideList items={data.outside} />
        </>
      )}
    </div>
  );
}
