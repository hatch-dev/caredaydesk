import { ErrorBox } from '../../components/ui.jsx';
import Icon from '../../components/Icon.jsx';

/** Shared step chrome: heading, body, error and the Back / Save and continue bar. */
export default function StepFrame({ title, lead, children, error, onBack, backLabel = 'Back', submitLabel = 'Save and continue', busy, note, onSubmit, submitDisabled }) {
  const generalError = error && !Object.keys(error.fields ?? {}).length ? error : null;
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      <div className="step-head">
        <h1>{title}</h1>
        <p className="lead">{lead}</p>
      </div>
      <div className="stack">
        {children}
        {error && Object.keys(error.fields ?? {}).length > 0 && (
          <div className="alert error row" role="alert"><Icon name="alert" size={17} /> Some fields need attention. They're marked in red above.</div>
        )}
        <ErrorBox error={generalError} />
        <div className="wizard-actions">
          {note && <span className="note">{note}</span>}
          {onBack && (
            <button type="button" className="btn wizard-back" onClick={onBack}>
              {backLabel === 'Back' && <Icon name="arrowLeft" size={17} />} {backLabel}
            </button>
          )}
          <button className="btn primary wizard-next" disabled={busy || submitDisabled}>
            {busy ? (
              <>
                <span className="spinner light" aria-hidden="true" /> Saving…
              </>
            ) : (
              <>
                {submitLabel} <Icon name="arrow" size={17} />
              </>
            )}
          </button>
        </div>
      </div>
    </form>
  );
}

/** Wraps a save call: tracks busy state and keeps the server's field errors. */
export async function runSave(setBusy, setError, fn) {
  setBusy(true);
  setError(null);
  try {
    await fn();
  } catch (err) {
    setError(err);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  } finally {
    setBusy(false);
  }
}
