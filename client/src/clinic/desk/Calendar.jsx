// R02 Calendar: one day, a column per practitioner (their hours; leave and closed time shaded), with the appointments
// and live checkout holds. The week view puts Monday to Sunday side by side, for everyone or one practitioner; the
// agenda lists the same week day by day; the month view shows how full each day is. The date opens a date picker. Choosing an appointment opens it in the side panel with its actions.
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { linkLine } from '../billing/PayLinkButton.jsx';
import { NoteDialog, CancelDialog } from './Today.jsx';
import { AlertChips, StatusBadge, addDays, formatMoney } from './deskKit.jsx';

const PX = 1.2; // pixels per minute
const FOLD = 28; // pixels for a folded stretch of not-bookable time
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const initials = (name) => name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
const KEYS = [['confirmed', 'Scheduled'], ['arrived', 'Arrived'], ['in_treatment', 'In treatment'], ['completed', 'Completed'], ['no_show', 'No-show'], ['held', 'Held at checkout']];

/**
 * The time scale, minutes → pixels. A stretch of 90 minutes or more where no column is bookable and nothing is booked
 * (a lunch break, a split shift) folds into one thin band, so the working day fits without scrolling past shading.
 * cols: [{ sessions, appointments }].
 */
function makeScale(from, to, cols) {
  const busy = cols.flatMap((c) => [
    ...c.sessions.map((s) => [mins(s.from), mins(s.to)]),
    ...c.appointments.map((a) => [a.startMin, a.endMin]),
  ]).sort((x, y) => x[0] - y[0]);
  const folds = [];
  // Nothing bookable at all (closed, everyone away): no folding, the shading says so.
  if (busy.length) {
    const fold = (a, b) => {
      const s = Math.ceil(a / 30) * 30;
      const e = Math.floor(b / 30) * 30;
      if (e - s >= 90) folds.push([s, e]);
    };
    let at = from;
    for (const [a, b] of busy) {
      if (a > at) fold(at, a);
      at = Math.max(at, b);
    }
    if (at < to) fold(at, to);
  }
  const y = (m) => {
    let px = 0;
    let at = from;
    for (const [a, b] of folds) {
      if (m <= a) break;
      px += (a - at) * PX;
      if (m < b) return px + ((m - a) / (b - a)) * FOLD;
      px += FOLD;
      at = b;
    }
    return px + (m - at) * PX;
  };
  // Pixels → minutes; a point inside a fold is its end.
  const toMin = (px) => {
    let top = 0;
    let at = from;
    for (const [a, b] of folds) {
      const foldTop = top + (a - at) * PX;
      if (px < foldTop) break;
      if (px < foldTop + FOLD) return b;
      top = foldTop + FOLD;
      at = b;
    }
    return at + (px - top) / PX;
  };
  const marks = [];
  for (let m = from; m < to; m += 30) if (!folds.some(([a, b]) => m >= a && m < b)) marks.push(m);
  const folded = (a, b) => folds.some(([fa, fb]) => a < fb && b > fa);
  return { y, toMin, marks, folded, height: y(to) };
}

/** A column's free stretches of 15 minutes or more: its sessions less what is booked or held, from `startAt` on. */
function freeGaps(column, startAt) {
  const taken = column.appointments.map((a) => [a.startMin, a.endMin]).sort((x, y) => x[0] - y[0]);
  const out = [];
  for (const s of column.sessions) {
    let at = Math.max(mins(s.from), startAt);
    const end = mins(s.to);
    for (const [a, b] of taken) {
      if (b <= at || a >= end) continue;
      if (a - at >= 15) out.push([at, a]);
      at = Math.max(at, b);
    }
    if (end - at >= 15) out.push([at, end]);
  }
  return out;
}

/** A free stretch: on hover it shows the 15-minute start under the pointer; a click books from there. */
function FreeSlot({ gap: [a, b], scale, who, onBook }) {
  const [t, setT] = useState(null);
  const top = scale.y(a);
  const at = t ?? a;
  const move = (e) => {
    const m = scale.toMin(top + e.clientY - e.currentTarget.getBoundingClientRect().top);
    const next = Math.max(a, Math.min(b - 15, a + Math.floor((m - a) / 15) * 15));
    if (next !== t) setT(next);
  };
  return (
    <button
      type="button" className="cal-free" style={{ top: top + 1, height: scale.y(b) - top - 2 }}
      onMouseMove={move} onMouseLeave={() => setT(null)} onClick={() => onBook(at)} aria-label={`Book ${who} at ${hhmm(a)}`}
    >
      <span style={{ top: scale.y(at) - top }}>+ {hhmm(at)} Book</span>
    </button>
  );
}

function Legend({ free }) {
  return (
    <div className="cal-legend">
      {KEYS.map(([k, l]) => <span key={k} className="cal-key"><i className={`cal-sw st-${k}`} aria-hidden="true" />{l}</span>)}
      {free && <span className="cal-key"><i className="cal-sw free" aria-hidden="true" />Free: click to book</span>}
    </div>
  );
}

/** The red line across the columns and its time in the left-hand column. */
const NowAt = ({ scale, nowMin }) => <span className="cal-now-at" style={{ top: scale.y(nowMin) }}>{hhmm(nowMin)}</span>;

/** Side-by-side lanes for appointments that overlap in one column: id → { lane, of }. */
function lanesOf(appts) {
  const out = new Map();
  let group = [];
  let ends = [];
  let groupEnd = -1;
  const flush = () => {
    for (const [id, lane] of group) out.set(id, { lane, of: ends.length });
    group = [];
    ends = [];
    groupEnd = -1;
  };
  for (const a of [...appts].sort((x, y) => x.startMin - y.startMin || y.endMin - x.endMin)) {
    if (group.length && a.startMin >= groupEnd) flush();
    let lane = ends.findIndex((e) => e <= a.startMin);
    if (lane < 0) lane = ends.push(a.endMin) - 1;
    else ends[lane] = a.endMin;
    group.push([a.id, lane]);
    groupEnd = Math.max(groupEnd, a.endMin);
  }
  flush();
  return out;
}

const shortDate = (iso, opts) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' });
/** "14 – 20 Dec 2026", "28 Dec – 3 Jan 2027". */
function weekLabel(start, end) {
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  return `${shortDate(start, sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'short' })} – ${shortDate(end, { day: 'numeric', month: 'short', year: 'numeric' })}`;
}

/** The shaded (not bookable) stretches of a column: everything outside its sessions. */
function closedBands(sessions, from, to) {
  const bands = [];
  let at = from;
  for (const s of [...sessions].sort((a, b) => mins(a.from) - mins(b.from))) {
    if (mins(s.from) > at) bands.push([at, mins(s.from)]);
    at = Math.max(at, mins(s.to));
  }
  if (at < to) bands.push([at, to]);
  return bands;
}

/** FD-17: asks for a deposit on a booking, by a payment link. */
function DepositDialog({ appt: a, onClose, onSent }) {
  const { api } = useClinic();
  const [amount, setAmount] = useState(String(a.depositLink.suggested));
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true); setErrors({}); setFailure(null);
    try {
      const r = await api(`/appointments/${a.id}/deposit-link`, { method: 'POST', body: { depositAmount: amount } });
      onSent(`Payment link sent by ${r.sent}.`);
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!err.fields) setFailure(err);
      setBusy(false);
    }
  };
  return (
    <Modal title="Ask for a deposit" onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Close</button><button type="button" className="btn primary" disabled={busy} onClick={send}>{busy ? 'Sending…' : 'Send payment link'}</button></>}>
      <p className="muted">{a.patient.name}, {a.when}. The deposit comes off the bill.</p>
      <div className="field mt-12">
        <label htmlFor="deposit-amount">Amount</label>
        <input id="deposit-amount" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} />
        {errors.depositAmount && <span className="error">{errors.depositAmount}</span>}
      </div>
      <ErrorBox error={failure} />
    </Modal>
  );
}

/** Keeps what is on screen current: every minute, and on coming back to the tab. Waits while `paused`. */
function useKeepCurrent(reload, paused) {
  useEffect(() => {
    if (paused) return undefined;
    const again = () => document.visibilityState === 'visible' && reload({ background: true });
    const t = setInterval(again, 60_000);
    document.addEventListener('visibilitychange', again);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', again); };
  }, [reload, paused]);
}

/** An appointment with its actions; `showDate` where the list around it covers more than a day or week (Appointments). */
export function Panel({ id, onChanged, onClose, reasons, showDate = false }) {
  const { api, to } = useClinic();
  const meta = useClinicMeta();
  const { data, error, reload } = useClinicData(`/appointments/${id}`);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  const [asking, setAsking] = useState(false);
  const [noting, setNoting] = useState(false);
  const [notice, setNotice] = useState(null);
  useKeepCurrent(reload, busy || cancelling || asking || noting);
  if (error) return <aside className="card desk-card cal-panel"><ErrorBox error={error} onRetry={reload} /></aside>;
  if (!data) return <aside className="card desk-card cal-panel"><Loading inline /></aside>;
  const a = data.appointment;
  const act = async (action) => {
    setBusy(true);
    setFailure(null);
    try {
      await api(`/appointments/${a.id}/status`, { method: 'POST', body: { action } });
      await reload();
      onChanged();
    } catch (err) {
      setFailure(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <aside className="card desk-card cal-panel" aria-label="Appointment">
      <div className="cal-panel-head">
        <span className={`cal-panel-avatar st-${a.status}`} aria-hidden="true">{initials(a.patient.name) || '?'}</span>
        <div className="cal-panel-who">
          <h2>{a.patient.name}</h2>
          <StatusBadge status={a.status} label={a.statusLabel} />
          {a.urgent && <span className="badge error">Urgent</span>}
        </div>
        <button type="button" className="cal-panel-close" aria-label="Close" onClick={onClose}><Icon name="close" size={16} /></button>
      </div>
      <p className="cal-panel-when"><Icon name="clock" size={15} /><b>{showDate && `${shortDate(a.date, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })} · `}{a.time} – {a.endTime}</b></p>
      <dl className="kv mt-8">
        <dt>Service</dt><dd>{a.service}{a.series ? ` · ${a.series}` : ''}</dd>
        {a.reason && <><dt>Reason</dt><dd>{a.reason}</dd></>}
        <dt>With</dt><dd>{a.practitioner}</dd>
        {a.rooms.length > 0 && <><dt>Room</dt><dd>{a.rooms.join(', ')}</dd></>}
        <dt>Booked</dt><dd>{a.booked}</dd>
        {a.deposit && <><dt>Deposit</dt><dd>{formatMoney(a.deposit.amount)} · {a.deposit.status}</dd></>}
        {a.note && <><dt>Note</dt><dd>{a.note}</dd></>}
        {a.patient.alerts.length > 0 && <><dt>Alerts</dt><dd><AlertChips alerts={a.patient.alerts} /></dd></>}
      </dl>
      <ErrorBox error={failure} />
      <div className="cal-actions mt-12">
        {a.actions.includes('check_in') && <button type="button" className="btn primary block" disabled={busy} onClick={() => act('check_in')}>Check in</button>}
        {a.actions.includes('send_in') && <button type="button" className="btn primary block" disabled={busy} onClick={() => act('send_in')}>Send in</button>}
        {a.actions.includes('complete') && <button type="button" className="btn block" disabled={busy} onClick={() => act('complete')}>Complete</button>}
        <div className="cal-actions-row">
          {a.actions.includes('reschedule') && <Link className="btn" to={to(`appointments/new?reschedule=${a.id}`)}>Reschedule</Link>}
          {a.actions.includes('no_show') && <button type="button" className="btn" disabled={busy} onClick={() => act('no_show')}>Mark no-show</button>}
          {a.actions.includes('undo_check_in') && <button type="button" className="btn" disabled={busy} onClick={() => act('undo_check_in')}>Undo check-in</button>}
          {a.actions.includes('undo_no_show') && <button type="button" className="btn" disabled={busy} onClick={() => act('undo_no_show')}>Undo no-show</button>}
          {a.canNote && <button type="button" className="btn" onClick={() => setNoting(true)}>{a.note ? 'Edit note' : 'Add note'}</button>}
          {a.actions.includes('leave') && <button type="button" className="btn" disabled={busy} onClick={() => act('leave')}>Left without being seen</button>}
          {a.actions.includes('cancel') && <button type="button" className="btn danger-text" onClick={() => setCancelling(true)}>Cancel</button>}
          {a.depositLink && <button type="button" className="btn" onClick={() => setAsking(true)}>Ask for a deposit</button>}
          {a.actions.includes('rebook') && <Link className="btn" to={to(`appointments/new?patient=${a.patient.id}`)}>Rebook</Link>}
        </div>
      </div>
      <div className="cal-panel-links">
        {(a.visit || (meta?.clinicalRecords !== false && a.actions.includes('check_in'))) && <Link to={to(`visits/${a.id}`)}><Icon name="stethoscope" size={14} />Open visit</Link>}
        <Link to={to(`patients/${a.patient.id}`)}><Icon name="user" size={14} />Open patient record</Link>
      </div>
      {a.confirmationSentBy.length > 0 && <p className="muted small mt-8">Confirmation sent by {a.confirmationSentBy.join(' and ')}.</p>}
      {notice ? <p className="muted small mt-8" role="status">{notice}</p> : a.payLink && a.payLink.status !== 'paid' && <p className="muted small mt-8">{linkLine(a.payLink)}</p>}
      {asking && <DepositDialog appt={a} onClose={() => setAsking(false)} onSent={(m) => { setAsking(false); setNotice(m); reload(); }} />}
      {noting && <NoteDialog appt={a} onClose={() => setNoting(false)} onDone={() => { setNoting(false); reload(); onChanged(); }} />}
      {cancelling && (
        <CancelDialog appt={a} reasons={reasons} onClose={() => setCancelling(false)} onDone={() => { setCancelling(false); reload(); onChanged(); }} />
      )}
    </aside>
  );
}

/** Monday to Sunday: a column per day; overlapping appointments share the column side by side. */
function WeekGrid({ data, selected, onSelect, onDay }) {
  const scale = makeScale(data.from, data.to, data.days);
  const { height } = scale;
  const showNow = data.nowMin != null && data.nowMin >= data.from && data.nowMin <= data.to;
  const showWho = !data.who;
  return (
    <div className="card cal-card">
      <div className="cal-scroll">
        <div className="cal-grid cal-week" style={{ gridTemplateColumns: '56px repeat(7, minmax(120px, 1fr))' }}>
          <div className="cal-corner" />
          {data.days.map((d) => (
            <button key={d.date} type="button" className={`cal-col-head cal-day-head${d.date === data.today ? ' today' : ''}`} onClick={() => onDay(d.date)} aria-label={`Open ${d.label}`}>
              <b>{d.label}</b>
              <span>{d.holiday ? (d.holiday.closed ? `Closed: ${d.holiday.name}` : d.holiday.name) : (() => { const n = d.appointments.filter((a) => a.status !== 'held').length; return n ? `${n} booked` : 'No bookings'; })()}</span>
            </button>
          ))}
          <div className="cal-times" style={{ height }}>
            {scale.marks.map((m) => <span key={m} className={m % 60 ? 'half' : 'hour'} style={{ top: scale.y(m) }}>{hhmm(m)}</span>)}
            {showNow && <NowAt scale={scale} nowMin={data.nowMin} />}
          </div>
          {data.days.map((d) => {
            const lanes = lanesOf(d.appointments);
            return (
              <div key={d.date} className={`cal-col${d.date === data.today ? ' today' : ''}`} style={{ height }}>
                {scale.marks.map((m) => <span key={m} className={`cal-line${m % 60 ? ' half' : ''}`} style={{ top: scale.y(m) }} />)}
                {closedBands(d.sessions, data.from, data.to).map(([a, b]) => (
                  <div key={a} className="cal-closed" style={{ top: scale.y(a), height: scale.y(b) - scale.y(a) }}>
                    {b - a >= 30 && <span>{d.leave ? 'On leave' : d.holiday?.closed ? 'Closed' : 'Not bookable'}{scale.folded(a, b) ? ` · ${hhmm(a)} to ${hhmm(b)}` : ''}</span>}
                  </div>
                ))}
                {d.appointments.map((a) => {
                  const { lane, of } = lanes.get(a.id);
                  const style = {
                    top: scale.y(a.startMin),
                    height: Math.max(24, scale.y(a.endMin) - scale.y(a.startMin) - 2),
                    left: `calc(${(lane / of) * 100}% + 3px)`,
                    width: `calc(${100 / of}% - 6px)`,
                    right: 'auto',
                  };
                  if (a.status === 'held') {
                    return <div key={a.id} className="cal-appt held" style={style} title={a.statusLabel}><span className="cal-appt-in"><b>{a.time}</b> {a.statusLabel}</span></div>;
                  }
                  const extra = showWho ? a.practitioner : a.service;
                  return (
                    <button
                      key={a.id} type="button" className={`cal-appt st-${a.status}${selected === a.id ? ' on' : ''}`} style={style}
                      onClick={() => onSelect(a.id)} aria-label={`${a.patient.name}, ${d.label} ${a.time}, ${a.service}, ${a.practitioner}, ${a.statusLabel}`}
                    >
                      <span className="cal-appt-in">
                        <b><span className="cal-appt-time">{a.time}</span> {a.patient.name}</b>
                        <span className="cal-appt-sub">{extra}</span>
                      </span>
                    </button>
                  );
                })}
                {d.date === data.today && showNow && <div className="cal-now" style={{ top: scale.y(data.nowMin) }} />}
              </div>
            );
          })}
        </div>
      </div>
      <Legend />
    </div>
  );
}

/** The month: a square per day with its first bookings. The day's number opens the day. */
function MonthGrid({ data, selected, onSelect, onDay }) {
  return (
    <div className="card cal-card">
      <div className="cal-month">
        {data.days.slice(0, 7).map((d) => <div key={d.date} className="cal-month-head" aria-hidden="true">{shortDate(d.date, { weekday: 'short' })}</div>)}
        {data.days.map((d) => {
          const n = d.appointments.length;
          return (
            <div key={d.date} className={`cal-month-day${d.inMonth ? '' : ' out'}${d.date === data.today ? ' today' : ''}`}>
              <button type="button" className="cal-month-no" onClick={() => onDay(d.date)} aria-label={`Open ${d.label}, ${n ? `${n} booked` : 'no bookings'}${d.holiday ? `, ${d.holiday.name}` : ''}`}>
                <b>{Number(d.date.slice(8))}</b>{n > 0 && <span className="cal-month-n">{n}</span>}
              </button>
              {d.holiday && <span className="cal-month-holiday">{d.holiday.name}</span>}
              {d.appointments.slice(0, 3).map((a) => (
                <button key={a.id} type="button" className={`cal-month-appt st-${a.status}${selected === a.id ? ' on' : ''}`} onClick={() => onSelect(a.id)} aria-label={`${a.patient.name}, ${d.label} ${a.time}, ${a.service}, ${a.practitioner}, ${a.statusLabel}`}>
                  <b>{a.time}</b> {a.patient.name}
                </button>
              ))}
              {n > 3 && <button type="button" className="cal-month-more" onClick={() => onDay(d.date)} aria-label={`${n - 3} more on ${d.label}`}>+{n - 3} more</button>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** The week as a list, day by day: the easiest to read on a phone. */
function Agenda({ data, selected, onSelect, onDay }) {
  return (
    <div className="cal-agenda">
      {data.days.map((d) => {
        const list = d.appointments.filter((a) => a.status !== 'held');
        return (
          <section key={d.date} className={`card cal-agenda-day${d.date === data.today ? ' today' : ''}`} aria-label={d.label}>
            <h2><button type="button" className="linklike" onClick={() => onDay(d.date)}>{d.label}</button>{d.date === data.today && <span className="badge">Today</span>}<span className="muted small">{d.holiday ? (d.holiday.closed ? `Closed: ${d.holiday.name}` : d.holiday.name) : list.length ? `${list.length} booked` : 'No bookings'}</span></h2>
            {list.length > 0 && (
              <ul>
                {list.map((a) => (
                  <li key={a.id}>
                    <button type="button" className={selected === a.id ? 'on' : ''} onClick={() => onSelect(a.id)}>
                      <b className="cal-agenda-time">{a.time}</b>
                      <span className="cal-agenda-main"><b>{a.patient.name}</b><span>{a.service}{data.who ? '' : ` · ${a.practitioner}`}</span></span>
                      <StatusBadge status={a.status} label={a.statusLabel} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}
    </div>
  );
}

const VIEWS = [['day', 'Day'], ['week', 'Week'], ['month', 'Month'], ['agenda', 'Agenda']];

export default function Calendar() {
  const { to } = useClinic();
  const [params, setParams] = useSearchParams();
  const date = params.get('date') ?? '';
  const view = VIEWS.some(([k]) => k === params.get('view')) ? params.get('view') : 'day';
  const month = view === 'month';
  const week = view !== 'day'; // more than one day
  const asked = view === 'agenda' ? 'week' : view; // the agenda is the week as a list
  const who = params.get('who') ?? '';
  const byRoom = params.get('by') === 'room';
  const { data, error, reload } = useClinicData(`/calendar?date=${date}&by=${byRoom ? 'room' : ''}${week ? `&view=${asked}&who=${who}` : ''}`);
  const [selected, setSelected] = useState(null);
  const navigate = useNavigate();
  // Back from a booking made or moved from here: what was booked.
  const location = useLocation();
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    if (!location.state?.notice) return;
    setNotice(location.state.notice);
    navigate({ search: location.search }, { replace: true, state: null });
  }, [location, navigate]);
  const picker = useRef(null);
  // FD-08: drag a scheduled booking to another time or practitioner; the reschedule panel opens with the same checks.
  const [drag, setDrag] = useState(null); // { id, offset }
  useKeepCurrent(reload, !!drag);
  const canDrag = (a) => data?.canBook && !byRoom && a.status === 'confirmed';
  const drop = (e, column) => {
    e.preventDefault();
    if (!drag) return;
    const top = e.clientY - e.currentTarget.getBoundingClientRect().top - drag.offset;
    const m = Math.max(data.from, Math.round(makeScale(data.from, data.to, data.columns).toMin(top) / 5) * 5);
    setDrag(null);
    navigate(to(`appointments/new?reschedule=${drag.id}&date=${data.date}&practitioner=${column.id}&time=${hhmm(m)}&back=calendar`));
  };
  const go = (next) => setParams((p) => {
    const n = new URLSearchParams(p);
    Object.entries(next).forEach(([k, v]) => (v ? n.set(k, v) : n.delete(k)));
    return n;
  });
  // Step from the day asked for, not the one last loaded: quick clicks while a day is loading all count.
  const step = (days) => setParams((p) => {
    const n = new URLSearchParams(p);
    const from = p.get('date') || data.today;
    n.set('date', month ? `${addDays(`${from.slice(0, 7)}-01`, days > 0 ? 31 : -1).slice(0, 7)}-01` : addDays(from, week ? days * 7 : days));
    return n;
  });
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data || (data.view ?? 'day') !== asked || (data.by === 'room') !== byRoom) return <Loading />;
  const scale = week ? null : makeScale(data.from, data.to, data.columns);
  const height = scale?.height;
  const showNow = data.nowMin != null && data.nowMin >= data.from && data.nowMin <= data.to;
  // Click a practitioner's free stretch to book it: today (from now on) or later.
  const bookFree = !week && !byRoom && data.canBook && data.date >= data.today;
  const freeFrom = data.date === data.today && data.nowMin != null ? Math.ceil(data.nowMin / 5) * 5 : 0;
  const book = (c, m) => navigate(to(`appointments/new?date=${data.date}&practitioner=${c.id}&time=${hhmm(m)}&back=calendar`));
  const unit = month ? 'month' : week ? 'week' : 'day';
  const span = month ? shortDate(`${data.date.slice(0, 7)}-01`, { month: 'long', year: 'numeric' }) : week ? weekLabel(data.start, data.end) : null;
  const away = month ? data.today.slice(0, 7) !== data.date.slice(0, 7) : week ? data.today < data.start || data.today > data.end : data.date !== data.today;
  const dayLabel = new Date(`${data.date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

  const booked = (list) => list.filter((a) => a.status !== 'held').length;
  // A booking with a room and equipment is in two columns of the room view; it counts once.
  const total = booked([...new Map((month ? data.days.filter((d) => d.inMonth) : week ? data.days : data.columns).flatMap((c) => c.appointments).map((a) => [a.id, a])).values()]);
  const people = week ? null : data.columns.length;

  return (
    <div className="page desk-page cal-page">
      {notice && (
        <div className="alert success row mb-16" role="status">
          <Icon name="check" size={16} /> <span>{notice}</span>
          <button type="button" className="linklike" style={{ marginLeft: 'auto' }} onClick={() => setNotice(null)}>Dismiss</button>
        </div>
      )}
      <div className="page-head cal-page-head">
        <div>
          <h1>Calendar</h1>
          <p className="muted">
            {total} booked {month ? 'this month' : week ? 'this week' : data.date === data.today ? 'today' : 'on this day'}
            {people > 1 && !byRoom ? ` · ${people} practitioners` : ''}
            {bookFree ? ' · click a free time to book it' : ''}
          </p>
        </div>
        {data.canBook && <div className="head-actions"><Link to={to(`appointments/new?date=${data.date}`)} className="btn primary">+ Book appointment</Link></div>}
      </div>

      <div className="cal-toolbar">
        <div className="cal-nav">
          <button type="button" className="btn cal-step prev" aria-label={`Previous ${unit}`} onClick={() => step(-1)}><Icon name="chevron" size={16} /></button>
          {/* The date opens a date picker; in the longer views a day picked opens its week or month. */}
          <span className="cal-pick">
            <button
              type="button" className={`cal-date${week ? ' week' : ''}`} aria-label={`Choose a date (${span ?? dayLabel})`}
              onClick={() => picker.current.click()}
            >
              {span ?? dayLabel}
              <Icon name="calendar" size={15} />
            </button>
            <input ref={picker} type="date" required tabIndex={-1} aria-hidden="true" value={data.date} onChange={(e) => e.target.value && go({ date: e.target.value })} />
          </span>
          <button type="button" className="btn cal-step" aria-label={`Next ${unit}`} onClick={() => step(1)}><Icon name="chevron" size={16} /></button>
          {away && <button type="button" className="btn cal-today" onClick={() => go({ date: null })}>Today</button>}
        </div>
        <div className="cal-views">
          {week && (
            <select className="input cal-who" aria-label={byRoom ? 'Room' : 'Practitioner'} value={data.who} onChange={(e) => go({ who: e.target.value || null })}>
              <option value="">{byRoom ? 'All rooms' : 'All practitioners'}</option>
              {data.options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          )}
          <div className="seg" role="group" aria-label="Columns">
            <button type="button" className={byRoom ? '' : 'on'} aria-pressed={!byRoom} onClick={() => go({ by: null, who: null })}>Practitioners</button>
            <button type="button" className={byRoom ? 'on' : ''} aria-pressed={byRoom} onClick={() => go({ by: 'room', who: null })}>Rooms</button>
          </div>
          <div className="seg" role="group" aria-label="View">
            {VIEWS.map(([k, l]) => <button key={k} type="button" className={view === k ? 'on' : ''} aria-pressed={view === k} onClick={() => go(k === 'day' ? { view: null, who: null } : { view: k })}>{l}</button>)}
          </div>
        </div>
      </div>
      {!week && data.holiday && <div className="alert warn mb-16">{data.holiday.closed ? `Clinic closed: ${data.holiday.name}.` : `Shorter hours: ${data.holiday.name}.`}</div>}

      <div className={selected ? 'two-col cal-cols' : ''}>
        {month ? (
          <MonthGrid data={data} selected={selected} onSelect={setSelected} onDay={(d) => go({ view: null, who: null, date: d })} />
        ) : view === 'agenda' ? (
          <Agenda data={data} selected={selected} onSelect={setSelected} onDay={(d) => go({ view: null, who: null, date: d })} />
        ) : week ? (
          <WeekGrid data={data} selected={selected} onSelect={setSelected} onDay={(d) => go({ view: null, who: null, date: d })} />
        ) : data.columns.length === 0 ? (
          <div className="card desk-card"><p className="muted">{byRoom ? 'No rooms or equipment yet. Add them in Setup.' : 'No practitioners with working hours yet.'}</p></div>
        ) : (
          <div className="card cal-card">
            <div className="cal-scroll">
              <div className="cal-grid" style={{ gridTemplateColumns: `56px repeat(${data.columns.length}, minmax(150px, 1fr))` }}>
                <div className="cal-corner" />
                {data.columns.map((c) => (
                  <div key={c.id} className="cal-col-head cal-person">
                    <i className="cal-person-ini" aria-hidden="true">{initials(c.name) || '?'}</i>
                    <span className="cal-person-main"><b>{c.name}</b><span>{c.sub}</span></span>
                    <span className="cal-person-count">{booked(c.appointments)} booked</span>
                  </div>
                ))}
                <div className="cal-times" style={{ height }}>
                  {scale.marks.map((m) => <span key={m} className={m % 60 ? 'half' : 'hour'} style={{ top: scale.y(m) }}>{hhmm(m)}</span>)}
                  {showNow && <NowAt scale={scale} nowMin={data.nowMin} />}
                </div>
                {data.columns.map((c) => (
                  <div key={c.id} className="cal-col" style={{ height }} onDragOver={(e) => drag && e.preventDefault()} onDrop={(e) => drop(e, c)}>
                    {scale.marks.map((m) => <span key={m} className={`cal-line${m % 60 ? ' half' : ''}`} style={{ top: scale.y(m) }} />)}
                    {closedBands(c.sessions, data.from, data.to).map(([a, b]) => (
                      <div key={a} className="cal-closed" style={{ top: scale.y(a), height: scale.y(b) - scale.y(a) }}>
                        {b - a >= 30 && <span>{c.leave ? 'On leave' : 'Not bookable'}{scale.folded(a, b) ? ` · ${hhmm(a)} to ${hhmm(b)}` : ''}</span>}
                      </div>
                    ))}
                    {bookFree && freeGaps(c, freeFrom).map((g) => <FreeSlot key={g[0]} gap={g} scale={scale} who={c.name} onBook={(m) => book(c, m)} />)}
                    {c.appointments.map((a) => {
                      const top = scale.y(a.startMin);
                      const h = Math.max(24, scale.y(a.endMin) - top - 2);
                      const tall = h >= 40;
                      const label = a.status === 'held' ? a.statusLabel : a.patient.name;
                      return a.status === 'held' ? (
                        <div key={a.id} className="cal-appt held" style={{ top, height: h }}><span className="cal-appt-in"><b>{a.statusLabel}</b> · {a.holdMinutes} min left</span></div>
                      ) : (
                        <button
                          key={a.id} type="button" className={`cal-appt st-${a.status}${tall ? '' : ' short'}${selected === a.id ? ' on' : ''}`} style={{ top, height: h }}
                          onClick={() => setSelected(a.id)} aria-label={`${label}, ${a.time}, ${a.service}, ${a.statusLabel}`}
                          draggable={canDrag(a)} title={canDrag(a) ? 'Drag to move' : undefined}
                          onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; setDrag({ id: a.id, offset: e.clientY - e.currentTarget.getBoundingClientRect().top }); }}
                          onDragEnd={() => setDrag(null)}
                        >
                          <span className="cal-appt-in">
                            {tall && initials(label) && <i className="cal-ini" aria-hidden="true">{initials(label)}</i>}
                            <b>{label}{a.walkIn ? ' (walk-in)' : ''}</b>
                            <span className="cal-appt-sub">{tall ? '' : ' · '}{hhmm(a.startMin)}–{hhmm(a.endMin)} · {a.service}{a.rooms.length ? ` · ${a.rooms.join(', ')}` : ''}</span>
                          </span>
                        </button>
                      );
                    })}
                    {showNow && <div className="cal-now" style={{ top: scale.y(data.nowMin) }} />}
                  </div>
                ))}
              </div>
            </div>
            <Legend free={bookFree} />
          </div>
        )}
        {selected && <Panel key={selected} id={selected} reasons={data.cancelReasons} onChanged={reload} onClose={() => setSelected(null)} />}
      </div>
    </div>
  );
}
