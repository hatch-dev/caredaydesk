// R02 Calendar: one day, a column per practitioner (their hours; leave and closed time shaded) or per room, with the
// appointments and live checkout holds. The week view puts Monday to Sunday side by side, for everyone or one
// practitioner or room. Choosing an appointment opens it in the side panel with its actions.
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { CancelDialog } from './Today.jsx';
import { AlertChips, StatusBadge, addDays, formatMoney } from './deskKit.jsx';

const PX = 1.2; // pixels per minute
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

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

function Panel({ id, onChanged, onClose, reasons }) {
  const { api, to } = useClinic();
  const { data, error, reload } = useClinicData(`/appointments/${id}`);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const [cancelling, setCancelling] = useState(false);
  if (error) return <aside className="card desk-card cal-panel"><ErrorBox error={error} onRetry={reload} /></aside>;
  if (!data) return <aside className="card desk-card cal-panel"><Loading /></aside>;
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
      <div className="card-title-row">
        <h2>{a.patient.name}</h2>
        <StatusBadge status={a.status} label={a.statusLabel} />
      </div>
      <dl className="kv mt-8">
        <dt>When</dt><dd>{a.time} to {a.endTime}</dd>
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
          {a.actions.includes('cancel') && <button type="button" className="btn danger-text" onClick={() => setCancelling(true)}>Cancel</button>}
          {a.actions.includes('rebook') && <Link className="btn" to={to(`appointments/new?patient=${a.patient.id}`)}>Rebook</Link>}
        </div>
      </div>
      <p className="mt-12">{(a.visit || a.actions.includes('check_in')) && <><Link to={to(`visits/${a.id}`)}>Open visit</Link> · </>}<Link to={to(`patients/${a.patient.id}`)}>Open patient record</Link></p>
      {a.confirmationSentBy.length > 0 && <p className="muted small mt-8">Confirmation sent by {a.confirmationSentBy.join(' and ')}.</p>}
      <button type="button" className="linklike small mt-8" onClick={onClose}>Close</button>
      {cancelling && (
        <CancelDialog appt={a} reasons={reasons} onClose={() => setCancelling(false)} onDone={() => { setCancelling(false); reload(); onChanged(); }} />
      )}
    </aside>
  );
}

/** Monday to Sunday: a column per day; overlapping appointments share the column side by side. */
function WeekGrid({ data, by, selected, onSelect, onDay }) {
  const height = (data.to - data.from) * PX;
  const hours = [];
  for (let m = data.from; m < data.to; m += 30) hours.push(m);
  const showWho = !data.who;
  return (
    <div className="card cal-card">
      <div className="cal-scroll">
        <div className="cal-grid cal-week" style={{ gridTemplateColumns: '56px repeat(7, minmax(120px, 1fr))' }}>
          <div className="cal-corner" />
          {data.days.map((d) => (
            <button key={d.date} type="button" className={`cal-col-head cal-day-head${d.date === data.today ? ' today' : ''}`} onClick={() => onDay(d.date)} aria-label={`Open ${d.label}`}>
              <b>{d.label}</b>
              <span>{d.holiday ? (d.holiday.closed ? `Closed: ${d.holiday.name}` : d.holiday.name) : `${d.appointments.filter((a) => a.status !== 'held').length} booked`}</span>
            </button>
          ))}
          <div className="cal-times" style={{ height }}>
            {hours.map((m) => <span key={m} style={{ top: (m - data.from) * PX }}>{hhmm(m)}</span>)}
          </div>
          {data.days.map((d) => {
            const lanes = lanesOf(d.appointments);
            return (
              <div key={d.date} className={`cal-col${d.date === data.today ? ' today' : ''}`} style={{ height }}>
                {hours.map((m) => <span key={m} className={`cal-line${m % 60 ? ' half' : ''}`} style={{ top: (m - data.from) * PX }} />)}
                {closedBands(d.sessions, data.from, data.to).map(([a, b]) => (
                  <div key={a} className="cal-closed" style={{ top: (a - data.from) * PX, height: (b - a) * PX }}>
                    {b - a >= 30 && <span>{d.leave ? 'On leave' : d.holiday?.closed ? 'Closed' : 'Not bookable'}</span>}
                  </div>
                ))}
                {d.appointments.map((a) => {
                  const { lane, of } = lanes.get(a.id);
                  const style = {
                    top: (a.startMin - data.from) * PX,
                    height: Math.max(24, (a.endMin - a.startMin) * PX - 2),
                    left: `calc(${(lane / of) * 100}% + 3px)`,
                    width: `calc(${100 / of}% - 6px)`,
                    right: 'auto',
                  };
                  if (a.status === 'held') {
                    return <div key={a.id} className="cal-appt held" style={style} title="Held at online checkout"><span className="cal-appt-in"><b>{a.time}</b> Held online</span></div>;
                  }
                  const extra = by === 'room' ? a.practitioner : showWho ? a.practitioner : a.service;
                  return (
                    <button
                      key={a.id} type="button" className={`cal-appt st-${a.status}${selected === a.id ? ' on' : ''}`} style={style}
                      onClick={() => onSelect(a.id)} aria-label={`${a.patient.name}, ${d.label} ${a.time}, ${a.service}, ${a.practitioner}, ${a.statusLabel}`}
                    >
                      <span className="cal-appt-in">
                        <b>{a.time} {a.patient.name}</b>
                        <span> · {extra}</span>
                      </span>
                    </button>
                  );
                })}
                {d.date === data.today && data.nowMin != null && data.nowMin >= data.from && data.nowMin <= data.to && <div className="cal-now" style={{ top: (data.nowMin - data.from) * PX }} />}
              </div>
            );
          })}
        </div>
      </div>
      <div className="cal-legend">
        {[['confirmed', 'Scheduled'], ['arrived', 'Arrived'], ['in_treatment', 'In treatment'], ['completed', 'Completed'], ['no_show', 'No-show'], ['held', 'Held at checkout']].map(([k, l]) => (
          <span key={k} className={`cal-key st-${k}`}>{l}</span>
        ))}
      </div>
    </div>
  );
}

export default function Calendar() {
  const { to } = useClinic();
  const [params, setParams] = useSearchParams();
  const date = params.get('date') ?? '';
  const by = params.get('by') === 'room' ? 'room' : 'practitioner';
  const week = params.get('view') === 'week';
  const who = params.get('who') ?? '';
  const { data, error, reload } = useClinicData(week ? `/calendar?view=week&date=${date}&by=${by}&who=${who}` : `/calendar?date=${date}&by=${by}`);
  const [selected, setSelected] = useState(null);
  const navigate = useNavigate();
  // FD-08: drag a scheduled booking to another time or practitioner; the reschedule panel opens with the same checks.
  const [drag, setDrag] = useState(null); // { id, offset }
  const canDrag = (a) => data?.canBook && a.status === 'confirmed' && by === 'practitioner';
  const drop = (e, column) => {
    e.preventDefault();
    if (!drag) return;
    const top = e.clientY - e.currentTarget.getBoundingClientRect().top - drag.offset;
    const m = Math.max(data.from, data.from + Math.round(top / PX / 5) * 5);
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
    n.set('date', addDays(p.get('date') || data.today, week ? days * 7 : days));
    return n;
  });
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data || (data.view === 'week') !== week) return <Loading />;
  const height = (data.to - data.from) * PX;
  const hours = [];
  for (let m = data.from; m < data.to; m += 30) hours.push(m);
  const dayLabel = new Date(`${data.date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

  return (
    <div className="page desk-page cal-page">
      <div className="page-head cal-head">
        <div className="cal-nav">
          <h1>Calendar</h1>
          <button type="button" className="btn sm" aria-label={week ? 'Previous week' : 'Previous day'} onClick={() => step(-1)}>‹</button>
          <b className={`cal-date${week ? ' week' : ''}`}>{week ? weekLabel(data.start, data.end) : dayLabel}</b>
          <button type="button" className="btn sm" aria-label={week ? 'Next week' : 'Next day'} onClick={() => step(1)}>›</button>
          {(week ? data.today < data.start || data.today > data.end : data.date !== data.today) && <button type="button" className="btn sm" onClick={() => go({ date: null })}>Today</button>}
        </div>
        <div className="head-actions">
          <div className="seg" role="group" aria-label="View">
            <button type="button" className={week ? '' : 'on'} aria-pressed={!week} onClick={() => go({ view: null, who: null })}>Day</button>
            <button type="button" className={week ? 'on' : ''} aria-pressed={week} onClick={() => go({ view: 'week' })}>Week</button>
          </div>
          <div className="seg" role="group" aria-label="Columns">
            <button type="button" className={by === 'practitioner' ? 'on' : ''} aria-pressed={by === 'practitioner'} onClick={() => go({ by: null, who: null })}>By practitioner</button>
            <button type="button" className={by === 'room' ? 'on' : ''} aria-pressed={by === 'room'} onClick={() => go({ by: 'room', who: null })}>By room & equipment</button>
          </div>
          {week && (
            <select className="input cal-who" aria-label={by === 'room' ? 'Room or equipment' : 'Practitioner'} value={data.who} onChange={(e) => go({ who: e.target.value || null })}>
              <option value="">{by === 'room' ? 'All rooms & equipment' : 'All practitioners'}</option>
              {data.options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          )}
          {data.canBook && <Link to={to(`appointments/new?date=${data.date}`)} className="btn primary">+ Book</Link>}
        </div>
      </div>
      {!week && data.holiday && <div className="alert warn mb-16">{data.holiday.closed ? `Clinic closed: ${data.holiday.name}.` : `Shorter hours: ${data.holiday.name}.`}</div>}

      <div className={selected ? 'two-col cal-cols' : ''}>
        {week ? (
          <WeekGrid data={data} by={by} selected={selected} onSelect={setSelected} onDay={(d) => go({ view: null, who: null, date: d })} />
        ) : data.columns.length === 0 ? (
          <div className="card desk-card"><p className="muted">{by === 'room' ? 'No rooms or equipment yet (Clinic setup › Rooms & equipment).' : 'No practitioners with working hours yet.'}</p></div>
        ) : (
          <div className="card cal-card">
            <div className="cal-scroll">
              <div className="cal-grid" style={{ gridTemplateColumns: `56px repeat(${data.columns.length}, minmax(150px, 1fr))` }}>
                <div className="cal-corner" />
                {data.columns.map((c) => (
                  <div key={c.id} className="cal-col-head"><b>{c.name}</b><span>{c.sub}</span></div>
                ))}
                <div className="cal-times" style={{ height }}>
                  {hours.map((m) => <span key={m} style={{ top: (m - data.from) * PX }}>{hhmm(m)}</span>)}
                </div>
                {data.columns.map((c) => (
                  <div key={c.id} className="cal-col" style={{ height }} onDragOver={(e) => drag && e.preventDefault()} onDrop={(e) => drop(e, c)}>
                    {hours.map((m) => <span key={m} className={`cal-line${m % 60 ? ' half' : ''}`} style={{ top: (m - data.from) * PX }} />)}
                    {closedBands(c.sessions, data.from, data.to).map(([a, b]) => (
                      <div key={a} className="cal-closed" style={{ top: (a - data.from) * PX, height: (b - a) * PX }}>
                        {b - a >= 30 && <span>{c.leave ? 'On leave' : 'Not bookable'}</span>}
                      </div>
                    ))}
                    {c.appointments.map((a) => {
                      const top = (a.startMin - data.from) * PX;
                      const h = Math.max(24, (a.endMin - a.startMin) * PX - 2);
                      const label = a.status === 'held' ? 'Held online' : a.patient.name;
                      return a.status === 'held' ? (
                        <div key={a.id} className="cal-appt held" style={{ top, height: h }}><span className="cal-appt-in"><b>Held online</b> · {a.holdMinutes} min checkout hold</span></div>
                      ) : (
                        <button
                          key={a.id} type="button" className={`cal-appt st-${a.status}${selected === a.id ? ' on' : ''}`} style={{ top, height: h }}
                          onClick={() => setSelected(a.id)} aria-label={`${label}, ${a.time}, ${a.service}, ${a.statusLabel}`}
                          draggable={canDrag(a)} title={canDrag(a) ? 'Drag to move' : undefined}
                          onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; setDrag({ id: a.id, offset: e.clientY - e.currentTarget.getBoundingClientRect().top }); }}
                          onDragEnd={() => setDrag(null)}
                        >
                          <span className="cal-appt-in">
                            <b>{label}{a.walkIn ? ' (walk-in)' : ''}</b>
                            <span> · {a.service}{a.rooms.length && by === 'practitioner' ? ` · ${a.rooms.join(', ')}` : by === 'room' ? ` · ${a.practitioner}` : ''} · {a.statusLabel}</span>
                          </span>
                        </button>
                      );
                    })}
                    {data.nowMin != null && data.nowMin >= data.from && data.nowMin <= data.to && <div className="cal-now" style={{ top: (data.nowMin - data.from) * PX }} />}
                  </div>
                ))}
              </div>
            </div>
            <div className="cal-legend">
              {[['confirmed', 'Scheduled'], ['arrived', 'Arrived'], ['in_treatment', 'In treatment'], ['completed', 'Completed'], ['no_show', 'No-show'], ['held', 'Held at checkout']].map(([k, l]) => (
                <span key={k} className={`cal-key st-${k}`}>{l}</span>
              ))}
            </div>
          </div>
        )}
        {selected && <Panel key={selected} id={selected} reasons={data.cancelReasons} onChanged={reload} onClose={() => setSelected(null)} />}
      </div>
    </div>
  );
}
