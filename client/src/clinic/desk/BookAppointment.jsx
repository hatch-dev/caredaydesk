// R03 Book appointment: a scheduled time (optionally a repeat series), a walk-in now, or moving a booking
// (?reschedule=<id>). Opened from Today, the calendar or a patient record (?patient=<id>).
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ErrorBox, Field, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { AlertChips, formatMoney, longDate, patientLine, usePatientSearch } from './deskKit.jsx';

function PatientStep({ patient, onPick, error, registerTo }) {
  const [q, setQ] = useState('');
  const found = usePatientSearch(q);
  if (patient) {
    return (
      <div className="picked-patient">
        <span><b>{patient.name}</b> · {patientLine(patient)} <AlertChips alerts={patient.alerts} /></span>
        {onPick && <button type="button" className="linklike" onClick={() => onPick(null)}>Change</button>}
      </div>
    );
  }
  return (
    <div className="patient-picker">
      <Field label="Search by name, mobile or ID" error={error} htmlFor="book-patient">
        <input id="book-patient" type="search" className="input" value={q} autoComplete="off" onChange={(e) => setQ(e.target.value.replace(/^\s+/, ''))} />
      </Field>
      {q.trim().length >= 2 && (
        <ul className="picker-results" aria-label="Matching patients">
          {found.patients.map((p) => (
            <li key={p.id}>
              <button type="button" onClick={() => onPick(p)}><b>{p.name}</b> <span>{patientLine(p)}</span> <AlertChips alerts={p.alerts} /></button>
            </li>
          ))}
          {!found.patients.length && <li className="muted">{found.busy ? 'Searching…' : 'No patients match.'}</li>}
        </ul>
      )}
      {registerTo && <Link to={registerTo} className="small mt-8 inline-block">+ Register a new patient</Link>}
    </div>
  );
}

function BookForm({ form, params }) {
  const { api, to, user } = useClinic();
  const navigate = useNavigate();
  const original = form.original;
  const [mode, setMode] = useState(original ? 'reschedule' : params.get('mode') === 'walk_in' ? 'walk_in' : 'scheduled');
  const [patient, setPatient] = useState(form.patient);
  const [serviceId, setServiceId] = useState(original?.serviceId ?? params.get('service') ?? '');
  // Dropped on the calendar (FD-08), or a free time clicked there: the practitioner and the time.
  const [practitionerId, setPractitionerId] = useState((original && params.get('practitioner')) || (original?.practitionerId ?? params.get('practitioner') ?? 'any'));
  const [dropped, setDropped] = useState(params.get('time'));
  const [dropNote, setDropNote] = useState(null);
  const [date, setDate] = useState(params.get('date') ?? original?.date ?? form.today);
  const [time, setTime] = useState('');
  const [repeat, setRepeat] = useState(false);
  const [everyWeeks, setEveryWeeks] = useState(1);
  const [count, setCount] = useState(4);
  const [notify, setNotify] = useState(true);
  const [note, setNote] = useState(original?.note ?? '');
  const [moveReason, setMoveReason] = useState('');
  const [times, setTimes] = useState(null);
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [waitMsg, setWaitMsg] = useState(null);

  const service = form.services.find((s) => s.id === serviceId);
  const offering = form.practitioners.filter((p) => !service || p.serviceIds.includes(service.id));
  const walkIn = mode === 'walk_in';
  const n = repeat && !original ? Math.max(2, Math.min(12, Number(count) || 2)) : 1;

  // Free times for the service, practitioner and date (and the series from the chosen time).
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
  // The free time nearest to where it was dropped or clicked (within 30 minutes), once the times are in.
  useEffect(() => {
    if (!dropped || !times?.times) return;
    const m = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const near = times.times.filter((t) => t.free && Math.abs(m(t.time) - m(dropped)) <= 30).sort((a, b) => Math.abs(m(a.time) - m(dropped)) - Math.abs(m(b.time) - m(dropped)))[0];
    if (near) setTime(near.time);
    setDropNote(near ? null : `No free time near ${dropped}. Choose another.`);
    setDropped(null);
  }, [dropped, times]);
  const chosen = times?.times?.find((t) => t.time === time && t.free);
  useEffect(() => {
    if (times?.times && time && !times.times.some((t) => t.time === time && t.free)) setTime('');
  }, [times, time]);

  const pickService = (id) => {
    setServiceId(id);
    setErrors((e) => ({ ...e, serviceId: undefined }));
    const s = form.services.find((x) => x.id === id);
    if (practitionerId !== 'any' && s && !form.practitioners.find((p) => p.id === practitionerId)?.serviceIds.includes(s.id)) setPractitionerId('any');
  };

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
        },
      });
      const first = r.appointments[0];
      const what = original ? 'Moved' : walkIn ? 'Walk-in added' : 'Booked';
      const extra = r.appointments.length > 1 ? ` and ${r.appointments.length - 1} more` : '';
      const sent = r.sent.length ? ` Confirmation sent by ${r.sent.join(' and ')}.` : '';
      const notice = `${what}: ${patient.name}, ${walkIn ? 'now' : first.when}${extra} with ${first.practitioner}. Ref ${first.ref}.${sent}`;
      // Booked from a visit's follow-up step: back to it.
      const back = params.get('back');
      const toVisit = back === 'calendar' ? to(`calendar?date=${first.date}`) : back && /^visits\/[0-9a-f-]{36}\/\d$/.test(back) ? to(back) : null;
      navigate(toVisit ?? (walkIn || first.date === form.today ? to('today') : to(`patients/${patient.id}`)), { state: { notice } });
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) setFailure(err);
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

  const ready = patient && service && (walkIn || chosen) && !busy;
  const practitionerName = chosen?.practitioner ?? form.practitioners.find((p) => p.id === practitionerId)?.name;
  return (
    <>
      <div className="page-head">
        <div>
          <h1>{original ? 'Reschedule appointment' : 'Book appointment'}</h1>
          {original && <p className="sub">Now {original.when} · {original.service}{original.series ? ` · visit ${original.series}` : ''}</p>}
        </div>
        {!original && (
          <div className="seg" role="group" aria-label="Kind of booking">
            <button type="button" className={mode === 'scheduled' ? 'on' : ''} aria-pressed={mode === 'scheduled'} onClick={() => setMode('scheduled')}>Scheduled</button>
            <button type="button" className={walkIn ? 'on' : ''} aria-pressed={walkIn} onClick={() => setMode('walk_in')}>Walk-in (now)</button>
          </div>
        )}
      </div>
      {original?.insideCutoff && (original.mayMoveLate
        ? <div className="alert warn mb-16">Inside the free-cancellation window ({original.freeCancellationHours} hours). Moving it is up to the clinic; a paid deposit moves with it. The move is logged.</div>
        : <div className="alert warn mb-16">Inside the free-cancellation window ({original.freeCancellationHours} hours). Moving it needs the “Move bookings inside the cutoff” permission: ask a manager.</div>
      )}
      {dropNote && <div className="alert info mb-16">{dropNote}</div>}

      <div className="two-col book-cols">
        <div className="desk-col">
          <section className="card desk-card" aria-labelledby="step-patient">
            <h2 id="step-patient">1. Patient</h2>
            <div className="mt-12">
              <PatientStep
                patient={patient} onPick={original ? null : (p) => { setPatient(p); setErrors((e) => ({ ...e, patientId: undefined })); }} error={errors.patientId}
                registerTo={user.permissions?.['patients.edit'] ? to('patients/new?then=book') : null}
              />
            </div>
          </section>

          <section className="card desk-card" aria-labelledby="step-time">
            <h2 id="step-time">2. Service, practitioner and time</h2>
            <div className="form-grid mt-12">
              <Field label="Service" error={errors.serviceId} htmlFor="book-service">
                <select id="book-service" className="input" value={serviceId} disabled={!!original} onChange={(e) => pickService(e.target.value)}>
                  <option value="">Choose a service</option>
                  {form.services.map((s) => <option key={s.id} value={s.id}>{s.name} · {s.durationMin} min</option>)}
                </select>
              </Field>
              <Field label="Practitioner" error={errors.practitionerId} htmlFor="book-practitioner">
                <select id="book-practitioner" className="input" value={practitionerId} onChange={(e) => setPractitionerId(e.target.value)}>
                  <option value="any">Any available</option>
                  {offering.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </Field>
              {!walkIn && (
                <Field label="Date" error={errors.date} htmlFor="book-date">
                  <input id="book-date" type="date" className="input" min={form.today} value={date} onChange={(e) => setDate(e.target.value)} />
                </Field>
              )}
            </div>
            {!walkIn && service && (
              <div className="mt-12">
                <p className="field-legend">Open times ({service.durationMin} min{service.bufferMin ? ` + ${service.bufferMin} min buffer` : ''}){date ? ` · ${longDate(date)}` : ''}</p>
                {!times ? <p className="muted small">Loading times…</p> : times.error ? <ErrorBox error={times.error} /> : times.closed ? (
                  <p className="muted small">{times.closed === 'holiday' ? `Clinic closed: ${times.holiday}.` : 'No one offering this service works that day.'}</p>
                ) : times.times.some((t) => t.free) ? (
                  <div className="time-grid" role="group" aria-label="Open times">
                    {times.times.filter((t) => t.free).map((t) => (
                      <button key={t.time} type="button" className={`time-btn${t.time === time ? ' on' : ''}`} aria-pressed={t.time === time} onClick={() => setTime(t.time)}>{t.time}</button>
                    ))}
                  </div>
                ) : <p className="muted small">No free times that day. Try another day{form.waitlist ? ' or add them to the waiting list' : ''}.</p>}
                {errors.time && <p className="error-text">{errors.time}</p>}
                {chosen && <p className="alert success mt-12">Available: {chosen.practitioner}{chosen.rooms.length ? ` and ${chosen.rooms.join(', ')}` : ''} free at {chosen.time}.</p>}
              </div>
            )}
            {walkIn && <p className="muted small mt-12">The walk-in is added to today’s queue now, as arrived.</p>}
          </section>

          {mode === 'scheduled' && (
            <section className="card desk-card" aria-labelledby="step-repeat">
              <div className="card-title-row">
                <h2 id="step-repeat">3. Repeat as follow-up series</h2>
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
                  ) : <p className="muted small mt-12">Pick the first time to see the visits.</p>}
                </>
              )}
            </section>
          )}
        </div>

        <div className="desk-col">
          <section className="card desk-card" aria-labelledby="step-msg">
            <h2 id="step-msg">{mode === 'scheduled' ? '4. ' : ''}Messages and note</h2>
            {!walkIn && (
              <label className="inline-check mt-8"><input type="checkbox" checked={notify} onChange={(e) => setNotify(e.target.checked)} /> Send confirmation (SMS, email)</label>
            )}
            {original && (
              <Field label="Reason for moving" error={errors.rescheduleReason} htmlFor="book-move-reason" className="mt-12">
                <select id="book-move-reason" className="input" value={moveReason} onChange={(e) => { setMoveReason(e.target.value); setErrors((x) => ({ ...x, rescheduleReason: undefined })); }}>
                  <option value="">Choose…</option>
                  {form.rescheduleReasons.map((r) => <option key={r}>{r}</option>)}
                </select>
              </Field>
            )}
            <Field label="Note for practitioner" error={errors.note} htmlFor="book-note" className="mt-12">
              <textarea id="book-note" className="input" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value.replace(/^\s+/, ''))} />
            </Field>
          </section>

          <section className="card desk-card book-summary" aria-labelledby="summary-title">
            <h2 id="summary-title">Summary</h2>
            <p className="mt-8">{patient?.name ?? 'No patient yet'}{service ? ` · ${service.name}` : ''}</p>
            <p>{walkIn ? 'Now' : chosen ? `${longDate(date)}, ${chosen.time}` : 'No time yet'}{practitionerName && (walkIn || chosen) ? ` · ${practitionerName}` : ''}{chosen?.rooms.length ? ` · ${chosen.rooms.join(', ')}` : ''}</p>
            {n > 1 && <p>+ {n - 1} follow-up{n > 2 ? 's' : ''}</p>}
            {service?.price != null && <p className="muted">Est. {formatMoney(service.price, form.currency)}{n > 1 ? ' per visit' : ''}</p>}
          </section>

          <ErrorBox error={failure} />
          <button type="button" className="btn primary block lg" disabled={!ready} onClick={submit}>
            {busy ? 'Booking…' : original ? 'Confirm new time' : walkIn ? 'Add walk-in' : 'Confirm booking'}
          </button>
          {form.waitlist && !original && !walkIn && (
            <button type="button" className="btn block mt-8" disabled={!patient || !service} onClick={waitlist}>Add to waiting list instead</button>
          )}
          {waitMsg && <p className="success-text mt-8" role="status">{waitMsg}</p>}
        </div>
      </div>
    </>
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
      <BookForm key={qs.toString()} form={data} params={params} />
    </div>
  );
}
