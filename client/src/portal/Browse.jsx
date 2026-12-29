// Booking steps 1–4: clinic, service, practitioner (optional), and a time, which is held on Continue.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox } from '../components/ui.jsx';
import { UrgentFlow } from './Urgent.jsx';
import { ChoiceCard, dateLabel, FieldErr, holdTokenOf, lastClinicSlug, MobileField, money, portal, PortalPage, rememberClinic, rememberCountry, rememberHold, Skeleton, StepHead, Summary, toneOf, usePatient, usePortal } from './kit.jsx';

/**
 * The specialty tabs. On wide screens they wrap onto more rows, so every specialty shows. On phones they stay on one
 * row that scrolls sideways: a fade and an arrow on the side that has more, and the chosen tab is scrolled into view.
 */
function SpecialtyTabs({ options, value, onChange }) {
  const row = useRef(null);
  const [more, setMore] = useState({ left: false, right: false });
  const measure = () => {
    const el = row.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  };
  useLayoutEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [options.length]);
  // When they pick a tab (not on load, which could move the page).
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    row.current?.querySelector('button.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [value]);
  const nudge = (dir) => row.current?.scrollBy({ left: dir * row.current.clientWidth * 0.7, behavior: 'smooth' });
  return (
    <div className={`pt-spec-wrap${more.left ? ' more-left' : ''}${more.right ? ' more-right' : ''}`}>
      <div ref={row} className="pt-spec-tabs" role="group" aria-label="Specialty" onScroll={measure}>
        {options.map(([key, label, count]) => (
          <button key={key || 'all'} type="button" aria-pressed={value === key} className={value === key ? 'on' : ''} onClick={() => onChange(key)}>
            {label}
            <span className="pt-spec-count">{count}</span>
          </button>
        ))}
      </div>
      {/* Mouse users on a narrow window: the arrows scroll the row; touch users swipe. */}
      {more.left && <button type="button" className="pt-spec-arrow prev" aria-label="Earlier specialties" tabIndex={-1} onClick={() => nudge(-1)}><Icon name="chevron" size={16} /></button>}
      {more.right && <button type="button" className="pt-spec-arrow next" aria-label="More specialties" tabIndex={-1} onClick={() => nudge(1)}><Icon name="chevron" size={16} /></button>}
    </div>
  );
}

const initialsOf = (name = '') => name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
const tel = (phone) => `tel:${String(phone ?? '').replace(/[^+0-9]/g, '')}`;
/** "800 m", "2.4 km", "18 km". */
function PractitionerMark({ p }) {
  const [broken, setBroken] = useState(false);
  if (p.photoUrl && !broken) {
    return <span className="pt-avatar photo" aria-hidden="true"><img src={p.photoUrl} alt="" onError={() => setBroken(true)} /></span>;
  }
  return <span className={`pt-avatar tone-${toneOf(p.name)}`} aria-hidden="true">{p.initials}</span>;
}

/** The clinic's own logo when it has one (and it loads), else its initials on a colour. */
/**
 * /book: each clinic has its own booking page. Opens the clinic last booked with on this device, or says to use the
 * clinic's booking link.
 */
export function BookStart() {
  const slug = lastClinicSlug();
  if (slug) return <Navigate to={`/book/${slug}`} replace />;
  return (
    <PortalPage title="Book an appointment">
      <section className="pt-card pt-book-start">
        <span className="pt-tile blue" aria-hidden="true"><Icon name="calendarCheck" size={24} /></span>
        <h2>Book with your clinic</h2>
        <p className="muted">Open the booking link your clinic shared with you, on its website, a message or a QR code at the front desk.</p>
        <Link className="btn pt-icon-btn" to="/my"><Icon name="calendarCheck" size={16} />See my bookings</Link>
      </section>
    </PortalPage>
  );
}

/** The clinic, its services and practitioners: shared by steps 2–4. */
function useClinic(slug) {
  const r = usePortal(`/c/${slug}/services`);
  const country = r.data?.clinic?.country;
  useEffect(() => { rememberCountry(country); }, [country]);
  useEffect(() => { if (r.data?.clinic) rememberClinic(slug); }, [r.data, slug]);
  return r;
}

function ClosedForBooking({ error, slug }) {
  const { data } = usePortal(error?.code === 'NOT_PUBLISHED' ? `/c/${slug}` : null);
  return (
    <PortalPage title={data?.clinic.name ?? 'Online booking'}>
      <div className="pt-card">
        <p>{error.message}</p>
        {data?.clinic.phone && <a className="btn primary block mt-12" href={tel(data.clinic.phone)}>Call {data.clinic.phone}</a>}
      </div>
    </PortalPage>
  );
}

/**
 * Step 1 (P02), the clinic's own booking page. With emergency booking on, the patient first chooses a regular or an
 * emergency booking. Regular: tick one or more services (a click anywhere on the card ticks it), then Continue; or
 * "Others" (last: they write the service they want). Emergency: what's wrong, then a time today or a call back
 * (Urgent.jsx).
 */
export function ChooseService() {
  const { slug } = useParams();
  const { data, error, reload } = useClinic(slug);
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [tab, setTab] = useState('');
  const [picked, setPicked] = useState([]);
  const [need, setNeed] = useState(null);
  const navigate = useNavigate();
  if (error && ['NOT_PUBLISHED', 'CLINIC_NOT_FOUND'].includes(error.code)) return <ClosedForBooking error={error} slug={slug} />;
  const clinic = data?.clinic;
  const all = data?.services ?? [];
  const emergency = all.find((s) => s.kind === 'emergency' && s.online);
  const other = all.find((s) => s.kind === 'other' && s.online);
  const regular = all.filter((s) => (s.kind ?? 'regular') === 'regular');
  const type = emergency ? params.get('type') : 'regular';
  const needle = q.trim().toLowerCase();
  // A tab per specialty (with All first) once the clinic offers more than one.
  const specialties = [...new Set(regular.map((s) => s.specialty))];
  const inTab = specialties.includes(tab) ? tab : '';
  const services = regular.filter((s) => (!inTab || s.specialty === inTab) && (!needle || `${s.name} ${s.specialty}`.toLowerCase().includes(needle)));
  // Grouped by specialty (the server sends them in that order); a heading only when there is more than one.
  const groups = [];
  for (const s of services) {
    if (groups.at(-1)?.specialty !== s.specialty) groups.push({ specialty: s.specialty, items: [] });
    groups.at(-1).items.push(s);
  }
  const go = (ids) => navigate(`/book/${slug}/${ids.join(',')}`);
  const toggle = (id) => setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  const chosen = picked.map((id) => regular.find((s) => s.id === id)).filter(Boolean);
  const minutes = chosen.reduce((n, s) => n + s.durationMin, 0);
  const choose = (t) => setParams(t ? { type: t } : {});
  return (
    <PortalPage
      title={clinic?.name ?? 'Choose a service'}
      subtitle={clinic && (clinic.todayHours ? `Open today ${clinic.todayHours}` : 'Closed today')}
      back={emergency && type ? `/book/${slug}` : null}
      step={1}
      aside={clinic && <Summary rows={[{ label: 'Clinic', value: [clinic.name, clinic.area].filter(Boolean).join(', ') }]} />}
    >
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Skeleton kind="cards" />}
      {clinic && !type && (
        <>
          <StepHead title="Choose your appointment type" text="Select the type of booking that best fits your need. You can add more details in the next steps." />
          <div className="pt-list pt-type-list">
            <ChoiceCard onClick={() => choose('regular')}>
              <span className="pt-tile blue" aria-hidden="true"><Icon name="calendarCheck" size={24} /></span>
              <span className="pt-choice-body">
                <b>Regular booking</b>
                <span className="muted small">Check-ups, treatments and other planned visits</span>
              </span>
            </ChoiceCard>
            <ChoiceCard onClick={() => choose('emergency')}>
              <span className="pt-tile red" aria-hidden="true"><Icon name="siren" size={24} /></span>
              <span className="pt-choice-body">
                <b>Emergency booking</b>
                <span className="muted small">Pain, swelling, bleeding or an injury that can’t wait</span>
                <span className="pt-meta"><Icon name="clock" size={14} />{emergency.times}</span>
              </span>
            </ChoiceCard>
          </div>
        </>
      )}
      {clinic && type === 'emergency' && emergency && <UrgentFlow slug={slug} clinic={clinic} emergency={emergency} onRegular={() => choose('regular')} />}
      {clinic && type === 'regular' && (
        <>
          <StepHead
            title="Choose a service"
            text={regular.length > 1 ? 'Pick what you’d like to book. Need more than one? Tick them to book them in one visit.' : 'Pick what you’d like to book.'}
          />
          {specialties.length > 1 && (
            <SpecialtyTabs
              value={inTab} onChange={setTab}
              options={[['', 'All', regular.length], ...specialties.map((sp) => [sp, sp, regular.filter((s) => s.specialty === sp).length])]}
            />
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
              const facts = [`${s.durationMin} min`, s.online && `${s.practitioners}\u00a0${s.practitioners === 1 ? 'practitioner' : 'practitioners'}`].filter(Boolean).join(' · ');
              const price = s.price != null && <span className="pt-price">{money(s.price, clinic.currency)}</span>;
              const on = picked.includes(s.id);
              return s.online ? (
                <div key={s.id} className="pt-pick">
                  <input type="checkbox" className="pt-pick-box" aria-label={`Add ${s.name}`} checked={on} onChange={() => toggle(s.id)} />
                  {/* A click anywhere on the card ticks or unticks it; Continue goes on. */}
                  <ChoiceCard selected={on} pressed={on} onClick={() => toggle(s.id)}>
                    <span className="pt-choice-body">
                      <b>{s.name}</b>
                      <span className="pt-meta"><Icon name="clock" size={14} />{facts}</span>
                      {s.deposit > 0 && <span className="pt-tags"><span className="badge warn">{money(s.deposit, clinic.currency)} deposit</span></span>}
                    </span>
                    {price}
                  </ChoiceCard>
                </div>
              ) : (
                <div key={s.id} className="pt-pick">
                  <input type="checkbox" className="pt-pick-box" aria-label={`Add ${s.name}`} disabled />
                  <div className="pt-choice off">
                    <span className="pt-choice-body">
                      <b>{s.name}</b>
                      <span className="pt-meta"><Icon name="clock" size={14} />{facts}</span>
                      <span className="muted small">Not open for online booking yet. <a href={tel(clinic.phone)}>Call {clinic.phone}</a></span>
                    </span>
                    {price}
                  </div>
                </div>
              );
            })}
          </div>
          ))}
          {!services.length && <p className="muted pt-empty">{needle ? 'No services match.' : 'No services can be booked online yet.'}</p>}
          {/* Always last, even when searching: the patient writes the service they want. */}
          {other && (
            <div className="pt-list">
              {need === null ? (
                <ChoiceCard onClick={() => setNeed('')}>
                  <span className="pt-tile violet" aria-hidden="true"><Icon name="edit" size={19} /></span>
                  <span className="pt-choice-body">
                    <b>Others</b>
                    <span className="muted small">Didn’t find your service? Write the one you want.</span>
                  </span>
                  {other.price != null && <span className="pt-price">{money(other.price, clinic.currency)}</span>}
                </ChoiceCard>
              ) : (
                <form className="pt-card" onSubmit={(e) => { e.preventDefault(); if (need.trim()) navigate(`/book/${slug}/${other.id}/time?with=any&need=${encodeURIComponent(need.trim())}`); }}>
                  <b>Others</b>
                  <div className="field mt-8">
                    <label htmlFor="other-need">Which service do you need?</label>
                    <input id="other-need" className="input" maxLength={300} autoFocus placeholder="e.g. braces consultation" value={need} onChange={(e) => setNeed(e.target.value)} />
                    <span className="hint">The clinic books a {other.durationMin} min visit for it{other.price != null ? ` (${money(other.price, clinic.currency)})` : ''}.</span>
                  </div>
                  <div className="row mt-12">
                    <button type="submit" className="btn primary" disabled={!need.trim()}>Continue</button>
                    <button type="button" className="btn" onClick={() => setNeed(null)}>Cancel</button>
                  </div>
                </form>
              )}
            </div>
          )}
          {chosen.length > 0 && (
            <div className="pt-cta pt-svc-continue">
              <button type="button" className="btn primary lg block" onClick={() => go(picked)}>
                Continue with {chosen.length === 1 ? '1 service' : `${chosen.length} services`} · {minutes} min
              </button>
              <p className="muted small pt-center mt-8">{chosen.map((s) => s.name).join(' + ')}</p>
            </div>
          )}
          {emergency && (
            <div className="pt-emergency-cta">
              <span className="pt-emergency-ic" aria-hidden="true"><Icon name="siren" size={22} /></span>
              <span className="pt-emergency-text"><b>Need to be seen today?</b><span>Pain, swelling, bleeding or an injury that can’t wait</span></span>
              <button type="button" className="btn pt-emergency-btn" onClick={() => choose('emergency')}>Book an emergency visit<Icon name="arrow" size={16} /></button>
            </div>
          )}
        </>
      )}
    </PortalPage>
  );
}

/** Step 3 (P03): any available, or a chosen practitioner. */
export function ChoosePractitioner() {
  const { slug, serviceId } = useParams();
  const clinicData = useClinic(slug);
  const { data, error, reload } = usePortal(`/c/${slug}/services/${serviceId}/practitioners`);
  const navigate = useNavigate();
  const clinic = clinicData.data?.clinic;
  const err = error ?? clinicData.error;
  if (err && ['NOT_PUBLISHED', 'CLINIC_NOT_FOUND'].includes(err.code)) return <ClosedForBooking error={err} slug={slug} />;
  const pick = (id) => navigate(`/book/${slug}/${serviceId}/time?with=${id}`);
  return (
    <PortalPage
      title="Choose practitioner"
      subtitle={data && `${data.service.name} · ${data.service.durationMin} min`}
      back={`/book/${slug}`}
      step={2}
      aside={data && clinic && (
        <Summary
          rows={[
            { label: 'Clinic', value: [clinic.name, clinic.area].filter(Boolean).join(', ') },
            { label: 'Service', value: `${data.service.name} · ${data.service.durationMin} min`, to: `/book/${slug}` },
          ]}
        />
      )}
    >
      <ErrorBox error={err} onRetry={reload} />
      {(!data || !clinic) && !err && <Skeleton kind="cards" />}
      {data && clinic && (
        <>
          <StepHead title="Choose your practitioner" text="Pick who you’d like to see, or Any available for the soonest time." />
          <div className="pt-list pt-svc-list">
            <ChoiceCard onClick={() => pick('any')}>
              <span className="pt-avatar any" aria-hidden="true"><Icon name="users" size={18} /></span>
              <span className="pt-choice-body">
                <b>Any available</b>
                {data.any ? <span className="pt-tags"><span className="pt-next"><Icon name="clock" size={13} />Next: {data.any}</span></span> : <span className="muted small">No free times in the next {data.aheadDays} days</span>}
              </span>
            </ChoiceCard>
            {data.practitioners.map((p) => {
              const away = !p.next && p.onLeaveUntil;
              const body = (
                <>
                  <PractitionerMark p={p} />
                  <span className="pt-choice-body">
                    <b>{p.name}</b>
                    <span className="muted small">{[p.title, p.qualifications].filter(Boolean).join(' · ')}</span>
                    {p.languages.length > 0 && <span className="pt-meta"><Icon name="globe" size={14} />Speaks {p.languages.join(', ')}</span>}
                    <span className="pt-tags">
                      {away ? (
                        <span className="muted small">On leave until {dateLabel(p.onLeaveUntil, { day: 'numeric', month: 'short' })} · not bookable</span>
                      ) : p.next ? (
                        <span className="pt-next"><Icon name="clock" size={13} />Next: {p.next}</span>
                      ) : (
                        <span className="muted small">No free times in the next {data.aheadDays} days</span>
                      )}
                    </span>
                  </span>
                </>
              );
              return away ? <div key={p.id} className="pt-choice off">{body}</div> : <ChoiceCard key={p.id} onClick={() => pick(p.id)}>{body}</ChoiceCard>;
            })}
          </div>
          <div className="pt-skip-cta">
            <span className="pt-skip-ic" aria-hidden="true"><Icon name="clock" size={22} /></span>
            <span className="pt-skip-text"><b>Not sure who to see?</b><span>Skip this step and get the soonest free time with any practitioner.</span></span>
            <button type="button" className="btn pt-skip-btn" onClick={() => pick('any')}>Skip to the soonest time<Icon name="arrow" size={16} /></button>
          </div>
        </>
      )}
    </PortalPage>
  );
}

/** Step 4 (P04): the day strip and times. Continue holds the time. Also used to move a booking (?reschedule=). */
export function PickTime() {
  const { slug, serviceId } = useParams();
  const [params] = useSearchParams();
  const withId = params.get('with') || 'any';
  const holdId = params.get('hold');
  const reschedule = params.get('reschedule');
  const need = params.get('need');
  const { me } = usePatient();
  const navigate = useNavigate();
  const clinicData = useClinic(slug);
  const who = usePortal(`/c/${slug}/services/${serviceId}/practitioners`);
  const mine = usePortal(reschedule ? '/bookings' : null);
  const moving = mine.data?.upcoming?.find((b) => b.id === reschedule);
  const [from, setFrom] = useState('');
  const extra = `${holdId ? `&hold=${holdId}` : ''}${reschedule ? `&reschedule=${reschedule}` : ''}`;
  const days = usePortal(`/c/${slug}/services/${serviceId}/days?practitioner=${withId}&from=${from}${extra}`, { hold: holdId });
  const [date, setDate] = useState(null);
  const [time, setTime] = useState(null);
  const [busy, setBusy] = useState(false);
  const [holdError, setHoldError] = useState(null);
  const [waitlist, setWaitlist] = useState(null); // null | 'open' (the form) | 'joined'

  useEffect(() => {
    if (days.data && (!date || !days.data.days.some((d) => d.date === date))) {
      setDate(days.data.days.find((d) => d.status === 'open')?.date ?? days.data.days[0].date);
    }
  }, [days.data, date]);
  const times = usePortal(date ? `/c/${slug}/services/${serviceId}/times?practitioner=${withId}&date=${date}${extra}` : null, { hold: holdId });
  useEffect(() => setTime(null), [date]);

  const clinic = clinicData.data?.clinic;
  const service = who.data?.service;
  const practitioner = withId === 'any' ? null : who.data?.practitioners.find((p) => p.id === withId);
  const tzName = useMemo(() => {
    if (!clinic) return '';
    const part = new Intl.DateTimeFormat('en-IN', { timeZone: clinic.timezone, timeZoneName: 'short' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName');
    return part?.value ?? clinic.timezone;
  }, [clinic]);
  const err = clinicData.error ?? who.error ?? days.error;
  if (err && ['NOT_PUBLISHED', 'CLINIC_NOT_FOUND'].includes(err.code)) return <ClosedForBooking error={err} slug={slug} />;

  const hold = async () => {
    setBusy(true);
    setHoldError(null);
    try {
      const body = { serviceId, practitionerId: withId, date, time, replaceHoldId: holdId || undefined, holdToken: holdTokenOf(holdId) || undefined, rescheduleOf: reschedule || undefined, reason: need || undefined };
      const r = await portal(`/c/${slug}/holds`, { method: 'POST', body });
      rememberHold(r.hold.id, r.holdToken);
      // The phone's back button returns here with the held time: it stays free for them, and a new choice replaces it.
      const again = new URLSearchParams(params);
      again.set('hold', r.hold.id);
      navigate(`?${again}`, { replace: true });
      navigate(`/book/hold/${r.hold.id}`);
    } catch (e) {
      setHoldError(e);
      if (e.code === 'TAKEN') {
        setTime(null);
        times.reload();
        days.reload();
      }
    } finally {
      setBusy(false);
    }
  };

  const day = days.data?.days.find((d) => d.date === date);
  const parts = ['Morning', 'Afternoon', 'Evening'].map((p) => ({ part: p, times: (times.data?.times ?? []).filter((t) => t.part === p) })).filter((p) => p.times.length);
  const monthOf = (iso) => dateLabel(iso, { month: 'long', year: 'numeric' });
  const shown = days.data?.days ?? [];
  const months = shown.length ? [...new Set([monthOf(shown[0].date), monthOf(shown.at(-1).date)])].join(' – ') : '';
  const anyTaken = parts.some((p) => p.times.some((t) => !t.free));
  const PART_ICON = { Morning: 'sunrise', Afternoon: 'sun', Evening: 'moon' };
  const emergency = service?.kind === 'emergency';
  const back = reschedule ? '/my' : emergency ? `/book/${slug}?type=emergency` : service?.kind === 'other' ? `/book/${slug}?type=regular` : withId === 'any' && !who.data?.practitioners.length ? `/book/${slug}` : `/book/${slug}/${serviceId}`;

  return (
    <PortalPage
      title={reschedule ? 'Pick a new time' : 'Pick a time'}
      subtitle={service && `${service.name} · ${service.durationMin} min`}
      back={back}
      step={reschedule ? null : 3}
      aside={clinic && service && (
        <Summary
          rows={[
            reschedule && moving && { label: 'Current time', value: moving.when },
            { label: 'Clinic', value: [clinic.name, clinic.area].filter(Boolean).join(', ') },
            { label: 'Service', value: `${service.name} · ${service.durationMin} min`, to: reschedule ? null : `/book/${slug}` },
            { label: 'Practitioner', value: reschedule ? moving?.practitioner ?? practitioner?.name ?? 'Any available' : practitioner?.name ?? 'Any available', to: emergency || reschedule ? null : `/book/${slug}/${serviceId}` },
            time && { label: reschedule ? 'New time' : 'Time', value: `${dateLabel(date)}, ${time}` },
          ]}
        />
      )}
    >
      <ErrorBox error={err} onRetry={() => { clinicData.reload(); who.reload(); days.reload(); }} />
      {(!clinic || !service) && !err && <Skeleton kind="picker" />}
      {clinic && service && (
        <>
          {!reschedule && <StepHead title="Pick a date and time" text="Choose a day, then a free time. Your time is held for you while you finish booking." />}
          {reschedule && <StepHead eyebrow="Move your booking" title="Pick a new date and time" text="Choose a day, then a free time. Your current time stays booked until you confirm the new one." />}
          <section className="pt-card pt-picker">
          <div className="pt-picker-head">
            <h2 className="pt-h2 first">Available times</h2>
            <span className="pt-tz"><Icon name="globe" size={14} />Clinic time · {tzName}</span>
          </div>
          {days.data && (
            <>
              <div className="pt-month">
                <b>{months}</b>
                <div className="pt-month-nav">
                  <button type="button" className="pt-arrow back" aria-label="Back to this week" title="Back to this week" disabled={!(days.data.from > days.data.today)} onClick={() => setFrom('')}>
                    <Icon name="chevron" size={18} />
                  </button>
                  <button type="button" className="pt-arrow" aria-label="Later dates" title="Later dates" disabled={!(days.data.days.at(-1).date < days.data.lastDay)} onClick={() => setFrom(nextDay(days.data.days.at(-1).date))}>
                    <Icon name="chevron" size={18} />
                  </button>
                </div>
              </div>
              <div className="pt-days" role="radiogroup" aria-label="Day">
                {days.data.days.map((d) => {
                  const off = d.status !== 'open';
                  return (
                    <button
                      key={d.date}
                      type="button"
                      role="radio"
                      aria-checked={d.date === date}
                      className={`pt-day ${d.date === date ? 'on' : ''} ${off ? 'off' : ''} ${d.status === 'holiday' ? 'holiday' : ''} ${d.date === days.data.today ? 'today' : ''}`}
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
          {date && !times.data && !times.error && <Skeleton kind="times" />}
          <ErrorBox error={times.error} onRetry={times.reload} />
          {times.data && day && (
            parts.length ? (
              <div className="pt-times">
                {parts.map((p) => (
                  <div key={p.part}>
                    <h3><span className={`pt-part-ic ${p.part.toLowerCase()}`}><Icon name={PART_ICON[p.part]} size={15} /></span>{p.part}{' '}<span className="pt-part-count">{p.times.filter((t) => t.free).length} free</span></h3>
                    <div className="pt-time-grid" role="radiogroup" aria-label={`${p.part} times`}>
                      {p.times.map((t) => (
                        <button
                          key={t.time}
                          type="button"
                          role="radio"
                          aria-checked={time === t.time}
                          disabled={!t.free}
                          className={`pt-time ${time === t.time ? 'on' : ''}`}
                          onClick={() => setTime(t.time)}
                          aria-label={t.free ? t.time : `${t.time}, taken`}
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
              <p className={`muted pt-empty ${times.data.closed || day.status === 'closed' ? 'pt-day-closed' : ''}`}>
                {(times.data.closed || day.status === 'closed') && <Icon name="calendar" size={18} />}
                {times.data.closed === 'holiday' ? `Closed for ${times.data.holiday || 'a holiday'}.` : day.status === 'closed' ? 'No one works this day.' : 'No free times this day. Try another day.'}
              </p>
            )
          )}
          {holdError && <p className="alert error mt-12" role="alert">{holdError.message}</p>}
          <div className="pt-cta">
            <button type="button" className="btn primary lg block" disabled={!time || busy} onClick={hold}>
              {time ? `Hold ${dateLabel(date)}, ${time} and continue` : 'Choose a time'}
            </button>
            <p className="muted small pt-center mt-8">We'll hold this time for {clinic.rules.holdMinutes} minutes while you finish.</p>
          </div>
          </section>

          {/* The waiting list is for one regular service at a time. */}
          {!reschedule && clinic.rules.waitlist !== false && service.kind === 'regular' && service.ids.length === 1 && (
            <section className={`pt-card mt-16 pt-wl-join ${waitlist === 'joined' ? 'joined' : ''}`} aria-labelledby="wl-title">
              <span className="pt-wl-tile" aria-hidden="true"><Icon name={waitlist === 'joined' ? 'check' : 'bell'} size={20} /></span>
              <div className="pt-wl-text">
                <h2 id="wl-title">{waitlist === 'joined' ? "You're on the waiting list" : 'No time that works?'}</h2>
                <p className="muted">
                  {waitlist === 'joined'
                    ? <>We'll message you when a time opens.{me?.signedIn && <> <Link to="/my">See it in My bookings</Link></>}</>
                    : <>Join the waiting list for this service{practitioner ? ' and practitioner' : ''}. The clinic will contact you if a time opens.</>}
                </p>
              </div>
              {!waitlist && <button type="button" className="btn pt-icon-btn pt-wl-btn" onClick={() => setWaitlist('open')}><Icon name="bell" size={15} />Join waiting list</button>}
              {waitlist === 'open' && <WaitlistForm slug={slug} serviceId={serviceId} withId={withId} country={clinic.country} onJoined={() => setWaitlist('joined')} />}
            </section>
          )}
        </>
      )}
    </PortalPage>
  );
}

/** Who waits: someone on the account, or a name and mobile without one. */
function WaitlistForm({ slug, serviceId, withId, country, onJoined }) {
  const { me } = usePatient();
  const people = me?.signedIn ? [me.self, ...me.family].filter(Boolean) : [];
  const [v, setV] = useState({ patientId: people[0]?.id ?? '', name: '', mobile: '', email: '' });
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k, val) => {
    setV((x) => ({ ...x, [k]: val }));
    setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e));
  };
  const join = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFailure(null);
    try {
      const who = me?.signedIn ? { patientId: v.patientId || undefined } : { name: v.name, mobile: v.mobile, email: v.email };
      await portal(`/c/${slug}/waitlist`, { method: 'POST', body: { serviceId, practitionerId: withId, ...who } });
      onJoined();
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!err.fields) setFailure(err);
      setBusy(false);
    }
  };
  return (
    <form className="pt-wl-form" onSubmit={join} noValidate>
      {failure && <p className="alert error" role="alert">{failure.message}</p>}
      {me?.signedIn ? people.length > 1 && (
        <div className="field">
          <label htmlFor="wl-who">Who is it for?</label>
          <select id="wl-who" className="input" value={v.patientId} onChange={(e) => set('patientId', e.target.value)}>
            {people.map((p) => <option key={p.id} value={p.id}>{p.relation === 'self' ? `${p.name} (me)` : p.name}</option>)}
          </select>
          <FieldErr msg={errors.patientId} />
        </div>
      ) : (
        <>
          <div className="field">
            <label htmlFor="wl-name">Your name <span className="req" aria-hidden="true">*</span></label>
            <input id="wl-name" className="input" autoComplete="name" maxLength={80} value={v.name} onChange={(e) => set('name', e.target.value)} aria-invalid={!!errors.name} />
            <FieldErr msg={errors.name} />
          </div>
          <MobileField id="wl-mobile" required country={country} value={v.mobile} error={errors.mobile} onChange={(m) => set('mobile', m)} />
          <div className="field">
            <label htmlFor="wl-email">Email <span className="opt">Optional</span></label>
            <input id="wl-email" className="input" type="email" autoComplete="email" maxLength={254} value={v.email} onChange={(e) => set('email', e.target.value)} aria-invalid={!!errors.email} />
            <FieldErr msg={errors.email} />
          </div>
        </>
      )}
      <button className="btn primary block" disabled={busy}>{busy ? 'Joining…' : 'Join waiting list'}</button>
    </form>
  );
}

const nextDay = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
