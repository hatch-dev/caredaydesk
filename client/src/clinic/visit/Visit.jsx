// The in-clinic visit (V01–V08): the patient strip with alerts, the 8-step bar, and the step's screen. Steps 1 and 8
// are here; consultation, plan and procedures in VisitClinical.jsx; invoice, payment and receipt in VisitBilling.jsx.
import { useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { AlertChips, StatusBadge, addDays, longDate } from '../desk/deskKit.jsx';
import { SignedForm } from '../desk/PatientRecord.jsx';
import { Consultation, Plan, Procedures } from './VisitClinical.jsx';
import { Invoice, Payment, Receipt } from './VisitBilling.jsx';
import { CardTitle, Failure, FieldError, NotForRole, moneyIn, useVisitAction } from './visitKit.jsx';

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
  const at = Number(step) || null;
  // What just happened (here, or while booking the next visit or filling a form). It belongs to one step and goes when
  // another is opened.
  const [notice, setNotice] = useState(location.state?.notice ? { text: location.state.notice, at } : null);
  useEffect(() => setNotice((x) => (x && x.at !== at ? null : x)), [at]);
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
    setNotice(message ? { text: message, at: next ?? at } : null);
    if (next) navigate(stepTo(next));
    window.scrollTo?.(0, 0);
  }, [reload, navigate, stepTo, at]);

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
      {notice && notice.at === at && <div className="alert success mt-16" role="status"><Icon name="check" size={16} /> {notice.text}</div>}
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
  const [viewing, setViewing] = useState(null); // a form on file, opened to read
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
          <CardTitle id="id-title" icon="user" tone="blue" title="Confirm identity" sub="Ask the patient to tell you these, then tick below." />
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
          <CardTitle id="before-title" icon="clipboardCheck" tone="amber" title="Before the patient goes in"
            sub={!data.checklist.length ? 'Nothing to check.' : todo ? `${todo} still to do` : 'All done'} />
          {data.checklist.length > 0 && (
            <ul className="ci-list">
              {data.checklist.map((r) => (
                <li key={r.key} className={r.state}>
                  <span className={`ci-state ${r.state}`} aria-hidden="true"><Icon name={STATE[r.state]?.[0] ?? 'info'} size={15} /></span>
                  <span className="ci-text"><strong>{r.label}</strong> <span className="sr-only">· </span><span>{r.detail}</span></span>
                  {r.responseId && <button type="button" className="btn sm" onClick={() => setViewing(r.responseId)} aria-label={`View ${r.label}`}>View</button>}
                  {r.state === 'missing' && r.formId
                    ? <Link className="btn sm primary" to={to(`patients/${p.id}/forms/${r.formId}?visit=${a.id}`)}>Fill now</Link>
                    : <span className={`badge ${r.state === 'done' ? 'ok' : r.state === 'missing' ? 'warn' : 'muted'}`}>{STATE[r.state]?.[1] ?? 'Note'}</span>}
                </li>
              ))}
            </ul>
          )}
          {viewing && <SignedForm patientId={p.id} id={viewing} onClose={() => setViewing(null)} />}
        </section>
      </div>
      <div className="desk-col">
        <section className="card rec-card ci-arrival" aria-labelledby="arrival-title">
          <CardTitle id="arrival-title" icon="clock" tone="teal" title="Arrival" sub={arrived ? 'Checked in. You can still change the room or note.' : 'Choose the room, then check the patient in.'} />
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
  const OPTIONS = [
    ['booked', 'calendar', 'Book the next visit now', 'Book it while the patient is still here'],
    ['remind', 'bell', 'Remind to book later', 'Listed in Today’s “Follow-ups to book” from the date you choose'],
    ['none', 'check', 'No follow-up needed', 'The visit closes with nothing more to do'],
  ];
  const QUICK = [['1 week', 7], ['1 month', 30], ['3 months', 91], ['6 months', 182]];
  const fmt = (iso) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const summary = [
    { ok: true, label: 'Notes signed', value: fmt(visit.signedAt) },
    invoice && { ok: invoice.status !== 'draft', label: 'Invoice', value: `${invoice.number ?? 'Draft'} · ${money(invoice.total)} · ${invoice.status === 'draft' ? 'not issued' : invoice.paymentStateLabel}` },
    invoice && invoice.status !== 'draft' && { ok: invoice.balance <= 0, warn: invoice.balance > 0, label: 'Balance due', value: invoice.balance > 0 ? `${money(invoice.balance)} on the patient’s account` : 'Nothing owed' },
    invoice?.receipts.length > 0 && { ok: true, label: invoice.receipts.length > 1 ? 'Receipts' : 'Receipt', value: invoice.receipts.map((r) => r.number).join(', ') },
    !invoice && { ok: true, label: 'Invoice', value: 'Nothing to bill' },
  ].filter(Boolean);

  return (
    <div className="two-col visit-cols fu">
      <section className="card rec-card" aria-labelledby="fu-title">
        <CardTitle id="fu-title" icon="calendarCheck" tone="teal" title="Follow-up"
          sub={closed ? 'The visit is closed' : 'Choose what happens next, then close the visit'} />
        {closed ? (
          <div className="fu-closed">
            <span className="ci-state done" aria-hidden="true"><Icon name="check" size={16} /></span>
            <div>
              <strong>{KIND[visit.followUp?.kind] ?? 'Visit closed'}</strong>
              <span className="muted small">
                {visit.followUp?.kind === 'remind' && f?.recall ? `${f.recall.label}, from ${longDate(f.recall.remindOn)}. Listed in Today’s follow-ups to book.` : ''}
                {visit.followUp?.kind === 'booked' && f?.upcoming ? `${f.upcoming.when}, ${f.upcoming.service}.` : ''}
                {visit.followUp?.kind === 'none' ? 'Nothing more to do for this visit.' : ''}
              </span>
            </div>
          </div>
        ) : (
          <form id="fu-form" onSubmit={save} noValidate>
            {next && (
              <div className="fu-plan">
                <span className="pt-ic violet" aria-hidden="true"><Icon name="layers" size={18} /></span>
                <p>Next in the treatment plan: <strong>{next.name}</strong>{next.plannedOn ? `, planned ${longDate(next.plannedOn)}` : ''}</p>
              </div>
            )}
            <fieldset className="plain-fieldset">
              <legend className="sr-only">What happens next</legend>
              <div className="fu-options">
                {OPTIONS.map(([k, icon, title, desc]) => (
                  <div key={k} className={`fu-option${kind === k ? ' on' : ''}`}>
                    <label className="fu-option-head">
                      <input type="radio" name="fu" checked={kind === k} onChange={() => { setKind(k); act.clear('kind'); }} />
                      <span className="fu-ic" aria-hidden="true"><Icon name={icon} size={18} /></span>
                      <span><span className="title">{title}</span><span className="desc">{desc}</span></span>
                    </label>
                    {kind === k && k === 'booked' && (
                      <div className="fu-detail">
                        {f?.upcoming
                          ? <p className="fu-booked"><Icon name="calendarCheck" size={16} /> Booked: {f.upcoming.when}, {f.upcoming.service} with {f.upcoming.practitioner}.</p>
                          : <p className="muted small">Not booked yet.{next ? ` The booking opens with ${next.name}.` : ''}</p>}
                        <Link className="btn primary sm" to={to(`appointments/new?${book}`)}>{f?.upcoming ? 'Book another' : 'Book next visit'} <Icon name="arrow" size={14} /></Link>
                      </div>
                    )}
                    {kind === k && k === 'remind' && (
                      <div className="fu-detail">
                        <label className="tp-label" htmlFor="remind-on">List in “Follow-ups to book” from</label>
                        <div className="fu-remind">
                          <input id="remind-on" type="date" className="input" value={remindOn} onChange={(e) => { setRemindOn(e.target.value); act.clear('remindOn'); }} />
                          <div className="fu-quick" role="group" aria-label="Quick dates">
                            {QUICK.map(([l, d]) => {
                              const v = addDays(a.date, d);
                              return <button key={l} type="button" className={`fu-chip${remindOn === v ? ' on' : ''}`} onClick={() => { setRemindOn(v); act.clear('remindOn'); }}>In {l}</button>;
                            })}
                          </div>
                        </div>
                        <FieldError error={act.errors.remindOn} />
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </fieldset>
            <FieldError error={act.errors.kind} />
          </form>
        )}
      </section>
      <section className="card rec-card fu-side" aria-labelledby="sum-title">
        <CardTitle id="sum-title" icon="clipboardCheck" tone="blue" title="Visit summary" sub={`${p.name} · ${longDate(a.date)}`} />
        <ul className="fu-sum">
          {summary.map((x) => (
            <li key={x.label}>
              <span className={`ci-state ${x.warn ? 'missing' : x.ok ? 'done' : 'info'}`} aria-hidden="true"><Icon name={x.warn ? 'alert' : x.ok ? 'check' : 'info'} size={14} /></span>
              <span className="fu-sum-text"><span className="muted small">{x.label}</span><strong>{x.value}</strong></span>
            </li>
          ))}
        </ul>
        {!closed && (
          <>
            <Failure failure={act.failure} />
            <button type="submit" form="fu-form" className="btn primary block pr-big" disabled={!!act.busy}>
              {act.busy ? 'Saving…' : 'Save and close visit'}{!act.busy && <Icon name="check" size={16} />}
            </button>
            <p className="muted small mt-12">Closing finishes the visit. The follow-up you chose is saved with it.</p>
          </>
        )}
        {closed && <Link className="btn block iv-save" to={to('today')}>Back to Today</Link>}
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
const TIPS = [
  ['layers', 'No plan needed?', 'The practitioner can skip step 3 and go from consultation straight to procedures.'],
  ['stethoscope', 'Only a consultation?', 'Step 4 records the consultation, so the invoice still comes from what was done.'],
  ['receipt', 'Ready to bill', 'Signing at step 4 puts the visit on the desk’s list to bill: the Bill button in Today.'],
];
export function VisitMap() {
  const { to } = useClinic();
  return (
    <div className="page desk-page pk-page vm-page">
      <div className="page-head">
        <div>
          <h1>In-clinic visit</h1>
          <p className="sub">Every visit moves through these eight steps, in this order. To start one, open Today or the Calendar and press Open visit: it opens at the step the visit has reached.</p>
        </div>
        <div className="page-actions">
          <Link className="btn" to={to('calendar')}><Icon name="calendar" size={16} /> Calendar</Link>
          <Link className="btn primary" to={to('today')}><Icon name="sun" size={16} /> Open Today</Link>
        </div>
      </div>
      <div className="vm-legend" aria-label="Who does each step">
        <span className="muted small">Who does each step:</span>
        <span className="vm-who reception">Reception</span><span className="muted small">front desk</span>
        <span className="vm-who practitioner">Practitioner</span><span className="muted small">clinical work</span>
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
            <span className="vm-status"><span className="muted small">Status after</span><span><Icon name="check" size={13} /> {status}</span></span>
            {i < MAP.length - 1 && <span className="vm-arrow" aria-hidden="true"><Icon name="arrow" size={14} /></span>}
          </li>
        ))}
      </ol>
      <section className="vm-tips" aria-label="Good to know">
        {TIPS.map(([icon, title, text]) => (
          <div key={title} className="card vm-tip">
            <span className="pt-ic blue" aria-hidden="true"><Icon name={icon} size={18} /></span>
            <div><strong>{title}</strong><span className="muted small">{text}</span></div>
          </div>
        ))}
      </section>
    </div>
  );
}
