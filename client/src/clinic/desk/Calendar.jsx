// R02 Calendar: one day, a column per practitioner (their hours; leave and closed time shaded) or per room, with the
// appointments and live checkout holds. Choosing an appointment opens it in the side panel with its actions.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { CancelDialog } from './Today.jsx';
import { AlertChips, StatusBadge, addDays, formatMoney } from './deskKit.jsx';

const PX = 1.2; // pixels per minute
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const mins = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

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

export default function Calendar() {
  const { to } = useClinic();
  const [params, setParams] = useSearchParams();
  const date = params.get('date') ?? '';
  const by = params.get('by') === 'room' ? 'room' : 'practitioner';
  const { data, error, reload } = useClinicData(`/calendar?date=${date}&by=${by}`);
  const [selected, setSelected] = useState(null);
  const go = (next) => setParams((p) => {
    const n = new URLSearchParams(p);
    Object.entries(next).forEach(([k, v]) => (v ? n.set(k, v) : n.delete(k)));
    return n;
  });
  // Step from the day asked for, not the one last loaded: quick clicks while a day is loading all count.
  const step = (days) => setParams((p) => {
    const n = new URLSearchParams(p);
    n.set('date', addDays(p.get('date') || data.today, days));
    return n;
  });
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const height = (data.to - data.from) * PX;
  const hours = [];
  for (let m = data.from; m < data.to; m += 30) hours.push(m);
  const dayLabel = new Date(`${data.date}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

  return (
    <div className="page desk-page cal-page">
      <div className="page-head cal-head">
        <div className="cal-nav">
          <h1>Calendar</h1>
          <button type="button" className="btn sm" aria-label="Previous day" onClick={() => step(-1)}>‹</button>
          <b className="cal-date">{dayLabel}</b>
          <button type="button" className="btn sm" aria-label="Next day" onClick={() => step(1)}>›</button>
          {data.date !== data.today && <button type="button" className="btn sm" onClick={() => go({ date: null })}>Today</button>}
        </div>
        <div className="head-actions">
          <div className="seg" role="group" aria-label="Columns">
            <button type="button" className={by === 'practitioner' ? 'on' : ''} aria-pressed={by === 'practitioner'} onClick={() => go({ by: null })}>By practitioner</button>
            <button type="button" className={by === 'room' ? 'on' : ''} aria-pressed={by === 'room'} onClick={() => go({ by: 'room' })}>By room & equipment</button>
          </div>
          {data.canBook && <Link to={to(`appointments/new?date=${data.date}`)} className="btn primary">+ Book</Link>}
        </div>
      </div>
      {data.holiday && <div className="alert warn mb-16">{data.holiday.closed ? `Clinic closed: ${data.holiday.name}.` : `Shorter hours: ${data.holiday.name}.`}</div>}

      <div className={selected ? 'two-col cal-cols' : ''}>
        {data.columns.length === 0 ? (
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
                  <div key={c.id} className="cal-col" style={{ height }}>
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
