// A clinic form for one booking (A02.9): answer the questions, or read the consent, tick "I agree" and sign with
// your typed name. Reached from My bookings; goes back there when done.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ErrorBox } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { FieldErr, portal, PortalPage, Skeleton, usePortal } from './kit.jsx';
import { SignedIn } from './My.jsx';

const Opt = () => <span className="pt-opt">Optional</span>;

function Question({ q, i, value, onChange, error }) {
  const id = `q-${i}`;
  const done = String(value ?? '').trim() !== '';
  const num = <span className={`pt-q-num${done ? ' done' : ''}`} aria-hidden="true">{done ? <Icon name="check" size={13} /> : i + 1}</span>;
  const mark = q.required ? <span className="req" aria-hidden="true"> *</span> : <Opt />;
  if (q.type === 'yesno') {
    return (
      <fieldset className={`pt-q${error ? ' invalid' : ''}`} aria-invalid={!!error}>
        <legend className="pt-q-label">{num}<span>{q.label}{mark}</span></legend>
        <div className="pt-yesno">
          {['yes', 'no'].map((x) => (
            <label key={x} className={`pt-yesno-opt${value === x ? ' on' : ''}`}>
              <input type="radio" name={id} checked={value === x} onChange={() => onChange(x)} />
              <Icon name={x === 'yes' ? 'check' : 'close'} size={15} />
              <span>{x === 'yes' ? 'Yes' : 'No'}</span>
            </label>
          ))}
        </div>
        <FieldErr msg={error} />
      </fieldset>
    );
  }
  return (
    <div className={`pt-q${error ? ' invalid' : ''}`}>
      <label htmlFor={id} className="pt-q-label">{num}<span>{q.label}{mark}</span></label>
      {q.type === 'long'
        ? <textarea id={id} className="input" rows={3} maxLength={2000} placeholder="Type your answer" value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} />
        : <input id={id} className="input" type={q.type === 'date' ? 'date' : 'text'} maxLength={2000} placeholder={q.type === 'date' ? undefined : 'Type your answer'} value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={!!error} />}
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
  const answered = answers.filter((a) => String(a).trim()).length;
  const required = f.questions.filter((q) => q.required).length;
  const meta = (
    <div className="pt-fill-meta">
      <span><Icon name="user" size={13} />{data.booking.patient}</span>
      <span><Icon name="building" size={13} />{data.booking.clinic}</span>
      <span className="pt-nowrap"><Icon name="calendar" size={13} />{data.booking.ref}</span>
    </div>
  );
  const total = f.questions.length;
  const consent = f.kind === 'consent';
  const send = (
    <>
      <ErrorBox error={error} />
      <div className="pt-cta pt-fill-cta">
        <button type="submit" className="btn primary lg block pt-icon-btn" disabled={busy}>
          {busy ? 'Sending…' : consent ? <><Icon name="edit" size={16} />Sign</> : <><Icon name="send" size={16} />Send answers</>}
        </button>
        <p className="muted small pt-center pt-fill-note"><Icon name="lock" size={13} />Only the clinic sees your {consent ? 'signature' : 'answers'} · version {f.version}</p>
      </div>
    </>
  );
  const today = new Date().toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <form onSubmit={submit} noValidate className="pt-cols pt-fill">
      {consent ? (
        <>
        <div className="pt-stack">
        {meta}
        <section className="pt-card pt-sign">
          <h2 className="pt-card-h"><span className="pt-ic blue"><Icon name="shield" size={16} /></span>Please read</h2>
          <div className="pt-consent" tabIndex={0}>{f.body}</div>
        </section>
        </div>
        <div className="pt-stack pt-side">
        <section className="pt-card pt-sign" aria-label="Sign">
          <label className={`pt-agree${agree ? ' on' : ''}${errors.agree ? ' invalid' : ''}`}>
            <input type="checkbox" checked={agree} onChange={(e) => { setAgree(e.target.checked); clear('agree'); }} aria-invalid={!!errors.agree} />
            <span>I have read this and I agree.</span>
          </label>
          <FieldErr msg={errors.agree} />
          <div className="field">
            <label htmlFor="sign-name">Type your full name to sign</label>
            <input id="sign-name" className="input" autoComplete="name" maxLength={80} placeholder="e.g. Priya Sharma" value={name} onChange={(e) => { setName(e.target.value); clear('signedName'); }} aria-invalid={!!errors.signedName} />
            <FieldErr msg={errors.signedName} />
          </div>
          <div className={`pt-signature${name.trim() ? ' on' : ''}`} aria-hidden="true">
            <span className="pt-signature-name">{name.trim() || 'Your signature'}</span>
            <span className="pt-signature-line">Signed electronically · {today}</span>
          </div>
        </section>
        {send}
        </div>
        </>
      ) : (
        <>
          <section className="pt-card pt-fill-intro pt-side">
            <div className="pt-fill-intro-top">
              <span className="pt-ic violet lg" aria-hidden="true"><Icon name="clipboard" size={22} /></span>
              <div>
                <h2>Before your visit</h2>
                <p className="muted small">{total} {total === 1 ? 'question' : 'questions'} · about {Math.max(1, Math.round(total / 3))} min{required > 0 && <> · <span className="req">*</span> required</>}</p>
              </div>
            </div>
            {meta}
            <div className="pt-fill-progress">
              <div className="pt-progress" aria-hidden="true"><span style={{ width: `${total ? (answered / total) * 100 : 0}%` }} /></div>
              <span className="pt-fill-count" aria-live="polite">{answered} of {total} answered</span>
            </div>
          </section>
          <div className="pt-stack">
          {f.questions.map((q, i) => (
            <section key={i} className={`pt-card pt-q-card${String(answers[i]).trim() ? ' answered' : ''}${errors[`answers.${i}`] ? ' invalid' : ''}`}>
              <Question q={q} i={i} value={answers[i]} error={errors[`answers.${i}`]}
                onChange={(val) => { setAnswers((a) => a.map((x, j) => (j === i ? val : x))); clear(`answers.${i}`); }} />
            </section>
          ))}
          {send}
          </div>
        </>
      )}
    </form>
  );
}

function FillPage() {
  const { bookingId, formId } = useParams();
  const { data, error } = usePortal(`/bookings/${bookingId}/forms/${formId}`);
  return (
    <PortalPage title={data?.form.title ?? 'Clinic form'} back="/my">
      {error && <ErrorBox error={error} />}
      {!data && !error && <Skeleton kind="form" />}
      {data && (data.done
        ? <section className="pt-card pt-empty-card"><span className="pt-done-mini" aria-hidden="true"><Icon name="check" size={22} /></span><p>This form is already filled in.</p><Link className="btn mt-12" to="/my">Back to my bookings</Link></section>
        : <Fill data={data} bookingId={bookingId} formId={formId} />)}
    </PortalPage>
  );
}

export function FillForm() {
  return (
    <SignedIn title="Clinic form" back="/my">
      <FillPage />
    </SignedIn>
  );
}
