import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../../api.js';
import { Badge, ErrorBox, Section } from '../../components/ui.jsx';
import Icon from '../../components/Icon.jsx';
import { summarize } from './summary.js';

export const CREATE_STEPS = [
  'Isolated workspace and database space created',
  'Region, currency, time zone and tax applied',
  'Plan, modules and limits switched on',
  'Starter catalog, roles, templates and forms loaded',
  'Owner invite by email and SMS',
];

function CreatingPanel({ error, onRetry, onBack }) {
  return (
    <div className="card">
      <div className="eyebrow" style={{ marginBottom: 12 }}>{error ? 'Creation stopped' : 'While creating (about a minute)'}</div>
      <ul className="progress-list">
        {CREATE_STEPS.map((label, i) => {
          const failedHere = error && error.data?.failedStep && ['workspace', 'region', 'plan', 'starter', 'invite'][i] === error.data.failedStep;
          return (
            <li key={label}>
              {error ? (
                <Badge tone={failedHere ? 'error' : 'muted'}>{failedHere ? 'Failed' : 'Not done'}</Badge>
              ) : (
                <Badge tone="info">{i === 4 ? 'Waiting' : 'Working'}</Badge>
              )}
              <span>{label}</span>
              {!error && i === 0 && <span className="spinner" style={{ marginLeft: 'auto' }} />}
            </li>
          );
        })}
      </ul>
      {error && (
        <>
          <div className="alert error mt-16" role="alert">
            <b>{error.message}</b>
            {error.data?.detail && <div className="mt-4">{error.data.detail}</div>}
          </div>
          <div className="row mt-16">
            <button type="button" className="btn" onClick={onBack}>Back to review</button>
            <button type="button" className="btn primary" onClick={onRetry}>Retry</button>
          </div>
        </>
      )}
    </div>
  );
}

// S11 Step 5: Review & create
export default function StepReview({ meta, draft, data, go }) {
  const navigate = useNavigate();
  const [checks, setChecks] = useState(null);
  const [checksError, setChecksError] = useState(null);
  const [phase, setPhase] = useState('review'); // review | creating | failed
  const [error, setError] = useState(null);

  const loadChecks = useCallback(() => {
    setChecksError(null);
    api(`/drafts/${draft.id}/checks`).then(setChecks, setChecksError);
  }, [draft.id]);
  useEffect(loadChecks, [loadChecks]);

  const create = async () => {
    setPhase('creating');
    setError(null);
    try {
      const result = await api(`/drafts/${draft.id}/create`, { method: 'POST', body: {} });
      navigate(`/clinics/${result.clinic.id}/ready`, { replace: true, state: result });
    } catch (err) {
      if (err.code === 'ALREADY_CREATED') return navigate(`/clinics/${err.data.clinicId}`, { replace: true });
      if (err.code === 'CHECKS_FAILED') {
        setChecks({ checks: err.data.checks, canCreate: false });
        setPhase('review');
        setError(err);
        return;
      }
      setError(err);
      setPhase('failed');
    }
  };

  if (phase !== 'review') {
    return (
      <>
        <div className="step-head">
          <h1>Creating {data.details.displayName}</h1>
          <p className="lead">Nothing is half-created: if a step fails, the draft is kept and you can retry.</p>
        </div>
        <CreatingPanel error={phase === 'failed' ? error : null} onRetry={create} onBack={() => { setPhase('review'); loadChecks(); }} />
      </>
    );
  }

  const rows = summarize(data, meta);
  const problems = checks?.checks.filter((c) => c.level === 'error') ?? [];
  return (
    <>
      <div className="step-head">
        <h1>Review & create</h1>
        <p className="lead">Check everything once. Creating sets up an isolated workspace for this clinic.</p>
      </div>
      <div className="stack">
        {draft.status === 'failed' && draft.lastError && (
          <div className="alert error">The last attempt failed: {draft.lastError}. Fix anything needed and create again.</div>
        )}
        <Section icon="file" title="Summary" desc="Everything you entered. Use Edit to change a step.">
          <table className="review-table">
            <tbody>
              {rows.map((r) => (
                <tr key={r.label}>
                  <td>{r.label}</td>
                  <td>{r.value || <span className="soft">Not set</span>}</td>
                  <td><Link className="edit-link" to={`/clinics/new/${draft.id}/${r.step}`}>Edit</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        {/* Checks run in the background; only problems are shown, each with a link to the step that fixes it. */}
        <ErrorBox error={checksError} onRetry={loadChecks} />
        {problems.length > 0 && (
          <div className="alert error review-problems" role="alert">
            <b>Fix {problems.length === 1 ? 'this' : 'these'} before creating the workspace:</b>
            <ul>
              {problems.map((c, i) => (
                <li key={i}>
                  {c.text}
                  {c.step && <> · <Link to={`/clinics/new/${draft.id}/${c.step}`}>Fix in step {c.step}</Link></>}
                </li>
              ))}
            </ul>
          </div>
        )}

        {error && phase === 'review' && <ErrorBox error={error} />}

        <div className="wizard-actions">
          <span className="note"><Icon name="clock" size={15} /> Takes about a minute.</span>
          <button type="button" className="btn wizard-back" onClick={() => go(4)}>
            <Icon name="arrowLeft" size={17} /> Back
          </button>
          <button type="button" className="btn primary wizard-next" disabled={!checks?.canCreate} onClick={create}>
            Create clinic workspace <Icon name="arrow" size={17} />
          </button>
        </div>
      </div>
    </>
  );
}
