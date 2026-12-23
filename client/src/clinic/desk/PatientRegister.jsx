// R04 Register patient (and edit), laid out like the patient portal's "Your details" step: patient details, health
// questions and reminders with the privacy notice, plus the family link a patient under 18 needs. Allergies and
// medicines or conditions are saved as the patient's medical alerts. Warns about a possible duplicate before saving;
// "Not the same, continue" saves anyway.
import { useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { ErrorBox, Loading, useForm } from '../../components/ui.jsx';
import Icon from '../../components/Icon.jsx';
import { SaveMessage, useSaver } from '../SetupKit.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { patientLine, usePatientSearch } from './deskKit.jsx';

// Allergies are the "allergy" alerts; medicines or conditions are the rest. Each comma-separated item is one alert.
const isAllergy = (a) => a.kind === 'allergy';
const own = (alerts) => (alerts ?? []).filter((a) => !a.reported);
const joinText = (alerts) => alerts.map((a) => a.text).join(', ');
const splitText = (text, kind) => text.split(/[,;\n]/).map((t) => t.trim()).filter(Boolean).map((t) => ({ kind, text: t }));

function initialOf(p) {
  const alerts = own(p?.alerts);
  return {
    name: p?.name ?? '', dateOfBirth: p?.dateOfBirth ?? '', gender: p?.gender ?? '', mobile: p?.mobile ?? '', email: p?.email ?? '',
    allergies: joinText(alerts.filter(isAllergy)), conditions: joinText(alerts.filter((a) => !isAllergy(a))),
    prefs: p?.prefs ?? { whatsapp: true, sms: false, email: true, marketing: false },
    guardian: p?.guardian ?? null, relation: p?.guardian?.relation && p.guardian.relation !== 'self' ? p.guardian.relation : 'child', privacyAccepted: false,
  };
}

function GuardianPicker({ value, onPick, exclude }) {
  const [q, setQ] = useState('');
  const found = usePatientSearch(q);
  if (value) {
    return (
      <div className="picked-patient">
        <span><b>{value.name}</b> · {value.patientNo}</span>
        <button type="button" className="linklike" onClick={() => onPick(null)}>Change</button>
      </div>
    );
  }
  const list = found.patients.filter((p) => p.id !== exclude);
  return (
    <div className="patient-picker">
      <input id="guardian" type="search" className="input" value={q} onChange={(e) => setQ(e.target.value.replace(/^\s+/, ''))} placeholder="Search patient" autoComplete="off" />
      {q.trim().length >= 2 && (
        <ul className="picker-results" aria-label="Matching patients">
          {list.length ? list.map((p) => (
            <li key={p.id}><button type="button" onClick={() => { onPick(p); setQ(''); }}><b>{p.name}</b> <span>{patientLine(p)}</span></button></li>
          )) : <li className="muted">{found.busy ? 'Searching…' : 'No patients match.'}</li>}
        </ul>
      )}
    </div>
  );
}

const Req = () => <span className="req" aria-hidden="true">*</span>;
const Opt = () => <span className="opt">Optional</span>;
const FieldErr = ({ msg }) => (msg ? <span className="error">{msg}</span> : null);

function PatientForm({ form, record }) {
  const { api, to } = useClinic();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const editing = !!record;
  const p = record?.patient;
  const start = useRef(initialOf(p));
  const { values, set, bind, errors, setErrors } = useForm(start.current);
  const saver = useSaver();
  const [familyOk, setFamilyOk] = useState(false);
  const allergyCount = useRef(0);
  const privacySigned = !!record?.forms.signed.some((s) => form.privacy && s.title === form.privacy.title && s.version === form.privacy.version);
  const reported = (p?.alerts ?? []).filter((a) => a.reported);

  // Unchanged text keeps the alerts as they were (their kinds and order); changed text is saved item by item.
  const alertsOf = () => {
    const was = own(p?.alerts);
    const allergies = values.allergies === start.current.allergies ? was.filter(isAllergy) : splitText(values.allergies, 'allergy');
    const others = values.conditions === start.current.conditions ? was.filter((a) => !isAllergy(a)) : splitText(values.conditions, 'condition');
    allergyCount.current = allergies.length;
    return [...allergies, ...others].map(({ id, kind, text }) => ({ id, kind, text }));
  };
  // Fields the form doesn't show are sent as they were, so an edit keeps them.
  const body = (notDuplicate) => ({
    name: values.name, dateOfBirth: values.dateOfBirth, gender: values.gender, mobile: values.mobile, email: values.email, prefs: values.prefs,
    govId: p?.govId ?? '', language: p?.language ?? '', address: p?.address ?? '', emergencyContact: p?.emergencyContact ?? '',
    guardianId: values.guardian?.id ?? null, relation: values.guardian ? values.relation : 'self',
    alerts: alertsOf(), privacyAccepted: values.privacyAccepted, notDuplicate,
  });
  // An alert the server rejects ("alerts.2.text") shows under the field it came from.
  const showErrors = (fields) => {
    const out = { ...fields };
    for (const k of Object.keys(fields).filter((x) => x.startsWith('alerts'))) {
      const n = Number(k.split('.')[1]);
      out[Number.isInteger(n) && n < allergyCount.current ? 'allergies' : 'conditions'] = fields[k];
      delete out[k];
    }
    setErrors(out);
  };
  const save = async (notDuplicate = false) => {
    const r = await saver.run(
      () => (editing ? api(`/patients/${p.id}`, { method: 'PUT', body: body(notDuplicate) }) : api('/patients', { method: 'POST', body: body(notDuplicate) })),
      showErrors,
    );
    if (r) {
      const id = r.patient.id;
      if (!editing && params.get('then') === 'book') return navigate(to(`appointments/new?patient=${id}`));
      const notice = editing ? (r.changed.length ? `Saved: ${r.changed.join(', ')}.` : 'No changes to save.') : `Registered ${r.patient.name} · ${r.patient.patientNo}.`;
      navigate(to(`patients/${id}`), { state: { notice } });
    }
  };
  const submit = async (e) => {
    e.preventDefault();
    await save(familyOk);
  };
  const dupError = saver.error?.code === 'POSSIBLE_DUPLICATE' ? saver.error.data.candidates : null;
  const candidates = familyOk ? null : dupError;
  // FD-19: the same mobile and date of birth can be family (twins, or a child on a parent's mobile).
  const addAsFamily = () => {
    const c = candidates[0];
    set('guardian', c.guardian ?? { id: c.id, name: c.name, patientNo: c.patientNo });
    setFamilyOk(true);
  };
  const prefs = values.prefs;
  const setPref = (k, v) => set('prefs', { ...prefs, [k]: v });
  const invalid = (k) => ({ 'aria-invalid': !!errors[k] });
  const cancelTo = editing ? to(`patients/${p.id}`) : to('patients');

  return (
    <form onSubmit={submit} noValidate className="desk-pt">
      <div className="page-head">
        <div>
          <h1>{editing ? `Edit ${p.name}` : 'Register patient'}</h1>
          <p className="sub">{editing ? p.patientNo : 'The patient ID is given when you save.'}</p>
        </div>
        <div className="head-actions">
          <Link to={cancelTo} className="btn">Cancel</Link>
        </div>
      </div>

      {candidates?.length > 0 && (
        <div className="alert warn dup-banner mb-16" role="alert">
          <Icon name="alert" size={18} />
          <p>
            <b>Possible duplicate.</b>{' '}
            {candidates.map((c) => `${c.name}, ${c.patientNo}`).join('; ')} {candidates.length === 1 ? 'has' : 'have'} the same date of birth and the same name or mobile.
          </p>
          <div className="dup-actions">
            <Link to={to(`patients/${candidates[0].id}`)} className="btn sm">Open existing</Link>
            {!editing && <button type="button" className="btn sm" onClick={addAsFamily} disabled={saver.busy}>Add as family</button>}
            <button type="button" className="btn sm" onClick={() => save(true)} disabled={saver.busy}>Not the same, continue</button>
          </div>
        </div>
      )}
      {familyOk && values.guardian && <p className="alert info mb-16" role="status">Linked to {values.guardian.name} as family. Choose the relation, then save.</p>}

      <div className="pt-stack">
        <section className="pt-card">
          <h2 className="pt-card-h"><span className="pt-ic teal"><Icon name="user" size={16} /></span>Patient details</h2>
          <div className="pt-form mt-12">
            <div className="field">
              <label htmlFor="name">Full name <Req /></label>
              <input className="input" maxLength={120} autoComplete="off" required aria-required="true" {...bind('name')} {...invalid('name')} />
              <FieldErr msg={errors.name} />
            </div>
            <div className="pt-two">
              <div className="field">
                <label htmlFor="dateOfBirth">Date of birth <Req /></label>
                <input type="date" className="input" required aria-required="true" max={new Date().toISOString().slice(0, 10)} {...bind('dateOfBirth')} {...invalid('dateOfBirth')} />
                <FieldErr msg={errors.dateOfBirth} />
              </div>
              <div className="field">
                <label htmlFor="gender">Gender <Req /></label>
                <select className="select" required aria-required="true" {...bind('gender')} {...invalid('gender')}>
                  <option value="">Choose</option>
                  {form.genders.map((g) => <option key={g}>{g}</option>)}
                </select>
                <FieldErr msg={errors.gender} />
              </div>
            </div>
            <div className="pt-two">
              <div className="field">
                <label htmlFor="mobile">Mobile {values.guardian ? <Opt /> : <Req />}</label>
                <input className="input" type="tel" maxLength={20} placeholder="+91" disabled={p?.hasAccount} {...bind('mobile')} {...invalid('mobile')} />
                {p?.hasAccount ? <span className="hint">From their portal account</span> : values.guardian && <span className="hint">Messages go to the family member when empty</span>}
                <FieldErr msg={errors.mobile} />
              </div>
              <div className="field">
                <label htmlFor="email">Email <Opt /></label>
                <input className="input" type="email" maxLength={120} disabled={p?.hasAccount} {...bind('email')} {...invalid('email')} />
                {p?.hasAccount && <span className="hint">From their portal account</span>}
                <FieldErr msg={errors.email} />
              </div>
            </div>
            <div className={values.guardian ? 'pt-two' : undefined}>
              <div className="field">
                <label htmlFor="guardian">Family member of {values.guardian ? null : <Opt />}</label>
                <GuardianPicker value={values.guardian} onPick={(g) => set('guardian', g)} exclude={p?.id} />
                {!values.guardian && <span className="hint">A patient under 18 needs one: a parent or guardian already registered here.</span>}
                <FieldErr msg={errors.guardianId} />
              </div>
              {values.guardian && (
                <div className="field">
                  <label htmlFor="relation">Relation</label>
                  <select className="select" {...bind('relation')}>
                    {form.relations.map((r) => <option key={r.key} value={r.key}>{r.label} {values.guardian.name}</option>)}
                  </select>
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="pt-card">
          <h2 className="pt-card-h"><span className="pt-ic rose"><Icon name="activity" size={16} /></span>Health questions</h2>
          <p className="muted small pt-card-sub">Helps the practitioner prepare. These show as alerts on the queue, the calendar and the patient record.</p>
          <div className="pt-form mt-12">
            <div className="field">
              <label htmlFor="allergies">Allergies <Opt /></label>
              <input className="input" placeholder="None" maxLength={300} {...bind('allergies')} {...invalid('allergies')} />
              {reported.length > 0 && <span className="hint">From their portal account: {reported.map((a) => a.text).join(', ')}</span>}
              <FieldErr msg={errors.allergies} />
            </div>
            <div className="field">
              <label htmlFor="conditions">Current medicines or conditions <Opt /></label>
              <input className="input" maxLength={500} {...bind('conditions')} {...invalid('conditions')} />
              <FieldErr msg={errors.conditions} />
            </div>
          </div>
        </section>

        <section className="pt-card">
          <h2 className="pt-card-h"><span className="pt-ic amber"><Icon name="bell" size={16} /></span>Reminders</h2>
          <div className="pt-remind mt-12">
            <label className={`pt-radio ${prefs.whatsapp ? 'on' : ''}`}>
              <input type="checkbox" checked={!!prefs.whatsapp} onChange={(e) => setPref('whatsapp', e.target.checked)} />
              <Icon name="message" size={17} />
              <span>Send reminders by WhatsApp</span>
            </label>
            <label className={`pt-radio ${prefs.sms ? 'on' : ''}`}>
              <input type="checkbox" checked={!!prefs.sms} onChange={(e) => setPref('sms', e.target.checked)} />
              <Icon name="phone" size={17} />
              <span>Send reminders by SMS</span>
            </label>
          </div>
          <div className="pt-checks mt-16">
            {form.privacy ? (
              <label className="pt-check">
                <input type="checkbox" checked={privacySigned || values.privacyAccepted} disabled={privacySigned} onChange={(e) => set('privacyAccepted', e.target.checked)} />
                <span>{form.privacy.title} ({form.privacy.version}) {privacySigned ? 'accepted' : 'accepted by the patient'}</span>
              </label>
            ) : <p className="muted small">The clinic has no privacy notice yet (Clinic setup › Forms & consent).</p>}
          </div>
        </section>

        {/* Once every marked field is fixed, the "fields need attention" line goes too. */}
        {saver.error && !dupError && (!saver.error.fields || Object.values(errors).some(Boolean)) && <p aria-live="polite"><SaveMessage saver={saver} /></p>}
        <button type="submit" className="btn primary lg block" disabled={saver.busy}>{saver.busy ? 'Saving…' : 'Save patient'}</button>
      </div>
    </form>
  );
}

export default function PatientRegister() {
  const { id } = useParams();
  const form = useClinicData('/patients/form');
  const record = useClinicData(id ? `/patients/${id}` : '/patients/form');
  const error = form.error ?? (id ? record.error : null);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={() => { form.reload(); record.reload(); }} /></div>;
  if (!form.data || (id && !record.data?.patient)) return <Loading />;
  if (!form.data.canEdit) {
    return <div className="page"><h1>{id ? 'Edit patient' : 'Register patient'}</h1><p className="muted mt-8">Your role can’t register or edit patients.</p></div>;
  }
  return (
    <div className="page desk-page">
      <PatientForm key={id ?? 'new'} form={form.data} record={id ? record.data : null} />
    </div>
  );
}
