// A02.9 one form: its name, type, specialty and when patients fill it, then the consent text or the questions.
// Draft forms aren't given to patients. Changing a ready form makes a new version; signed copies keep theirs.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ErrorBox, Field, Loading, Modal } from '../components/ui.jsx';
import { useClinicMeta } from './ClinicLayout.jsx';
import { ReadOnlyNote, useSetupHead } from './SetupKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

const ANSWERS = [
  { key: 'text', label: 'Short answer' },
  { key: 'long', label: 'Long answer' },
  { key: 'yesno', label: 'Yes / No' },
  { key: 'date', label: 'Date' },
];
const MAX_QUESTIONS = 40;
let nextKey = 1;
const withKeys = (qs) => qs.map((q) => ({ ...q, _k: nextKey++ }));

function FormEditor({ form, timings, specialties, canManage }) {
  const { api, to } = useClinic();
  const navigate = useNavigate();
  const [v, setV] = useState(() => ({
    title: form?.title ?? '',
    kind: form?.kind ?? 'consent',
    specialty: form?.specialty ?? '',
    timing: form?.timing ?? timings[0].key,
    body: form?.body ?? '',
    questions: withKeys(form?.questions ?? []),
    status: form?.status ?? 'draft',
  }));
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  useSetupHead({ title: form ? form.title : 'New form', sub: form ? `Version ${form.version}` : '', crumbs: [['Forms & consent', 'setup/forms'], [form ? form.title : 'New form']] });

  const set = (k, val) => {
    setV((x) => ({ ...x, [k]: val }));
    setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e));
  };
  const setQ = (i, patch) => {
    setV((x) => ({ ...x, questions: x.questions.map((q, j) => (j === i ? { ...q, ...patch } : q)) }));
    setErrors((e) => ({ ...e, questions: undefined, [`questions.${i}.label`]: undefined }));
  };
  const addQ = () => set('questions', [...v.questions, ...withKeys([{ label: '', type: 'text', required: false }])]);
  const removeQ = (i) => set('questions', v.questions.filter((_, j) => j !== i));

  const done = (notice) => navigate(to('setup/forms'), { state: { notice } });
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFailure(null);
    const body = { ...v, specialty: v.specialty || null, questions: v.questions.map(({ _k, ...q }) => q) };
    try {
      const r = form ? await api(`/forms/${form.id}`, { method: 'PUT', body }) : await api('/forms', { method: 'POST', body });
      done(!form ? `${r.form.title} added.` : r.changed.length ? `${r.form.title}: saved${r.form.version !== form.version ? ` as ${r.form.version}` : ''}.` : `No changes to ${r.form.title}.`);
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!err.fields) setFailure(err.message);
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      await api(`/forms/${form.id}`, { method: 'DELETE' });
      done(`${form.title} removed.`);
    } catch (err) {
      setFailure(err.message);
      setBusy(false);
      setConfirmRemove(false);
    }
  };

  return (
    <form onSubmit={save} noValidate>
      <fieldset className="svc-fieldset" disabled={!canManage}>
        <section className="card setup-form-card" aria-label="Form">
          <div className="form-grid">
            <Field label="Name *" htmlFor="form-title" error={errors.title} className="full">
              <input id="form-title" className="input" value={v.title} maxLength={80} placeholder="e.g. New patient intake" onChange={(e) => set('title', e.target.value)} autoFocus={!form} />
            </Field>
            <Field label="Type" htmlFor="form-kind" error={errors.kind}>
              <select id="form-kind" className="select" value={v.kind} onChange={(e) => set('kind', e.target.value)}>
                <option value="consent">Consent form</option>
                <option value="intake">Intake form</option>
              </select>
            </Field>
            <Field label="Specialty" htmlFor="form-specialty" error={errors.specialty}>
              <select id="form-specialty" className="select" value={v.specialty} onChange={(e) => set('specialty', e.target.value)}>
                <option value="">All specialties</option>
                {specialties.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            </Field>
            <Field label="When" htmlFor="form-timing" error={errors.timing}>
              <select id="form-timing" className="select" value={v.timing} onChange={(e) => set('timing', e.target.value)}>
                {timings.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
              </select>
            </Field>
          </div>
        </section>

        <section className="card setup-form-card mt-16" aria-labelledby="form-content-title">
          <h2 id="form-content-title">{v.kind === 'consent' ? 'Consent text' : 'Questions'}</h2>
          {v.kind === 'consent' ? (
            <Field label="What the patient agrees to" htmlFor="form-body" error={errors.body} hint="Patients read this, tick “I agree” and type their name to sign.">
              <textarea id="form-body" className="input" rows={10} maxLength={6000} value={v.body} onChange={(e) => set('body', e.target.value)} />
            </Field>
          ) : (
            <>
              {v.questions.length === 0 && <p className="muted">No questions yet.</p>}
              <ol className="form-questions">
                {v.questions.map((q, i) => (
                  <li key={q._k} className="form-question">
                    <input className="input" aria-label={`Question ${i + 1}`} value={q.label} maxLength={160} placeholder="e.g. Any allergies?"
                      onChange={(e) => setQ(i, { label: e.target.value })} aria-invalid={!!errors[`questions.${i}.label`]} />
                    <select className="select" aria-label={`Answer type for question ${i + 1}`} value={q.type} onChange={(e) => setQ(i, { type: e.target.value })}>
                      {ANSWERS.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
                    </select>
                    <label className="check">
                      <input type="checkbox" checked={q.required} onChange={(e) => setQ(i, { required: e.target.checked })} />
                      <span>Required</span>
                    </label>
                    <button type="button" className="btn sm" onClick={() => removeQ(i)} aria-label={`Remove question ${i + 1}`}>Remove</button>
                    {errors[`questions.${i}.label`] && <span className="error form-question-error">{errors[`questions.${i}.label`]}</span>}
                  </li>
                ))}
              </ol>
              {errors.questions && <p className="error">{errors.questions}</p>}
              {canManage && v.questions.length < MAX_QUESTIONS && <button type="button" className="btn sm mt-8" onClick={addQ}>+ Add question</button>}
            </>
          )}
        </section>

        <section className="card setup-form-card mt-16" aria-labelledby="form-status-title">
          <h2 id="form-status-title">Status</h2>
          <div className="grid" style={{ gap: 10 }}>
            <label className="check">
              <input type="radio" name="status" checked={v.status === 'draft'} onChange={() => set('status', 'draft')} />
              <span><span className="title">Draft</span><span className="desc" style={{ display: 'block' }}>Not given to patients yet.</span></span>
            </label>
            <label className="check">
              <input type="radio" name="status" checked={v.status === 'ready'} onChange={() => set('status', 'ready')} />
              <span><span className="title">Ready</span><span className="desc" style={{ display: 'block' }}>Patients fill it in when it’s due.</span></span>
            </label>
          </div>
          {errors.status && <p className="error mt-8">{errors.status}</p>}
          {form?.status === 'ready' && <p className="muted small mt-8">Changing the text or questions saves a new version. Patients who signed keep the version they signed.</p>}
        </section>
      </fieldset>

      {failure && <div className="alert error mt-16" role="alert">{failure}</div>}
      <div className="card svc-bar">
        {canManage && form && <button type="button" className="btn danger" onClick={() => setConfirmRemove(true)} disabled={busy}>Remove</button>}
        <span className="svc-bar-gap" />
        <Link to={to('setup/forms')} className="btn">{canManage ? 'Cancel' : 'Back'}</Link>
        {canManage && <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : form ? 'Save' : 'Add form'}</button>}
      </div>

      {confirmRemove && (
        <Modal
          title={`Remove ${form.title}?`}
          onClose={() => setConfirmRemove(false)}
          actions={(
            <>
              <button type="button" className="btn" onClick={() => setConfirmRemove(false)} disabled={busy}>Keep it</button>
              <button type="button" className="btn danger-solid" onClick={remove} disabled={busy}>{busy ? 'Removing…' : 'Remove'}</button>
            </>
          )}
        >
          <p className="muted">Patients won’t be asked to fill it any more. Copies patients already signed stay in their records.</p>
        </Modal>
      )}
    </form>
  );
}

export default function SetupFormEdit() {
  const { id } = useParams();
  const { user } = useClinic();
  const meta = useClinicMeta();
  const { data, error, reload } = useClinicData(id ? `/forms/${id}` : '/forms');
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <>
      {!user.canManageSetup && <ReadOnlyNote />}
      <FormEditor key={data.form?.id ?? 'new'} form={data.form ?? null} timings={data.timings} specialties={meta.specialties} canManage={user.canManageSetup} />
    </>
  );
}
