// R03 Book appointment: the patient portal's booking screens at the desk. The same band and step bar, cards, held time
// and confirmation, with the patient chosen first: Patient, Service, Practitioner, Time, Details, Done (a walk-in has no
// Time step). Moving a booking (?reschedule=<id>) has Practitioner, Time, Details and Done. Opened from Today
// (?mode=walk_in), the calendar (?date, ?practitioner and ?time from a drop or a free time clicked), a patient record
// (?patient=<id>) or a visit's follow-up step (?service, ?back). The step is kept in the browser's history, so its Back
// button goes one step back.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import TagInput from '../../components/TagInput.jsx';
import { ErrorBox } from '../../components/ui.jsx';
import { CareField, ChoiceCard, FieldErr, HoldTimer, PractitionerMark, Skeleton, SpecialtyTabs, StepBar, StepHead, Summary, dateLabel, toneOf } from '../../portal/kit.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { AlertChips, formatMoney, patientLine, usePatientSearch } from './deskKit.jsx';

const LABELS = { patient: 'Patient', service: 'Service', practitioner: 'Practitioner', time: 'Time', details: 'Details', done: 'Done' };
const STEPS = {
  scheduled: ['patient', 'service', 'practitioner', 'time', 'details', 'done'],
  walk_in: ['patient', 'service', 'practitioner', 'details', 'done'],
  reschedule: ['practitioner', 'time', 'details', 'done'],
};
const PART_ICON = { Morning: 'sunrise', Afternoon: 'sun', Evening: 'moon' };
const MAX_SERVICES = 5;
const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const nextDay = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const initialsOf = (name = '') => name.replace(/^dr\.?\s+/i, '').split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
const people = (n) => `${n}\u00a0${n === 1 ? 'practitioner' : 'practitioners'}`;

// The time held by this tab, so a reload lets it go instead of finding it taken.
const HOLD_KEY = 'cdd.deskHold';
const heldBefore = () => { try { return sessionStorage.getItem(HOLD_KEY); } catch { return null; } };
const rememberHeld = (id) => { try { if (id) sessionStorage.setItem(HOLD_KEY, id); else sessionStorage.removeItem(HOLD_KEY); } catch { /* private mode */ } };

/** The portal's booking page inside the clinic: the navy band with the step bar and title, then the step beside the booking so far. */
function Frame({ steps, at, title, subtitle, onBack, side, banner, aside, children }) {
  return (
    <div className="pt in-steps desk-book">
      <div className="pt-hero">
        <div className="pt-hero-in wide has-steps">
          <StepBar steps={steps.map((s) => LABELS[s])} step={steps.indexOf(at) + 1} />
          <div className="pt-titles">
            {onBack && <button type="button" className="pt-back" aria-label="Back" onClick={onBack}><Icon name="chevron" size={18} /></button>}
            <div className="pt-titles-text">
              <h1>{title}</h1>
              <p>{subtitle || '\u00a0'}</p>
            </div>
            {side}
          </div>
        </div>
      </div>
      <div className="pt-main wide">
        {banner}
        {aside ? (
          <div className="pt-layout on-step">
            <aside className="pt-aside book-summary" aria-label="This booking">
              <h2 className="pt-aside-title"><Icon name="clipboardCheck" size={15} />This booking</h2>
              {aside}
            </aside>
            <div className="pt-content">{children}</div>
          </div>
        ) : children}
      </div>
    </div>
  );
}

function PatientStep({ patient, onPick, error, registerTo }) {
  const [q, setQ] = useState('');
  const found = usePatientSearch(q);
  const card = (p, selected) => (
    <ChoiceCard key={p.id} onClick={() => onPick(p)} selected={selected} label={`${p.name}, ${patientLine(p)}`}>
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
      <StepHead title="Who is the appointment for?" text="Search the clinic’s patients, or register a new one." />
      {patient && <div className="pt-list">{card(patient, true)}</div>}
      <div className="pt-search">
        <Icon name="search" size={17} />
        <input
          id="book-patient" type="search" className="input" autoComplete="off" autoFocus={!patient}
          placeholder={patient ? 'Search for someone else' : 'Search by name, mobile or patient ID'} aria-label="Search by name, mobile or ID"
          value={q} onChange={(e) => setQ(e.target.value.replace(/^\s+/, ''))} aria-invalid={!!error}
        />
      </div>
      <FieldErr msg={error} />
      <ErrorBox error={found.error} />
      {q.trim().length >= 2 && !found.error && (
        <div className="pt-list" aria-label="Matching patients">
          {found.patients.filter((p) => p.id !== patient?.id).map((p) => card(p))}
          {!found.patients.length && <p className="muted pt-empty">{found.busy || found.q !== q.trim() ? 'Searching…' : 'No patients match.'}</p>}
        </div>
      )}
      {registerTo && (
        <div className="pt-list">
          <Link to={registerTo} className="pt-choice">
            <span className="pt-avatar any" aria-hidden="true"><Icon name="plus" size={18} /></span>
            <span className="pt-choice-body"><b>Register a new patient</b><span className="muted small">Then come back here to book</span></span>
            <span className="pt-go" aria-hidden="true"><Icon name="arrow" size={18} /></span>
          </Link>
        </div>
      )}
    </>
  );
}

/** "Others" and emergency: what it's for is written first, as the visit needs it. */
function NeedCard({ title, label, placeholder, hint, start, kinds, startCare, onNext, onCancel, cancelLabel }) {
  const [text, setText] = useState(start);
  const [care, setCare] = useState(startCare);
  const ready = !!text.trim() && (!kinds.length || kinds.some((k) => k.key === care));
  return (
    <form className="pt-card" onSubmit={(e) => { e.preventDefault(); if (ready) onNext(text.trim(), kinds.length ? care : ''); }}>
      <b>{title}</b>
      <div className="field mt-8">
        <label htmlFor="book-need">{label}</label>
        <input id="book-need" className="input" maxLength={300} autoFocus placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} />
        <span className="hint">{hint}</span>
      </div>
      <CareField options={kinds} value={care} onChange={setCare} label="What kind of care do they need?" />
      <div className="row mt-12">
        <button type="submit" className="btn primary" disabled={!ready}>Continue</button>
        <button type="button" className="btn" onClick={onCancel}>{cancelLabel}</button>
      </div>
    </form>
  );
}

/**
 * The portal's service step. With emergency booking on: a regular or an emergency booking first. Regular: tick one or
 * more services (a click anywhere on the card ticks it), then Continue; or "Others", with the service they want.
 */
function ServiceStep({ form, type, onType, serviceIds, reason, care, anyone, onPick, error }) {
  const { services, currency } = form;
  const regular = services.filter((s) => s.kind === 'regular');
  const emergency = services.find((s) => s.kind === 'emergency');
  const other = services.find((s) => s.kind === 'other');
  // Asked only for "any available": a practitioner already chosen on the calendar sees the patient.
  const kindsOf = (s) => (anyone ? s.care : []);
  const wasOther = other && serviceIds[0] === other.id;
  const [q, setQ] = useState('');
  const [tab, setTab] = useState('');
  const [picked, setPicked] = useState(() => serviceIds.filter((id) => regular.some((s) => s.id === id)));
  const [writing, setWriting] = useState(wasOther);

  if (emergency && !type) {
    return (
      <>
        <StepHead title="Choose the appointment type" text="Select the type of booking that best fits what the patient needs. You can add more details in the next steps." />
        <FieldErr msg={error} />
        <div className="pt-list pt-type-list">
          <ChoiceCard onClick={() => onType('regular')}>
            <span className="pt-tile blue" aria-hidden="true"><Icon name="calendarCheck" size={24} /></span>
            <span className="pt-choice-body"><b>Regular booking</b><span className="muted small">Check-ups, treatments and other planned visits</span></span>
          </ChoiceCard>
          <ChoiceCard onClick={() => onType('emergency')}>
            <span className="pt-tile red" aria-hidden="true"><Icon name="siren" size={24} /></span>
            <span className="pt-choice-body">
              <b>Emergency booking</b>
              <span className="muted small">Pain, swelling, bleeding or an injury that can’t wait</span>
              {form.emergencyTimes && <span className="pt-meta"><Icon name="clock" size={14} />{form.emergencyTimes}</span>}
            </span>
          </ChoiceCard>
        </div>
      </>
    );
  }
  if (emergency && type === 'emergency') {
    return (
      <>
        <StepHead title="Book an emergency visit" text="Write what is wrong, then choose one of the clinic’s emergency times." />
        <NeedCard
          title={`${emergency.name} · ${emergency.durationMin} min`} label="What’s the emergency?" placeholder="e.g. severe toothache since last night, swelling"
          hint={[form.emergencyTimes && `Emergency times: ${form.emergencyTimes}.`, emergency.price != null && `${formatMoney(emergency.price, currency)}.`].filter(Boolean).join(' ')}
          start={serviceIds[0] === emergency.id ? reason : ''} kinds={kindsOf(emergency)} startCare={care} onNext={(need, kind) => onPick([emergency.id], need, kind)} onCancel={() => onType('regular')} cancelLabel="Choose a regular booking"
        />
      </>
    );
  }

  const needle = q.trim().toLowerCase();
  const specialties = [...new Set(regular.map((s) => s.specialty))];
  const inTab = specialties.includes(tab) ? tab : '';
  const shown = regular.filter((s) => (!inTab || s.specialty === inTab) && (!needle || `${s.name} ${s.specialty}`.toLowerCase().includes(needle)));
  const groups = [];
  for (const s of shown) {
    if (groups.at(-1)?.specialty !== s.specialty) groups.push({ specialty: s.specialty, items: [] });
    groups.at(-1).items.push(s);
  }
  const full = picked.length >= MAX_SERVICES;
  const toggle = (id) => setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : x.length < MAX_SERVICES ? [...x, id] : x));
  const chosen = picked.map((id) => regular.find((s) => s.id === id)).filter(Boolean);
  return (
    <>
      <StepHead title="Choose a service" text={regular.length > 1 ? 'Pick what they’d like to book. Need more than one? Tick them to book them in one visit.' : 'Pick what they’d like to book.'} />
      <FieldErr msg={error} />
      {specialties.length > 1 && (
        <SpecialtyTabs value={inTab} onChange={setTab} options={[['', 'All', regular.length], ...specialties.map((sp) => [sp, sp, regular.filter((s) => s.specialty === sp).length])]} />
      )}
      {regular.length > 12 && (
        <div className="pt-search">
          <Icon name="search" size={17} />
          <input className="input" type="search" placeholder="Search services" aria-label="Search services" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      )}
      {groups.map((g) => (
        <div key={g.specialty} className="pt-list pt-svc-list">
          {groups.length > 1 && <h3 className="pt-group">{g.specialty}</h3>}
          {g.items.map((s) => {
            const on = picked.includes(s.id);
            const body = (
              <>
                <span className="pt-choice-body">
                  <b>{s.name}</b>
                  <span className="pt-meta"><Icon name="clock" size={14} />{s.durationMin} min{s.practitioners > 0 && ` · ${people(s.practitioners)}`}</span>
                  {!s.practitioners && <span className="muted small">No one offers this yet (Staff &amp; roles)</span>}
                  {s.deposit > 0 && <span className="pt-tags"><span className="badge warn">{formatMoney(s.deposit, currency)} deposit</span></span>}
                </span>
                {s.price != null && <span className="pt-price">{formatMoney(s.price, currency)}</span>}
              </>
            );
            return (
              <div key={s.id} className="pt-pick">
                <input type="checkbox" className="pt-pick-box" aria-label={`Add ${s.name}`} checked={on} disabled={!s.practitioners || (full && !on)} onChange={() => toggle(s.id)} />
                {s.practitioners ? <ChoiceCard selected={on} pressed={on} disabled={full && !on} onClick={() => toggle(s.id)}>{body}</ChoiceCard> : <div className="pt-choice off">{body}</div>}
              </div>
            );
          })}
        </div>
      ))}
      {!shown.length && <p className="muted pt-empty">{needle ? 'No services match.' : 'No services yet (Clinic setup › Services).'}</p>}
      {other && (
        <div className="pt-list">
          {writing ? (
            <NeedCard
              title="Others" label="Which service do they need?" placeholder="e.g. braces consultation"
              hint={`Books a ${other.durationMin} min visit for it${other.price != null ? ` (${formatMoney(other.price, currency)})` : ''}.`}
              start={wasOther ? reason : ''} kinds={kindsOf(other)} startCare={care} onNext={(need, kind) => onPick([other.id], need, kind)} onCancel={() => setWriting(false)} cancelLabel="Cancel"
            />
          ) : (
            <ChoiceCard onClick={() => { setPicked([]); setWriting(true); }}>
              <span className="pt-tile violet" aria-hidden="true"><Icon name="edit" size={19} /></span>
              <span className="pt-choice-body"><b>Others</b><span className="muted small">Not in the list? Write the service they want.</span></span>
              {other.price != null && <span className="pt-price">{formatMoney(other.price, currency)}</span>}
            </ChoiceCard>
          )}
        </div>
      )}
      {chosen.length > 0 && (
        <div className="pt-cta pt-svc-continue">
          <button type="button" className="btn primary lg block" onClick={() => onPick(picked)}>
            Continue with {chosen.length === 1 ? '1 service' : `${chosen.length} services`} · {chosen.reduce((n, s) => n + s.durationMin, 0)} min
          </button>
          <p className="muted small pt-center mt-8">{chosen.map((s) => s.name).join(' + ')}{full ? ` (${MAX_SERVICES} at most)` : ''}</p>
        </div>
      )}
      {emergency && (
        <div className="pt-emergency-cta">
          <span className="pt-emergency-ic" aria-hidden="true"><Icon name="siren" size={22} /></span>
          <span className="pt-emergency-text"><b>Need to be seen today?</b><span>Pain, swelling, bleeding or an injury that can’t wait</span></span>
          <button type="button" className="btn pt-emergency-btn" onClick={() => onType('emergency')}>Book an emergency visit<Icon name="arrow" size={16} /></button>
        </div>
      )}
    </>
  );
}

/** Several services in one visit, as the server books them: one after another, the prices added. */
function combine(list) {
  if (list.length < 2) return list[0] ?? null;
  return {
    ...list[0],
    name: list.map((s) => s.name).join(' + '),
    durationMin: list.reduce((n, s) => n + s.durationMin, 0),
    price: list.every((s) => s.price != null) ? list.reduce((n, s) => n + Number(s.price), 0) : null,
  };
}

function PractitionerStep({ who, practitionerId, onPick, error, walkIn }) {
  if (who.error) return <ErrorBox error={who.error} onRetry={who.reload} />;
  if (!who.data) return <Skeleton kind="cards" />;
  const none = <span className="muted small">No free times in the next 30 days</span>;
  const next = (when) => <span className="pt-next"><Icon name="clock" size={13} />Next: {when}</span>;
  return (
    <>
      <StepHead title="Choose the practitioner" text={walkIn ? 'Pick who they’d like to see, or Any available for whoever is free now.' : 'Pick who they’d like to see, or Any available for the soonest time.'} />
      <FieldErr msg={error} />
      <div className="pt-list pt-svc-list">
        <ChoiceCard selected={practitionerId === 'any'} onClick={() => onPick('any')} label="Any available">
          <span className="pt-avatar any" aria-hidden="true"><Icon name="users" size={18} /></span>
          <span className="pt-choice-body"><b>Any available</b>{who.data.any ? <span className="pt-tags">{next(who.data.any)}</span> : none}</span>
        </ChoiceCard>
        {who.data.practitioners.map((p) => {
          const away = !p.next && p.onLeaveUntil;
          const body = (
            <>
              <PractitionerMark p={p} />
              <span className="pt-choice-body">
                <b>{p.name}</b>
                <span className="muted small">{[p.title, p.qualifications].filter(Boolean).join(' · ')}</span>
                {p.languages.length > 0 && <span className="pt-meta"><Icon name="globe" size={14} />Speaks {p.languages.join(', ')}</span>}
                <span className="pt-tags">
                  {away ? <span className="muted small">On leave until {dateLabel(p.onLeaveUntil, { day: 'numeric', month: 'short' })} · not bookable</span> : p.next ? next(p.next) : none}
                </span>
              </span>
            </>
          );
          return away
            ? <div key={p.id} className="pt-choice off">{body}</div>
            : <ChoiceCard key={p.id} selected={practitionerId === p.id} onClick={() => onPick(p.id)} label={p.name}>{body}</ChoiceCard>;
        })}
      </div>
      {!who.data.practitioners.length && <p className="muted pt-empty">No one offers this yet (Staff &amp; roles).</p>}
      {!walkIn && who.data.practitioners.length > 0 && (
        <div className="pt-skip-cta">
          <span className="pt-skip-ic" aria-hidden="true"><Icon name="clock" size={22} /></span>
          <span className="pt-skip-text"><b>Not sure who to see?</b><span>Skip this step and get the soonest free time with any practitioner.</span></span>
          <button type="button" className="btn pt-skip-btn" onClick={() => onPick('any')}>Skip to the soonest time<Icon name="arrow" size={16} /></button>
        </div>
      )}
    </>
  );
}

/** The day strip and the times of the chosen day, as in the portal. */
function TimePicker({ form, days, times, date, time, onFrom, onDate, onTime, children }) {
  const list = days.data?.days ?? [];
  const day = list.find((d) => d.date === date);
  const parts = ['Morning', 'Afternoon', 'Evening'].map((p) => ({ part: p, times: (times.data?.times ?? []).filter((t) => t.part === p) })).filter((p) => p.times.length);
  const monthOf = (iso) => dateLabel(iso, { month: 'long', year: 'numeric' });
  const months = list.length ? [...new Set([monthOf(list[0].date), monthOf(list.at(-1).date)])].join(' – ') : '';
  const anyTaken = parts.some((p) => p.times.some((t) => !t.free));
  const closed = times.data?.closed || day?.status === 'closed';
  const tzName = useMemo(() => new Intl.DateTimeFormat('en-IN', { timeZone: form.timezone, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value ?? form.timezone, [form.timezone]);
  return (
    <section className="pt-card pt-picker">
      <div className="pt-picker-head">
        <h2 className="pt-h2 first">Available times</h2>
        <span className="pt-tz"><Icon name="globe" size={14} />Clinic time · {tzName}</span>
      </div>
      <ErrorBox error={days.error} onRetry={days.reload} />
      {days.data && (
        <>
          <div className="pt-month">
            <b>{months}</b>
            <div className="pt-month-nav">
              <button type="button" className="pt-arrow back" aria-label="Back to this week" title="Back to this week" disabled={!(days.data.from > days.data.today)} onClick={() => onFrom('')}><Icon name="chevron" size={18} /></button>
              <button type="button" className="pt-arrow" aria-label="Later dates" title="Later dates" onClick={() => onFrom(nextDay(list.at(-1).date))}><Icon name="chevron" size={18} /></button>
            </div>
          </div>
          <div className="pt-days" role="radiogroup" aria-label="Day">
            {list.map((d) => {
              const off = d.status !== 'open';
              return (
                <button
                  key={d.date} type="button" role="radio" aria-checked={d.date === date} data-date={d.date}
                  className={`pt-day ${d.date === date ? 'on' : ''} ${off ? 'off' : ''} ${d.status === 'holiday' ? 'holiday' : ''} ${d.date === days.data.today ? 'today' : ''}`}
                  onClick={() => onDate(d.date)}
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
      {!times.data && !times.error && <Skeleton kind="times" />}
      <ErrorBox error={times.error} onRetry={times.reload} />
      {times.data && (parts.length ? (
        <div className="pt-times">
          {parts.map((p) => (
            <div key={p.part}>
              <h3><span className={`pt-part-ic ${p.part.toLowerCase()}`}><Icon name={PART_ICON[p.part]} size={15} /></span>{p.part}{' '}<span className="pt-part-count">{p.times.filter((t) => t.free).length} free</span></h3>
              <div className="pt-time-grid" role="radiogroup" aria-label={`${p.part} times`}>
                {p.times.map((t) => (
                  <button
                    key={t.time} type="button" role="radio" aria-checked={time === t.time} disabled={!t.free}
                    className={`pt-time ${time === t.time ? 'on' : ''}`} onClick={() => onTime(t.time)} aria-label={t.free ? t.time : `${t.time}, taken`}
                  >
                    {t.time}
                  </button>
                ))}
              </div>
            </div>
          ))}
          {anyTaken && <p className="muted small pt-taken-note"><span className="pt-taken-dot" aria-hidden="true" />Times in red are already booked or held by someone else.</p>}
        </div>
      ) : (
        <p className={`muted pt-empty ${closed ? 'pt-day-closed' : ''}`}>
          {closed && <Icon name="calendar" size={18} />}
          {times.data.closed === 'holiday' ? `Closed for ${times.data.holiday || 'a holiday'}.` : closed ? 'No one offering this service works this day.' : 'No free times this day. Try another day.'}
        </p>
      ))}
      {children}
    </section>
  );
}

/** Loads a path that changes as things are picked; the answer before is cleared at once, or kept until the next (`keep`). */
function usePicked(path, keep = false) {
  const { api } = useClinic();
  const [state, setState] = useState({ path: null, data: null, error: null });
  const [again, setAgain] = useState(0);
  useEffect(() => {
    if (!path) { setState({ path: null, data: null, error: null }); return undefined; }
    let live = true;
    api(path).then((data) => live && setState({ path, data, error: null }), (error) => live && setState({ path, data: null, error }));
    return () => { live = false; };
  }, [path, api, again]);
  const now = keep || state.path === path;
  return { data: now ? state.data : null, error: now ? state.error : null, reload: () => setAgain((n) => n + 1) };
}

function BookFlow({ form, params }) {
  const { api, to, user, slug } = useClinic();
  const navigate = useNavigate();
  const loc = useLocation();
  const warning = loc.state?.warning; // just registered, but the sign-in email didn't go out
  const original = form.original;
  const [mode, setMode] = useState(original ? 'reschedule' : params.get('mode') === 'walk_in' ? 'walk_in' : 'scheduled');
  const walkIn = mode === 'walk_in';
  const steps = STEPS[mode];

  // ---- what is chosen
  const [patient, setPatient] = useState(form.patient);
  // One service, or several in one visit; the server takes them as "id,id".
  const [serviceIds, setServiceIds] = useState(() => (original ? original.serviceIds : form.services.some((s) => s.id === params.get('service')) ? [params.get('service')] : []));
  const serviceId = serviceIds.join(',');
  const [care, setCare] = useState(original?.care ?? ''); // the kind of care an emergency or "Others" visit needs
  const [practitionerId, setPractitionerId] = useState(params.get('practitioner') ?? original?.practitionerId ?? 'any');
  // Dropped on the calendar (FD-08), or a free time clicked there: the practitioner is chosen already, and the time.
  const fromCalendar = useRef(Boolean(params.get('practitioner')));
  const [dropped, setDropped] = useState(params.get('time'));
  const [dropNote, setDropNote] = useState(null);
  const askedDate = params.get('date') ?? original?.date ?? null;
  const [date, setDate] = useState(askedDate ?? form.today);
  const [from, setFrom] = useState(askedDate && askedDate > form.today ? askedDate : '');
  const [time, setTime] = useState('');

  // ---- the details
  const [reason, setReason] = useState('');
  const [allergies, setAllergies] = useState('');
  const [conditions, setConditions] = useState('');
  const [note, setNote] = useState(original?.note ?? '');
  const [moveReason, setMoveReason] = useState('');
  const [repeat, setRepeat] = useState(false);
  const [everyWeeks, setEveryWeeks] = useState(1);
  const [count, setCount] = useState('4');
  const [notify, setNotify] = useState(true);
  const [askDeposit, setAskDeposit] = useState(false); // FD-17: a payment link with the booking
  const [deposit, setDeposit] = useState('');

  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [waitMsg, setWaitMsg] = useState(null);
  const clear = (k) => setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e));

  const picked = serviceIds.map((id) => form.services.find((s) => s.id === id)).filter(Boolean);
  // A booking being moved keeps its own name (the server books all its services, even one no longer offered).
  const service = original ? { ...combine(picked), name: original.service, durationMin: original.durationMin } : combine(picked);
  const special = !original && service && service.kind !== 'regular' ? service.kind : null; // emergency | other
  const offersAll = (pid, ids) => pid !== 'any' && ids.every((id) => form.services.find((s) => s.id === id)?.kind !== 'regular' || form.practitioners.find((p) => p.id === pid)?.serviceIds.includes(id));

  // ---- the held time: this booking's while the service, practitioner, day and time are the ones held
  const [hold, setHold] = useState(null);
  const [ended, setEnded] = useState(null); // { date, time } once the hold ran out
  const holdId = useRef(null);
  const letGo = (id) => api(`/desk/hold/${id}`, { method: 'DELETE', background: true }).catch(() => {});
  const keepHold = (h) => { holdId.current = h?.id ?? null; rememberHeld(h?.id); setHold(h); };
  useEffect(() => {
    const before = heldBefore();
    if (before) { rememberHeld(null); letGo(before); }
    return () => { if (holdId.current) { letGo(holdId.current); rememberHeld(null); } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pickKey = [serviceId, care, practitionerId, date, time].join('|');
  const held = hold?.key === pickKey ? hold : null;

  // ---- the step: in the browser's history, but never past what is still missing
  const first = useRef(null);
  first.current ??= original ? (params.get('time') && params.get('practitioner') ? 'time' : 'practitioner') : !form.patient ? 'patient' : !service ? 'service' : 'practitioner';
  const missing = !patient ? 'patient' : !service ? 'service' : !walkIn && !held && !ended ? 'time' : 'details';
  let step = loc.state?.step ?? first.current;
  if (!steps.includes(step)) step = 'details';
  if (steps.indexOf(step) > steps.indexOf(missing)) step = missing;
  const hasEmergency = form.services.some((s) => s.kind === 'emergency');
  const type = !hasEmergency ? 'regular' : loc.state?.type ?? null;
  const go = (s, extra = {}) => {
    navigate({ pathname: loc.pathname, search: loc.search }, { state: { ...(warning && { warning }), step: s, ...extra } });
    window.scrollTo(0, 0);
  };
  const typeNow = service ? (service.kind === 'emergency' ? 'emergency' : 'regular') : null;
  const goService = () => go('service', typeNow ? { type: typeNow } : {});
  const next = (after, pid = practitionerId, ids = serviceIds) => {
    let i = steps.indexOf(after) + 1;
    // Opened from the calendar with a practitioner: their step is done already. An emergency or "Others" visit goes
    // to the first free practitioner, as in the portal.
    const own = ids.some((id) => form.services.find((s) => s.id === id)?.kind !== 'regular');
    if (steps[i] === 'service' && ids.length) i += 1;
    if (steps[i] === 'practitioner' && ids.length && (own || (fromCalendar.current && offersAll(pid, ids)))) i += 1;
    go(steps[i], steps[i] === 'service' && typeNow ? { type: typeNow } : {});
  };
  const prev = steps[steps.indexOf(step) - 1];
  const back = step === 'service' && hasEmergency && type ? () => go('service') : prev ? () => (prev === 'service' ? goService() : go(prev)) : null;

  // ---- free times
  const skip = original ? `&skip=${original.id}` : '';
  const mine = `${hold ? `&hold=${hold.id}` : ''}${care ? `&care=${encodeURIComponent(care)}` : ''}`;
  const who = usePicked(serviceId && step === 'practitioner' ? `/desk/practitioners?serviceId=${serviceId}${skip}${mine}` : null);
  const days = usePicked(serviceId && !walkIn && step === 'time' ? `/desk/days?serviceId=${serviceId}&practitionerId=${practitionerId}&from=${from}${skip}${mine}` : null, true);
  const times = usePicked(serviceId && !walkIn && step === 'time' && date ? `/desk/times?${new URLSearchParams({ serviceId, practitionerId, date })}${skip}${mine}` : null);
  // A day off the strip (its first load, or another practitioner) moves to the first open day; so does today when
  // nobody asked for a date and it has nothing free.
  const firstStrip = useRef(true);
  useEffect(() => {
    const list = days.data?.days;
    if (!list) return;
    const here = list.find((d) => d.date === date);
    if (!here || (firstStrip.current && !askedDate && here.status !== 'open')) { setDate(list.find((d) => d.status === 'open')?.date ?? list[0].date); setTime(''); }
    firstStrip.current = false;
  }, [days.data, date, askedDate]);
  // The free time nearest to where it was dropped or clicked (within 30 minutes), once the times are in.
  useEffect(() => {
    if (!times.data) return;
    const free = times.data.times.filter((t) => t.free);
    if (dropped) {
      const far = (t) => Math.abs(toMin(t.time) - toMin(dropped));
      const near = free.filter((t) => far(t) <= 30).sort((a, b) => far(a) - far(b))[0];
      if (near) setTime(near.time);
      setDropNote(near ? null : `No free time near ${dropped}. Choose another.`);
      setDropped(null);
    } else if (time && !free.some((t) => t.time === time)) setTime('');
  }, [dropped, times.data, time]);

  // ---- picking
  const pickPatient = (p) => { setPatient(p); clear('patientId'); setWaitMsg(null); if (held) go('details'); else next('patient'); };
  const pickService = (ids, need, kind = '') => {
    setServiceIds(ids);
    setCare(kind);
    clear('serviceId');
    setWaitMsg(null);
    if (need) setReason(need);
    else if (special) setReason(''); // it said what the emergency or other service was
    const keeps = offersAll(practitionerId, ids);
    if (practitionerId !== 'any' && !keeps) { setPractitionerId('any'); fromCalendar.current = false; }
    next('service', keeps ? practitionerId : 'any', ids);
  };
  const pickPractitioner = (id) => { setPractitionerId(id); clear('practitionerId'); setWaitMsg(null); fromCalendar.current = false; if (id === 'any' && special && !care && service.care?.length) goService(); else go(steps[steps.indexOf('practitioner') + 1]); };
  const switchMode = (m) => {
    if (m === 'walk_in' && hold) { letGo(hold.id); keepHold(null); }
    setEnded(null);
    setFailure(null);
    setMode(m);
  };
  const holdIt = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const { hold: h } = await api('/desk/hold', { method: 'POST', body: { serviceId, care, practitionerId, date, time, rescheduleOf: original?.id, replaceHoldId: hold?.id } });
      keepHold({ ...h, key: pickKey, until: Date.now() + h.secondsLeft * 1000 });
      setEnded(null);
      setDropNote(null);
      go('details');
    } catch (err) {
      if (err.code === 'TAKEN') { setTime(''); times.reload(); days.reload(); }
      setFailure(err.fields ? { message: Object.values(err.fields)[0] } : err);
    } finally {
      setBusy(false);
    }
  };
  const holdOver = () => { setEnded({ date: held.date, time: held.time }); keepHold(null); setFailure(null); };
  const secondsLeft = useMemo(() => (held ? Math.max(0, Math.round((held.until - Date.now()) / 1000)) : null), [held?.id, step]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- the repeat series, from the held time and its practitioner
  const canRepeat = mode === 'scheduled';
  const n = canRepeat && repeat ? Number(count) : 1;
  const series = usePicked(held && step === 'details' && n >= 2 && n <= 12
    ? `/desk/times?${new URLSearchParams({ serviceId, practitionerId: held.practitionerId, date, time, everyWeeks, count: n })}${mine}` : null);

  const canAskDeposit = form.payLinks && canRepeat;
  const problems = () => {
    const out = {};
    if (special && !reason.trim()) out.reason = special === 'emergency' ? 'Write what the emergency is' : 'Write the service they need';
    if (original && !moveReason) out.rescheduleReason = 'Choose a reason';
    if (canRepeat && repeat && !(Number.isInteger(n) && n >= 2 && n <= 12)) out['repeat.count'] = 'Between 2 and 12 visits';
    if (canAskDeposit && askDeposit && !(Number(deposit) > 0)) out.depositAmount = 'Enter the deposit amount';
    return out;
  };
  const showErrors = (fields) => {
    setErrors(fields);
    setTimeout(() => document.querySelector('.desk-book [aria-invalid="true"]')?.scrollIntoView({ block: 'center' }), 0);
  };
  // Which step a server error belongs to.
  const STEP_OF = { patientId: 'patient', serviceId: 'service', practitionerId: 'practitioner', time: 'time', date: 'time' };
  const submit = async (e) => {
    e?.preventDefault();
    const bad = problems();
    setFailure(null);
    showErrors(bad);
    if (Object.keys(bad).length) return;
    setBusy(true);
    try {
      const r = await api('/appointments', {
        method: 'POST',
        body: {
          patientId: patient.id, serviceId, care, practitionerId, mode: walkIn ? 'walk_in' : 'scheduled', date, time, holdId: held?.id ?? null,
          ...(original ? { rescheduleOf: original.id, rescheduleReason: moveReason } : { reason, allergies, conditions }), note, notify,
          repeat: n > 1 ? { everyWeeks: Number(everyWeeks), count: n } : null, depositAmount: askDeposit && canAskDeposit ? deposit : null,
        },
      });
      const booked = r.appointments[0];
      holdId.current = null; // it became the booking
      rememberHeld(null);
      // Booked from the calendar or a visit's follow-up step: back to it, with the result as a notice.
      const backTo = params.get('back');
      const target = backTo === 'calendar' ? `calendar?date=${booked.date}` : /^visits\/[0-9a-f-]{36}\/\d$/.test(backTo ?? '') ? backTo : null;
      if (target) {
        const more = r.appointments.length > 1 ? ` and ${r.appointments.length - 1} more` : '';
        navigate(to(target), { state: { notice: `${original ? 'Moved' : walkIn ? 'Walk-in added' : 'Booked'}: ${patient.name}, ${walkIn ? 'now' : booked.when}${more} with ${booked.practitioner}. Ref ${booked.ref}. ${sentText(r)}` } });
        return;
      }
      navigate({ pathname: loc.pathname, search: loc.search }, {
        replace: true,
        state: { done: { mode, visits: r.appointments, skipped: r.skipped, sent: sentText(r), linkFailed: !!r.payLink?.error, service: service.name, durationMin: service.durationMin, patient: { id: patient.id, name: patient.name, patientNo: patient.patientNo } } },
      });
      window.scrollTo(0, 0);
    } catch (err) {
      const fields = err.fields ?? {};
      showErrors(fields);
      const earlier = steps.find((s) => Object.keys(fields).some((k) => STEP_OF[k] === s));
      const free = () => { if (hold) letGo(hold.id); keepHold(null); };
      if (err.code === 'TAKEN') { free(); setTime(''); go('time'); }
      if (!Object.keys(fields).length) setFailure(err);
      else if (earlier) { if (earlier === 'time') { free(); setFailure({ message: fields.time ?? fields.date }); } go(earlier); }
      setBusy(false);
    }
  };
  const waitlist = async () => {
    setFailure(null);
    try {
      const r = await api('/waitlist', { method: 'POST', body: { patientId: patient.id, serviceId, practitionerId } });
      setWaitMsg(r.already ? `${patient.name} is already on the waiting list for this.` : `${patient.name} is on the waiting list.`);
    } catch (err) {
      setFailure(err);
    }
  };

  /** What was already chosen (a walk-in, the time picked on the calendar), to come back to after registering a patient. */
  const keep = () => {
    const q = new URLSearchParams(params);
    q.delete('patient');
    if (walkIn) q.set('mode', 'walk_in');
    else q.delete('mode');
    return q.toString();
  };

  // ---- the booking so far
  const pickedName = practitionerId === 'any' ? 'Any available' : form.practitioners.find((p) => p.id === practitionerId)?.name ?? 'Any available';
  const shownTime = held ?? (time && step === 'time' ? { date, time } : null);
  const at = (s) => (s !== step ? (s === 'service' ? goService : () => go(s)) : undefined);
  const summary = (
    <Summary
      rows={[
        original && { label: 'Current time', value: original.when },
        { label: 'Patient', value: patient?.name ?? 'Not chosen yet', onChange: original || !patient ? undefined : at('patient') },
        service && { label: 'Service', value: <>{service.name} · {service.durationMin} min{!original && service.price != null && <span className="muted small desk-price">{formatMoney(service.price, form.currency)}{n > 1 ? ' per visit' : ''}</span>}</>, onChange: original ? undefined : at('service') },
        service && steps.indexOf(step) >= steps.indexOf('practitioner') && { label: 'Practitioner', value: held && practitionerId === 'any' ? `${held.practitioner} (any available)` : pickedName, onChange: at('practitioner') },
        walkIn ? service && { label: 'Time', value: 'Now (walk-in)' }
          : shownTime && { label: original ? 'New time' : 'Time', value: `${dateLabel(shownTime.date)}, ${shownTime.time}${held?.rooms.length ? ` · ${held.rooms.join(', ')}` : ''}`, onChange: at('time') },
      ]}
    />
  );
  const facts = service && `${service.name} · ${service.durationMin} min`;
  const titles = {
    patient: ['Book appointment', walkIn ? 'Walk-in, seen today' : 'Choose the patient first'],
    service: ['Book appointment', patient && `For ${patient.name}`],
    practitioner: ['Choose practitioner', facts],
    time: [original ? 'Pick a new time' : 'Pick a time', facts],
    details: [original ? 'Confirm new time' : walkIn ? 'Add the walk-in' : 'Patient details', held && !original ? `${held.when} to ${held.endTime}` : facts],
  }[step];
  const invalid = Object.values(errors).some(Boolean);
  const field = (k) => ({ 'aria-invalid': !!errors[k] });

  const noteField = (
    <div className="field">
      <label htmlFor="book-note">Note for practitioner <span className="opt">Optional</span></label>
      <textarea id="book-note" className="input" rows={2} maxLength={300} value={note} placeholder="e.g. nervous about needles, came with a family member" onChange={(e) => { setNote(e.target.value.replace(/^\s+/, '')); clear('note'); }} {...field('note')} />
      <FieldErr msg={errors.note} />
    </div>
  );
  const notifyTile = (
    <label className={`pt-radio ${notify ? 'on' : ''}`}>
      <input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} />
      <Icon name="message" size={17} />
      <span>{original ? 'Tell the patient' : 'Send confirmation'}</span>
    </label>
  );
  const policy = <div className="pt-policy mt-16"><Icon name="info" size={16} /><p><b>Cancellation policy for the patient.</b> {form.rules.policy}</p></div>;
  const trouble = (
    <>
      <ErrorBox error={failure} />
      {invalid && !failure && <p className="alert error" role="alert">Check the highlighted fields.</p>}
    </>
  );

  return (
    <Frame
      steps={steps} at={step} title={titles[0]} subtitle={titles[1]} onBack={back} aside={summary}
      side={!original && (
        <div className="desk-kind" role="group" aria-label="Kind of booking">
          <button type="button" className={walkIn ? '' : 'on'} aria-pressed={!walkIn} onClick={() => switchMode('scheduled')}>Scheduled</button>
          <button type="button" className={walkIn ? 'on' : ''} aria-pressed={walkIn} onClick={() => switchMode('walk_in')}>Walk-in (now)</button>
        </div>
      )}
      banner={(
        <>
          {warning && <div className="alert warn mb-16" role="alert">{warning}</div>}
          {original?.insideCutoff && (
            <div className="alert warn mb-16">
              Inside the free-cancellation window ({original.freeCancellationHours} hours). {original.mayMoveLate ? 'Moving it is up to the clinic; a paid deposit moves with it. The move is logged.' : 'Moving it needs the “Move bookings inside the cutoff” permission: ask a manager.'}
            </div>
          )}
          {step === 'details' && held && <HoldTimer key={held.id} seconds={secondsLeft} onEnd={holdOver} />}
        </>
      )}
    >
      {step === 'patient' && (
        <PatientStep patient={patient} onPick={pickPatient} error={errors.patientId} registerTo={user.permissions?.['patients.edit'] ? to(`patients/new?then=book&with=${encodeURIComponent(keep())}`) : null} />
      )}
      {step === 'service' && (
        <ServiceStep key={type} form={form} type={type} onType={(t) => go('service', { type: t })} serviceIds={serviceIds} reason={reason} care={care} anyone={practitionerId === 'any'} onPick={pickService} error={errors.serviceId} />
      )}
      {step === 'practitioner' && <PractitionerStep who={who} practitionerId={practitionerId} onPick={pickPractitioner} error={errors.practitionerId} walkIn={walkIn} />}

      {step === 'time' && (
        <>
          <StepHead
            eyebrow={original ? 'Move the booking' : undefined} title={original ? 'Pick a new date and time' : 'Pick a date and time'}
            text={original ? 'Choose a day, then a free time. The current time stays booked until you confirm the new one.' : 'Choose a day, then a free time. The time is held while you finish booking.'}
          />
          {dropNote && <div className="alert info mb-16">{dropNote}</div>}
          <TimePicker form={form} days={days} times={times} date={date} time={time} onFrom={setFrom} onDate={(d) => { setDate(d); setTime(''); setFailure(null); }} onTime={(t) => { setTime(t); setFailure(null); }}>
            {failure && <p className="alert error mt-12" role="alert">{failure.message}</p>}
            <div className="pt-cta">
              <button type="button" className="btn primary lg block" disabled={!time || busy || !times.data} onClick={holdIt}>{time ? `Hold ${dateLabel(date)}, ${time} and continue` : 'Choose a time'}</button>
              <p className="muted small pt-center mt-8">We’ll hold this time for {form.rules.holdMinutes} minutes while you finish.</p>
            </div>
          </TimePicker>
          {/* The waiting list is for one regular service at a time. */}
          {form.waitlist !== false && !original && serviceIds.length === 1 && !special && (
            <section className={`pt-card mt-16 pt-wl-join ${waitMsg ? 'joined' : ''}`} aria-labelledby="wl-title">
              <span className="pt-wl-tile" aria-hidden="true"><Icon name={waitMsg ? 'check' : 'bell'} size={20} /></span>
              <div className="pt-wl-text">
                <h2 id="wl-title">{waitMsg ? 'On the waiting list' : 'No time that works?'}</h2>
                <p className="muted" role={waitMsg ? 'status' : undefined}>{waitMsg ?? `Add ${patient.name} to the waiting list for this service${practitionerId !== 'any' ? ' and practitioner' : ''}.`}</p>
              </div>
              {!waitMsg && <button type="button" className="btn pt-icon-btn pt-wl-btn" onClick={waitlist}><Icon name="bell" size={15} />Add to waiting list</button>}
            </section>
          )}
        </>
      )}

      {step === 'details' && !walkIn && !held && ended && (
        <section className="pt-card pt-center">
          <span className="pt-icon warn" aria-hidden="true"><Icon name="clock" size={22} /></span>
          <h2 className="mt-12">The hold on {ended.time} has ended</h2>
          <p className="mt-12">Someone else may book {dateLabel(ended.date)}, {ended.time} now. The patient, service and what you typed are kept.</p>
          <button type="button" className="btn primary lg block mt-16" onClick={() => go('time')}>See available times again</button>
        </section>
      )}

      {step === 'details' && original && held && (
        <>
          <StepHead eyebrow="Move the booking" title="Confirm the new time" text="The answers, notes and any deposit move with the booking." />
          <form className="pt-card pt-move" onSubmit={submit} noValidate>
            <div className="pt-move-row">
              <div className="pt-move-from"><span className="pt-move-label">Current time</span><b>{original.when}</b><span className="muted small">Freed once you confirm</span></div>
              <span className="pt-move-arrow" aria-hidden="true"><Icon name="chevron" size={20} /></span>
              <div className="pt-move-to">
                <span className="pt-move-label">New time</span>
                <b>{held.when} to {held.endTime}</b>
                <button type="button" className="linklike pt-move-change" onClick={() => go('time')}>Pick another time</button>
              </div>
            </div>
            <div className="pt-form mt-16">
              <div className="field">
                <label htmlFor="book-move-reason">Reason for moving <span className="req" aria-hidden="true">*</span></label>
                <select id="book-move-reason" className="select" value={moveReason} onChange={(e) => { setMoveReason(e.target.value); clear('rescheduleReason'); }} {...field('rescheduleReason')}>
                  <option value="">Choose</option>
                  {form.rescheduleReasons.map((r) => <option key={r}>{r}</option>)}
                </select>
                <FieldErr msg={errors.rescheduleReason} />
              </div>
              {noteField}
              <div className="pt-remind">{notifyTile}</div>
            </div>
            <div className="mt-16">{trouble}</div>
            <button className="btn primary lg block mt-16" disabled={busy}>{busy ? 'Moving…' : 'Move the booking'}</button>
          </form>
        </>
      )}

      {step === 'details' && !original && (walkIn || held) && (
        <>
          <StepHead title="Check and confirm" text={walkIn ? 'The walk-in joins today’s queue now, as arrived.' : 'Check who it is for and add what the practitioner should know.'} />
          <form onSubmit={submit} noValidate className="pt-stack">
            <section className="pt-card">
              <h2 className="pt-card-h"><span className="pt-ic teal"><Icon name="user" size={16} /></span>Patient details</h2>
              <div className="desk-who mt-12">
                <span className={`pt-avatar tone-${toneOf(patient.name)}`} aria-hidden="true">{initialsOf(patient.name)}</span>
                <span className="pt-choice-body">
                  <b>{patient.name}</b>
                  <span className="muted small">{patientLine(patient)}</span>
                  {patient.alerts?.length > 0 && <span className="pt-tags"><AlertChips alerts={patient.alerts} /></span>}
                </span>
                <button type="button" className="btn sm" onClick={() => go('patient')}>Change patient</button>
              </div>
              <div className="pt-form mt-16">
                <div className="field">
                  <label htmlFor="book-reason">
                    {special === 'emergency' ? 'What’s the emergency?' : special ? 'Which service do they need?' : 'Reason for visit'} {special ? <span className="req" aria-hidden="true">*</span> : <span className="opt">Optional</span>}
                  </label>
                  <input id="book-reason" className="input" maxLength={300} value={reason} placeholder={special === 'emergency' ? 'e.g. severe toothache since last night, swelling' : 'e.g. sensitivity in lower teeth'} onChange={(e) => { setReason(e.target.value); clear('reason'); }} {...field('reason')} />
                  <FieldErr msg={errors.reason} />
                </div>
                {noteField}
              </div>
            </section>

            <section className="pt-card">
              <h2 className="pt-card-h"><span className="pt-ic rose"><Icon name="activity" size={16} /></span>Health questions</h2>
              <p className="muted small pt-card-sub">Helps the practitioner prepare.{user.permissions?.['patients.edit'] ? ' New ones are added to the patient’s medical alerts.' : ''} Type each one and press Enter.</p>
              <div className="pt-form mt-12">
                <div className="field">
                  <label htmlFor="book-allergies">Allergies <span className="opt">Optional</span></label>
                  <TagInput id="book-allergies" placeholder="e.g. Penicillin (leave empty if none)" maxLength={300} value={allergies} invalid={!!errors.allergies} onChange={(t) => { setAllergies(t); clear('allergies'); }} />
                  <FieldErr msg={errors.allergies} />
                </div>
                <div className="field">
                  <label htmlFor="book-conditions">Current medicines or conditions <span className="opt">Optional</span></label>
                  <TagInput id="book-conditions" placeholder="e.g. Diabetes or Metformin daily" maxLength={500} value={conditions} invalid={!!errors.conditions} onChange={(t) => { setConditions(t); clear('conditions'); }} />
                  <FieldErr msg={errors.conditions} />
                </div>
              </div>
            </section>

            <section className="pt-card">
              <h2 className="pt-card-h"><span className="pt-ic amber"><Icon name="bell" size={16} /></span>Confirmation{canRepeat && ' and follow-ups'}</h2>
              <div className="pt-remind mt-12">
                {notifyTile}
                {canAskDeposit && (
                  <label className={`pt-radio ${askDeposit ? 'on' : ''}`}>
                    <input type="checkbox" checked={askDeposit} onChange={(e) => { setAskDeposit(e.target.checked); clear('depositAmount'); if (!deposit) setDeposit(String(picked.reduce((x, s) => x + (s.deposit ?? 0), 0) || '')); }} />
                    <Icon name="card" size={17} />
                    <span>Send a payment link for a deposit</span>
                  </label>
                )}
                {canRepeat && (
                  <label className={`pt-radio ${repeat ? 'on' : ''}`}>
                    <input type="checkbox" checked={repeat} onChange={(e) => { setRepeat(e.target.checked); clear('repeat.count'); }} />
                    <Icon name="calendar" size={17} />
                    <span>Repeat as follow-up series</span>
                  </label>
                )}
              </div>
              {((canAskDeposit && askDeposit) || (canRepeat && repeat)) && (
                <div className="pt-form mt-16">
                  {canAskDeposit && askDeposit && (
                    <div className="field">
                      <label htmlFor="book-deposit">Deposit ({form.currency})</label>
                      <input id="book-deposit" className="input" inputMode="decimal" value={deposit} onChange={(e) => { setDeposit(e.target.value.replace(/[^0-9.]/g, '')); clear('depositAmount'); }} {...field('depositAmount')} />
                      <FieldErr msg={errors.depositAmount} />
                    </div>
                  )}
                  {canRepeat && repeat && (
                    <>
                      <div className="pt-two">
                        <div className="field">
                          <label htmlFor="repeat-every">Every</label>
                          <select id="repeat-every" className="select" value={everyWeeks} onChange={(e) => setEveryWeeks(e.target.value)}>
                            {form.repeatWeeks.map((w) => <option key={w} value={w}>{w === 1 ? '1 week' : `${w} weeks`}</option>)}
                          </select>
                        </div>
                        <div className="field">
                          <label htmlFor="repeat-count">Number of visits</label>
                          <input id="repeat-count" type="number" className="input" min={2} max={12} value={count} onChange={(e) => { setCount(e.target.value); clear('repeat.count'); }} {...field('repeat.count')} />
                          <FieldErr msg={errors['repeat.count']} />
                        </div>
                      </div>
                      {n >= 2 && n <= 12 && (series.data?.series ? (
                        <div className="series-chips">{series.data.series.map((v) => <span key={v.no} className={`badge ${v.failed ? 'danger' : v.moved ? 'warn' : 'ok'}`}>{v.label}</span>)}</div>
                      ) : series.error ? <ErrorBox error={series.error} onRetry={series.reload} /> : <p className="muted small">Working out the visits…</p>)}
                    </>
                  )}
                </div>
              )}
              {!walkIn && policy}
            </section>
            {trouble}
            <button className="btn primary lg block" disabled={busy}>{busy ? 'Booking…' : walkIn ? 'Add walk-in' : 'Confirm booking'}</button>
          </form>
        </>
      )}
    </Frame>
  );
}

/** What went to the patient: "Confirmation sent by WhatsApp and email. Payment link sent by SMS." */
function sentText(r) {
  const sent = r.sent.length ? `Confirmation sent by ${r.sent.join(' and ')}.` : 'No confirmation was sent.';
  const link = !r.payLink ? '' : r.payLink.error ? ` The payment link wasn’t sent: ${r.payLink.error}` : ` Payment link sent by ${r.payLink.sent}.`;
  return sent + link;
}

/** Booked: the portal's confirmation, with what the desk does next. Kept in the history entry, so a reload shows it again. */
function Done({ done }) {
  const { to, user } = useClinic();
  const { mode, visits, patient } = done;
  const v = visits[0];
  const day = dateLabel(v.date, { weekday: 'long', day: 'numeric', month: 'long' });
  const row = (tone, icon, label, value) => <div><span className={`pt-summary-icon tone-${tone}`} aria-hidden="true"><Icon name={icon} size={16} /></span><dt>{label}</dt><dd>{value}</dd></div>;
  return (
    <Frame steps={STEPS[mode]} at="done" title={mode === 'reschedule' ? 'Booking moved' : mode === 'walk_in' ? 'Walk-in added' : 'Appointment booked'} subtitle={`Ref ${v.ref}`}>
      <div className="pt-done-grid">
        <div className="pt-done-main">
          <section className="pt-card pt-done" role="status">
            <span className="pt-done-check" aria-hidden="true"><Icon name="check" size={28} strokeWidth={2.4} /></span>
            <div className="pt-done-text">
              <h2>{mode === 'walk_in' ? `${patient.name} is in today’s queue` : `${patient.name} is ${mode === 'reschedule' ? 'moved to' : 'booked for'} ${day} at ${v.time}`}</h2>
              <p className={done.linkFailed ? 'error-text' : 'muted'}>{done.sent}</p>
            </div>
            <span className="pt-ref">Booking ref <b>{v.ref}</b></span>
          </section>
          <section className="pt-card pt-ticket" aria-label="Booking details">
            <div className="pt-ticket-top">
              <div className="pt-date-tile" aria-hidden="true">
                <span className="pt-date-month">{dateLabel(v.date, { month: 'short' })}</span>
                <b className="pt-date-day">{Number(v.date.slice(8))}</b>
                <span className="pt-date-wday">{dateLabel(v.date, { weekday: 'short' })}</span>
              </div>
              <div className="pt-ticket-main"><b>{v.time} – {v.endTime}</b><span>{done.service} · {done.durationMin} min</span></div>
            </div>
            <dl className="pt-facts pt-ticket-rows">
              {row('practitioner', 'user', 'Practitioner', v.practitioner)}
              {row('patient', 'users', 'Patient', <>{patient.name}<span className="muted small">{patient.patientNo}</span></>)}
            </dl>
          </section>
          {(visits.length > 1 || done.skipped > 0) && (
            <section className="pt-card" aria-labelledby="done-series">
              <h2 id="done-series" className="pt-card-h"><span className="pt-ic amber"><Icon name="calendar" size={16} /></span>All {visits.length} visits</h2>
              <div className="series-chips mt-12">{visits.map((x) => <span key={x.id} className="badge ok">{x.when}</span>)}</div>
              {done.skipped > 0 && <p className="muted small mt-12">{done.skipped === 1 ? '1 visit had' : `${done.skipped} visits had`} no free time within 2 weeks and {done.skipped === 1 ? 'wasn’t' : 'weren’t'} booked.</p>}
            </section>
          )}
        </div>
        <div className="pt-done-side">
          <section className="pt-card pt-whatnext" aria-labelledby="next-h">
            <h2 id="next-h" className="pt-card-h"><span className="pt-ic teal"><Icon name="listChecks" size={16} /></span>What’s next</h2>
            <div className="pt-next-actions">
              {user.permissions?.['patients.view'] && user.permissions['patients.view'] !== 'none' && <Link className="btn" to={to(`patients/${patient.id}`)}><Icon name="user" size={17} />Open patient record</Link>}
              {mode !== 'walk_in' && <Link className="btn" to={to(`calendar?date=${v.date}`)}><Icon name="calendar" size={17} />See it in the calendar</Link>}
              <Link className="btn" to={to(`appointments/new?patient=${patient.id}`)}><Icon name="plus" size={17} />Book another visit</Link>
            </div>
          </section>
          <Link className="btn primary lg block" to={to('today')}>Go to today’s list</Link>
          <Link className="btn lg block pt-done-again" to={to('appointments/new')}>Book for another patient</Link>
        </div>
      </div>
    </Frame>
  );
}

function LoadedFlow({ params }) {
  const qs = new URLSearchParams();
  if (params.get('patient')) qs.set('patientId', params.get('patient'));
  if (params.get('reschedule')) qs.set('reschedule', params.get('reschedule'));
  const { data, error, reload } = useClinicData(`/desk/book?${qs}`);
  if (error || !data) {
    const steps = STEPS[params.get('reschedule') ? 'reschedule' : params.get('mode') === 'walk_in' ? 'walk_in' : 'scheduled'];
    return (
      <Frame steps={steps} at={steps[0]} title={params.get('reschedule') ? 'Move the booking' : 'Book appointment'} aside={error ? null : <dl className="pt-summary" aria-busy="true" />}>
        {error ? <ErrorBox error={error} onRetry={reload} /> : <Skeleton kind="cards" />}
      </Frame>
    );
  }
  return <BookFlow form={data} params={params} />;
}

export default function BookAppointment() {
  const [params] = useSearchParams();
  const done = useLocation().state?.done;
  if (done) return <Done done={done} />;
  return <LoadedFlow key={params.toString()} params={params} />;
}
