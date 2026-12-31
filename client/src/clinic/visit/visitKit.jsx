// Shared pieces of the visit screens (V01–V08): running an action with its field errors, money, and small inputs.
import { useCallback, useState } from 'react';
import Icon from '../../components/Icon.jsx';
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

/** The ways of paying the clinic takes at the desk (Setup, Payments). */
export const PAY_METHODS = [['cash', 'Cash'], ['card', 'Card (POS)'], ['upi', 'UPI'], ['bank', 'Bank transfer']];
export const payMethods = (allowed) => PAY_METHODS.filter(([k]) => !allowed || allowed.includes(k));

/** A discount above the person's limit: the manager who allows it, and their 2-step code. */
export function ApprovalBox({ limit, approvers = [], value, onChange, errors }) {
  const { user } = useClinic();
  if (!user.asksForCode) {
    return (
      <div className="approval-box mt-12" role="group" aria-labelledby="approve-title">
        <h3 id="approve-title">Manager approval</h3>
        <p className="warn-text small">You can give up to {limit}%. For more, a manager signs in and gives the discount.</p>
      </div>
    );
  }
  return (
    <div className="approval-box mt-12" role="group" aria-labelledby="approve-title">
      <h3 id="approve-title">Manager approval</h3>
      <p className="muted small">A discount above {limit}% needs a manager’s 2-step code.</p>
      {approvers.length ? (
        <div className="form-grid mt-8">
          <div className="field">
            <label htmlFor="approve-by">Approved by</label>
            <select id="approve-by" className="input" value={value.by} onChange={(e) => onChange({ ...value, by: e.target.value }, 'approval.by')}>
              <option value="">Choose…</option>
              {approvers.map((u) => <option key={u.id} value={u.id}>{u.name} (up to {u.limit}%)</option>)}
            </select>
            <FieldError error={errors['approval.by']} />
          </div>
          <div className="field">
            <label htmlFor="approve-code">Their 2-step code</label>
            <input id="approve-code" className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6 digits" value={value.code}
              onChange={(e) => onChange({ ...value, code: e.target.value.replace(/\D/g, '') }, 'approval.code')} />
            <FieldError error={errors['approval.code']} />
          </div>
        </div>
      ) : <p className="warn-text small mt-8">No one with 2-step sign-in can approve a discount this size.</p>}
    </div>
  );
}

/** Read-only for this role: a short line instead of the step. */
export function NotForRole({ what }) {
  return <p className="alert info">Your role doesn’t include {what}.</p>;
}

/** A visit card's heading: an icon, the title, one line on what to do, and actions on the right. */
export function CardTitle({ id, icon, tone = 'blue', title, sub, children }) {
  return (
    <div className="rec-card-head">
      <span className={`pt-ic ${tone}`} aria-hidden="true"><Icon name={icon} size={16} /></span>
      <div className="rec-card-title">
        <h2 id={id}>{title}</h2>
        {sub && <p className="muted small">{sub}</p>}
      </div>
      {children && <div className="rec-card-actions">{children}</div>}
    </div>
  );
}

export const FieldError = ({ error }) => (error ? <span className="error">{error}</span> : null);
