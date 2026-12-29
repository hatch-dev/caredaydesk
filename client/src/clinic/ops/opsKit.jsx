// Shared pieces of the Lab, Pharmacy, Stock and Finance pages: running an action with its errors, a dialog that asks
// for a reason, dates and money in the clinic's own way, and the page frame.
import { useCallback, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { BASE } from '../../api.js';
import { ErrorBox, Field, Modal } from '../../components/ui.jsx';
import { useClinic } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { formatMoney, whenIn } from '../desk/deskKit.jsx';

/**
 * Sends a request and keeps what came of it: `busy` (the action running), `errors` by field, `failure` for anything
 * else, `notice` when it went well. Resolves with the reply, or null.
 */
export function useAct(onDone) {
  const { api } = useClinic();
  const [busy, setBusy] = useState(null);
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [notice, setNotice] = useState(null);
  const run = useCallback(async (key, path, body = {}, { method = 'POST', message = null, form = null } = {}) => {
    setBusy(key);
    setErrors({});
    setFailure(null);
    setNotice(null);
    try {
      const r = await api(path, form ? { method, form } : { method, body });
      await onDone?.(r, key);
      setNotice(typeof message === 'function' ? message(r) : message);
      return r;
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) setFailure(err);
      return null;
    } finally {
      setBusy(null);
    }
  }, [api, onDone]);
  const clear = useCallback((k) => setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e)), []);
  return { run, busy, errors, failure, notice, clear, setNotice, setFailure, setErrors };
}

export function Said({ act }) {
  return (
    <>
      {act.notice && <div className="alert success mb-16" role="status">{act.notice}</div>}
      {act.failure && <div className="mb-16"><ErrorBox error={act.failure} /></div>}
    </>
  );
}

/** A dialog that asks one thing (a reason, a note), with common answers to pick from. `onSend(text)` throws on a problem. */
export function Ask({ title, text, label, field = 'reason', placeholder, options = [], button, danger = false, optional = false, onSend, onClose }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    setError(null);
    setFailure(null);
    try {
      await onSend(value);
    } catch (err) {
      if (err.fields?.[field]) setError(err.fields[field]);
      else setFailure(err);
      setBusy(false);
    }
  };
  return (
    <Modal title={title} onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Back</button>
        <button type="button" className={`btn ${danger ? 'danger' : 'primary'}`} disabled={busy} onClick={go}>{busy ? 'Saving…' : button}</button>
      </>
    )}>
      {text && <p className="muted">{text}</p>}
      <Field label={`${label}${optional ? ' (optional)' : ''}`} error={error} htmlFor="ask-text" className="mt-12">
        <textarea id="ask-text" className="textarea" rows={3} maxLength={300} placeholder={placeholder} value={value} onChange={(e) => { setValue(e.target.value); setError(null); }} />
      </Field>
      {options.length > 0 && (
        <div className="op-quick" role="group" aria-label="Common answers">
          {options.map((o) => <button key={o} type="button" className={`fu-chip${value === o ? ' on' : ''}`} onClick={() => { setValue(o); setError(null); }}>{o}</button>)}
        </div>
      )}
      <ErrorBox error={failure} />
    </Modal>
  );
}

export function useWhen() {
  const meta = useClinicMeta();
  return (iso) => (iso ? whenIn(meta.timezone, iso) : '');
}
export function useMoney() {
  const meta = useClinicMeta();
  const code = meta.currency?.code || 'INR';
  return (n) => formatMoney(n, code);
}
/** "17 Dec 2026" from 2026-12-17. */
export const shortDay = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
/** Two dates in order: changing one past the other moves the other along. */
export const rangeOf = (from, to, changed) => (from && to && from > to ? (changed === 'from' ? { from, to: from } : { from: to, to }) : { from, to });
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const useFileUrl = () => {
  const { slug } = useClinic();
  return (path) => `${BASE}/api/clinic/${slug}${path}`;
};

/** Filters kept in the page's address, so Back and links from the Dashboard open the same list. */
export function useFilter(name, fallback) {
  const [params, setParams] = useSearchParams();
  const value = params.get(name) ?? fallback;
  const set = (v) => setParams((p) => {
    const next = new URLSearchParams(p);
    if (v === fallback || v === '') next.delete(name);
    else next.set(name, v);
    return next;
  }, { replace: true });
  return [value, set];
}

export function PageHead({ title, sub, back, children }) {
  const { to } = useClinic();
  return (
    <div className="page-head">
      <div>
        {back && (
          <nav className="breadcrumbs" aria-label="Breadcrumb">
            <span className="crumb"><Link to={to(back[1])}>{back[0]}</Link></span>
            <span className="crumb"><span aria-hidden="true">/</span><span aria-current="page">{title}</span></span>
          </nav>
        )}
        <h1>{title}</h1>
        {sub && <p className="sub">{sub}</p>}
      </div>
      {children && <div className="head-actions no-print">{children}</div>}
    </div>
  );
}

/** Labelled facts, one per line. A value can be [main, detail]: the detail goes under it. Rows without a value are left out. */
export function Facts({ rows }) {
  return (
    <dl className="kv op-facts">
      {rows.filter(([, v]) => v != null && v !== '' && v !== false).map(([k, v]) => (
        <div key={k}><dt>{k}</dt><dd>{Array.isArray(v) ? <>{v[0]}{v[1] && <span className="muted small block">{v[1]}</span>}</> : v}</dd></div>
      ))}
    </dl>
  );
}

const FLAG_TONE = { critical: 'danger', high: 'warn', low: 'warn', abnormal: 'warn' };
export const Flag = ({ flag, label }) => (flag && flag !== 'normal' ? <span className={`badge ${FLAG_TONE[flag]}`}>{label}</span> : null);
const LAB_TONE = { ordered: 'warn', accepted: 'info', collected: 'info', entered: 'warn', released: 'ok', rejected: 'danger', cancelled: 'muted' };
export const LabStatus = ({ o }) => <span className={`badge ${LAB_TONE[o.status] ?? 'muted'}`}>{o.statusLabel}</span>;
const RX_TONE = { waiting: 'warn', partial: 'info', dispensed: 'ok', closed: 'muted' };
/** A prescription that was cancelled or replaced says so; otherwise how far the pharmacy is. */
export const RxStatus = ({ x }) => (x.status === 'active'
  ? <span className={`badge ${RX_TONE[x.dispenseStatus] ?? 'muted'}`}>{x.dispenseLabel}</span>
  : <span className="badge danger">{x.statusLabel}</span>);
