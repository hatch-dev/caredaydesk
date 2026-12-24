// "Fill now" from the patient record: the patient fills in a clinic form on the desk's tablet; the response records
// who on the staff captured it. Goes back to the record when done.
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';

function Question({ q, i, value, onChange, error }) {
  const id = `q-${i}`;
  const opt = !q.required && <span className="muted"> (optional)</span>;
  if (q.type === 'yesno') {
    return (
      <fieldset className={`field plain-fieldset${error ? ' invalid' : ''}`}>
        <legend className="field-legend">{q.label}{opt}</legend>
        <div className="inline-checks">
          {['yes', 'no'].map((x) => (
            <label key={x}><input type="radio" name={id} checked={value === x} onChange={() => onChange(x)} /> {x === 'yes' ? 'Yes' : 'No'}</label>
          ))}
        </div>
        {error && <span className="error">{error}</span>}
      </fieldset>
    );
  }
  return (
    <div className={`field${error ? ' invalid' : ''}`}>
      <label htmlFor={id}>{q.label}{opt}</label>
      {q.type === 'long'
        ? <textarea id={id} className="input" rows={3} maxLength={2000} value={value} onChange={(e) => onChange(e.target.value)} />
        : <input id={id} className="input" type={q.type === 'date' ? 'date' : 'text'} maxLength={2000} value={value} onChange={(e) => onChange(e.target.value)} />}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

export default function DeskFill() {
  const { patientId, formId } = useParams();
  const [searchParams] = useSearchParams();
  const { api, to } = useClinic();
  const navigate = useNavigate();
  const visit = searchParams.get('visit');
  const { data, error, reload } = useClinicData(`/patients/${patientId}/forms/${formId}${visit ? `?appointment=${encodeURIComponent(visit)}` : ''}`);
  const [answers, setAnswers] = useState(null);
  const [agree, setAgree] = useState(false);
  const [name, setName] = useState('');
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const f = data.form;
  const values = answers ?? f.questions.map(() => '');
  // Opened from a visit's check-in: back to it.
  const back = visit && /^[0-9a-f-]{36}$/.test(visit) ? to(`visits/${visit}/1`) : to(`patients/${patientId}`);
  const clear = (k) => setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e));
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFailure(null);
    try {
      await api(`/patients/${patientId}/forms/${formId}`, { method: 'POST', body: { answers: values, agree, signedName: name, appointmentId: visit } });
      navigate(back, { state: { notice: `${f.title}: saved.` } });
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) setFailure(err);
      setBusy(false);
    }
  };
  return (
    <div className="page narrow">
      <div className="page-head">
        <div>
          <h1>{f.title}</h1>
          <p className="sub">For {data.patient.name} · {data.patient.patientNo} · version {f.version}</p>
        </div>
      </div>
      {data.done ? (
        <div className="card desk-card"><p>This form is already filled in.</p><Link to={back} className="btn mt-12">Back to the record</Link></div>
      ) : (
        <form className="card desk-card desk-fill" onSubmit={submit} noValidate>
          {f.kind === 'consent' ? (
            <>
              <div className="consent-text">{f.body}</div>
              <label className="inline-check mt-12">
                <input type="checkbox" checked={agree} onChange={(e) => { setAgree(e.target.checked); clear('agree'); }} /> I have read this and I agree.
              </label>
              {errors.agree && <p className="error-text">{errors.agree}</p>}
              <div className={`field mt-12${errors.signedName ? ' invalid' : ''}`}>
                <label htmlFor="sign-name">Patient (or guardian) types their full name to sign</label>
                <input id="sign-name" className="input" maxLength={80} value={name} onChange={(e) => { setName(e.target.value.replace(/^\s+/, '')); clear('signedName'); }} />
                {errors.signedName && <span className="error">{errors.signedName}</span>}
              </div>
            </>
          ) : f.questions.map((q, i) => (
            <Question key={i} q={q} i={i} value={values[i]} error={errors[`answers.${i}`]}
              onChange={(val) => { setAnswers(values.map((x, j) => (j === i ? val : x))); clear(`answers.${i}`); }} />
          ))}
          <ErrorBox error={failure} />
          <div className="head-actions mt-16">
            <Link to={back} className="btn">Cancel</Link>
            <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : f.kind === 'consent' ? 'Sign' : 'Save answers'}</button>
          </div>
        </form>
      )}
    </div>
  );
}
