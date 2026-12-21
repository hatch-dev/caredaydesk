// Booking steps 1–4: clinic, service, practitioner (optional), and a time, which is held on Continue.
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { BASE } from '../api.js';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { ChoiceCard, PortalPage, Summary, dateLabel, holdTokenOf, money, portal, rememberHold, toneOf, usePatient, usePortal } from './kit.jsx';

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
              <span className={`pt-avatar clinic tone-${toneOf(c.name)}`} aria-hidden="true">{initialsOf(c.name)}</span>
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
              <span className={`pt-avatar clinic tone-${toneOf(c.name)}`} aria-hidden="true">{initialsOf(c.name)}</span>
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
  return usePortal(`/c/${slug}/services`);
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

/** Step 2 (P02): the clinic's services. */
export function ChooseService() {
  const { slug } = useParams();
  const { data, error, reload } = useClinic(slug);
  const [q, setQ] = useState('');
  const navigate = useNavigate();
  if (error && ['NOT_PUBLISHED', 'CLINIC_NOT_FOUND'].includes(error.code)) return <ClosedForBooking error={error} slug={slug} />;
  const clinic = data?.clinic;
  const needle = q.trim().toLowerCase();
  const services = (data?.services ?? []).filter((s) => !needle || `${s.name} ${s.specialty}`.toLowerCase().includes(needle));
  // Grouped by specialty (the server sends them in that order); a heading only when there is more than one.
  const groups = [];
  for (const s of services) {
    if (groups.at(-1)?.specialty !== s.specialty) groups.push({ specialty: s.specialty, items: [] });
    groups.at(-1).items.push(s);
  }
  return (
    <PortalPage
      title={clinic?.name ?? 'Choose a service'}
      subtitle={clinic && (clinic.todayHours ? `Open today ${clinic.todayHours}` : 'Closed today')}
      back="/book"
      step={2}
      aside={clinic && <Summary rows={[{ label: 'Clinic', value: [clinic.name, clinic.area].filter(Boolean).join(', '), to: '/book' }]} />}
    >
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {clinic && (
        <>
          <h2 className="pt-h2 first">Choose a service</h2>
          {data.services.length > 6 && (
            <div className="pt-search">
              <Icon name="search" size={17} />
              <input className="input" type="search" placeholder="Search services" aria-label="Search services" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
          )}
          {groups.map((g) => (
          <div key={g.specialty} className="pt-list">
            {groups.length > 1 && <h3 className="pt-group">{g.specialty}</h3>}
            {g.items.map((s) => {
              const facts = [`${s.durationMin} min`, s.online && `${s.practitioners} ${s.practitioners === 1 ? 'practitioner' : 'practitioners'}`].filter(Boolean).join(' · ');
              const price = s.price != null && <span className="pt-price">{money(s.price, clinic.currency)}</span>;
              return s.online ? (
                <ChoiceCard key={s.id} onClick={() => navigate(`/book/${slug}/${s.id}`)}>
                  <span className="pt-choice-body">
                    <b>{s.name}</b>
                    <span className="pt-meta"><Icon name="clock" size={14} />{facts}</span>
                    {s.deposit > 0 && <span className="pt-tags"><span className="badge warn">{money(s.deposit, clinic.currency)} deposit</span></span>}
                  </span>
                  {price}
                </ChoiceCard>
              ) : (
                <div key={s.id} className="pt-choice off">
                  <span className="pt-choice-body">
                    <b>{s.name}</b>
                    <span className="pt-meta"><Icon name="clock" size={14} />{facts}</span>
                    <span className="muted small">Not open for online booking yet. <a href={tel(clinic.phone)}>Call {clinic.phone}</a></span>
                  </span>
                  {price}
                </div>
              );
            })}
          </div>
          ))}
          {!services.length && <p className="muted pt-empty">{needle ? 'No services match.' : 'No services can be booked online yet.'}</p>}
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
          <div className="pt-list">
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
                  <span className={`pt-avatar tone-${toneOf(p.name)}`} aria-hidden="true">{p.initials}</span>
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
          <p className="pt-foot-link"><button type="button" className="linklike" onClick={() => pick('any')}>Skip: any available</button></p>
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
      const body = { serviceId, practitionerId: withId, date, time, replaceHoldId: holdId || undefined, holdToken: holdTokenOf(holdId) || undefined, rescheduleOf: reschedule || undefined };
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
  const back = reschedule ? '/my' : withId === 'any' && !who.data?.practitioners.length ? `/book/${slug}` : `/book/${slug}/${serviceId}`;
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
            { label: 'Practitioner', value: practitioner?.name ?? 'Any available', to: `/book/${slug}/${serviceId}` },
            time && { label: 'Time', value: `${dateLabel(date)}, ${time}` },
          ]}
        />
      )}
    >
      <ErrorBox error={err} onRetry={() => { clinicData.reload(); who.reload(); days.reload(); }} />
      {(!clinic || !service) && !err && <Loading />}
      {clinic && service && (
        <>
          {reschedule && <p className="alert info">Moving your booking. Your current time stays booked until you confirm the new one.</p>}
          <section className="pt-card pt-picker">
          <h2 className="pt-h2 first">Available times</h2>
          {days.data && (
            <>
              <div className="pt-month">
                <b>{monthOf(date ?? days.data.from)}</b>
                <span className="muted small">Clinic time ({tzName})</span>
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
                      className={`pt-day ${d.date === date ? 'on' : ''} ${off ? 'off' : ''}`}
                      onClick={() => setDate(d.date)}
                      aria-label={`${dateLabel(d.date, { weekday: 'long', day: 'numeric', month: 'long' })}${off ? `, ${d.status === 'holiday' ? d.holiday || 'holiday' : d.status}` : ''}`}
                    >
                      <span>{dateLabel(d.date, { weekday: 'short' })}</span>
                      <b>{Number(d.date.slice(8))}</b>
                      {off && <small>{d.status === 'full' ? 'Full' : d.status === 'holiday' ? 'Holiday' : 'Closed'}</small>}
                    </button>
                  );
                })}
              </div>
              <div className="pt-days-nav">
                {days.data.from > days.data.today && <button type="button" className="linklike" onClick={() => setFrom('')}>Back to this week</button>}
                {days.data.days.at(-1).date < days.data.lastDay && (
                  <button type="button" className="linklike" onClick={() => setFrom(nextDay(days.data.days.at(-1).date))}>Later dates</button>
                )}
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
                    <h3>{p.part}</h3>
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
                <p className="muted small">Crossed-out times are taken or held by someone else.</p>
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

          {!reschedule && clinic.rules.waitlist !== false && (
            <section className="pt-card mt-16" aria-labelledby="wl-title">
              <h2 id="wl-title">No time that works?</h2>
              <p className="muted mt-4">Join the waiting list for this service{practitioner ? ' and practitioner' : ''}. The clinic will contact you if a time opens.</p>
              {waitlist === 'joined' ? (
                <p className="alert success mt-12">You're on the waiting list. <Link to="/my">See it in My bookings</Link></p>
              ) : me?.signedIn ? (
                <button type="button" className="btn mt-12" onClick={joinWaitlist}>Join waiting list</button>
              ) : (
                <Link className="btn mt-12" to={`/my/sign-in?next=${encodeURIComponent(here)}`}>Sign in to join the waiting list</Link>
              )}
              {waitlist && waitlist !== 'joined' && <p className="alert error mt-8">{waitlist.message}</p>}
            </section>
          )}
        </>
      )}
    </PortalPage>
  );
}

const nextDay = (iso) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
