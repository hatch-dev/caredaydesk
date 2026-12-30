// FD-23: the patient fills in the self-registration link the clinic sent them. No sign-in: the link is the key.
import { useState } from 'react';
import { useParams } from 'react-router';
import TagInput from '../components/TagInput.jsx';
import { ErrorBox } from '../components/ui.jsx';
import { FieldErr, MobileField, portal, PortalPage, Skeleton, usePortal } from './kit.jsx';

const EMPTY = { firstName: '', lastName: '', dateOfBirth: '', gender: '', mobile: '', email: '', address: '', emergencyContact: '', allergies: '', conditions: '' };

export function SelfRegister() {
  const { token } = useParams();
  const { data, error } = usePortal(`/register/${token}`);
  const [done, setDone] = useState(null);
  if (done) {
    return (
      <PortalPage title="Thank you" subtitle={`${done} has your details. See you at your visit.`}>
        <p className="pt-card muted">You can close this page.</p>
      </PortalPage>
    );
  }
  if (error) return <PortalPage title="Your details"><ErrorBox error={error} /></PortalPage>;
  if (!data) return <PortalPage title="Your details"><Skeleton kind="form" /></PortalPage>;
  return (
    <PortalPage title="Your details" subtitle={`${data.clinic.name} asks you to fill these in before your visit.`}>
      <RegisterForm token={token} data={data} onDone={setDone} />
    </PortalPage>
  );
}

function RegisterForm({ token, data, onDone }) {
  const [v, setV] = useState({ ...EMPTY, ...data.prefill });
  const [privacyAccepted, setPrivacy] = useState(false);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => {
    setV((x) => ({ ...x, [k]: e.target.value }));
    setErrors((x) => ({ ...x, [k]: undefined }));
  };
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      const out = await portal(`/register/${token}`, { method: 'POST', body: { ...v, privacyAccepted } });
      onDone(out.clinic);
    } catch (err) {
      setErrors(Object.keys(err.fields ?? {}).length ? err.fields : { form: err.message });
      setBusy(false);
    }
  };
  const field = (k, label, { type = 'text', optional = false, auto, tags = false, placeholder } = {}) => (
    <div className="field">
      <label htmlFor={`reg-${k}`}>{label} {optional && <span className="opt">Optional</span>}</label>
      {tags
        ? <TagInput id={`reg-${k}`} maxLength={k === 'allergies' ? 300 : 500} value={v[k]} onChange={(t) => set(k)({ target: { value: t } })} invalid={!!errors[k]} />
        : <input id={`reg-${k}`} className="input" type={type} data-picker={type === 'date' ? 'birth' : undefined} placeholder={placeholder} autoComplete={auto} value={v[k]} onChange={set(k)} aria-invalid={!!errors[k]} />}
      <FieldErr msg={errors[k]} />
    </div>
  );
  return (
    <form className="pt-cols" onSubmit={submit} noValidate>
      <section className="pt-card pt-form" aria-label="Your details">
      <div className="pt-two">
        {field('firstName', 'First name', { auto: 'given-name', placeholder: 'e.g. Priya' })}
        {field('lastName', 'Last name', { auto: 'family-name', placeholder: 'e.g. Sharma' })}
      </div>
      <div className="pt-two">
        {field('dateOfBirth', 'Date of birth', { type: 'date', auto: 'bday' })}
        <div className="field">
          <label htmlFor="reg-gender">Gender <span className="opt">Optional</span></label>
          <select id="reg-gender" className="select" value={v.gender} onChange={set('gender')}>
            <option value="">Choose</option>
            {data.genders.map((g) => <option key={g}>{g}</option>)}
          </select>
          <FieldErr msg={errors.gender} />
        </div>
      </div>
      <div className="pt-two">
        <MobileField id="reg-mobile" country={data.clinic.country} value={v.mobile} error={errors.mobile} onChange={(m) => set('mobile')({ target: { value: m } })} />
        {field('email', 'Email', { type: 'email', optional: true, auto: 'email', placeholder: 'e.g. priya@gmail.com' })}
      </div>
      {field('address', 'Address', { optional: true, auto: 'street-address', placeholder: 'e.g. 14, 2nd Cross, Indiranagar, Bengaluru' })}
      {field('emergencyContact', 'Emergency contact', { optional: true, placeholder: 'e.g. Arun Sharma, +91 98450 12346' })}
      {field('allergies', 'Allergies', { optional: true, tags: true })}
      {field('conditions', 'Medical conditions', { optional: true, tags: true })}
      </section>
      <section className="pt-card pt-form pt-side" aria-label="Send your details">
      {data.privacy && (
        <details>
          <summary>{data.privacy.title} ({data.privacy.version})</summary>
          <p className="muted" style={{ whiteSpace: 'pre-wrap' }}>{data.privacy.body}</p>
        </details>
      )}
      <label className="pt-check">
        <input type="checkbox" checked={privacyAccepted} onChange={(e) => { setPrivacy(e.target.checked); setErrors((x) => ({ ...x, privacyAccepted: undefined })); }} />
        <span>I agree to the clinic’s privacy notice</span>
      </label>
      <FieldErr msg={errors.privacyAccepted} />
      {errors.form && <p className="alert error">{errors.form}</p>}
      <button className="btn primary block" disabled={busy}>{busy ? 'Sending…' : 'Send my details'}</button>
      </section>
    </form>
  );
}
