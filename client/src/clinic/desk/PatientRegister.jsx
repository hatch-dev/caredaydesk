// R04 Register patient (and edit), laid out like the patient portal's "Your details" step: patient details, health
// questions and reminders with the privacy notice, plus the family link a patient under 18 needs. Allergies and
// medicines or conditions are saved as the patient's medical alerts. Warns about a possible duplicate before saving;
// "Not the same, continue" saves anyway. An email or mobile another patient has can't be saved. Registering makes the patient's portal account and emails their sign-in.
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { ErrorBox, Loading, useForm } from '../../components/ui.jsx';
import Icon from '../../components/Icon.jsx';
import PhoneInput, { countryOfNumber, fullNumber, localNumber } from '../../components/PhoneInput.jsx';
import TagInput from '../../components/TagInput.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { SaveMessage, useSaver } from '../SetupKit.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { patientLine, usePatientSearch } from './deskKit.jsx';

// Allergies are the "allergy" alerts; medicines or conditions are the rest. Each comma-separated item is one alert.
const isAllergy = (a) => a.kind === 'allergy';
const own = (alerts) => (alerts ?? []).filter((a) => !a.reported);
const joinText = (alerts) => alerts.map((a) => a.text).join(', ');
const splitText = (text, kind) => text.split(/[,;\n]/).map((t) => t.trim()).filter(Boolean).map((t) => ({ kind, text: t }));

// The mobile box holds the number without its country code; the code is picked in front of it.
function initialOf(p, country) {
  const alerts = own(p?.alerts);
  return {
    name: p?.name ?? '', dateOfBirth: p?.dateOfBirth ?? '', gender: p?.gender ?? '', mobile: localNumber(p?.mobile, country), email: p?.email ?? '',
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
      <input id="guardian" type="search" className="input" value={q} onChange={(e) => setQ(e.target.value.replace(/^\s+/, ''))} placeholder="Search by name, mobile or patient ID" autoComplete="off" />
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
const FieldErr = ({ msg }) => (msg ? <span className="error" role="alert">{msg}</span> : null);

/** Whole years on today's date, or null while the date isn't complete. */
function ageFrom(dob) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dob ?? '')) return null;
  const [y, m, d] = dob.split('-').map(Number);
  const now = new Date();
  const age = now.getFullYear() - y - (now.getMonth() + 1 < m || (now.getMonth() + 1 === m && now.getDate() < d) ? 1 : 0);
  return age >= 0 && age < 130 ? age : null;
}
const ageText = (age) => (age === 0 ? 'Under 1 year old' : `${age} year${age === 1 ? '' : 's'} old`);

/** What happened to the patient's sign-in, as { notice } (good news, added to the save message) or { warning }. */
function signInNews(s) {
  if (s?.status === 'sent') return { notice: ` Sign-in details sent to ${s.email}.` };
  if (s?.status === 'closed') return { notice: ' Their unused portal sign-in was closed, as they are now linked to a family member.' };
  if (s?.status === 'exists') return { warning: `${s.email} already has a patient account, so no new sign-in was sent. This record isn’t linked to that account.` };
  if (s?.status === 'failed') return { warning: `The sign-in email to ${s.email} couldn’t be sent. If the address is right, the patient can press “Forgot password?” on the patient sign-in page.` };
  return {};
}

/** Moves to the first field the save marked, so it's the next thing typed in. */
const focusFirstError = () => {
  const el = document.querySelector('.desk-pt [aria-invalid="true"]');
  if (!el) return;
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.focus({ preventScroll: true });
};

function PatientForm({ form, record }) {
  const { api, to } = useClinic();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const editing = !!record;
  const p = record?.patient;
  const meta = useClinicMeta();
  // A saved number keeps its own country; a new one starts on the clinic's.
  const [mobileCountry, setMobileCountry] = useState(() => countryOfNumber(p?.mobile ?? params.get('mobile'), meta.worldCountries, meta.country));
  const country = meta.worldCountries.find((c) => c.code === mobileCountry);
  const start = useRef(null);
  // An urgent request brings the name and number the patient gave.
  start.current ??= { ...initialOf(p, country), ...(!editing && params.get('name') ? { name: params.get('name') } : {}), ...(!editing && params.get('mobile') ? { mobile: localNumber(params.get('mobile'), country) } : {}) };
  const { values, set, bind, errors, setErrors } = useForm(start.current);
  const saver = useSaver();
  const [familyOk, setFamilyOk] = useState(false);
  // Bumped by a failed save; the effect runs once the red marks are on the page.
  const [failedSaves, setFailedSaves] = useState(0);
  useEffect(() => { if (failedSaves) focusFirstError(); }, [failedSaves]);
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
    name: values.name, dateOfBirth: values.dateOfBirth, gender: values.gender, mobile: fullNumber(values.mobile, country), email: values.email, prefs: values.prefs,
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
    setFailedSaves((n) => n + 1);
  };
  const save = async (notDuplicate = false) => {
    const r = await saver.run(
      () => (editing ? api(`/patients/${p.id}`, { method: 'PUT', body: body(notDuplicate) }) : api('/patients', { method: 'POST', body: body(notDuplicate) })),
      showErrors,
    );
    if (r) {
      const id = r.patient.id;
      const { notice: signInNotice = '', warning } = signInNews(r.signIn);
      const state = warning ? { warning } : undefined;
      if (!editing && params.get('then') === 'urgent') return navigate(to(`urgent?patient=${id}${params.get('request') ? `&request=${params.get('request')}` : ''}`), { state });
      if (!editing && params.get('then') === 'book') {
        const q = new URLSearchParams(params.get('with') ?? '');
        q.set('patient', id);
        return navigate(to(`appointments/new?${q}`), { state });
      }
      const notice = editing ? (r.changed.length ? `Saved: ${r.changed.join(', ')}.` : 'No changes to save.') : `Registered ${r.patient.name} · ${r.patient.patientNo}.`;
      navigate(to(`patients/${id}`), { state: { notice: notice + signInNotice, warning } });
    }
  };
  const submit = async (e) => {
    e.preventDefault();
    await save(familyOk);
  };
  const dupError = saver.error?.code === 'POSSIBLE_DUPLICATE' ? saver.error.data.candidates : null;
  // The email or mobile is another patient's: it can't be saved, only changed, or left to the family member it belongs to.
  const taken = saver.error?.code === 'CONTACT_TAKEN' ? saver.error.data.candidates : null;
  const candidates = taken ?? (familyOk ? null : dupError);
  // FD-19: the same mobile and date of birth can be family (twins, or a child on a parent's mobile).
  const addAsFamily = () => {
    const c = candidates[0];
    set('guardian', c.guardian ?? { id: c.id, name: c.name, patientNo: c.patientNo });
    // Theirs, so not repeated here: messages go to the family member.
    if (taken) for (const k of Object.keys(saver.error.fields)) set(k, '');
    setErrors({});
    saver.clear();
    setFamilyOk(true);
  };
  const prefs = values.prefs;
  // Once the patient has signed in, the account's mobile, email and reminders are theirs to change; here they only show.
  const theirs = !!p?.hasAccount && !p.deskManaged;
  const ownPrefs = theirs && p.relation === 'self';
  // Their sign-in goes to the email. A family member has none, and a patient from before accounts keeps it optional.
  const needsEmail = !values.guardian && (!editing || !!p.deskManaged);
  const setPref = (k, v) => set('prefs', { ...prefs, [k]: v });
  const invalid = (k) => ({ 'aria-invalid': !!errors[k] });
  const cancelTo = editing ? to(`patients/${p.id}`) : to('patients');
  const age = ageFrom(values.dateOfBirth);
  const minor = age != null && age < 18;

  return (
    <form onSubmit={submit} noValidate className="desk-pt">
      <div className="page-head">
        <div>
          <h1>{editing ? `Edit ${p.name}` : 'Register patient'}</h1>
          <p className="sub">{editing ? p.patientNo : 'The patient ID is given when you save.'}</p>
        </div>
      </div>

      {candidates?.length > 0 && (
        <div className="alert warn dup-banner mb-16" role="alert">
          <Icon name="alert" size={18} />
          {taken ? (
            <p>
              <b>Already registered.</b>{' '}
              {taken.map((c) => `${c.name}, ${c.patientNo} has this ${c.has.join(' and ')}`).join('; ')}. Each patient needs their own.
            </p>
          ) : <p>
            <b>Possible duplicate.</b>{' '}
            {candidates.map((c) => `${c.name}, ${c.patientNo}`).join('; ')} {candidates.length === 1 ? 'has' : 'have'} the same date of birth and the same name or mobile.
          </p>}
          <div className="dup-actions">
            <Link to={to(`patients/${candidates[0].id}`)} className="btn sm">Open existing</Link>
            {!editing && <button type="button" className="btn sm" onClick={addAsFamily} disabled={saver.busy}>Add as family</button>}
            {!taken && <button type="button" className="btn sm" onClick={() => save(true)} disabled={saver.busy}>Not the same, continue</button>}
          </div>
        </div>
      )}
      {familyOk && values.guardian && <p className="alert info mb-16" role="status">Linked to {values.guardian.name} as family. Choose the relation, then save.</p>}

      <div className="desk-pt-grid">
        <section className="pt-card">
          <h2 className="pt-card-h"><span className="pt-ic teal"><Icon name="user" size={16} /></span>Patient details</h2>
          <div className="pt-form mt-12">
            <div className="pt-two">
              <div className="field">
                <label htmlFor="name">Full name <Req /></label>
                <input className="input" maxLength={120} autoComplete="off" autoFocus={!editing} placeholder="e.g. Priya Sharma" required aria-required="true" {...bind('name')} {...invalid('name')} />
                <FieldErr msg={errors.name} />
              </div>
              <div className="field">
                <label htmlFor="dateOfBirth">Date of birth <Req /></label>
                <input type="date" data-picker="birth" className="input" required aria-required="true" max={new Date().toISOString().slice(0, 10)} {...bind('dateOfBirth')} {...invalid('dateOfBirth')} />
                {age != null && !errors.dateOfBirth && <span className="hint">{ageText(age)}</span>}
                <FieldErr msg={errors.dateOfBirth} />
              </div>
            </div>
            <fieldset className="plain-fieldset">
              <legend className="field-legend">Gender <Req /></legend>
              <div className="pt-choices">
                {form.genders.map((g, i) => (
                  <label key={g} className={`pt-radio ${values.gender === g ? 'on' : ''}`}>
                    <input type="radio" name="gender" value={g} checked={values.gender === g} onChange={() => set('gender', g)}
                      aria-invalid={i === 0 && !!errors.gender} />
                    <span>{g}</span>
                  </label>
                ))}
              </div>
              <FieldErr msg={errors.gender} />
            </fieldset>
            <div className="pt-two">
              <div className="field">
                <label htmlFor="mobile">Mobile {values.guardian ? <Opt /> : <Req />}</label>
                {/* A portal patient's number is their account's: shown as it is, not changed here. */}
                {theirs
                  ? <input id="mobile" className="input" type="tel" disabled value={p.mobile ?? ''} />
                  : (
                    <div className={errors.mobile ? 'invalid' : ''}>
                      <PhoneInput id="mobile" mobile countries={meta.worldCountries} country={mobileCountry} onCountryChange={(c) => setMobileCountry(c || meta.country)}
                        value={values.mobile} onChange={(v) => set('mobile', v)} invalid={!!errors.mobile} />
                    </div>
                  )}
                {theirs ? <span className="hint">From their portal account</span>
                  : <span className="hint">{values.guardian ? 'Leave empty to send messages to the family member' : 'For booking messages and reminders'}</span>}
                <FieldErr msg={errors.mobile} />
              </div>
              <div className="field">
                <label htmlFor="email">Email {needsEmail ? <Req /> : <Opt />}</label>
                <input className="input" type="email" inputMode="email" maxLength={120} autoComplete="off" placeholder="e.g. priya@gmail.com" disabled={theirs} required={needsEmail} aria-required={needsEmail} {...bind('email')} {...invalid('email')} />
                <span className="hint">
                  {theirs ? 'From their portal account' : !needsEmail ? 'For receipts and forms' : editing ? 'If you change it, new sign-in details go to the new address' : 'Their patient portal sign-in details are sent here'}
                </span>
                <FieldErr msg={errors.email} />
              </div>
            </div>
            <div className={values.guardian ? 'pt-two' : undefined}>
              <div className="field">
                <label htmlFor="guardian">Family member of {values.guardian ? null : minor ? <Req /> : <Opt />}</label>
                <GuardianPicker value={values.guardian} onPick={(g) => { set('guardian', g); setErrors((e) => ({ ...e, guardianId: undefined })); }} exclude={p?.id} />
                {!values.guardian && (
                  <span className={`hint ${minor ? 'hint-warn' : ''}`}>
                    {minor ? 'Under 18: link a parent or guardian who is already registered here.' : 'Only for a child or relative of a patient already registered here.'}
                  </span>
                )}
                <FieldErr msg={errors.guardianId} />
              </div>
              {values.guardian && (
                <div className="field">
                  <label htmlFor="relation">This patient is the</label>
                  <select className="select" {...bind('relation')}>
                    {form.relations.map((r) => <option key={r.key} value={r.key}>{r.label} {values.guardian.name}</option>)}
                  </select>
                </div>
              )}
            </div>
          </div>
        </section>

        <div className="pt-stack">
        <section className="pt-card">
          <h2 className="pt-card-h"><span className="pt-ic rose"><Icon name="activity" size={16} /></span>Health questions</h2>
          <p className="muted small pt-card-sub">Shown to the care team as alerts. Type each one and press Enter.</p>
          <div className="pt-form mt-12">
            <div className="field">
              <label htmlFor="allergies">Allergies <Opt /></label>
              <TagInput id="allergies" placeholder="e.g. Penicillin (leave empty if none)" maxLength={300} value={values.allergies} onChange={(t) => set('allergies', t)} invalid={!!errors.allergies} />
              {reported.length > 0 && <span className="hint">From their portal account: {reported.map((a) => a.text).join(', ')}</span>}
              <FieldErr msg={errors.allergies} />
            </div>
            <div className="field">
              <label htmlFor="conditions">Current medicines or conditions <Opt /></label>
              <TagInput id="conditions" placeholder="e.g. Diabetes or Metformin daily" maxLength={500} value={values.conditions} onChange={(t) => set('conditions', t)} invalid={!!errors.conditions} />
              <FieldErr msg={errors.conditions} />
            </div>
          </div>
        </section>

        <section className="pt-card">
          <h2 className="pt-card-h"><span className="pt-ic amber"><Icon name="bell" size={16} /></span>Reminders</h2>
          <p className="muted small pt-card-sub">{ownPrefs ? 'The patient chooses this in their portal account.' : 'How the patient gets booking reminders.'}</p>
          <div className="pt-remind mt-12">
            <label className={`pt-radio ${prefs.whatsapp ? 'on' : ''}`}>
              <input type="checkbox" checked={!!prefs.whatsapp} disabled={ownPrefs} onChange={(e) => setPref('whatsapp', e.target.checked)} />
              <Icon name="message" size={17} />
              <span>WhatsApp</span>
            </label>
            <label className={`pt-radio ${prefs.sms ? 'on' : ''}`}>
              <input type="checkbox" checked={!!prefs.sms} disabled={ownPrefs} onChange={(e) => setPref('sms', e.target.checked)} />
              <Icon name="phone" size={17} />
              <span>SMS</span>
            </label>
          </div>
          <div className="pt-checks mt-16">
            {form.privacy ? (
              <label className="pt-check">
                <input type="checkbox" checked={privacySigned || values.privacyAccepted} disabled={privacySigned} onChange={(e) => set('privacyAccepted', e.target.checked)} />
                <span>{form.privacy.title} ({form.privacy.version}) {privacySigned ? 'accepted' : 'accepted by the patient'}{!privacySigned && <small className="muted d-block">Tick once the patient has read or been told about it.</small>}</span>
              </label>
            ) : <p className="muted small">The clinic has no privacy notice yet (Clinic setup › Forms & consent).</p>}
          </div>
        </section>

        </div>
      </div>

      {/* Always in view at the bottom: what's still needed, Cancel and Save. Once every marked field is fixed, the
          "fields need attention" line goes too. */}
      <div className="card staff-bar sticky desk-pt-bar">
        <p aria-live="polite">
          {saver.error && !dupError && (!saver.error.fields || Object.values(errors).some(Boolean))
            ? <SaveMessage saver={saver} />
            : <>Fields marked <span className="req">*</span> are required.</>}
        </p>
        <Link to={cancelTo} className="btn">Cancel</Link>
        <button type="submit" className="btn primary" disabled={saver.busy}>{saver.busy ? 'Saving…' : 'Save patient'}</button>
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
