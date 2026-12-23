// Booking steps 1–4: clinic, service, practitioner (optional), and a time, which is held on Continue.
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { BASE } from '../api.js';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { ChoiceCard, PortalPage, StepHead, Summary, dateLabel, holdTokenOf, money, portal, rememberCountry, rememberHold, toneOf, usePatient, usePortal } from './kit.jsx';

const initialsOf = (name = '') => name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
const tel = (phone) => `tel:${String(phone ?? '').replace(/[^+0-9]/g, '')}`;
/** "800 m", "2.4 km", "18 km". */
const distanceLabel = (km) => (km < 1 ? `${Math.max(100, Math.round(km * 10) * 100)} m` : km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km)} km`);

/** The patient's location from the browser, rounded to about 100 m. It is sent with the search only, never saved. */
function useNearMe() {
  const [near, setNear] = useState(null);
  const [state, setState] = useState('off');
  const supported = typeof navigator !== 'undefined' && !!navigator.geolocation;
  const locate = () => {
    setState('finding');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setNear({ lat: pos.coords.latitude.toFixed(3), lng: pos.coords.longitude.toFixed(3) });
        setState('on');
      },
      (err) => setState(err.code === 1 ? 'denied' : 'failed'),
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 },
    );
  };
  const clear = () => {
    setNear(null);
    setState('off');
  };
  return { near, state, supported, locate, clear };
}

/** The practitioner's photo when the clinic uploaded one (and it loads), else their initials on a colour. */
function PractitionerMark({ p }) {
  const [broken, setBroken] = useState(false);
  if (p.photoUrl && !broken) {
    return <span className="pt-avatar photo" aria-hidden="true"><img src={p.photoUrl} alt="" onError={() => setBroken(true)} /></span>;
  }
  return <span className={`pt-avatar tone-${toneOf(p.name)}`} aria-hidden="true">{p.initials}</span>;
}

/** The clinic's own logo when it has one (and it loads), else its initials on a colour. */
function ClinicMark({ clinic }) {
  const [broken, setBroken] = useState(false);
  if (clinic.logoUrl && !broken) {
    return <span className="pt-avatar clinic logo" aria-hidden="true"><img src={clinic.logoUrl} alt="" onError={() => setBroken(true)} /></span>;
  }
  return <span className={`pt-avatar clinic tone-${toneOf(clinic.name)}`} aria-hidden="true">{initialsOf(clinic.name)}</span>;
}

/** Step 1 (P01): find a clinic by area, name or doctor, and specialty. */
export function FindClinic() {
  const [q, setQ] = useState('');
  const [specialty, setSpecialty] = useState('');
  const [query, setQuery] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setQuery(q.trim()), 300);
    return () => clearTimeout(id);
  }, [q]);
  const nearMe = useNearMe();
  const near = nearMe.near ? `&lat=${nearMe.near.lat}&lng=${nearMe.near.lng}` : '';
  const { data, error, reload } = usePortal(`/clinics?q=${encodeURIComponent(query)}&specialty=${encodeURIComponent(specialty)}${near}`);
  const navigate = useNavigate();
  const where = (c) => [c.distanceKm != null && `${distanceLabel(c.distanceKm)} away`, c.area, c.specialties.join(', ')].filter(Boolean).join(' · ');

  return (
    <PortalPage title="Book an appointment" subtitle={nearMe.near ? 'Clinics near you, nearest first' : 'Find your clinic'} step={1} wide>
      <StepHead title="Choose your clinic" text="Search by area, clinic or doctor, or turn on Near me to see the closest first." />
      <div className="pt-finder">
        <div className="pt-search">
          <Icon name="search" size={18} />
          <input className="input" type="search" placeholder="Area, clinic or doctor" aria-label="Search by area, clinic or doctor" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="pt-chips">
          {nearMe.supported && (
            nearMe.state === 'on' ? (
              <button type="button" className="pt-chip pt-locate on" onClick={nearMe.clear} aria-label="Near me is on. Turn off">
                <Icon name="mapPin" size={15} />Near me<Icon name="close" size={14} />
              </button>
            ) : (
              <button type="button" className="pt-chip pt-locate" onClick={nearMe.locate} disabled={nearMe.state === 'finding'}>
                <Icon name="mapPin" size={15} />{nearMe.state === 'finding' ? 'Finding you…' : 'Near me'}
              </button>
            )
          )}
          {data?.specialties?.length > 0 && (
            <div className="pt-chip-group" role="group" aria-label="Specialty">
              {[{ key: '', label: 'All' }, ...data.specialties].map((s) => (
                <button key={s.key} type="button" className={`pt-chip ${specialty === s.key ? 'on' : ''}`} aria-pressed={specialty === s.key} onClick={() => setSpecialty(s.key)}>
                  {s.label}
                </button>
              ))}
            </div>
          )}
        </div>
        {['denied', 'failed'].includes(nearMe.state) && (
          <p className="pt-locate-note" role="status">
            {nearMe.state === 'denied' ? 'Location is blocked. Allow it for this site in your browser, or search by area.' : 'Couldn’t find your location. Try again, or search by area.'}
          </p>
        )}
      </div>
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {data && !data.clinics.length && <p className="muted pt-empty">No clinics match. Try another area or name.</p>}
      <div className="pt-list pt-grid">
        {data?.clinics.map((c) =>
          c.published && c.bookable ? (
            <ChoiceCard key={c.slug} onClick={() => navigate(`/book/${c.slug}`)}>
              <ClinicMark clinic={c} />
              <span className="pt-choice-body">
                <b>{c.name}</b>
                <span className="pt-meta"><Icon name="mapPin" size={14} />{where(c)}</span>
                <span className="pt-tags">
                  {c.next ? <span className="pt-next"><Icon name="clock" size={13} />Next: {c.next}</span> : <span className="muted small">No free times in the next 2 weeks</span>}
                  {c.deposits && <span className="badge warn">Deposit for some services</span>}
                </span>
              </span>
            </ChoiceCard>
          ) : (
            <div key={c.slug} className="pt-choice off">
              <ClinicMark clinic={c} />
              <span className="pt-choice-body">
                <b>{c.name}</b>
                <span className="pt-meta"><Icon name="mapPin" size={14} />{where(c)}</span>
                <span className="muted small">{c.paused ? 'Online booking paused.' : 'Online booking not offered.'} <a href={tel(c.phone)}>Call {c.phone}</a></span>
              </span>
            </div>
          ),
        )}
      </div>
    </PortalPage>
  );
}

/** The clinic, its services and practitioners: shared by steps 2–4. */
function useClinic(slug) {
  const r = usePortal(`/c/${slug}/services`);
  const country = r.data?.clinic?.country;
  useEffect(() => { rememberCountry(country); }, [country]);
  return r;
}

function ClosedForBooking({ error, slug }) {
  const { data } = usePortal(error?.code === 'NOT_PUBLISHED' ? `/c/${slug}` : null);
  return (
    <PortalPage title={data?.clinic.name ?? 'Online booking'} back="/book">
      <div className="pt-card">
        <p>{error.message}</p>
        {data?.clinic.phone && <a className="btn primary block mt-12" href={tel(data.clinic.phone)}>Call {data.clinic.phone}</a>}
      </div>
    </PortalPage>
  );
}

/**
 * Step 2 (P02). With emergency booking on, the patient first chooses a regular or an emergency booking. Regular: one
 * service (click it), several in one visit (tick them, then Continue), or "Others" (last: they write the service they
 * want). Emergency: the soonest
 * emergency time; they say what's wrong at the details step.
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
      back={emergency && type ? `/book/${slug}` : '/book'}
      step={2}
      aside={clinic && <Summary rows={[{ label: 'Clinic', value: [clinic.name, clinic.area].filter(Boolean).join(', '), to: '/book' }]} />}
    >
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Loading />}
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
      {clinic && type === 'emergency' && (
        <>
          <StepHead eyebrow="Emergency booking" title="Book an emergency visit" text="For pain, swelling, bleeding or an injury that can’t wait. We’ll find the soonest emergency time." />
          <section className="pt-card pt-emer">
            <div className="pt-emer-head">
              <span className="pt-tile red" aria-hidden="true"><Icon name="siren" size={24} /></span>
              <div>
                <h2 className="pt-emer-title">Emergency visit</h2>
                <p className="muted small">Seen in the clinic’s emergency times, by the first free practitioner</p>
              </div>
            </div>
            <dl className="pt-emer-facts">
              <div><span className="pt-emer-fact-ic" aria-hidden="true"><Icon name="calendarCheck" size={18} /></span><dt>Emergency times</dt><dd>{emergency.times}</dd></div>
              <div><span className="pt-emer-fact-ic" aria-hidden="true"><Icon name="clock" size={18} /></span><dt>Visit length</dt><dd>{emergency.durationMin} min</dd></div>
              {emergency.price != null && <div><span className="pt-emer-fact-ic" aria-hidden="true"><Icon name="card" size={18} /></span><dt>Fee</dt><dd>{money(emergency.price, clinic.currency)}</dd></div>}
            </dl>
            <ol className="pt-emer-steps">
              <li><span>1</span>Pick the soonest time</li>
              <li><span>2</span>Tell the clinic what’s wrong</li>
              <li><span>3</span>Confirm your visit</li>
            </ol>
            <p className="pt-emer-warn"><Icon name="alert" size={18} /><span><b>Life-threatening?</b> Don’t book: call your local emergency number now.</span></p>
            <div className="pt-cta">
              <button type="button" className="btn lg block pt-emergency-btn" onClick={() => navigate(`/book/${slug}/${emergency.id}/time?with=any`)}>Find the soonest emergency time<Icon name="arrow" size={18} /></button>
            </div>
          </section>
          <div className="pt-skip-cta">
            <span className="pt-skip-ic" aria-hidden="true"><Icon name="calendarCheck" size={22} /></span>
            <span className="pt-skip-text"><b>Not an emergency?</b><span>Book a check-up, treatment or other planned visit instead.</span></span>
            <button type="button" className="btn pt-skip-btn" onClick={() => choose('regular')}>Book a regular visit<Icon name="arrow" size={16} /></button>
          </div>
        </>
      )}
      {clinic && type === 'regular' && (
        <>
          <StepHead
            title="Choose a service"
            text={regular.length > 1 ? 'Pick what you’d like to book. Need more than one? Tick them to book them in one visit.' : 'Pick what you’d like to book.'}
          />
          {specialties.length > 1 && (
            <div className="pt-spec-tabs" role="group" aria-label="Specialty">
              {['', ...specialties].map((sp) => (
                <button key={sp || 'all'} type="button" aria-pressed={inTab === sp} className={inTab === sp ? 'on' : ''} onClick={() => setTab(sp)}>
                  {sp || 'All'}
                  <span className="pt-spec-count">{sp ? regular.filter((s) => s.specialty === sp).length : regular.length}</span>
                </button>
              ))}
            </div>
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
              const facts = [`${s.durationMin} min`, s.online && `${s.practitioners} ${s.practitioners === 1 ? 'practitioner' : 'practitioners'}`].filter(Boolean).join(' · ');
              const price = s.price != null && <span className="pt-price">{money(s.price, clinic.currency)}</span>;
              const on = picked.includes(s.id);
              return s.online ? (
                <div key={s.id} className="pt-pick">
                  <input type="checkbox" className="pt-pick-box" aria-label={`Add ${s.name}`} checked={on} onChange={() => toggle(s.id)} />
                  {/* Nothing ticked: a click books this service; once some are ticked, a click adds or removes it. */}
                  <ChoiceCard selected={on} onClick={() => (picked.length ? toggle(s.id) : go([s.id]))}>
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
            <div className="pt-cta">
              <button type="button" className="btn primary lg block" onClick={() => go(picked)}>
                Continue with {chosen.length === 1 ? '1 service' : `${chosen.length} services`} · {minutes} min
              </button>
              <p className="muted small pt-center mt-8">{chosen.map((s) => s.name).join(' + ')}</p>
            </div>
          )}
          {emergency && (
            <div className="pt-emergency-cta">
              <span className="pt-emergency-ic" aria-hidden="true"><Icon name="siren" size={22} /></span>
              <span className="pt-emergency-text"><b>Is it an emergency?</b><span>Pain, swelling, bleeding or an injury that can’t wait</span></span>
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
      step={3}
      aside={data && clinic && (
        <Summary
          rows={[
            { label: 'Clinic', value: [clinic.name, clinic.area].filter(Boolean).join(', '), to: '/book' },
            { label: 'Service', value: `${data.service.name} · ${data.service.durationMin} min`, to: `/book/${slug}` },
          ]}
        />
      )}
    >
      <ErrorBox error={err} onRetry={reload} />
      {(!data || !clinic) && !err && <Loading />}
      {data && clinic && (
        <>
          <StepHead title="Choose your practitioner" text="Pick who you’d like to see, or Any available for the soonest time." />
          <div className="pt-list pt-svc-list">
            <ChoiceCard onClick={() => pick('any')}>
              <span className="pt-avatar any" aria-hidden="true"><Icon name="users" size={18} /></span>
              <span className="pt-choice-body">
                <b>Any available</b>
                {data.any ? <span className="pt-tags"><span className="pt-next"><Icon name="clock" size={13} />Next: {data.any}</span></span> : <span className="muted small">No free times in the next 60 days</span>}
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
                        <span className="muted small">No free times in the next 60 days</span>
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
  const [from, setFrom] = useState('');
  const extra = `${holdId ? `&hold=${holdId}` : ''}${reschedule ? `&reschedule=${reschedule}` : ''}`;
  const days = usePortal(`/c/${slug}/services/${serviceId}/days?practitioner=${withId}&from=${from}${extra}`, { hold: holdId });
  const [date, setDate] = useState(null);
  const [time, setTime] = useState(null);
  const [busy, setBusy] = useState(false);
  const [holdError, setHoldError] = useState(null);
  const [waitlist, setWaitlist] = useState(null);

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
  const joinWaitlist = async () => {
    try {
      await portal(`/c/${slug}/waitlist`, { method: 'POST', body: { serviceId, practitionerId: withId } });
      setWaitlist('joined');
    } catch (e) {
      setWaitlist(e);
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
  const here = `${window.location.pathname.slice(BASE.length)}${window.location.search}`;

  return (
    <PortalPage
      title={reschedule ? 'Pick a new time' : 'Pick a time'}
      subtitle={service && `${service.name} · ${service.durationMin} min`}
      back={back}
      step={reschedule ? null : 4}
      aside={clinic && service && !reschedule && (
        <Summary
          rows={[
            { label: 'Clinic', value: [clinic.name, clinic.area].filter(Boolean).join(', '), to: '/book' },
            { label: 'Service', value: `${service.name} · ${service.durationMin} min`, to: `/book/${slug}` },
            { label: 'Practitioner', value: practitioner?.name ?? 'Any available', to: emergency ? null : `/book/${slug}/${serviceId}` },
            time && { label: 'Time', value: `${dateLabel(date)}, ${time}` },
          ]}
        />
      )}
    >
      <ErrorBox error={err} onRetry={() => { clinicData.reload(); who.reload(); days.reload(); }} />
      {(!clinic || !service) && !err && <Loading />}
      {clinic && service && (
        <>
          {!reschedule && <StepHead title="Pick a date and time" text="Choose a day, then a free time. Your time is held for you while you finish booking." />}
          {reschedule && <p className="alert info">Moving your booking. Your current time stays booked until you confirm the new one.</p>}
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
          {date && !times.data && !times.error && <Loading />}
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
              <p className="muted pt-empty">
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
                    ? <>We'll message you when a time opens. <Link to="/my">See it in My bookings</Link></>
                    : <>Join the waiting list for this service{practitioner ? ' and practitioner' : ''}. The clinic will contact you if a time opens.</>}
                </p>
                {waitlist && waitlist !== 'joined' && <p className="alert error mt-8">{waitlist.message}</p>}
              </div>
              {waitlist !== 'joined' && (me?.signedIn ? (
                <button type="button" className="btn pt-icon-btn pt-wl-btn" onClick={joinWaitlist}><Icon name="bell" size={15} />Join waiting list</button>
              ) : (
                <Link className="btn pt-icon-btn pt-wl-btn" to={`/my/sign-in?next=${encodeURIComponent(here)}`}><Icon name="lock" size={15} />Sign in to join the waiting list</Link>
              ))}
            </section>
          )}
        </>
      )}
    </PortalPage>
  );
}

const nextDay = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
