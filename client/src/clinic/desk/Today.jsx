// R01 Today: the day's counts, the live queue (check in, send in, complete, no-show, cancel, reschedule), what needs
// attention, the waiting list and a note for everyone at the desk. Refreshes every minute.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { AlertChips, StatusBadge, formatMoney } from './deskKit.jsx';
import QueueScreenDialog from './QueueScreenDialog.jsx';
import RunningLate from './RunningLate.jsx';

const initialsOf = (name = '') => name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('') || '?';
/** "today", "1 day", "5 days": how long someone has been on the waiting list. */
const waitedFor = (since) => {
  const days = Math.floor((Date.now() - new Date(since).getTime()) / 86_400_000);
  return days <= 0 ? 'since today' : `${days} day${days === 1 ? '' : 's'}`;
};

const ACTION_LABEL = { check_in: 'Check in', send_in: 'Send in', complete: 'Complete', no_show: 'No-show' };
const DONE = { check_in: 'checked in', send_in: 'sent in', complete: 'completed', no_show: 'marked no-show', undo_check_in: 'check-in undone, back to scheduled', undo_no_show: 'no-show undone, back to scheduled', leave: 'left without being seen' };
// Each count is also the queue's filter: click one to see only those, click it again for everyone.
const STATUSES = [
  ['confirmed', 'Scheduled', 'calendar'], ['arrived', 'Arrived', 'users'], ['in_treatment', 'In treatment', 'stethoscope'],
  ['completed', 'Completed', 'check'], ['no_show', 'No-show', 'alert'], ['cancelled', 'Cancelled', 'close'],
];

/** The clinic's time now as "HH:MM", for the "Now" line in the queue. */
const clockIn = (timeZone) => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: timeZone || undefined }).format(new Date());

/** A card in the side column: an icon tile, the title and a count. */
function SideCard({ id, icon, tone, title, count, countTone = 'muted', children }) {
  return (
    <section className="card desk-card side-card" aria-labelledby={id}>
      <div className="side-card-head">
        <span className={`side-ic ${tone}`} aria-hidden="true"><Icon name={icon} size={16} /></span>
        <h2 id={id}>{title}</h2>
        {count != null && <span className={`badge ${countTone}`}>{count}</span>}
      </div>
      {children}
    </section>
  );
}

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
      <p className="muted">{appt.service} with {appt.practitioner}. A paid deposit goes to Refunds for approval, unless the patient cancels late.</p>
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

/** The desk's note on a booking, for whoever sees the patient. */
export function NoteDialog({ appt, onClose, onDone }) {
  const { api } = useClinic();
  const [note, setNote] = useState(appt.note ?? '');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/appointments/${appt.id}/note`, { method: 'PUT', body: { note } });
      onDone();
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal title={`Note for ${appt.patient?.name ?? 'this appointment'}, ${appt.time}`} onClose={onClose}
      actions={(
        <>
          <button type="button" className="btn" onClick={onClose}>Close</button>
          <button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save note'}</button>
        </>
      )}
    >
      <div className="field">
        <label htmlFor="appt-note">Note</label>
        <textarea id="appt-note" className="textarea" rows={3} maxLength={300} autoFocus value={note} placeholder="e.g. Nervous about needles, came with a family member" onChange={(e) => setNote(e.target.value)} />
        <span className="hint">The desk and the practitioner see it. The patient doesn’t.</span>
      </div>
      <ErrorBox error={error} />
    </Modal>
  );
}

/** The ⋯ menu of a queue row: reschedule and cancel, or once here: undo the check-in, or they left. */
function RowMenu({ a, onCancel, onAct, onNote }) {
  const { to } = useClinic();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const pop = useRef(null);
  // Placed on the window, not in the table, which would cut it off; above the button when there is no room below.
  useLayoutEffect(() => {
    if (!open || !pop.current) return;
    const at = ref.current.getBoundingClientRect();
    const { offsetWidth: w, offsetHeight: h } = pop.current;
    const below = at.bottom + 4 + h <= window.innerHeight - 8;
    pop.current.style.top = `${below ? at.bottom + 4 : Math.max(8, at.top - 4 - h)}px`;
    pop.current.style.left = `${Math.max(8, at.right - w)}px`;
  }, [open]);
  useEffect(() => {
    if (!open) return undefined;
    const shut = () => setOpen(false);
    const close = (e) => ref.current && !ref.current.contains(e.target) && shut();
    const key = (e) => e.key === 'Escape' && shut();
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', key);
    window.addEventListener('scroll', shut, true);
    window.addEventListener('resize', shut);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', key);
      window.removeEventListener('scroll', shut, true);
      window.removeEventListener('resize', shut);
    };
  }, [open]);
  const items = [
    a.actions.includes('reschedule') && <Link key="r" role="menuitem" to={to(`appointments/new?reschedule=${a.id}`)}>Reschedule</Link>,
    a.actions.includes('cancel') && <button key="c" role="menuitem" type="button" onClick={() => { setOpen(false); onCancel(a); }}>Cancel…</button>,
    a.actions.includes('undo_check_in') && <button key="u" role="menuitem" type="button" onClick={() => { setOpen(false); onAct(a, 'undo_check_in'); }}>Undo check-in</button>,
    a.actions.includes('leave') && <button key="l" role="menuitem" type="button" onClick={() => { setOpen(false); onAct(a, 'leave'); }}>Left without being seen</button>,
    a.actions.includes('undo_no_show') && <button key="n" role="menuitem" type="button" onClick={() => { setOpen(false); onAct(a, 'undo_no_show'); }}>Undo no-show</button>,
    a.canNote && <button key="note" role="menuitem" type="button" onClick={() => { setOpen(false); onNote(a); }}>{a.note ? 'Edit note' : 'Add note'}</button>,
  ].filter(Boolean);
  if (!items.length) return null;
  return (
    <div className="row-menu" ref={ref}>
      <button type="button" className="btn sm" aria-label={`More for ${a.patient?.name}`} aria-expanded={open} onClick={() => setOpen(!open)}>⋯</button>
      {open && <div className="row-menu-pop" role="menu" ref={pop}>{items}</div>}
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
    <section className="card desk-card side-card">
      <div className="side-card-head">
        <span className="side-ic violet" aria-hidden="true"><Icon name="edit" size={16} /></span>
        <label htmlFor="desk-note" className="side-card-title">Quick note for the desk</label>
      </div>
      <textarea id="desk-note" className="textarea" rows={2} maxLength={300} value={text} placeholder="e.g. Dr. Rao running 10 min late" onChange={(e) => { setText(e.target.value.replace(/^\s+/, '')); setMsg(null); }} onBlur={save} />
      <p className="muted small mt-4" role="status">{msg ?? 'Everyone at the desk sees it. Saved when you click away.'}</p>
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
  const [cancelling, setCancelling] = useState(null);
  const [noting, setNoting] = useState(null);
  const [screen, setScreen] = useState(false);
  const [late, setLate] = useState(false);
  const [busy, setBusy] = useState(null);
  const [message, setMessage] = useState(location.state?.notice ?? null);
  const [failure, setFailure] = useState(null);
  useEffect(() => {
    if (location.state?.notice) navigate('.', { replace: true, state: null });
  }, [location.state, navigate]);
  useEffect(() => {
    const t = setInterval(() => reload({ background: true }), 60_000);
    return () => clearInterval(t);
  }, [reload]);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;

  const act = async (a, action) => {
    setBusy(`${a.id}:${action}`);
    setFailure(null);
    try {
      const r = await api(`/appointments/${a.id}/status`, { method: 'POST', body: { action } });
      setMessage(`${a.patient.name}: ${DONE[action]}${r.token ? `, number ${r.token}` : ''}.${r.depositOutcome === 'refund_pending' ? ' The deposit refund is waiting for approval in Refunds.' : ''}`);
      await reload();
    } catch (err) {
      setFailure(err);
    } finally {
      setBusy(null);
    }
  };
  /** Called from the waiting room: the queue shows when, so nobody calls twice. */
  const call = async (a) => {
    setBusy(`${a.id}:call`);
    setFailure(null);
    try {
      await api(`/appointments/${a.id}/call`, { method: 'POST' });
      setMessage(`${a.token != null ? `Number ${a.token}, ` : ''}${a.patient.name}: called.`);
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
      setMessage(r.later ? `${w.patient} will be offered ${r.when} when quiet hours end (${r.later}).` : `Offered ${w.patient} ${r.when} by ${r.sent.join(' and ')}.`);
      await reload();
    } catch (err) {
      setFailure(err);
    }
  };

  const unlist = async (w) => {
    setFailure(null);
    try {
      await api(`/waitlist/${w.id}`, { method: 'DELETE' });
      setMessage(`${w.patient} is off the waiting list.`);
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
  // Cancelled ones only show when their count is picked.
  const rows = data.queue.filter((a) => (status ? a.status === status : a.status !== 'cancelled') && (!who || a.practitionerId === who));
  const statusLabel = STATUSES.find(([k]) => k === status)?.[1];
  const withRooms = rows.some((a) => a.rooms.length);
  // The "Now" line goes before the first appointment still to come.
  const now = clockIn(meta.timezone);
  const nowAt = rows.findIndex((a) => a.time > now);
  const nowRow = (
    <tr key="now" className="queue-now" aria-hidden="true">
      <td colSpan={4}><span className="queue-now-line"><b>Now · {now}</b></span></td>
    </tr>
  );
  const Head = embedded ? 'h2' : 'h1';
  return (
    <div className={`page today-page${embedded ? ' embedded' : ''}`}>
      {screen && <QueueScreenDialog onClose={() => setScreen(false)} />}
      {late && <RunningLate practitionerId={who} onClose={() => setLate(false)} onDone={(m) => { setLate(false); setMessage(m); }} />}
      <div className={embedded ? 'today-head' : 'page-head'}>
        <div>
          <Head>Today</Head>
          <p className="muted">{data.dateLabel} · live queue{data.practitioners.length === 1 ? ` for ${data.practitioners[0].name}` : ' for all practitioners'}</p>
        </div>
        <div className="head-actions">
          {data.canRegister && <Link to={to('patients/new')} className="btn">Register patient</Link>}
          {data.canSqueeze && <Link to={to('urgent')} className="btn">+ Urgent visit</Link>}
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

      <div className="today-stats" role="group" aria-label="Show in the queue">
        {STATUSES.map(([k, label, icon]) => (
          <button key={k} type="button" className={`today-stat tone-${k}${status === k ? ' on' : ''}`} aria-pressed={status === k} onClick={() => setStatus(status === k ? '' : k)}>
            <span className="today-stat-top"><span className="label">{label}</span><span className="today-stat-ic" aria-hidden="true"><Icon name={icon} size={15} /></span></span>
            <span className="value">{data.counts[k]}</span>
          </button>
        ))}
      </div>

      <div className="two-col today-cols mt-16">
        <section className="card" aria-labelledby="queue-title">
          <div className="card-title-row queue-head">
            <h2 id="queue-title">Queue <span className="queue-count">{rows.length}</span></h2>
            <div className="queue-filters">
              {data.canBook && data.counts.confirmed > 0 && <button type="button" className="btn sm" onClick={() => setLate(true)}><Icon name="clock" size={15} />Running late</button>}
              {data.canScreen && <button type="button" className="btn sm" onClick={() => setScreen(true)}><Icon name="screen" size={15} />Waiting-room screens</button>}
              {status && (
                <button type="button" className="queue-chip" onClick={() => setStatus('')} aria-label={`Showing ${statusLabel} only. Show everyone`}>
                  {statusLabel} only <Icon name="close" size={13} />
                </button>
              )}
              {data.practitioners.length > 1 && (
                <select className="input sm" aria-label="Practitioner" value={who} onChange={(e) => setWho(e.target.value)}>
                  <option value="">All practitioners</option>
                  {data.practitioners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              )}
            </div>
          </div>
          {rows.length === 0 ? (
            <div className="queue-empty">
              <span className="queue-empty-ic" aria-hidden="true"><Icon name="calendar" size={22} /></span>
              <p>{data.queue.length ? `No ${statusLabel ? statusLabel.toLowerCase() : ''} appointments${who ? ' for this practitioner' : ''}.`.replace('  ', ' ') : 'No appointments today yet.'}</p>
              {!data.queue.length && data.canBook && <Link to={to('appointments/new')} className="btn primary sm">+ Book appointment</Link>}
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table queue-table">
                <thead><tr><th scope="col">Time</th><th scope="col">Patient</th><th scope="col">Service</th><th scope="col">Status</th></tr></thead>
                <tbody>
                  {rows.flatMap((a, i) => [
                    ...(i === nowAt && !status ? [nowRow] : []),
                    <tr key={a.id} className={`queue-row is-${a.status}`}>
                      <td className="queue-time">
                        <b>{a.time}</b>
                        {a.urgent && <span className="badge error">Urgent</span>}
                        {a.walkIn && <span className="badge muted">Walk-in</span>}
                        {a.token != null && <span className="badge info" title="Queue number">No. {a.token}</span>}
                      </td>
                      <td>
                        <div className="queue-patient">
                          <span className={`queue-avatar tone-${a.status}`} aria-hidden="true">{initialsOf(a.patient.name)}</span>
                          <div className="queue-patient-main">
                            <Link to={to(`patients/${a.patient.id}`)} className="name">{a.patient.name}</Link>
                            <div className="muted small">{[a.patient.patientNo, a.patient.minor ? 'minor' : null, a.deposit?.status === 'paid' ? `deposit ${money(a.deposit.amount)}` : null].filter(Boolean).join(' · ')}</div>
                            <AlertChips alerts={a.patient.alerts} />
                            {a.due > 0 && <div className="small due-line">Due {money(a.due)}</div>}
                            {a.reason && <div className={`small ${/^Danger signs/.test(a.reason) ? 'due-line' : 'muted'}`}>Reason: {a.reason}</div>}
                            {a.note && <div className="muted small">Note: {a.note}</div>}
                            {a.formsDue > 0 && <div className="small"><Link to={to(`patients/${a.patient.id}?tab=documents`)}>{a.formsDue === 1 ? '1 form' : `${a.formsDue} forms`} to fill in</Link></div>}
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className="queue-service">{a.service}</div>
                        <div className="muted small">with {a.practitioner}{withRooms && a.rooms.length ? ` · ${a.rooms.join(', ')}` : ''}</div>
                        {a.series && <div className="muted small">{a.series}</div>}
                      </td>
                      <td className="queue-status">
                        {/* Where they are, then what to do next. */}
                        <div className="queue-status-line">
                          <StatusBadge status={a.status} label={a.statusLabel} />
                          {a.ready && <span className="badge ok">Ready</span>}
                          {a.said && <span className={`badge ${a.said.status === 'here' ? 'ok' : 'warn'}`} title={`Said in the portal at ${a.said.time}`}>{a.said.status === 'here' ? 'Says they’re here' : `Running ${a.said.minutes} min late`}</span>}
                          {a.waitingMin != null && <span className="muted small">waiting {a.waitingMin} min{a.calledAt ? ` · called ${a.calledAt}` : ''}</span>}
                          {a.inTreatmentMin != null && <span className="muted small">{a.inTreatmentMin} min</span>}
                        </div>
                        {a.status === 'cancelled' && a.cancelReason && <div className="muted small mt-4">{a.cancelReason}</div>}
                        <div className="row-actions queue-actions">
                          {a.actions.filter((x) => ACTION_LABEL[x]).map((x, j) => (
                            <button key={x} type="button" className={`btn sm${j === 0 && x !== 'no_show' ? ' primary' : ''}`} disabled={!!busy} onClick={() => act(a, x)}
                              aria-label={`${ACTION_LABEL[x]} ${a.patient.name}`}>
                              {busy === `${a.id}:${x}` ? '…' : ACTION_LABEL[x]}
                            </button>
                          ))}
                          {a.status === 'arrived' && a.actions.length > 0 && <button type="button" className="btn sm" disabled={!!busy} onClick={() => call(a)} aria-label={`Call ${a.patient.name}`}>{busy === `${a.id}:call` ? '…' : a.calledAt ? 'Call again' : 'Call'}</button>}
                          {!data.clinicalRecords && a.status === 'completed' && data.canBill && <Link className="btn sm" to={to(`patients/${a.patient.id}/invoice`)} aria-label={`Bill ${a.patient.name}`}>Bill</Link>}
                          {data.clinicalRecords && (a.visit || a.actions.includes('check_in')) && (a.visit?.signed && !a.visit.closed
                            ? <Link className="btn sm primary" to={to(`visits/${a.id}`)} aria-label={`Bill ${a.patient.name}`}>Bill</Link>
                            : <Link className="btn sm" to={to(`visits/${a.id}`)} aria-label={`Open visit: ${a.patient.name}`}>Visit</Link>)}
                          {a.actions.includes('rebook') && <Link className="btn sm" to={to(`appointments/new?patient=${a.patient.id}`)}>Rebook</Link>}
                          <RowMenu a={a} onCancel={setCancelling} onAct={act} onNote={setNoting} />
                        </div>
                      </td>
                    </tr>,
                  ])}
                  {nowAt === -1 && !status && nowRow}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="desk-col">
          {data.urgent?.length > 0 && (
            <SideCard id="urgent-title" icon="siren" tone="red" title="Urgent requests" count={data.urgent.length} countTone="error">
              <ul className="side-list">
                {data.urgent.map((r) => (
                  <li key={r.id} className="urgent-item">
                    <span className="side-main">
                      <b>{r.name}</b>
                      <span className="side-meta">{r.problem} · pain {r.pain}/10 · waiting {r.waitingMin} min</span>
                      {r.flags.length > 0 && <span className="badge error">Danger sign</span>}
                      <span className={`side-meta${r.overdue ? ' late' : ''}`}>{r.status === 'called' ? `Called at ${r.calledAt}` : `Call back ${r.callBy}${r.overdue ? ' · overdue' : ''}`}</span>
                    </span>
                    <Link className="btn sm primary" to={to(`urgent?request=${r.id}`)} aria-label={`Handle the request of ${r.name}`}>Handle</Link>
                  </li>
                ))}
              </ul>
            </SideCard>
          )}
          {data.newOnline?.length > 0 && (
            <SideCard id="online-title" icon="globe" tone="blue" title="New online bookings" count={data.newOnline.length} countTone="info">
              <ul className="side-list">
                {data.newOnline.map((b) => (
                  <li key={b.id}>
                    <span className="side-avatar" aria-hidden="true">{initialsOf(b.patient)}</span>
                    <span className="side-main">
                      <Link to={to(`patients/${b.patientId}`)}>{b.patient}</Link>
                      <span className="side-meta">{b.service} · {b.when}</span>
                    </span>
                  </li>
                ))}
              </ul>
            </SideCard>
          )}
          {data.attention.length > 0 && (
            <SideCard id="attention-title" icon="alert" tone="red" title="Needs attention" count={data.attention.length} countTone="error">
              {data.attention.map((x) => <p key={x.key} className="alert warn mt-8">{x.text}</p>)}
            </SideCard>
          )}
          {data.waitlist && (
            <SideCard id="waitlist-title" icon="clock" tone="amber" title="Waiting list" count={data.waitlistTotal} countTone={data.waitlist.length ? 'warn' : 'muted'}>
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
                        <span className="wl-meta">{w.service}</span>
                        <span className="wl-meta">{w.practitioner}</span>
                        {w.mobile && <a className="wl-meta wl-tel" href={`tel:${w.mobile.replace(/[^+0-9]/g, '')}`}>{w.mobile}</a>}
                        {w.offer && <span className="wl-meta ok"><Icon name="calendar" size={12} />{w.offer.when}</span>}
                        {data.canBook && (
                          <button type="button" className="btn sm wl-offer" onClick={() => offer(w)} aria-label={`Offer slot to ${w.patient}`}>
                            <Icon name="send" size={13} />Offer slot
                          </button>
                        )}
                      </div>
                      {data.canBook && <button type="button" className="btn sm ghost icon-only wl-remove" aria-label={`Take ${w.patient} off the waiting list`} title="Take off the list" onClick={() => unlist(w)}><Icon name="close" size={15} /></button>}
                    </li>
                  ))}
                </ul>
              ) : (
                <div className="wl-empty"><Icon name="check" size={16} /><span>No one is waiting.</span></div>
              )}
            </SideCard>
          )}
          {data.followUps?.length > 0 && (
            <SideCard id="fu-title" icon="calendarCheck" tone="teal" title="Follow-ups to book" count={data.followUps.length}>
              <ul className="side-list">
                {data.followUps.map((f) => (
                  <li key={f.id}>
                    <span className="side-avatar" aria-hidden="true">{initialsOf(f.patient)}</span>
                    <span className="side-main">
                      <Link to={to(`patients/${f.patientId}`)}>{f.patient}</Link>
                      <span className="side-meta">{f.label}</span>
                    </span>
                    {data.canBook && (
                      <span className="row-actions">
                        <Link className="btn sm" to={to(`appointments/new?patient=${f.patientId}${f.serviceId ? `&service=${f.serviceId}` : ''}`)}>Book</Link>
                        <button type="button" className="btn sm" aria-label={`Remove follow-up for ${f.patient}`} onClick={() => dismiss(f)}>×</button>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </SideCard>
          )}
          {data.canBook && <DeskNote initial={data.deskNote} />}
        </div>
      </div>
      {noting && <NoteDialog appt={noting} onClose={() => setNoting(null)} onDone={() => { setNoting(null); setMessage(`Note saved for ${noting.patient.name}.`); reload(); }} />}
      {cancelling && (
        <CancelDialog
          appt={cancelling} reasons={data.cancelReasons} onClose={() => setCancelling(null)}
          onDone={(r) => { setMessage(`Cancelled ${cancelling.patient.name}, ${cancelling.time}.${r.depositOutcome === 'refunded' ? ' The deposit is refunded.' : r.depositOutcome === 'refund_pending' ? ' The deposit refund is waiting for approval in Refunds.' : ''}`); setCancelling(null); reload(); }}
        />
      )}
    </div>
  );
}
