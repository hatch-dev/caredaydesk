// The in-clinic visit (V01–V08): the patient strip with alerts, the 8-step bar, and the step's screen. Steps 1 and 8
// are here; consultation, plan and procedures in VisitClinical.jsx; invoice, payment and receipt in VisitBilling.jsx.
import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { AlertChips, StatusBadge, addDays, longDate } from '../desk/deskKit.jsx';
import { Consultation, Plan, Procedures } from './VisitClinical.jsx';
import { Invoice, Payment, Receipt } from './VisitBilling.jsx';
import { Failure, FieldError, NotForRole, moneyIn, useVisitAction } from './visitKit.jsx';

const DOB = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');

function StepBar({ steps, current, open, to }) {
  return (
    <nav aria-label="Visit steps" className="visit-steps">
      <ol>
        {steps.map((s) => (
          <li key={s.no} className={`${s.no === open ? 'open' : ''} ${s.done ? 'done' : ''} ${s.no === current ? 'current' : ''}`}>
            <Link to={to(s.no)} aria-current={s.no === open ? 'step' : undefined}>
              <span className="visit-step-no" aria-hidden="true">{s.done && !s.skipped ? <Icon name="check" size={13} /> : s.no}</span>
              <span className="visit-step-title">{s.title}{s.skipped && <span className="muted small"> · skipped</span>}</span>
            </Link>
          </li>
        ))}
      </ol>
    </nav>
  );
}

export default function Visit() {
  const { appointmentId, step } = useParams();
  const { to } = useClinic();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData(`/visits/${appointmentId}`);
  const location = useLocation();
  // Back from booking the next visit or filling a form: what happened there.
  const [notice, setNotice] = useState(location.state?.notice ?? null);
  // Bumped after each action so the open step starts again from what was saved.
  const [rev, setRev] = useState(0);
  useEffect(() => {
    if (location.state?.notice) navigate('.', { replace: true, state: null });
  }, [location.state, navigate]);
  const stepTo = useCallback((n) => to(`visits/${appointmentId}/${n}`), [to, appointmentId]);
  /** After an action: reload, say what happened, and go to `next` (a step number) if given. */
  const done = useCallback(async (message, next) => {
    await reload();
    setRev((n) => n + 1);
    setNotice(message ?? null);
    if (next) navigate(stepTo(next));
    window.scrollTo?.(0, 0);
  }, [reload, navigate, stepTo]);

  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const open = Math.min(8, Math.max(1, Number(step) || data.current));
  const { appointment: a, patient: p } = data;
  const props = { data, done, stepTo, money: moneyIn(data.currency) };
  const closedOff = ['cancelled', 'no_show'].includes(a.status);

  return (
    <div className="page desk-page visit-page">
      <section className="card visit-head">
        <div className="visit-who">
          <h1><Link to={to(`patients/${p.id}`)}>{p.name}</Link> <span className="record-line">{[p.patientNo, p.age != null ? `${p.age}${p.gender ? ` ${p.gender[0]}` : ''}` : null].filter(Boolean).join(' · ')}</span></h1>
          <p className="muted small">{a.when} · {a.service} · {a.practitioner}{a.rooms.length ? ` · ${a.rooms.join(', ')}` : ''}</p>
          <AlertChips alerts={p.alerts} />
        </div>
        <StatusBadge status={a.status} label={a.statusLabel} />
      </section>
      <StepBar steps={data.steps} current={data.current} open={open} to={stepTo} />
      {notice && <div className="alert success mt-16" role="status"><Icon name="check" size={16} /> {notice}</div>}
      <div className="mt-16" key={`${open}-${rev}`}>
        {closedOff ? <p className="alert info">This appointment is {a.statusLabel.toLowerCase()}.</p>
          : open === 1 ? <CheckIn {...props} />
            : !data.visit ? <p className="alert info">Check the patient in first. <Link to={stepTo(1)}>Go to check-in</Link></p>
              : open === 2 ? <Consultation {...props} />
                : open === 3 ? <Plan {...props} />
                  : open === 4 ? <Procedures {...props} />
                    : open === 5 ? <Invoice {...props} />
                      : open === 6 ? <Payment {...props} />
                        : open === 7 ? <Receipt {...props} />
                          : <FollowUp {...props} />}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- V01 check-in
function CheckIn({ data, done, stepTo }) {
  const { to } = useClinic();
  const { appointment: a, patient: p, visit } = data;
  const [confirmed, setConfirmed] = useState(!!visit?.identityConfirmed);
  const [roomId, setRoomId] = useState(a.roomId ?? '');
  const [note, setNote] = useState(a.note);
  const act = useVisitAction(a.id, null);
  const arrived = a.status !== 'confirmed';
  const submit = async (e) => {
    e.preventDefault();
    const r = await act.run('in', '/check-in', { identityConfirmed: confirmed, roomId: roomId || null, note });
    if (r) await done(arrived ? 'Saved.' : `${p.name} is checked in.`, arrived ? null : 2);
  };
  if (!data.can.checkIn) return <NotForRole what="checking patients in" />;
  if (!arrived && !a.isToday) return <p className="alert info">Only today’s appointments can be checked in. This one is on {longDate(a.date)}.</p>;
  const todo = data.checklist.filter((r) => r.state === 'missing').length;
  const STATE = { done: ['check', 'Done'], missing: ['alert', 'To do'], info: ['info', 'Note'] };
  const late = a.arrivedTime ? (a.lateMin > 5 ? `${a.lateMin} min late` : 'on time') : null;
  return (
    <form className="two-col visit-cols ci" onSubmit={submit} noValidate>
      <div className="desk-col">
        <section className="card rec-card" aria-labelledby="id-title">
          <CiHead id="id-title" icon="user" tone="blue" title="Confirm identity" sub="Ask the patient to tell you these, then tick below." />
          <dl className="ci-facts">
            <div className="ci-fact"><dt>Name</dt><dd>{p.name}</dd></div>
            <div className="ci-fact"><dt>Date of birth</dt><dd>{DOB(p.dateOfBirth)}{p.age != null && <span className="muted"> · {p.age} yrs</span>}</dd></div>
            <div className="ci-fact"><dt>Mobile</dt><dd>{p.mobile || '—'}</dd></div>
            {p.guardian && <div className="ci-fact"><dt>Guardian</dt><dd>{p.guardian.name}</dd></div>}
          </dl>
          <label className={`check ci-confirm${confirmed ? ' on' : ''}${act.errors.identityConfirmed ? ' invalid' : ''}`}>
            <input type="checkbox" checked={confirmed} onChange={(e) => { setConfirmed(e.target.checked); act.clear('identityConfirmed'); }} />
            <span className="title">The patient confirmed their name, date of birth and mobile</span>
          </label>
          <FieldError error={act.errors.identityConfirmed} />
        </section>
        <section className="card rec-card" aria-labelledby="before-title">
          <CiHead id="before-title" icon="clipboardCheck" tone="amber" title="Before the patient goes in"
            sub={!data.checklist.length ? 'Nothing to check.' : todo ? `${todo} still to do` : 'All done'} />
          {data.checklist.length > 0 && (
            <ul className="ci-list">
              {data.checklist.map((r) => (
                <li key={r.key} className={r.state}>
                  <span className={`ci-state ${r.state}`} aria-hidden="true"><Icon name={STATE[r.state]?.[0] ?? 'info'} size={15} /></span>
                  <span className="ci-text"><strong>{r.label}</strong> <span className="sr-only">· </span><span>{r.detail}</span></span>
                  {r.state === 'missing' && r.formId
                    ? <Link className="btn sm primary" to={to(`patients/${p.id}/forms/${r.formId}?visit=${a.id}`)}>Fill now</Link>
                    : <span className={`badge ${r.state === 'done' ? 'ok' : r.state === 'missing' ? 'warn' : 'muted'}`}>{STATE[r.state]?.[1] ?? 'Note'}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      <div className="desk-col">
        <section className="card rec-card ci-arrival" aria-labelledby="arrival-title">
          <CiHead id="arrival-title" icon="clock" tone="teal" title="Arrival" sub={arrived ? 'Checked in. You can still change the room or note.' : 'Choose the room, then check the patient in.'} />
          <dl className="ci-facts two">
            <div className="ci-fact"><dt>Booked for</dt><dd>{a.time}</dd></div>
            <div className="ci-fact"><dt>Arrived</dt><dd>{a.arrivedTime ? <>{a.arrivedTime} <span className={a.lateMin > 5 ? 'ci-late' : 'ci-ontime'}>{late}</span></> : <span className="muted">Not yet</span>}</dd></div>
            <div className="ci-fact wide"><dt>Practitioner</dt><dd>{a.practitioner}</dd></div>
          </dl>
          <div className="field mt-12">
            <label htmlFor="room">Room</label>
            <select id="room" className="input" value={roomId} onChange={(e) => setRoomId(e.target.value)}>
              <option value="">No room</option>
              {data.rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            <FieldError error={act.errors.roomId} />
          </div>
          <div className="field">
            <label htmlFor="desk-note">Note for the practitioner <span className="muted">(optional)</span></label>
            <textarea id="desk-note" className="textarea" rows={3} maxLength={300} placeholder="e.g. Nervous about needles, came with a family member" value={note} onChange={(e) => setNote(e.target.value)} />
            <FieldError error={act.errors.note} />
          </div>
          <Failure failure={act.failure} />
          {arrived ? (
            <div className="ci-actions">
              <Link className="btn primary block" to={stepTo(2)}>Next: consultation <Icon name="arrow" size={16} /></Link>
              <button type="submit" className="btn block" disabled={!!act.busy}>{act.busy ? 'Saving…' : 'Save'}</button>
            </div>
          ) : (
            <div className="ci-actions">
              <button type="submit" className="btn primary block" disabled={!!act.busy}><Icon name="check" size={16} /> {act.busy ? 'Saving…' : 'Check in: mark Arrived'}</button>
              {!confirmed && <p className="muted small ci-hint">Tick the identity check first.</p>}
            </div>
          )}
        </section>
      </div>
    </form>
  );
}

function CiHead({ id, icon, tone, title, sub }) {
  return (
    <div className="rec-card-head">
      <span className={`pt-ic ${tone}`} aria-hidden="true"><Icon name={icon} size={16} /></span>
      <div className="rec-card-title">
        <h2 id={id}>{title}</h2>
        {sub && <p className="muted small">{sub}</p>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- V08 follow-up
function FollowUp({ data, done, money }) {
  const { to } = useClinic();
  const { appointment: a, patient: p, visit, followUp: f, invoice } = data;
  const next = f?.nextItem;
  const [kind, setKind] = useState(visit.followUp?.kind ?? (f?.upcoming ? 'booked' : next ? 'remind' : 'none'));
  const [remindOn, setRemindOn] = useState(next?.plannedOn && next.plannedOn > a.date ? next.plannedOn : addDays(a.date, 180));
  const act = useVisitAction(a.id, null);
  if (!data.can.desk) return <NotForRole what="booking follow-ups" />;
  if (!visit.signedAt) return <p className="alert info">The practitioner hasn’t signed off the procedures yet.</p>;
  const book = new URLSearchParams({ patient: p.id, back: `visits/${a.id}/8` });
  if (next?.serviceId) book.set('service', next.serviceId);
  if (next?.practitionerId) book.set('practitioner', next.practitionerId);
  const save = async (e) => {
    e.preventDefault();
    const r = await act.run('close', '/close', { kind, remindOn, planItemId: next?.id ?? null });
    if (r) await done('The visit is closed.');
  };
  const closed = visit.closedAt;
  const KIND = { booked: 'Next visit booked', remind: 'Reminder to book later', none: 'No follow-up needed' };
  return (
    <div className="two-col visit-cols">
      <section className="card desk-card" aria-labelledby="fu-title">
        <h2 id="fu-title">Follow-up</h2>
        {closed ? (
          <p className="mt-8">{KIND[visit.followUp?.kind]}{visit.followUp?.kind === 'remind' && f?.recall ? `: ${f.recall.label}, from ${longDate(f.recall.remindOn)} (listed in Today’s follow-ups to book)` : ''}.
            {visit.followUp?.kind === 'booked' && f?.upcoming ? ` ${f.upcoming.when}, ${f.upcoming.service}.` : ''}</p>
        ) : (
          <form onSubmit={save} noValidate>
            {next && <p className="muted small mt-8">Next in the treatment plan: <strong>{next.name}</strong>{next.plannedOn ? `, planned ${longDate(next.plannedOn)}` : ''}</p>}
            <fieldset className="plain-fieldset mt-12">
              <legend className="field-legend">What happens next</legend>
              <label className="check"><input type="radio" name="fu" checked={kind === 'booked'} onChange={() => setKind('booked')} />
                <span className="title">Book the next visit now</span></label>
              {kind === 'booked' && (
                <div className="fu-detail">
                  {f?.upcoming ? <p>Booked: {f.upcoming.when}, {f.upcoming.service} with {f.upcoming.practitioner}.</p> : <p className="muted small">Not booked yet.</p>}
                  <Link className="btn sm mt-8" to={to(`appointments/new?${book}`)}>{f?.upcoming ? 'Book another' : 'Book next visit'}</Link>
                </div>
              )}
              <label className="check"><input type="radio" name="fu" checked={kind === 'remind'} onChange={() => setKind('remind')} />
                <span className="title">Remind to book later</span></label>
              {kind === 'remind' && (
                <div className="fu-detail field">
                  <label htmlFor="remind-on">List in “Follow-ups to book” from</label>
                  <input id="remind-on" type="date" className="input" value={remindOn} onChange={(e) => { setRemindOn(e.target.value); act.clear('remindOn'); }} />
                  <FieldError error={act.errors.remindOn} />
                </div>
              )}
              <label className="check"><input type="radio" name="fu" checked={kind === 'none'} onChange={() => setKind('none')} />
                <span className="title">No follow-up needed</span></label>
            </fieldset>
            <FieldError error={act.errors.kind} />
            <Failure failure={act.failure} />
            <button type="submit" className="btn primary mt-16" disabled={!!act.busy}>{act.busy ? 'Saving…' : 'Save and close visit'}</button>
          </form>
        )}
      </section>
      <section className="card desk-card" aria-labelledby="sum-title">
        <h2 id="sum-title">Visit summary</h2>
        <dl className="kv left mt-8">
          <dt>Signed</dt><dd>{new Date(visit.signedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</dd>
          {invoice && <><dt>Invoice</dt><dd>{invoice.number ?? 'Draft'} · {money(invoice.total)} · {invoice.status === 'draft' ? 'not issued' : invoice.paymentStateLabel}</dd></>}
          {invoice && invoice.balance > 0 && invoice.status !== 'draft' && <><dt>Balance due</dt><dd>{money(invoice.balance)}</dd></>}
          {invoice?.receipts.length > 0 && <><dt>Receipts</dt><dd>{invoice.receipts.map((r) => r.number).join(', ')}</dd></>}
        </dl>
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- V00 the map
const MAP = [
  ['Check-in', 'Reception', 'Arrived', 'Identity, alerts, intake, consent, room', 'user'],
  ['Consultation & charting', 'Practitioner', 'In treatment', 'History, vitals, assessment, notes, diagnosis', 'stethoscope'],
  ['Treatment plan', 'Practitioner', 'Plan proposed → accepted', 'Stages, estimate, patient’s acceptance', 'clipboard'],
  ['Procedures completed', 'Practitioner', 'Completed', 'What was done today; signing locks the notes', 'clipboardCheck'],
  ['Invoice', 'Reception', 'Invoice issued', 'Items from step 4, discount, tax, deposit applied', 'receipt'],
  ['Payment / part-payment', 'Reception', 'Partly paid or paid', 'Several methods; the rest stays on account', 'card'],
  ['Receipt', 'Reception', 'Receipt issued', 'Print, SMS or email; balance shown', 'send'],
  ['Follow-up', 'Reception', 'Visit closed', 'Next visit booked, reminder set, or none needed', 'calendarCheck'],
];
export function VisitMap() {
  const { to } = useClinic();
  return (
    <div className="page desk-page pk-page">
      <div className="page-head">
        <div>
          <h1>In-clinic visit</h1>
          <p className="sub">Every visit moves through these eight steps. Open a visit from <Link to={to('today')}>Today</Link> or the <Link to={to('calendar')}>Calendar</Link>; the same step bar shows where it is.</p>
        </div>
      </div>
      <ol className="visit-map">
        {MAP.map(([title, who, status, what, icon], i) => (
          <li key={title} className={`card vm-step ${who.toLowerCase()}`}>
            <span className="vm-top">
              <span className="vm-no">{i + 1}</span>
              <span className="vm-ic" aria-hidden="true"><Icon name={icon} size={18} /></span>
              <span className={`vm-who ${who.toLowerCase()}`}>{who}</span>
            </span>
            <strong>{title}</strong>
            <span className="muted small">{what}</span>
            <span className="vm-status"><Icon name="check" size={13} /> {status}</span>
          </li>
        ))}
      </ol>
      <section className="card desk-card mt-16 vm-notes" aria-label="Good to know">
        <span className="side-ic blue" aria-hidden="true"><Icon name="info" size={16} /></span>
        <ul>
          <li>No plan needed: the practitioner goes from step 2 to step 4.</li>
          <li>Nothing done but a consultation: step 4 records the consultation, so the invoice still comes from what was done.</li>
          <li>Signing at step 4 puts the visit on the desk’s list to bill (the Bill button in Today).</li>
        </ul>
      </section>
    </div>
  );
}
