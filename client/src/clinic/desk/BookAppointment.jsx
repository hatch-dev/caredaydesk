// R03 Book appointment, in steps like the patient portal: Patient, Service, Practitioner, Time, Confirm (a walk-in has
// no Time step), with the booking so far beside them. Moving a booking (?reschedule=<id>) has Practitioner, Time and
// Confirm. Opened from Today (?mode=walk_in), the calendar (?date, ?practitioner and ?time from a drop or a free time
// clicked), a patient record (?patient=<id>) or a visit's follow-up step (?service, ?back).
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Field, Loading } from '../../components/ui.jsx';
import { ChoiceCard, Summary, dateLabel, toneOf } from '../../portal/kit.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { AlertChips, formatMoney, patientLine, usePatientSearch } from './deskKit.jsx';

const LABELS = { patient: 'Patient', service: 'Service', practitioner: 'Practitioner', time: 'Time', confirm: 'Confirm' };
const PART_ICON = { Morning: 'sunrise', Afternoon: 'sun', Evening: 'moon' };
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const nextDay = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const initialsOf = (name = '') => name.replace(/^dr\.?\s+/i, '').split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

/** The practitioner's photo when there is one (and it loads), else their initials on a colour, as in the portal. */
function Mark({ p }) {
  const [broken, setBroken] = useState(false);
  if (p.photoUrl && !broken) return <span className="pt-avatar photo" aria-hidden="true"><img src={p.photoUrl} alt="" onError={() => setBroken(true)} /></span>;
  return <span className={`pt-avatar tone-${toneOf(p.name)}`} aria-hidden="true">{p.initials ?? initialsOf(p.name)}</span>;
}

/** The step bar: a line and a numbered dot per step, the current one marked, and "Step 2 of 5 · Service". */
function Steps({ steps, at }) {
  const i = steps.indexOf(at);
  return (
    <div className="pt-steps desk-steps">
      <ol className="pt-bar" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((s, n) => (
          <li key={s} className={n < i ? 'on done' : n === i ? 'on now' : ''}>
            <span className="pt-bar-line" />
            <span className="pt-bar-dot">{n < i ? <Icon name="check" size={13} /> : n + 1}</span>
            <span className="pt-bar-label">{LABELS[s]}</span>
          </li>
        ))}
      </ol>
      <p className="pt-step-label">Step {i + 1} of {steps.length} · {LABELS[at]}</p>
    </div>
  );
}

/** A step's heading, with Back to the step before. */
function StepHead({ title, sub, onBack }) {
  return (
    <div className="desk-step-head">
      {onBack && <button type="button" className="pt-back" aria-label="Back" onClick={onBack}><Icon name="chevron" size={18} /></button>}
      <div>
        <h2 className="pt-h2 first">{title}</h2>
        {sub && <p className="muted small">{sub}</p>}
      </div>
    </div>
  );
}

function PatientStep({ patient, onPick, error, registerTo }) {
  const [q, setQ] = useState('');
  const found = usePatientSearch(q);
  const card = (p, onClick, selected) => (
    <ChoiceCard key={p.id} onClick={onClick} selected={selected} label={`${p.name}, ${patientLine(p)}`}>
      <span className={`pt-avatar tone-${toneOf(p.name)}`} aria-hidden="true">{initialsOf(p.name)}</span>
      <span className="pt-choice-body">
        <b>{p.name}</b>
        <span className="muted small">{patientLine(p)}</span>
        {p.alerts?.length > 0 && <span className="pt-tags"><AlertChips alerts={p.alerts} /></span>}
      </span>
    </ChoiceCard>
  );
  return (
    <>
      {patient && (
        <div className="pt-list mb-16">
          {card(patient, () => onPick(patient), true)}
        </div>
      )}
      <div className="pt-search">
        <Icon name="search" size={17} />
        <input
          id="book-patient" type="search" className="input" autoComplete="off" autoFocus={!patient}
          placeholder={patient ? 'Search for someone else' : 'Search by name, mobile or patient ID'} aria-label="Search by name, mobile or ID"
          value={q} onChange={(e) => setQ(e.target.value.replace(/^\s+/, ''))} aria-invalid={!!error}
        />
      </div>
      {error && <p className="error-text mt-8">{error}</p>}
      {q.trim().length >= 2 && (
        <div className="pt-list mt-12" aria-label="Matching patients">
          {found.patients.filter((p) => p.id !== patient?.id).map((p) => card(p, () => onPick(p)))}
          {!found.patients.length && <p className="muted pt-empty">{found.busy ? 'Searching…' : 'No patients match.'}</p>}
        </div>
      )}
      {registerTo && (
        <div className="pt-list mt-12">
          <Link to={registerTo} className="pt-choice desk-choice-link">
            <span className="pt-avatar any" aria-hidden="true"><Icon name="plus" size={18} /></span>
            <span className="pt-choice-body"><b>Register a new patient</b><span className="muted small">Then come back here to book</span></span>
            <Icon name="chevron" size={16} />
          </Link>
        </div>
      )}
    </>
  );
}

/**
 * The services, as in the portal: click one to book it, or tick several (up to 5) to book them in one visit, then
 * Continue. Emergency and "Others" visits are booked on their own, so they have no tick box.
 */
function ServiceStep({ services, serviceIds, onPick, error, currency }) {
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState(serviceIds.length > 1 ? serviceIds : []);
  const needle = q.trim().toLowerCase();
  const regular = services.filter((s) => s.kind === 'regular');
  const single = services.filter((s) => s.kind !== 'regular');
  const shown = regular.filter((s) => !needle || `${s.name} ${s.specialty}`.toLowerCase().includes(needle));
  const groups = [];
  for (const s of shown) {
    if (groups.at(-1)?.specialty !== s.specialty) groups.push({ specialty: s.specialty, items: [] });
    groups.at(-1).items.push(s);
  }
  const named = new Set(regular.map((s) => s.specialty)).size > 1;
  const toggle = (id) => setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : x.length < 5 ? [...x, id] : x));
  const chosen = picked.map((id) => regular.find((s) => s.id === id)).filter(Boolean);
  const card = (s, onClick, selected) => (
    <ChoiceCard selected={selected} onClick={onClick} label={`${s.name}, ${s.durationMin} min`}>
      <span className="pt-choice-body">
        <b>{s.name}</b>
        <span className="pt-meta"><Icon name="clock" size={14} />{s.durationMin} min{s.bufferMin ? ` + ${s.bufferMin} min buffer` : ''}</span>
      </span>
      {s.price != null && <span className="pt-price">{formatMoney(s.price, currency)}</span>}
    </ChoiceCard>
  );
  return (
    <>
      {services.length > 6 && (
        <div className="pt-search mb-16">
          <Icon name="search" size={17} />
          <input className="input" type="search" placeholder="Search services" aria-label="Search services" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      )}
      {error && <p className="error-text mb-16">{error}</p>}
      {groups.map((g) => (
        <div key={g.specialty} className="pt-list">
          {named && <h3 className="pt-group">{g.specialty || 'Other'}</h3>}
          {g.items.map((s) => {
            const on = picked.includes(s.id);
            return (
              <div key={s.id} className="pt-pick">
                <input type="checkbox" className="pt-pick-box" aria-label={`Add ${s.name}`} checked={on} disabled={!on && picked.length >= 5} onChange={() => toggle(s.id)} />
                {/* Nothing ticked: a click books this service; once some are ticked, a click adds or removes it. */}
                {card(s, () => (picked.length ? toggle(s.id) : onPick([s.id])), on || (!picked.length && serviceIds.length === 1 && serviceIds[0] === s.id))}
              </div>
            );
          })}
        </div>
      ))}
      {!shown.length && <p className="muted pt-empty">{needle ? 'No services match.' : 'No services yet (Clinic setup › Services).'}</p>}
      {single.length > 0 && !picked.length && (
        <div className="pt-list">
          <h3 className="pt-group">Booked on its own</h3>
          {single.map((s) => <div key={s.id}>{card(s, () => onPick([s.id]), serviceIds.length === 1 && serviceIds[0] === s.id)}</div>)}
        </div>
      )}
      {chosen.length > 0 && (
        <div className="pt-cta desk-pick-cta">
          <button type="button" className="btn primary lg block" onClick={() => onPick(picked)}>
            Continue with {chosen.length === 1 ? '1 service' : `${chosen.length} services`} · {chosen.reduce((n, s) => n + s.durationMin, 0)} min
          </button>
          <p className="muted small pt-center mt-8">{chosen.map((s) => s.name).join(' + ')}{chosen.length === 5 ? ' (5 at most)' : ''}</p>
        </div>
      )}
    </>
  );
}

/** Several services in one visit, as the server books them: one after another, the longest buffer, the prices added. */
function combine(list) {
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  return {
    ...list[0],
    name: list.map((s) => s.name).join(' + '),
    durationMin: list.reduce((n, s) => n + s.durationMin, 0),
    bufferMin: Math.max(...list.map((s) => s.bufferMin ?? 0)),
    price: list.every((s) => s.price != null) ? list.reduce((n, s) => n + Number(s.price), 0) : null,
  };
}

function PractitionerStep({ who, practitionerId, onPick, error }) {
  if (who.error) return <ErrorBox error={who.error} onRetry={who.reload} />;
  if (!who.data) return <Loading />;
  return (
    <>
      {error && <p className="error-text mb-16">{error}</p>}
      <div className="pt-list">
        <ChoiceCard selected={practitionerId === 'any'} onClick={() => onPick('any')} label="Any available">
          <span className="pt-avatar any" aria-hidden="true"><Icon name="users" size={18} /></span>
          <span className="pt-choice-body">
            <b>Any available</b>
            {who.data.any ? <span className="pt-tags"><span className="pt-next"><Icon name="clock" size={13} />Next: {who.data.any}</span></span> : <span className="muted small">No free times in the next 30 days</span>}
          </span>
        </ChoiceCard>
        {who.data.practitioners.map((p) => {
          const away = !p.next && p.onLeaveUntil;
          const body = (
            <>
              <Mark p={p} />
              <span className="pt-choice-body">
                <b>{p.name}</b>
                {p.title && <span className="muted small">{p.title}</span>}
                <span className="pt-tags">
                  {away ? <span className="muted small">On leave until {dateLabel(p.onLeaveUntil, { day: 'numeric', month: 'short' })}</span>
                    : p.next ? <span className="pt-next"><Icon name="clock" size={13} />Next: {p.next}</span>
                      : <span className="muted small">No free times in the next 30 days</span>}
                </span>
              </span>
            </>
          );
          return away
            ? <div key={p.id} className="pt-choice off">{body}</div>
            : <ChoiceCard key={p.id} selected={practitionerId === p.id} onClick={() => onPick(p.id)} label={p.name}>{body}</ChoiceCard>;
        })}
      </div>
      {!who.data.practitioners.length && <p className="muted pt-empty">No one offers this service yet (Staff & roles).</p>}
    </>
  );
}

function BookFlow({ form, params }) {
  const { api, to, user } = useClinic();
  const navigate = useNavigate();
  const warning = useLocation().state?.warning; // just registered, but the sign-in email didn't go out
  const original = form.original;
  const [mode, setMode] = useState(original ? 'reschedule' : params.get('mode') === 'walk_in' ? 'walk_in' : 'scheduled');
  const [patient, setPatient] = useState(form.patient);
  // One service, or several in one visit; the server takes them as "id,id".
  const [serviceIds, setServiceIds] = useState(() => (original ? original.serviceIds ?? [original.serviceId] : form.services.some((s) => s.id === params.get('service')) ? [params.get('service')] : []));
  const serviceId = serviceIds.join(',');
  // Dropped on the calendar (FD-08), or a free time clicked there: the practitioner and the time.
  const [practitionerId, setPractitionerId] = useState((original && params.get('practitioner')) || (original?.practitionerId ?? params.get('practitioner') ?? 'any'));
  const fromCalendar = useRef(Boolean(params.get('practitioner')));
  const [dropped, setDropped] = useState(params.get('time'));
  const [dropNote, setDropNote] = useState(null);
  const askedDate = params.get('date') ?? original?.date ?? null;
  const [date, setDate] = useState(askedDate ?? form.today);
  const [from, setFrom] = useState(askedDate && askedDate > form.today ? askedDate : '');
  const [time, setTime] = useState('');
  const [repeat, setRepeat] = useState(false);
  const [everyWeeks, setEveryWeeks] = useState(1);
  const [count, setCount] = useState(4);
  const [notify, setNotify] = useState(true);
  const [askDeposit, setAskDeposit] = useState(false); // FD-17: a payment link with the booking
  const [deposit, setDeposit] = useState('');
  const [note, setNote] = useState(original?.note ?? '');
  const [moveReason, setMoveReason] = useState('');
  const [times, setTimes] = useState(null);
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [waitMsg, setWaitMsg] = useState(null);

  const found = serviceIds.map((id) => form.services.find((s) => s.id === id)).filter(Boolean);
  // A booking being moved keeps its own name (the server books all its services, even one no longer offered).
  const service = found.length ? { ...combine(found), ...(original && { name: original.service }) } : null;
  const walkIn = mode === 'walk_in';
  /** What was already chosen (a walk-in, the time picked on the calendar), to come back to after registering a patient. */
  const keep = () => {
    const q = new URLSearchParams(params);
    q.delete('patient');
    if (walkIn) q.set('mode', 'walk_in');
    else q.delete('mode');
    return q.toString();
  };
  const canAskDeposit = form.payLinks && !walkIn && !original;
  const n = repeat && !original ? Math.max(2, Math.min(12, Number(count) || 2)) : 1;
  const steps = original ? ['practitioner', 'time', 'confirm'] : walkIn ? ['patient', 'service', 'practitioner', 'confirm'] : ['patient', 'service', 'practitioner', 'time', 'confirm'];
  // Emergency and "Others" visits are open to every practitioner (the server says who, for emergencies).
  const offersAll = (pid, ids) => pid !== 'any' && ids.every((id) => form.services.find((s) => s.id === id)?.kind !== 'regular' || form.practitioners.find((p) => p.id === pid)?.serviceIds.includes(id));
  const offers = (pid) => offersAll(pid, serviceIds);
  const [step, setStep] = useState(() => {
    if (original) return params.get('time') && params.get('practitioner') ? 'time' : 'practitioner';
    if (!form.patient) return 'patient';
    if (!service) return 'service';
    return 'practitioner';
  });
  const skip = original ? `&skip=${original.id}` : '';

  const who = useClinicData(serviceId ? `/desk/practitioners?serviceId=${serviceId}${skip}` : null);
  const days = useClinicData(serviceId && !walkIn ? `/desk/days?serviceId=${serviceId}&practitionerId=${practitionerId}&from=${from}${skip}` : null);

  // Free (and taken) times for the service, practitioner and date, and the series from the chosen time.
  const query = useMemo(() => {
    if (!serviceId || walkIn || !date) return null;
    const qs = new URLSearchParams({ serviceId, practitionerId, date });
    if (original) qs.set('skip', original.id);
    if (n > 1 && time) { qs.set('time', time); qs.set('everyWeeks', everyWeeks); qs.set('count', n); }
    return `/desk/times?${qs}`;
  }, [serviceId, practitionerId, date, walkIn, original, n, time, everyWeeks]);
  useEffect(() => {
    if (!query) { setTimes(null); return undefined; }
    let live = true;
    api(query).then((r) => live && setTimes(r), (err) => live && setTimes({ error: err }));
    return () => { live = false; };
  }, [query, api]);
  // A day off the strip (its first load, or another practitioner) moves to the first open day; so does today when
  // nobody asked for a date and it has nothing free.
  const firstStrip = useRef(true);
  useEffect(() => {
    const list = days.data?.days;
    if (!list) return;
    const here = list.find((d) => d.date === date);
    const open = list.find((d) => d.status === 'open')?.date ?? list[0].date;
    if (!here || (firstStrip.current && !askedDate && here.status !== 'open')) setDate(open);
    firstStrip.current = false;
  }, [days.data, date, askedDate]);
  // The free time nearest to where it was dropped or clicked (within 30 minutes), once the times are in.
  useEffect(() => {
    if (!dropped || !times?.times) return;
    const near = times.times.filter((t) => t.free && Math.abs(toMin(t.time) - toMin(dropped)) <= 30).sort((a, b) => Math.abs(toMin(a.time) - toMin(dropped)) - Math.abs(toMin(b.time) - toMin(dropped)))[0];
    if (near) setTime(near.time);
    setDropNote(near ? null : `No free time near ${dropped}. Choose another.`);
    setDropped(null);
  }, [dropped, times]);
  const chosen = times?.times?.find((t) => t.time === time && t.free);
  useEffect(() => {
    if (times?.times && time && !times.times.some((t) => t.time === time && t.free)) setTime('');
  }, [times, time]);

  const go = (s) => {
    setStep(s);
    window.scrollTo(0, 0);
  };
  const next = (after) => {
    let s = steps[steps.indexOf(after) + 1];
    // Opened from the calendar with a practitioner: their step is done already.
    if (s === 'practitioner' && fromCalendar.current && offers(practitionerId)) s = steps[steps.indexOf(after) + 2];
    go(s);
  };
  const back = steps.indexOf(step) > 0 ? () => go(steps[steps.indexOf(step) - 1]) : null;
  const clear = (k) => setErrors((e) => ({ ...e, [k]: undefined }));

  const pickPatient = (p) => { setPatient(p); clear('patientId'); next('patient'); };
  const pickService = (ids) => {
    setServiceIds(ids);
    clear('serviceId');
    const keeps = offersAll(practitionerId, ids);
    if (practitionerId !== 'any' && !keeps) {
      setPractitionerId('any');
      fromCalendar.current = false;
    }
    let s2 = steps[steps.indexOf('service') + 1];
    if (s2 === 'practitioner' && fromCalendar.current && keeps) s2 = steps[steps.indexOf('service') + 2];
    go(s2);
  };
  const pickPractitioner = (id) => { setPractitionerId(id); clear('practitionerId'); fromCalendar.current = false; next('practitioner'); };
  const switchMode = (m) => {
    setMode(m);
    if (m === 'walk_in' && step === 'time') setStep('confirm');
    if (m === 'scheduled' && step === 'confirm' && !chosen && service) setStep('time');
  };

  // Which step a server error belongs to.
  const STEP_OF = { patientId: 'patient', serviceId: 'service', practitionerId: 'practitioner', time: 'time', date: 'time' };
  const submit = async () => {
    setBusy(true);
    setFailure(null);
    setErrors({});
    try {
      const r = await api('/appointments', {
        method: 'POST',
        body: {
          patientId: patient?.id ?? '', serviceId, practitionerId, mode: walkIn ? 'walk_in' : 'scheduled', date, time, note, notify,
          repeat: n > 1 ? { everyWeeks: Number(everyWeeks), count: n } : null, rescheduleOf: original?.id ?? null, rescheduleReason: original ? moveReason : undefined,
          depositAmount: askDeposit && canAskDeposit ? deposit : null,
        },
      });
      const first = r.appointments[0];
      const what = original ? 'Moved' : walkIn ? 'Walk-in added' : 'Booked';
      const extra = r.appointments.length > 1 ? ` and ${r.appointments.length - 1} more` : '';
      const sent = r.sent.length ? ` Confirmation sent by ${r.sent.join(' and ')}.` : '';
      const link = r.payLink ? (r.payLink.error ? ` The payment link wasn’t sent: ${r.payLink.error}` : ` Payment link sent by ${r.payLink.sent}.`) : '';
      const notice = `${what}: ${patient.name}, ${walkIn ? 'now' : first.when}${extra} with ${first.practitioner}. Ref ${first.ref}.${sent}${link}`;
      // Booked from a visit's follow-up step: back to it.
      const backTo = params.get('back');
      const toVisit = backTo === 'calendar' ? to(`calendar?date=${first.date}`) : backTo && /^visits\/[0-9a-f-]{36}\/\d$/.test(backTo) ? to(backTo) : null;
      navigate(toVisit ?? (walkIn || first.date === form.today ? to('today') : to(`patients/${patient.id}`)), { state: { notice } });
    } catch (err) {
      const fields = err.fields ?? {};
      setErrors(fields);
      if (!Object.keys(fields).length) setFailure(err);
      const earlier = steps.find((s) => Object.keys(fields).some((k) => STEP_OF[k] === s));
      if (earlier && earlier !== 'confirm') go(earlier);
      setBusy(false);
    }
  };
  const waitlist = async () => {
    setFailure(null);
    setWaitMsg(null);
    try {
      const r = await api('/waitlist', { method: 'POST', body: { patientId: patient?.id, serviceId, practitionerId } });
      setWaitMsg(r.already ? `${patient.name} is already on the waiting list for this.` : `${patient.name} is on the waiting list.`);
    } catch (err) {
      setErrors(err.fields ?? {});
      setFailure(err);
    }
  };

  const pickedName = practitionerId === 'any' ? 'Any available' : form.practitioners.find((p) => p.id === practitionerId)?.name;
  const practitionerName = chosen?.practitioner ?? (practitionerId === 'any' ? null : pickedName);
  const ready = patient && service && (walkIn || chosen) && !busy;
  const at = (s) => (steps.includes(s) && s !== step && (!original || !['patient', 'service'].includes(s)) ? () => go(s) : null);
  const summary = (
    <>
      <Summary
        rows={[
          { label: 'Patient', value: patient ? patient.name : 'Not chosen yet', onChange: original ? null : at('patient') },
          { label: 'Service', value: service ? `${service.name} · ${service.durationMin} min` : 'Not chosen yet', onChange: original ? null : service && at('service') },
          service && { label: 'Practitioner', value: chosen?.practitioner && practitionerId === 'any' ? `${chosen.practitioner} (any available)` : pickedName ?? 'Any available', onChange: at('practitioner') },
          (walkIn || chosen) && { label: 'Time', value: walkIn ? 'Now (walk-in)' : `${dateLabel(date)}, ${chosen.time}${chosen.rooms.length ? ` · ${chosen.rooms.join(', ')}` : ''}`, onChange: walkIn ? null : at('time') },
        ]}
      />
      {(n > 1 || service?.price != null) && (
        <p className="muted small mt-8 desk-book-extra">
          {n > 1 && `+ ${n - 1} follow-up${n > 2 ? 's' : ''}. `}
          {service?.price != null && `Est. ${formatMoney(service.price, form.currency)}${n > 1 ? ' per visit' : ''}`}
        </p>
      )}
    </>
  );

  const list = days.data?.days ?? [];
  const day = list.find((d) => d.date === date);
  const parts = ['Morning', 'Afternoon', 'Evening'].map((p) => ({ part: p, times: (times?.times ?? []).filter((t) => t.part === p) })).filter((p) => p.times.length);
  const monthOf = (iso) => dateLabel(iso, { month: 'long', year: 'numeric' });
  const months = list.length ? [...new Set([monthOf(list[0].date), monthOf(list.at(-1).date)])].join(' – ') : '';
  const anyTaken = parts.some((p) => p.times.some((t) => !t.free));

  return (
    <div className="desk-pt desk-book">
      <div className="page-head">
        <div>
          <h1>{original ? 'Reschedule appointment' : 'Book appointment'}</h1>
          {original && <p className="sub">{patient?.name} · now {original.when} · {original.service}{original.series ? ` · visit ${original.series}` : ''}</p>}
        </div>
        {!original && (
          <div className="seg" role="group" aria-label="Kind of booking">
            <button type="button" className={mode === 'scheduled' ? 'on' : ''} aria-pressed={mode === 'scheduled'} onClick={() => switchMode('scheduled')}>Scheduled</button>
            <button type="button" className={walkIn ? 'on' : ''} aria-pressed={walkIn} onClick={() => switchMode('walk_in')}>Walk-in (now)</button>
          </div>
        )}
      </div>
      {warning && <div className="alert warn mb-16" role="alert">{warning}</div>}
      <Steps steps={steps} at={step} />
      {original?.insideCutoff && (original.mayMoveLate
        ? <div className="alert warn mb-16">Inside the free-cancellation window ({original.freeCancellationHours} hours). Moving it is up to the clinic; a paid deposit moves with it. The move is logged.</div>
        : <div className="alert warn mb-16">Inside the free-cancellation window ({original.freeCancellationHours} hours). Moving it needs the “Move bookings inside the cutoff” permission: ask a manager.</div>
      )}
      {dropNote && step === 'time' && <div className="alert info mb-16">{dropNote}</div>}

      <div className="desk-book-grid">
        <div className="desk-book-main">
          {step === 'patient' && (
            <>
              <StepHead title="Who is the appointment for?" sub="Search the clinic’s patients, or register a new one." onBack={back} />
              <PatientStep patient={patient} onPick={pickPatient} error={errors.patientId} registerTo={user.permissions?.['patients.edit'] ? to(`patients/new?then=book&with=${encodeURIComponent(keep())}`) : null} />
            </>
          )}

          {step === 'service' && (
            <>
              <StepHead title="Choose a service" sub={`${patient ? `For ${patient.name}. ` : ''}Need more than one? Tick them to book them in one visit.`} onBack={back} />
              <ServiceStep services={form.services} serviceIds={serviceIds} onPick={pickService} error={errors.serviceId} currency={form.currency} />
            </>
          )}

          {step === 'practitioner' && (
            <>
              <StepHead title="Choose practitioner" sub={service && `${service.name} · ${service.durationMin} min`} onBack={back} />
              <PractitionerStep who={who} practitionerId={practitionerId} onPick={pickPractitioner} error={errors.practitionerId} />
            </>
          )}

          {step === 'time' && service && (
            <>
              <StepHead title={original ? 'Pick a new time' : 'Pick a time'} sub={`${service.name} · ${service.durationMin} min${service.bufferMin ? ` + ${service.bufferMin} min buffer` : ''} · ${pickedName}`} onBack={back} />
              <section className="pt-card pt-picker">
                <div className="pt-picker-head"><h2 className="pt-h2 first">Available times</h2></div>
                <ErrorBox error={days.error} onRetry={days.reload} />
                {days.data && (
                  <>
                    <div className="pt-month">
                      <b>{months}</b>
                      <div className="pt-month-nav">
                        <button type="button" className="pt-arrow back" aria-label="Back to this week" title="Back to this week" disabled={!(days.data.from > days.data.today)} onClick={() => setFrom('')}>
                          <Icon name="chevron" size={18} />
                        </button>
                        <button type="button" className="pt-arrow" aria-label="Later dates" title="Later dates" onClick={() => setFrom(nextDay(list.at(-1).date))}>
                          <Icon name="chevron" size={18} />
                        </button>
                      </div>
                    </div>
                    <div className="pt-days" role="radiogroup" aria-label="Day">
                      {list.map((d) => {
                        const off = d.status !== 'open';
                        return (
                          <button
                            key={d.date} type="button" role="radio" aria-checked={d.date === date} data-date={d.date}
                            className={`pt-day ${d.date === date ? 'on' : ''} ${off ? 'off' : ''} ${d.date === days.data.today ? 'today' : ''}`}
                            onClick={() => setDate(d.date)}
                            aria-label={`${dateLabel(d.date, { weekday: 'long', day: 'numeric', month: 'long' })}${off ? `, ${d.status === 'holiday' ? d.holiday || 'holiday' : d.status}` : ''}`}
                          >
                            <span>{dateLabel(d.date, { weekday: 'short' })}</span>
                            <b>{Number(d.date.slice(8))}</b>
                            <small>{off ? (d.status === 'full' ? 'Full' : d.status === 'holiday' ? 'Holiday' : 'Closed') : d.date === days.data.today ? 'Today' : ''}</small>
                          </button>
                        );
                      })}
                    </div>
                  </>
                )}
                {!times ? <Loading inline /> : times.error ? <ErrorBox error={times.error} /> : parts.length && parts.some((p) => p.times.some((t) => t.free)) ? (
                  <div className="pt-times">
                    {parts.map((p) => (
                      <div key={p.part}>
                        <h3><span className={`pt-part-ic ${p.part.toLowerCase()}`}><Icon name={PART_ICON[p.part]} size={15} /></span>{p.part}{' '}<span className="pt-part-count">{p.times.filter((t) => t.free).length} free</span></h3>
                        <div className="pt-time-grid" role="radiogroup" aria-label={`${p.part} times`}>
                          {p.times.map((t) => (
                            <button
                              key={t.time} type="button" role="radio" aria-checked={time === t.time} disabled={!t.free}
                              className={`pt-time ${time === t.time ? 'on' : ''}`} onClick={() => { setTime(t.time); clear('time'); }}
                              aria-label={t.free ? t.time : `${t.time}, taken`}
                            >
                              {t.time}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                    {anyTaken && <p className="muted small pt-taken-note"><span className="pt-taken-dot" aria-hidden="true" />Times in red are already booked or held.</p>}
                  </div>
                ) : (
                  <p className="muted pt-empty">
                    {times.closed === 'holiday' ? `Clinic closed: ${times.holiday}.` : times.closed || day?.status === 'closed' ? 'No one offering this service works this day.' : 'No free times this day. Try another day.'}
                  </p>
                )}
                {errors.time && <p className="error-text mt-12">{errors.time}</p>}
                {errors.date && <p className="error-text mt-12">{errors.date}</p>}
                {chosen && <p className="alert success mt-12">Available: {chosen.practitioner}{chosen.rooms.length ? ` and ${chosen.rooms.join(', ')}` : ''} free at {chosen.time}.</p>}
                <div className="pt-cta">
                  <button type="button" className="btn primary lg block" disabled={!chosen} onClick={() => next('time')}>
                    {chosen ? `Continue with ${dateLabel(date)}, ${chosen.time}` : 'Choose a time'}
                  </button>
                </div>
              </section>

              {form.waitlist && !original && patient && serviceIds.length === 1 && (
                <section className={`pt-card mt-16 pt-wl-join ${waitMsg ? 'joined' : ''}`} aria-labelledby="wl-title">
                  <span className="pt-wl-tile" aria-hidden="true"><Icon name={waitMsg ? 'check' : 'bell'} size={20} /></span>
                  <div className="pt-wl-text">
                    <h2 id="wl-title">{waitMsg ? 'On the waiting list' : 'No time that works?'}</h2>
                    <p className="muted" role={waitMsg ? 'status' : undefined}>{waitMsg ?? `Add ${patient.name} to the waiting list for this service${practitionerId !== 'any' ? ' and practitioner' : ''}.`}</p>
                  </div>
                  {!waitMsg && <button type="button" className="btn pt-icon-btn pt-wl-btn" onClick={waitlist}><Icon name="bell" size={15} />Add to waiting list instead</button>}
                </section>
              )}
            </>
          )}

          {step === 'confirm' && (
            <>
              <StepHead title={original ? 'Confirm the move' : walkIn ? 'Add the walk-in' : 'Confirm the booking'} sub="Check the details, add a note, then confirm." onBack={back} />
              {walkIn && <p className="alert info mb-16">The walk-in is added to today’s queue now, as arrived.</p>}
              {mode === 'scheduled' && (
                <section className="pt-card mb-16" aria-labelledby="step-repeat">
                  <div className="card-title-row">
                    <h2 id="step-repeat" className="pt-card-h">Repeat as follow-up series</h2>
                    <label className="inline-check"><input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} /> Repeat</label>
                  </div>
                  {repeat && (
                    <>
                      <div className="form-grid mt-12">
                        <Field label="Every" htmlFor="repeat-every">
                          <select id="repeat-every" className="input" value={everyWeeks} onChange={(e) => setEveryWeeks(e.target.value)}>
                            {form.repeatWeeks.map((w) => <option key={w} value={w}>{w === 1 ? '1 week' : `${w} weeks`}</option>)}
                          </select>
                        </Field>
                        <Field label="Number of visits" error={errors['repeat.count']} htmlFor="repeat-count">
                          <input id="repeat-count" type="number" className="input" min={2} max={12} value={count} onChange={(e) => setCount(e.target.value)} />
                        </Field>
                      </div>
                      {times?.series ? (
                        <div className="series-chips mt-12">
                          {times.series.map((v) => <span key={v.no} className={`badge ${v.failed ? 'danger' : v.moved ? 'warn' : 'ok'}`}>{v.label}</span>)}
                        </div>
                      ) : <p className="muted small mt-12">Working out the visits…</p>}
                    </>
                  )}
                </section>
              )}
              <section className="pt-card mb-16" aria-labelledby="step-msg">
                <h2 id="step-msg" className="pt-card-h">Messages and note</h2>
                {!walkIn && (
                  <label className="inline-check mt-8"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Send confirmation (SMS, email)</label>
                )}
                {canAskDeposit && (
                  <>
                    <label className="inline-check mt-8"><input type="checkbox" checked={askDeposit} onChange={(e) => { setAskDeposit(e.target.checked); if (!deposit) setDeposit(String(found.reduce((x, s) => x + (s.deposit ?? 0), 0) || '')); }} /> Send a payment link for a deposit</label>
                    {askDeposit && (
                      <Field label="Deposit" error={errors.depositAmount} htmlFor="book-deposit" className="mt-8">
                        <input id="book-deposit" className="input narrow" inputMode="decimal" value={deposit} onChange={(e) => { setDeposit(e.target.value.replace(/[^0-9.]/g, '')); clear('depositAmount'); }} />
                      </Field>
                    )}
                  </>
                )}
                {original && (
                  <Field label="Reason for moving" error={errors.rescheduleReason} htmlFor="book-move-reason" className="mt-12">
                    <select id="book-move-reason" className="input" value={moveReason} onChange={(e) => { setMoveReason(e.target.value); clear('rescheduleReason'); }}>
                      <option value="">Choose…</option>
                      {form.rescheduleReasons.map((r) => <option key={r}>{r}</option>)}
                    </select>
                  </Field>
                )}
                <Field label="Note for practitioner" error={errors.note} htmlFor="book-note" className="mt-12">
                  <textarea id="book-note" className="input" rows={3} maxLength={300} value={note} onChange={(e) => setNote(e.target.value.replace(/^\s+/, ''))} />
                </Field>
              </section>
              <ErrorBox error={failure} />
              <div className="pt-cta">
                <button type="button" className="btn primary lg block" disabled={!ready} onClick={submit}>
                  {busy ? 'Booking…' : original ? 'Confirm new time' : walkIn ? 'Add walk-in' : 'Confirm booking'}
                </button>
                {practitionerName && <p className="muted small pt-center mt-8">With {practitionerName}{walkIn ? ', now' : chosen ? `, ${dateLabel(date)} at ${chosen.time}` : ''}.</p>}
              </div>
            </>
          )}
        </div>

        <aside className="pt-aside desk-book-aside book-summary" aria-label="This booking">
          <h2 className="pt-aside-title"><Icon name="file" size={15} />This booking</h2>
          {summary}
        </aside>
      </div>
    </div>
  );
}

export default function BookAppointment() {
  const [params] = useSearchParams();
  const qs = new URLSearchParams();
  if (params.get('patient')) qs.set('patientId', params.get('patient'));
  if (params.get('reschedule')) qs.set('reschedule', params.get('reschedule'));
  const { data, error, reload } = useClinicData(`/desk/book?${qs}`);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  return (
    <div className="page desk-page">
      <BookFlow key={qs.toString()} form={data} params={params} />
    </div>
  );
}
