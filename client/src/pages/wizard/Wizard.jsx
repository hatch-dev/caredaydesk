import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { api } from '../../api.js';
import { useMeta } from '../../meta.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { fmtTime } from '../../format.js';
import { summarize } from './summary.js';
import Icon from '../../components/Icon.jsx';
import StepDetails from './StepDetails.jsx';
import StepWorkspace from './StepWorkspace.jsx';
import StepPlan from './StepPlan.jsx';
import StepOwner from './StepOwner.jsx';
import StepReview from './StepReview.jsx';

const STEPS = { 1: StepDetails, 2: StepWorkspace, 3: StepPlan, 4: StepOwner, 5: StepReview };
const TOTAL = Object.keys(STEPS).length;

function Stepper({ meta, step, draft }) {
  const max = draft?.maxStepCompleted ?? 0;
  return (
    <aside className="card stepper">
      <div className="stepper-top">
        <div className="stepper-meta">
          <span className="eyebrow">Create clinic</span>
          <span className="stepper-count">Step {step} of {TOTAL}</span>
        </div>
        <div className="stepper-bar" aria-hidden="true">
          <div style={{ width: `${(step / TOTAL) * 100}%` }} />
        </div>
        <div className="stepper-current">{meta.stepLabels[step]}</div>
      </div>
      <ol>
        {Object.entries(meta.stepLabels).map(([nStr, label]) => {
          const n = Number(nStr);
          const current = n === step;
          const done = !current && n <= max;
          const reachable = draft && n <= max + 1;
          const cls = current ? 'current' : done ? 'done' : reachable ? '' : 'locked';
          const inner = (
            <>
              <span className="num">{done ? <Icon name="check" size={13} strokeWidth={3} /> : n}</span>
              <span className="label">{label}</span>
            </>
          );
          return (
            <li key={n} className={cls}>
              {reachable && !current ? <Link to={`/clinics/new/${draft.id}/${n}`}>{inner}</Link> : <span className="step" aria-current={current ? 'step' : undefined}>{inner}</span>}
            </li>
          );
        })}
      </ol>
      <div className="foot">
        <Icon name="info" size={15} /> Progress saves as a draft. Any finished step can be reopened.
      </div>
    </aside>
  );
}

function SoFar({ meta, data }) {
  const rows = summarize(data, meta);
  const filled = rows.filter((r) => r.value).length;
  return (
    <aside className="card sofar">
      <div className="sofar-head">
        <span className="eyebrow">Clinic so far</span>
        <span className="sofar-count">{filled}/{rows.length}</span>
      </div>
      <dl>
        {rows.map((row) => (
          <div className={`item${row.value ? ' set' : ''}`} key={row.label}>
            <span className="dot" aria-hidden="true">{row.value && <Icon name="check" size={11} strokeWidth={3} />}</span>
            <div>
              <dt>{row.label}</dt>
              <dd>{row.value || 'Not set yet'}</dd>
            </div>
          </div>
        ))}
      </dl>
    </aside>
  );
}

// S05–S11 Create clinic
export default function Wizard() {
  const meta = useMeta();
  const navigate = useNavigate();
  const { draftId, step: stepParam } = useParams();
  const step = draftId ? Number(stepParam) : 1;
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    setError(null);
    if (!draftId) {
      setDraft(null);
      return;
    }
    if (draft?.id === draftId) return;
    api(`/drafts/${draftId}`).then((r) => setDraft(r.draft), setError);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftId]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [step]);

  if (error) return <div className="page"><ErrorBox error={error} /><Link to="/clinics" className="btn mt-16">Back to clinics</Link></div>;
  if (draftId && draft?.id !== draftId) return <Loading />;
  if (draft?.status === 'completed') return <Navigate to={`/clinics/${draft.clinicId}`} replace />;
  if (!STEPS[step]) return <Navigate to={`/clinics/new/${draftId}/1`} replace />;
  if (draft && step > draft.maxStepCompleted + 1) return <Navigate to={`/clinics/new/${draft.id}/${draft.maxStepCompleted + 1}`} replace />;

  /** Save a step (creating the draft on step 1). Returns the updated draft; errors are thrown to the step. */
  const save = async (n, values) => {
    const r = draft
      ? await api(`/drafts/${draft.id}/steps/${n}`, { method: 'PUT', body: values })
      : await api('/drafts', { method: 'POST', body: values });
    setDraft(r.draft);
    return r.draft;
  };
  const go = (n, d = draft) => navigate(`/clinics/new/${d.id}/${n}`);

  const StepComponent = STEPS[step];
  const data = draft?.data ?? {};

  return (
    <div className="page">
      <div className="breadcrumbs">
        <Link to="/clinics">Clinics</Link> / <span>Create clinic</span>
        {draft && (
          <span className="saved-pill">
            <Icon name="check" size={13} strokeWidth={2.6} /> Draft saved {fmtTime(draft.updatedAt)}
          </span>
        )}
      </div>
      <div className="wizard">
        <Stepper meta={meta} step={step} draft={draft} />
        <main className="wizard-main">
          <StepComponent key={step} meta={meta} draft={draft} data={data} save={save} go={go} setDraft={setDraft} />
        </main>
        <SoFar meta={meta} data={data} />
      </div>
    </div>
  );
}
