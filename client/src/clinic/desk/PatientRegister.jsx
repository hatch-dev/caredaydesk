// R04 Register patient (and edit): identity, contact and reminders, family / guardian, medical alerts and the privacy
// notice. Warns about a possible duplicate before saving; "Not the same, continue" saves anyway.
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { ErrorBox, Field, Loading, useForm } from '../../components/ui.jsx';
import Icon from '../../components/Icon.jsx';
import { SaveMessage, useSaver } from '../SetupKit.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { patientLine, usePatientSearch } from './deskKit.jsx';

const splitName = (name = '') => {
  const parts = name.trim().split(/\s+/);
  return parts.length < 2 ? { firstName: name, lastName: '' } : { firstName: parts.slice(0, -1).join(' '), lastName: parts[parts.length - 1] };
};

function initialOf(p) {
  if (!p) {
    return {
      firstName: '', lastName: '', dateOfBirth: '', gender: '', govId: '', language: '', mobile: '', email: '', address: '', emergencyContact: '',
      prefs: { whatsapp: true, sms: false, email: true, marketing: false }, guardian: null, relation: 'child', alerts: [], privacyAccepted: false,
    };
  }
  return {
    ...splitName(p.name), dateOfBirth: p.dateOfBirth ?? '', gender: p.gender, govId: p.govId, language: p.language, mobile: p.mobile, email: p.email,
    address: p.address, emergencyContact: p.emergencyContact, prefs: p.prefs, guardian: p.guardian,
    relation: p.guardian?.relation && p.guardian.relation !== 'self' ? p.guardian.relation : 'child', alerts: p.alerts, privacyAccepted: false,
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

function AlertsCard({ alerts, kinds, onChange, error }) {
  const [adding, setAdding] = useState(null);
  const add = () => {
    if (!adding.text.trim()) return;
    onChange([...alerts, { kind: adding.kind, text: adding.text.trim() }]);
    setAdding(null);
  };
  return (
    <section className="card desk-card" aria-labelledby="alerts-title">
      <h2 id="alerts-title">Medical alerts</h2>
      <div className="alert-chips mt-8">
        {alerts.map((a, i) => (
          <span key={a.id ?? `n${i}`} className={`badge ${a.kind === 'allergy' ? 'danger' : 'warn'} chip`}>
            {a.label ?? `${kinds.find((k) => k.key === a.kind)?.label ?? 'Alert'}: ${a.text}`}
            {!a.reported && (
              <button type="button" aria-label={`Remove ${a.text}`} onClick={() => onChange(alerts.filter((_, j) => j !== i))}>×</button>
            )}
          </span>
        ))}
        {!adding && <button type="button" className="btn sm" onClick={() => setAdding({ kind: 'allergy', text: '' })}>+ Add alert</button>}
      </div>
      {adding && (
        <div className="alert-add mt-8">
          <select className="input" aria-label="Alert type" value={adding.kind} onChange={(e) => setAdding({ ...adding, kind: e.target.value })}>
            {kinds.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}
          </select>
          <input
            className="input" aria-label="Alert" maxLength={80} value={adding.text} autoFocus placeholder="e.g. Penicillin"
            onChange={(e) => setAdding({ ...adding, text: e.target.value.replace(/^\s+/, '') })}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(); } }}
          />
          <button type="button" className="btn sm" onClick={add}>Add</button>
          <button type="button" className="linklike" onClick={() => setAdding(null)}>Cancel</button>
        </div>
      )}
      {error && <p className="error-text mt-8">{error}</p>}
      <p className="muted small mt-8">Alerts show on the queue, the calendar and the patient record.</p>
    </section>
  );
}

// FD-23: or the patient fills in their details on their own phone.
function SendLink() {
  const { api } = useClinic();
  const [to, setTo] = useState('');
  const [state, setState] = useState({ busy: false, sent: null, error: null });
  const send = async () => {
    setState({ busy: true, sent: null, error: null });
    try {
      const r = await api('/self-registrations', { method: 'POST', body: { to } });
      setState({ busy: false, sent: r.sentTo, error: null });
      setTo('');
    } catch (err) {
      setState({ busy: false, sent: null, error: err.fields?.to ?? err.message });
    }
  };
  return (
    <section className="card desk-card" aria-labelledby="link-title">
      <h2 id="link-title">Or send a link</h2>
      <p className="muted small mt-8">The patient fills in their own details. The link works once, for 7 days.</p>
      <div className="row mt-8">
        <input className="input" aria-label="Patient’s mobile or email" placeholder="Mobile or email" value={to} onChange={(e) => setTo(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); send(); } }} />
        <button type="button" className="btn" onClick={send} disabled={state.busy || !to.trim()}>{state.busy ? 'Sending…' : 'Send link'}</button>
      </div>
      {state.sent && <p className="alert success mt-8" role="status">Link sent to {state.sent}.</p>}
      {state.error && <p className="error mt-8" role="alert">{state.error}</p>}
    </section>
  );
}

function PatientForm({ form, record }) {
  const { api, to } = useClinic();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const editing = !!record;
  const p = record?.patient;
  const { values, set, bind, errors, setErrors } = useForm(initialOf(p));
  const saver = useSaver();
  const [familyOk, setFamilyOk] = useState(false);
  const privacySigned = !!record?.forms.signed.some((s) => form.privacy && s.title === form.privacy.title && s.version === form.privacy.version);

  const body = (notDuplicate) => ({
    firstName: values.firstName, lastName: values.lastName, dateOfBirth: values.dateOfBirth, gender: values.gender, govId: values.govId, language: values.language,
    mobile: values.mobile, email: values.email, address: values.address, emergencyContact: values.emergencyContact, prefs: values.prefs,
    guardianId: values.guardian?.id ?? null, relation: values.guardian ? values.relation : 'self',
    alerts: values.alerts.filter((a) => !a.reported).map(({ id, kind, text }) => ({ id, kind, text })), privacyAccepted: values.privacyAccepted, notDuplicate,
  });
  const save = async (notDuplicate = false) => {
    const r = await saver.run(
      () => (editing ? api(`/patients/${p.id}`, { method: 'PUT', body: body(notDuplicate) }) : api('/patients', { method: 'POST', body: body(notDuplicate) })),
      setErrors,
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

  return (
    <form onSubmit={submit} noValidate>
      <div className="page-head">
        <div>
          <h1>{editing ? `Edit ${p.name}` : 'Register patient'}</h1>
          <p className="sub">{editing ? p.patientNo : 'The patient ID is given when you save.'}</p>
        </div>
        <div className="head-actions">
          <Link to={editing ? to(`patients/${p.id}`) : to('patients')} className="btn">Cancel</Link>
          <button type="submit" className="btn primary" disabled={saver.busy}>{saver.busy ? 'Saving…' : 'Save patient'}</button>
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
      {familyOk && values.guardian && <p className="alert info mb-16" role="status">Linked to {values.guardian.name} under Family / guardian. Choose the relationship, then save.</p>}
      {saver.error && !dupError && <p className="mb-16" aria-live="polite"><SaveMessage saver={saver} /></p>}

      <div className="two-col even desk-form">
        <div className="desk-col">
          <section className="card desk-card" aria-labelledby="identity-title">
            <h2 id="identity-title">Identity</h2>
            <div className="form-grid mt-12">
              <Field label="First name *" error={errors.firstName} htmlFor="firstName"><input className="input" maxLength={60} autoComplete="off" {...bind('firstName')} /></Field>
              <Field label="Last name *" error={errors.lastName} htmlFor="lastName"><input className="input" maxLength={60} autoComplete="off" {...bind('lastName')} /></Field>
              <Field label="Date of birth *" error={errors.dateOfBirth} htmlFor="dateOfBirth"><input type="date" className="input" {...bind('dateOfBirth')} /></Field>
              <Field label="Sex / gender" htmlFor="gender">
                <select className="input" {...bind('gender')}>
                  <option value="">Choose</option>
                  {form.genders.map((g) => <option key={g}>{g}</option>)}
                </select>
              </Field>
              <Field label="Government ID (optional)" error={errors.govId} htmlFor="govId"><input className="input" maxLength={60} placeholder="Type and number" {...bind('govId')} /></Field>
              <Field label="Preferred language" htmlFor="language">
                <select className="input" {...bind('language')}>
                  <option value="">Choose</option>
                  {form.languages.map((l) => <option key={l}>{l}</option>)}
                </select>
              </Field>
            </div>
          </section>

          <section className="card desk-card" aria-labelledby="contact-title">
            <h2 id="contact-title">Contact and reminders</h2>
            <div className="form-grid mt-12">
              <Field label={values.guardian ? 'Mobile' : 'Mobile *'} error={errors.mobile} htmlFor="mobile" hint={p?.hasAccount ? 'From their portal account' : values.guardian ? 'Messages go to the guardian when empty' : null}>
                <input className="input" type="tel" maxLength={20} placeholder="+91" disabled={p?.hasAccount} {...bind('mobile')} />
              </Field>
              <Field label="Email" error={errors.email} htmlFor="email" hint={p?.hasAccount ? 'From their portal account' : null}>
                <input className="input" type="email" maxLength={120} disabled={p?.hasAccount} {...bind('email')} />
              </Field>
              <Field label="Address" className="full" error={errors.address} htmlFor="address"><input className="input" maxLength={200} {...bind('address')} /></Field>
              <fieldset className="full plain-fieldset">
                <legend className="field-legend">Send reminders by</legend>
                <div className="inline-checks">
                  {[['whatsapp', 'WhatsApp'], ['sms', 'SMS'], ['email', 'Email']].map(([k, label]) => (
                    <label key={k}><input type="checkbox" checked={!!prefs[k]} onChange={(e) => setPref(k, e.target.checked)} /> {label}</label>
                  ))}
                </div>
              </fieldset>
              <Field label="Emergency contact" className="full" error={errors.emergencyContact} htmlFor="emergencyContact">
                <input className="input" maxLength={120} placeholder="Name, relation, phone" {...bind('emergencyContact')} />
              </Field>
            </div>
          </section>

          <section className="card desk-card" aria-labelledby="family-title">
            <h2 id="family-title">Family / guardian</h2>
            <p className="muted small mt-4">Link a guardian from the clinic’s patients. A patient under 18 needs one.</p>
            <div className="form-grid mt-12">
              <Field label="Guardian" error={errors.guardianId} htmlFor="guardian">
                <GuardianPicker value={values.guardian} onPick={(g) => set('guardian', g)} exclude={p?.id} />
              </Field>
              <Field label="This patient is the guardian’s" htmlFor="relation">
                <select className="input" {...bind('relation')} disabled={!values.guardian}>
                  {form.relations.map((r) => <option key={r.key} value={r.key}>{r.key === 'other' ? 'Other family' : r.key[0].toUpperCase() + r.key.slice(1)}</option>)}
                </select>
              </Field>
            </div>
          </section>
        </div>

        <div className="desk-col">
          <AlertsCard alerts={values.alerts} kinds={form.alertKinds} onChange={(a) => set('alerts', a)} error={errors.alerts} />
          <section className="card desk-card" aria-labelledby="consent-title">
            <h2 id="consent-title">Consent</h2>
            {form.privacy ? (
              <label className="inline-check mt-8">
                <input type="checkbox" checked={privacySigned || values.privacyAccepted} disabled={privacySigned} onChange={(e) => set('privacyAccepted', e.target.checked)} />
                {' '}{form.privacy.title} ({form.privacy.version}) {privacySigned ? 'accepted' : 'accepted by the patient'}
              </label>
            ) : <p className="muted small mt-8">The clinic has no privacy notice yet (Clinic setup › Forms & consent).</p>}
            <label className="inline-check mt-8">
              <input type="checkbox" checked={!!prefs.marketing} onChange={(e) => setPref('marketing', e.target.checked)} /> Marketing and recall messages
            </label>
            <p className="muted small mt-8">Consent records keep the version, the time and who captured it.</p>
          </section>
          {!editing && <SendLink />}
        </div>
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
