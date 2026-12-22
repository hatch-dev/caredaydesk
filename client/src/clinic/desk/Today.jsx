// R01 Today: the day's counts, the live queue (check in, send in, complete, no-show, cancel, reschedule), what needs
// attention, the waiting list and a note for everyone at the desk. Refreshes every minute.
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { AlertChips, StatusBadge, formatMoney } from './deskKit.jsx';

const initialsOf = (name = '') => name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
/** "today", "1 day", "5 days": how long someone has been on the waiting list. */
const waitedFor = (since) => {
  const days = Math.floor((Date.now() - new Date(since).getTime()) / 86_400_000);
  return days <= 0 ? 'since today' : `${days} day${days === 1 ? '' : 's'}`;
};

const ACTION_LABEL = { check_in: 'Check in', send_in: 'Send in', complete: 'Complete', no_show: 'No-show' };
const STATUSES = [['confirmed', 'Scheduled'], ['arrived', 'Arrived'], ['in_treatment', 'In treatment'], ['completed', 'Completed'], ['no_show', 'No-show'], ['cancelled', 'Cancelled']];

/** Cancel with a reason. */
export function CancelDialog({ appt, reasons, onClose, onDone }) {
  const { api } = useClinic();
  const [reason, setReason] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api(`/appointments/${appt.id}/status`, { method: 'POST', body: { action: 'cancel', reason } });
      onDone(r);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Cancel ${appt.patient?.name ?? 'appointment'}, ${appt.time}?`}
      onClose={onClose}
      actions={(
        <>
          <button type="button" className="btn" onClick={onClose}>Keep it</button>
          <button type="button" className="btn danger" disabled={!reason || busy} onClick={go}>{busy ? 'Cancelling…' : 'Cancel appointment'}</button>
        </>
      )}
    >
      <p className="muted">{appt.service} with {appt.practitioner}. A paid deposit is refunded unless the patient cancels late.</p>
      <div className="field mt-12">
        <label htmlFor="cancel-reason">Reason</label>
        <select id="cancel-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="">Choose a reason</option>
          {reasons.map((r) => <option key={r}>{r}</option>)}
        </select>
      </div>
      <ErrorBox error={error} />
    </Modal>
  );
}

/** The ⋯ menu of a queue row: reschedule and cancel. */
function RowMenu({ a, onCancel }) {
  const { to } = useClinic();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  const items = [
    a.actions.includes('reschedule') && <Link key="r" role="menuitem" to={to(`appointments/new?reschedule=${a.id}`)}>Reschedule</Link>,
    a.actions.includes('cancel') && <button key="c" role="menuitem" type="button" onClick={() => { setOpen(false); onCancel(a); }}>Cancel…</button>,
  ].filter(Boolean);
  if (!items.length) return null;
  return (
    <div className="row-menu" ref={ref}>
      <button type="button" className="btn sm" aria-label={`More for ${a.patient?.name}`} aria-expanded={open} onClick={() => setOpen(!open)}>⋯</button>
      {open && <div className="row-menu-pop" role="menu">{items}</div>}
    </div>
  );
}

function DeskNote({ initial }) {
  const { api } = useClinic();
  const [text, setText] = useState(initial);
  const [saved, setSaved] = useState(initial);
  const [msg, setMsg] = useState(null);
  const save = async () => {
    if (text.trim() === saved.trim()) return;
    try {
      const r = await api('/desk-note', { method: 'PUT', body: { text } });
      setSaved(r.text);
      setMsg('Saved');
    } catch (err) {
      setMsg(err.message);
    }
  };
  return (
    <section className="card desk-card">
      <label htmlFor="desk-note" className="field-legend">Quick note for the desk</label>
      <textarea id="desk-note" className="input" rows={2} maxLength={300} value={text} placeholder="e.g. Dr. Rao running 10 min late" onChange={(e) => { setText(e.target.value.replace(/^\s+/, '')); setMsg(null); }} onBlur={save} />
      {msg && <p className="muted small mt-4" role="status">{msg}</p>}
    </section>
  );
}

export function TodayBoard({ embedded = false }) {
  const { api, to } = useClinic();
  const meta = useClinicMeta();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData('/today');
  const [who, setWho] = useState('');
  const [status, setStatus] = useState('');
  const [showCancelled, setShowCancelled] = useState(false);
  const [cancelling, setCancelling] = useState(null);
  const [busy, setBusy] = useState(null);
  const [message, setMessage] = useState(location.state?.notice ?? null);
  const [failure, setFailure] = useState(null);
  useEffect(() => {
    if (location.state?.notice) navigate('.', { replace: true, state: null });
  }, [location.state, navigate]);
  useEffect(() => {
    const t = setInterval(reload, 60_000);
    return () => clearInterval(t);
  }, [reload]);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;

  const act = async (a, action) => {
    setBusy(`${a.id}:${action}`);
    setFailure(null);
    try {
      await api(`/appointments/${a.id}/status`, { method: 'POST', body: { action } });
      setMessage(`${a.patient.name}: ${ACTION_LABEL[action].toLowerCase()}${action === 'no_show' ? '' : action === 'check_in' ? 'ed' : action === 'send_in' ? '' : 'd'}.`.replace('check ined', 'checked in').replace('send in.', 'sent in.').replace('no-show.', 'marked no-show.'));
      await reload();
    } catch (err) {
      setFailure(err);
    } finally {
      setBusy(null);
    }
  };
  const offer = async (w) => {
    setFailure(null);
    try {
      const r = await api(`/waitlist/${w.id}/offer`, { method: 'POST' });
      setMessage(`Offered ${w.patient} ${r.when} by ${r.sent.join(' and ')}.`);
      await reload();
    } catch (err) {
      setFailure(err);
    }
  };

  const dismiss = async (f) => {
    setFailure(null);
    try {
      await api(`/recalls/${f.id}`, { method: 'DELETE' });
      await reload();
    } catch (err) {
      setFailure(err);
    }
  };

  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  const rows = data.queue.filter((a) => (showCancelled || status === 'cancelled' || a.status !== 'cancelled') && (!who || a.practitionerId === who) && (!status || a.status === status));
  const Head = embedded ? 'h2' : 'h1';
  return (
    <div className={`page today-page${embedded ? ' embedded' : ''}`}>
      <div className={embedded ? 'today-head' : 'page-head'}>
        <div>
          <Head>Today</Head>
          <p className="muted">{data.dateLabel} · live queue{data.practitioners.length === 1 ? ` for ${data.practitioners[0].name}` : ' for all practitioners'}</p>
        </div>
        <div className="head-actions">
          {data.canRegister && <Link to={to('patients/new')} className="btn">Register patient</Link>}
          {data.canBook && <Link to={to('appointments/new?mode=walk_in')} className="btn">+ Walk-in</Link>}
          {data.canBook && <Link to={to('appointments/new')} className="btn primary">+ Book appointment</Link>}
        </div>
      </div>
      {message && (
        <div className="alert success row mb-16" role="status">
          <Icon name="check" size={16} /> <span>{message}</span>
          <button type="button" className="linklike" style={{ marginLeft: 'auto' }} onClick={() => setMessage(null)}>Dismiss</button>
        </div>
      )}
      {failure && <div className="mb-16"><ErrorBox error={failure} /></div>}

      <div className="today-stats">
        {STATUSES.map(([k, label]) => (
          <div key={k} className="stat"><div className="label">{label}</div><div className="value">{data.counts[k]}</div></div>
        ))}
      </div>

      <div className="two-col today-cols mt-16">
        <section className="card" aria-labelledby="queue-title">
          <div className="card-title-row queue-head">
            <h2 id="queue-title">Queue</h2>
            <div className="queue-filters">
              {data.practitioners.length > 1 && (
                <select className="input sm" aria-label="Practitioner" value={who} onChange={(e) => setWho(e.target.value)}>
                  <option value="">All practitioners</option>
                  {data.practitioners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              )}
              <select className="input sm" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
                <option value="">All statuses</option>
                {STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
              <label className="inline-check small"><input type="checkbox" checked={showCancelled} onChange={(e) => setShowCancelled(e.target.checked)} /> Show cancelled</label>
            </div>
          </div>
          {rows.length === 0 ? (
            <p className="rooms-empty muted">{data.queue.length ? 'No appointments match.' : 'No appointments today yet.'}</p>
          ) : (
            <div className="table-wrap">
              <table className="table queue-table">
                <thead><tr><th scope="col">Time</th><th scope="col">Patient</th><th scope="col">Service</th><th scope="col">With</th><th scope="col">Room</th><th scope="col">Status</th><th scope="col">Action</th></tr></thead>
                <tbody>
                  {rows.map((a) => (
                    <tr key={a.id}>
                      <td>{a.time}</td>
                      <td>
                        <Link to={to(`patients/${a.patient.id}`)} className="name">{a.patient.name}</Link>
                        {a.walkIn && <span className="badge muted"> Walk-in</span>}
                        <AlertChips alerts={a.patient.alerts} />
                        <div className="muted small">{[a.patient.patientNo, a.patient.minor ? 'minor' : null, a.deposit?.status === 'paid' ? `deposit ${money(a.deposit.amount)}` : null].filter(Boolean).join(' · ')}</div>
                        {a.due > 0 && <div className="small due-line">Due {money(a.due)}</div>}
                        {a.note && <div className="muted small">Note: {a.note}</div>}
                      </td>
                      <td>{a.service}{a.series && <div className="muted small">{a.series}</div>}</td>
                      <td>{a.practitioner}</td>
                      <td>{a.rooms.join(', ') || '—'}</td>
                      <td>
                        <StatusBadge status={a.status} label={a.statusLabel} />
                        {a.waitingMin != null && <div className="muted small">waiting {a.waitingMin} min</div>}
                        {a.inTreatmentMin != null && <div className="muted small">{a.inTreatmentMin} min</div>}
                        {a.status === 'cancelled' && a.cancelReason && <div className="muted small">{a.cancelReason}</div>}
                      </td>
                      <td>
                        <div className="row-actions">
                          {a.actions.filter((x) => ACTION_LABEL[x]).map((x, i) => (
                            <button key={x} type="button" className={`btn sm${i === 0 && x !== 'no_show' ? ' primary' : ''}`} disabled={!!busy} onClick={() => act(a, x)}
                              aria-label={`${ACTION_LABEL[x]} ${a.patient.name}`}>
                              {busy === `${a.id}:${x}` ? '…' : ACTION_LABEL[x]}
                            </button>
                          ))}
                          {(a.visit || a.actions.includes('check_in')) && (a.visit?.signed && !a.visit.closed
                            ? <Link className="btn sm primary" to={to(`visits/${a.id}`)} aria-label={`Bill ${a.patient.name}`}>Bill</Link>
                            : <Link className="btn sm" to={to(`visits/${a.id}`)} aria-label={`Open visit: ${a.patient.name}`}>Visit</Link>)}
                          {a.actions.includes('rebook') && <Link className="btn sm" to={to(`appointments/new?patient=${a.patient.id}`)}>Rebook</Link>}
                          <RowMenu a={a} onCancel={setCancelling} />
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="desk-col">
          {data.newOnline?.length > 0 && (
            <section className="card desk-card" aria-labelledby="online-title">
              <div className="card-title-row"><h2 id="online-title">New online bookings</h2><span className="badge muted">{data.newOnline.length}</span></div>
              <ul className="record-list mt-8">
                {data.newOnline.map((b) => (
                  <li key={b.id}><span><Link to={to(`patients/${b.patientId}`)}>{b.patient}</Link> · {b.service}<span className="muted small"><br />{b.when}</span></span></li>
                ))}
              </ul>
            </section>
          )}
          {data.attention.length > 0 && (
            <section className="card desk-card" aria-labelledby="attention-title">
              <h2 id="attention-title">Needs attention</h2>
              {data.attention.map((x) => <p key={x.key} className="alert warn mt-8">{x.text}</p>)}
            </section>
          )}
          {data.waitlist && (
            <section className="card desk-card wl-card" aria-labelledby="waitlist-title">
              <div className="card-title-row">
                <span className="wl-head-ic" aria-hidden="true"><Icon name="clock" size={16} /></span>
                <h2 id="waitlist-title">Waiting list</h2>
                <span className={`badge ${data.waitlist.length ? 'warn' : 'muted'}`}>{data.waitlist.length}</span>
              </div>
              {data.waitlist.length ? (
                <ul className="wl-list">
                  {data.waitlist.map((w) => (
                    <li key={w.id} className={`wl-item ${w.offer ? 'offered' : ''}`}>
                      <span className="wl-avatar" aria-hidden="true">{initialsOf(w.patient)}</span>
                      <div className="wl-main">
                        <div className="wl-name">
                          {w.patientId ? <Link to={to(`patients/${w.patientId}`)}>{w.patient}</Link> : <b>{w.patient}</b>}
                          {w.offer
                            ? <span className="wl-chip ok"><Icon name="send" size={12} />Offered · {w.offer.minutesLeft} min left</span>
                            : w.offeredAt
                              ? <span className="wl-chip muted">Offer ended</span>
                              : <span className="wl-chip warn"><i aria-hidden="true" />Waiting {waitedFor(w.since)}</span>}
                        </div>
                        <span className="wl-meta">{w.service} · {w.practitioner}</span>
                        {w.offer && <span className="wl-meta ok"><Icon name="calendar" size={12} />{w.offer.when}</span>}
                      </div>
                      {data.canBook && (
                        <button type="button" className="btn sm wl-offer" onClick={() => offer(w)} aria-label={`Offer slot to ${w.patient}`}>
                          <Icon name="send" size={13} />Offer slot
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="wl-empty"><Icon name="check" size={16} /><span>No one is waiting.</span></div>
              )}
            </section>
          )}
          {data.followUps?.length > 0 && (
            <section className="card desk-card" aria-labelledby="fu-title">
              <div className="card-title-row"><h2 id="fu-title">Follow-ups to book</h2><span className="badge muted">{data.followUps.length}</span></div>
              <ul className="record-list mt-8">
                {data.followUps.map((f) => (
                  <li key={f.id}>
                    <span><Link to={to(`patients/${f.patientId}`)}>{f.patient}</Link> · {f.label}</span>
                    {data.canBook && (
                      <span className="row-actions">
                        <Link className="btn sm" to={to(`appointments/new?patient=${f.patientId}${f.serviceId ? `&service=${f.serviceId}` : ''}`)}>Book</Link>
                        <button type="button" className="btn sm" aria-label={`Remove follow-up for ${f.patient}`} onClick={() => dismiss(f)}>×</button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {data.canBook && <DeskNote initial={data.deskNote} />}
        </div>
      </div>
      {cancelling && (
        <CancelDialog
          appt={cancelling} reasons={data.cancelReasons} onClose={() => setCancelling(null)}
          onDone={(r) => { setMessage(`Cancelled ${cancelling.patient.name}, ${cancelling.time}.${r.depositOutcome === 'refunded' ? ' The deposit is refunded.' : r.depositOutcome === 'refund_pending' ? ' The deposit refund is waiting for approval in Refunds.' : ''}`); setCancelling(null); reload(); }}
        />
      )}
    </div>
  );
}
