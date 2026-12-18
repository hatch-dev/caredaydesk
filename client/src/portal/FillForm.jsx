// A clinic form for one booking (A02.9): answer the questions, or read the consent, tick "I agree" and sign with
// your typed name. Reached from My bookings; goes back there when done.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { FieldErr, PortalPage, portal, usePortal } from './kit.jsx';
import { SignedIn } from './My.jsx';

function Question({ q, i, value, onChange, error }) {
  const id = `q-${i}`;
  const label = <label htmlFor={id}>{q.label}{!q.required && <span className="opt"> Optional</span>}</label>;
  if (q.type === 'yesno') {
    return (
      <fieldset className="field" aria-invalid={!!error}>
        <legend>{q.label}{!q.required && <span className="opt"> Optional</span>}</legend>
        <div className="pt-two">
          {['yes', 'no'].map((x) => (
            <label key={x} className="pt-check">
              <input type="radio" name={id} checked={value === x} onChange={() => onChange(x)} />
              <span>{x === 'yes' ? 'Yes' : 'No'}</span>
            </label>
          ))}
        </div>
        <FieldErr msg={error} />
      </fieldset>
    );
  }
  return (
    <div className="field">
      {label}
      {q.type === 'long'
        ? <textarea id={id} className="input" rows={3} maxLength={2000} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} />
        : <input id={id} className="input" type={q.type === 'date' ? 'date' : 'text'} maxLength={2000} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} />}
      <FieldErr msg={error} />
    </div>
  );
}

function Fill({ data, bookingId, formId }) {
  const navigate = useNavigate();
  const f = data.form;
  const [answers, setAnswers] = useState(() => f.questions.map(() => ''));
  const [agree, setAgree] = useState(false);
  const [name, setName] = useState('');
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const clear = (k) => setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e));
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await portal(`/bookings/${bookingId}/forms/${formId}`, { method: 'POST', body: { answers, agree, signedName: name } });
      navigate('/my', { state: { notice: `${f.title}: done. Thank you.` } });
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!err.fields) setError(err);
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} noValidate>
      <p className="muted">For {data.booking.patient} · {data.booking.clinic} · {data.booking.ref}</p>
      {f.kind === 'consent' ? (
        <section className="pt-card mt-12">
          <div className="pt-consent">{f.body}</div>
          <label className="pt-check mt-12">
            <input type="checkbox" checked={agree} onChange={(e) => { setAgree(e.target.checked); clear('agree'); }} aria-invalid={!!errors.agree} />
            <span>I have read this and I agree.</span>
          </label>
          <FieldErr msg={errors.agree} />
          <div className="field mt-12">
            <label htmlFor="sign-name">Type your full name to sign</label>
            <input id="sign-name" className="input" autoComplete="name" maxLength={80} value={name} onChange={(e) => { setName(e.target.value); clear('signedName'); }} aria-invalid={!!errors.signedName} />
            <FieldErr msg={errors.signedName} />
          </div>
        </section>
      ) : (
        <section className="pt-card pt-form mt-12">
          {f.questions.map((q, i) => (
            <Question key={i} q={q} i={i} value={answers[i]} error={errors[`answers.${i}`]}
              onChange={(val) => { setAnswers((a) => a.map((x, j) => (j === i ? val : x))); clear(`answers.${i}`); }} />
          ))}
        </section>
      )}
      <ErrorBox error={error} />
      <button type="submit" className="btn primary lg block mt-16" disabled={busy}>{busy ? 'Sending…' : f.kind === 'consent' ? 'Sign' : 'Send'}</button>
      <p className="muted small pt-center mt-8">Only the clinic sees your answers. Version {f.version}.</p>
    </form>
  );
}

function FillPage() {
  const { bookingId, formId } = useParams();
  const { data, error } = usePortal(`/bookings/${bookingId}/forms/${formId}`);
  return (
    <PortalPage title={data?.form.title ?? 'Clinic form'} back="/my">
      {error && <ErrorBox error={error} />}
      {!data && !error && <Loading />}
      {data && (data.done
        ? <section className="pt-card pt-center"><p>This form is already filled in.</p><Link className="btn mt-12" to="/my">Back to my bookings</Link></section>
        : <Fill data={data} bookingId={bookingId} formId={formId} />)}
    </PortalPage>
  );
}

export function FillForm() {
  return (
    <SignedIn title="Clinic form">
      <FillPage />
    </SignedIn>
  );
}
