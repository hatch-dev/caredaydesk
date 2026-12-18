// Shared pieces of the visit screens (V01–V08): running an action with its field errors, money, and small inputs.
import { useCallback, useState } from 'react';
import { ErrorBox } from '../../components/ui.jsx';
import { useClinic } from '../session.jsx';
import { formatMoney } from '../desk/deskKit.jsx';

/** Posts to the visit; field errors go to `errors`, anything else to `failure`. Resolves with the reply or null. */
export function useVisitAction(appointmentId, onDone) {
  const { api } = useClinic();
  const [busy, setBusy] = useState(null);
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const run = useCallback(async (key, path, body = {}) => {
    setBusy(key);
    setFailure(null);
    setErrors({});
    try {
      const r = await api(`/visits/${appointmentId}${path}`, { method: 'POST', body });
      await onDone?.(r, key);
      return r;
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) setFailure(err);
      return null;
    } finally {
      setBusy(null);
    }
  }, [api, appointmentId, onDone]);
  const clear = useCallback((k) => setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e)), []);
  return { run, busy, errors, failure, clear, setErrors };
}

export function Failure({ failure }) {
  return failure ? <div className="mt-12"><ErrorBox error={failure} /></div> : null;
}

export const moneyIn = (currency) => (n) => formatMoney(n, currency || 'INR');

/** Read-only for this role: a short line instead of the step. */
export function NotForRole({ what }) {
  return <p className="alert info">Your role doesn’t include {what}.</p>;
}

export const FieldError = ({ error }) => (error ? <span className="error">{error}</span> : null);
