// Urgent visits (chart 6), from Today: handle a patient's request (?request=<id>), or an emergency walk-in at the desk.
// Call them back, then book an emergency time kept free today, squeeze them in (seeing first who is delayed and by how
// long), or send them to an emergency department.
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Field, Loading, Modal } from '../../components/ui.jsx';
import { CareField } from '../../portal/kit.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { AlertChips, patientLine, usePatientSearch } from './deskKit.jsx';

const tel = (phone) => `tel:${String(phone ?? '').replace(/[^+0-9]/g, '')}`;

/** A reason, then done: sent to an emergency department, or closed without a visit. */
function ReasonDialog({ title, text, label, action, danger, onClose, onSave }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await onSave(reason);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal title={title} onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose} disabled={busy}>Back</button>
        <button type="button" className={`btn ${danger ? 'danger-solid' : 'primary'}`} disabled={busy || !reason.trim()} onClick={save}>{busy ? 'Saving…' : action}</button>
      </>
    )}>
      <p className="muted">{text}</p>
      <Field label={label} htmlFor="urgent-reason" error={error?.fields?.reason} className="mt-12">
        <textarea id="urgent-reason" className="input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} autoFocus />
      </Field>
      {error && !error.fields && <ErrorBox error={error} />}
    </Modal>
  );
}

function PatientCard({ data, request, pick }) {
  const { to } = useClinic();
  const [q, setQ] = useState('');
  const found = usePatientSearch(q);
  const register = `patients/new?then=urgent${request ? `&request=${request.id}&name=${encodeURIComponent(request.name)}&mobile=${encodeURIComponent(request.mobile)}` : ''}`;
  const row = (p) => (
    <li key={p.id}>
      <span className="rec-row-main"><b>{p.name}</b><span className="muted small">{patientLine(p)}</span></span>
      <button type="button" className="btn sm" onClick={() => pick(p.id)} aria-label={`Choose ${p.name}`}>Choose</button>
    </li>
  );
  const list = q.trim().length >= 2 ? found.patients : data.matches;
  return (
    <section className="card" aria-labelledby="u-patient">
      <div className="card-title-row">
        <h2 id="u-patient">Patient</h2>
        {data.patient && <button type="button" className="btn sm" onClick={() => pick('')}>Change</button>}
      </div>
      {data.patient ? (
        <div className="mt-8"><b><Link to={to(`patients/${data.patient.id}`)}>{data.patient.name}</Link></b> <span className="muted small">{patientLine(data.patient)}</span><AlertChips alerts={data.patient.alerts} /></div>
      ) : (
        <>
          <div className="row wrap mt-8">
            <input type="search" className="input" style={{ flex: '1 1 240px' }} aria-label="Search by name, mobile or ID" placeholder="Search by name, mobile or patient ID" value={q} onChange={(e) => setQ(e.target.value.replace(/^\s+/, ''))} />
            {data.canRegister && <Link className="btn" to={to(register)}>Register new patient</Link>}
          </div>
          {!q && data.matches.length > 0 && <p className="muted small mt-12">Same mobile number:</p>}
          {list.length > 0 && <ul className="rec-rows mt-8">{list.map(row)}</ul>}
          {q.trim().length >= 2 && !list.length && <p className="muted small mt-12">{found.busy ? 'Searching…' : 'No patients match.'}</p>}
        </>
      )}
    </section>
  );
}

function Squeeze({ data, busy, onBook, errors }) {
  const { api } = useClinic();
  const working = data.practitioners.filter((p) => p.working);
  const right = (p) => !data.request?.care || p.specialties.includes(data.request.care); // the kind of care they asked for
  const [practitionerId, setPractitioner] = useState((working.find(right) ?? data.practitioners.find(right) ?? working[0] ?? data.practitioners[0])?.id ?? '');
  const offered = data.services.filter((s) => s.kind === 'emergency' || data.practitioners.find((p) => p.id === practitionerId)?.serviceIds.includes(s.id));
  const [picked, setService] = useState('');
  const serviceId = offered.some((s) => s.id === picked) ? picked : offered[0]?.id ?? '';
  const [here, setHere] = useState(!data.request);
  const [time, setTime] = useState(data.now);
  const [tell, setTell] = useState(true);
  const [note, setNote] = useState('');
  const [preview, setPreview] = useState(null);
  const at = here ? '' : time;
  useEffect(() => {
    if (!practitionerId || !serviceId) return undefined;
    let live = true;
    setPreview(null);
    const t = setTimeout(() => {
      api(`/urgent/delays?practitionerId=${practitionerId}&serviceId=${serviceId}&time=${encodeURIComponent(at)}`).then(
        (r) => live && setPreview(r), (error) => live && setPreview({ error }),
      );
    }, 250);
    return () => { live = false; clearTimeout(t); };
  }, [api, practitionerId, serviceId, at]);
  const waiting = preview?.delays?.filter((d) => !d.here && d.minutes >= 5).length ?? 0;
  return (
    <section className="card" aria-labelledby="u-squeeze">
      <h2 id="u-squeeze">Squeeze in</h2>
      <p className="muted small">Goes over the visits already booked. It is logged with your name.</p>
      <div className="form-grid mt-12">
        <Field label="With" htmlFor="u-with" error={errors.practitionerId}>
          <select id="u-with" className="select" value={practitionerId} onChange={(e) => setPractitioner(e.target.value)}>
            {data.practitioners.map((p) => <option key={p.id} value={p.id}>{p.name}{p.working ? '' : ' (not working today)'}</option>)}
          </select>
        </Field>
        <Field label="Service" htmlFor="u-service" error={errors.serviceId}>
          <select id="u-service" className="select" value={serviceId} onChange={(e) => setService(e.target.value)}>
            {offered.map((s) => <option key={s.id} value={s.id}>{s.name} ({s.durationMin} min)</option>)}
          </select>
        </Field>
        {!here && (
          <Field label="Time today" htmlFor="u-time" error={errors.time ?? preview?.error?.fields?.time}>
            <input id="u-time" type="time" className="input" value={time} onChange={(e) => setTime(e.target.value)} />
          </Field>
        )}
      </div>
      {!data.request && (
        <Field label="What is the problem?" htmlFor="u-note" className="mt-12">
          <input id="u-note" className="input" maxLength={300} placeholder="e.g. Fell off a bike, bleeding from the lip" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      )}
      <label className="inline-check mt-12"><input type="checkbox" checked={here} onChange={(e) => setHere(e.target.checked)} /> The patient is here now</label>
      {preview?.delays && (
        <div className="mt-16" aria-live="polite">
          <b>{preview.delays.length ? `${preview.delays.length} patient${preview.delays.length === 1 ? '' : 's'} will wait longer` : 'Nobody is delayed'}</b>
          <span className="muted small"> · seen {preview.from}–{preview.to}</span>
          {preview.delays.length > 0 && (
            <ul className="urgent-delays">
              {preview.delays.map((d) => (
                <li key={d.id}><span><b>{d.time}</b> {d.patient} <span className="muted small">{d.service}{d.here ? ' · in the waiting room, tell them' : ''}</span></span><span className="badge warn">+{d.minutes} min, about {d.newTime}</span></li>
              ))}
            </ul>
          )}
          {waiting > 0 && <label className="inline-check mt-12"><input type="checkbox" checked={tell} onChange={(e) => setTell(e.target.checked)} /> Send {waiting === 1 ? 'them' : `these ${waiting}`} a “running late” message</label>}
        </div>
      )}
      {preview?.error && !preview.error.fields && <ErrorBox error={preview.error} />}
      <button type="button" className="btn primary mt-16" disabled={!data.patient || busy || !preview?.delays} onClick={() => onBook({ mode: 'squeeze', practitionerId, serviceId, time: at || undefined, here, tell, note })}>
        {busy ? 'Booking…' : 'Squeeze in'}
      </button>
      {!data.patient && <p className="muted small mt-8">Choose the patient first.</p>}
    </section>
  );
}

export default function UrgentVisit() {
  const { api, to } = useClinic();
  const navigate = useNavigate();
  const warning = useLocation().state?.warning; // just registered, but the sign-in email didn't go out
  const [params, setParams] = useSearchParams();
  const qs = new URLSearchParams();
  if (params.get('request')) qs.set('request', params.get('request'));
  if (params.get('patient')) qs.set('patient', params.get('patient'));
  const { data, error, reload } = useClinicData(`/urgent?${qs}`);
  const [picked, setCare] = useState('');
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const r = data.request;
  const open = !r || ['waiting', 'called'].includes(r.status);
  const care = picked || (data.care.some((k) => k.key === r?.care) ? r.care : '');
  const slots = data.care.length ? data.care.find((k) => k.key === care)?.slots ?? [] : data.slots;
  const anySlots = slots.length > 0 || data.care.some((k) => k.slots.length > 0);
  const pick = (id) => setParams({ ...(r ? { request: r.id } : {}), ...(id ? { patient: id } : {}) }, { replace: true });
  const done = (notice) => navigate(to('today'), { state: { notice } });
  const handle = (action) => async (reason) => {
    await api(`/urgent-requests/${r.id}`, { method: 'POST', body: { action, reason } });
    if (action === 'called') return reload();
    return done(action === 'emergency' ? `${r.name}: sent to an emergency department.` : `${r.name}: request closed.`);
  };
  const book = async (body) => {
    setBusy(true);
    setFailure(null);
    try {
      const out = await api('/urgent/book', { method: 'POST', body: { ...body, requestId: r?.id, patientId: data.patient?.id } });
      const late = out.delayed.length ? ` ${out.delayed.length} delayed${out.told ? `, ${out.told} told by message` : ''}.` : '';
      done(`${data.patient.name}: urgent visit ${out.appointment.when} with ${out.appointment.practitioner}.${late}`);
    } catch (err) {
      setFailure(err);
      setBusy(false);
      if (err.code === 'TAKEN') reload();
    }
  };
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{r ? 'Urgent request' : 'Urgent visit'}</h1>
          <p className="sub"><b>Life-threatening?</b> Call {data.emergencyNumber} now.</p>
        </div>
        <div className="head-actions"><Link className="btn" to={to('today')}>Back to Today</Link></div>
      </div>
      {!open && <div className="alert info mb-16" role="status">{r.handledBy ? `Handled by ${r.handledBy}` : 'Someone already handled this request'}{r.outcome ? `: ${r.outcome}` : '.'}</div>}
      {warning && <div className="alert warn mb-16" role="alert">{warning}</div>}
      {failure && <div className="mb-16"><ErrorBox error={failure} /></div>}
      <div className={r ? 'urgent-grid' : ''}>
        <div className="urgent-main">
          {open && <PatientCard key={r?.id ?? 'walk-in'} data={data} request={r} pick={pick} />}
          {open && anySlots && (
            <section className="card" aria-labelledby="u-slots">
              <h2 id="u-slots">Emergency times free today</h2>
              <CareField options={data.care} value={care} onChange={setCare} label="What kind of care do they need?" />
              {care && !slots.length && <p className="muted small mt-12">No emergency time is free today for this.</p>}
              <div className="urgent-slots mt-12">
                {slots.map((t) => <button key={t} type="button" className="btn" disabled={busy || !data.patient} onClick={() => book({ mode: 'slot', time: t, care: care || undefined })} aria-label={`Book ${t}`}>{t}</button>)}
              </div>
              {!data.patient && <p className="muted small mt-8">Choose the patient first.</p>}
            </section>
          )}
          {open && (data.canSqueeze
            ? <Squeeze data={data} busy={busy} onBook={book} errors={failure?.fields ?? {}} />
            : <p className="muted small">{anySlots ? 'To' : 'No emergency time is free today. To'} squeeze someone in, ask a manager: your role doesn’t include it.</p>)}
        </div>
        {r && (
          <aside className="card urgent-req" aria-labelledby="u-request">
            <h2 id="u-request">{r.name}</h2>
            <p className="muted small">Asked {r.waitingMin} min ago · {r.status === 'called' ? `called at ${r.calledAt}` : `call back ${r.callBy}`}</p>
            {r.overdue && <span className="badge error">Call back overdue</span>}
            <dl className="kv left mt-12">
              {r.careLabel && <><dt>Care needed</dt><dd>{r.careLabel}</dd></>}
              <dt>Problem</dt><dd>{r.problem}</dd>
              <dt>Pain</dt><dd>{r.pain}/10</dd>
              {r.description && <><dt>Details</dt><dd>{r.description}</dd></>}
            </dl>
            {r.flags.length > 0 && <div className="alert error mt-12"><div><b>Danger signs</b>{r.flags.map((f) => <div key={f} className="small">{f}</div>)}</div></div>}
            {open && (
              <div className="stack mt-16">
                <a className="btn block primary" href={tel(r.mobile)}><Icon name="phone" size={15} /> Call {r.mobile}</a>
                {r.status === 'waiting' && <button type="button" className="btn block" onClick={() => handle('called')().catch(setFailure)}>Mark as called</button>}
                <button type="button" className="btn block" onClick={() => setDialog('emergency')}>Send to emergency care…</button>
                <button type="button" className="btn block" onClick={() => setDialog('closed')}>Close without a visit…</button>
              </div>
            )}
          </aside>
        )}
      </div>
      {dialog === 'emergency' && <ReasonDialog title={`Send ${r.name} to an emergency department?`} text={`Tell them to go now, or to call ${data.emergencyNumber}. The reason is kept in the audit trail.`} label="Reason" action="Sent" danger onClose={() => setDialog(null)} onSave={handle('emergency')} />}
      {dialog === 'closed' && <ReasonDialog title="Close this request?" text="Use this when no visit is needed today, or nobody answered." label="What was agreed" action="Close request" onClose={() => setDialog(null)} onSave={handle('closed')} />}
    </div>
  );
}
