// Shared pieces of the HR pages: a form's fields, its dialog, day ranges, tabs, and what a page shows without permission.
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Field, MessagePage, Modal } from '../../components/ui.jsx';
import { useClinic } from '../session.jsx';
import { granted, useClinicMeta } from '../ClinicLayout.jsx';
import { dayText } from '../attendanceKit.jsx';
import '../../styles/hr.css';

export const rangeText = (a, b) => (a === b ? dayText(a) : `${dayText(a)} – ${dayText(b)}`);
/** A day as a small calendar leaf, in front of what happens on it. */
export const DayLeaf = ({ day }) => {
  const at = (opts) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
  return <span className="hr-leaf"><small>{at({ month: 'short' })}</small><b>{at({ day: 'numeric' })}</b><span className="sr-only">{at({ weekday: 'long' })}</span></span>;
};
export const nameOptions = (list) => list.map((x) => [x.id ?? x.key, x.name ?? x.label]);
export const STATUS_TONE = { active: 'ok', invited: 'info', disabled: 'muted' };

/** The tabs of a page. Each is [key, label, icon, count?]. On a phone they scroll sideways: the open one stays in view. */
export function Tabs({ label, items, value, onChange }) {
  const bar = useRef(null);
  useEffect(() => {
    const on = bar.current.querySelector('.on');
    if (on) bar.current.scrollLeft = on.offsetLeft - (bar.current.clientWidth - on.offsetWidth) / 2;
  }, [value, items.length]);
  return (
    <div ref={bar} className="hr-tabs" role="group" aria-label={label}>
      {items.map(([k, text, icon, n]) => (
        <button key={k} type="button" className={k === value ? 'on' : ''} aria-pressed={k === value} onClick={() => onChange(k)}>
          <Icon name={icon} size={16} />{text}{n > 0 && <span className="seg-count">{n}</span>}
        </button>
      ))}
    </div>
  );
}
/** Bars of one measure. Each row: { key, name, n, text, to? }; the value stands beside its bar. */
export function Bars({ rows }) {
  const most = Math.max(...rows.map((r) => r.n), 1);
  return (
    <ul className="hr-bars">
      {rows.map((r) => <li key={r.key ?? r.name}>{r.to ? <Link to={r.to}>{r.name}</Link> : <span>{r.name}</span>}<span className="hr-bar" aria-hidden="true"><span style={{ width: `${(Math.max(r.n, 0) / most) * 100}%` }} /></span><span className="hr-bar-n">{r.text}</span></li>)}
    </ul>
  );
}
/** How long someone has worked here: "2 years 4 months". */
export function sinceText(from, today) {
  if (!from || from > today) return '';
  const [y, m, d] = from.split('-').map(Number);
  const [Y, M, D] = today.split('-').map(Number);
  const months = (Y - y) * 12 + M - m - (D < d ? 1 : 0);
  if (months < 1) return 'less than a month';
  const part = (n, one) => (n ? `${n} ${one}${n === 1 ? '' : 's'}` : '');
  return [part(Math.floor(months / 12), 'year'), part(months % 12, 'month')].filter(Boolean).join(' ');
}

/** A form's values, and its fields with their label and the server's error beside each. */
export function useFields(initial, act) {
  const [v, setV] = useState(initial);
  const id = useId().replace(/[^a-z0-9]/gi, '');
  const set = (k, x) => { setV((o) => ({ ...o, [k]: x })); act.clear(k); };
  const wrap = (k, label, { hint, className }, el) => <Field key={k} label={label} hint={hint} className={className} htmlFor={`${id}-${k}`} error={act.errors[k]}>{el}</Field>;
  const bind = (k) => ({ id: `${id}-${k}`, value: v[k] ?? '', onChange: (e) => set(k, e.target.value) });
  return {
    v, set, setV,
    input: (k, label, { hint, className, ...props } = {}) => wrap(k, label, { hint, className }, <input className="input" {...bind(k)} {...props} />),
    area: (k, label, { hint, className, ...props } = {}) => wrap(k, label, { hint, className }, <textarea className="textarea" rows={3} {...bind(k)} {...props} />),
    /** `options`: [value, label]; `empty`: what choosing nothing is called. */
    select: (k, label, options, { hint, className, empty = null, ...props } = {}) => wrap(k, label, { hint, className }, (
      <select className="input" {...bind(k)} {...props}>
        {empty !== null && <option value="">{empty}</option>}
        {options.map(([val, l]) => <option key={val} value={val}>{l}</option>)}
      </select>
    )),
    file: (k, label, { hint } = {}) => wrap(k, label, { hint }, <input id={`${id}-${k}`} type="file" className="input" accept=".pdf,image/png,image/jpeg,image/webp" onChange={(e) => set(k, e.target.files[0] ?? null)} />),
  };
}

export function FormModal({ title, act, button, onSubmit, onClose, wide, children }) {
  const id = useId();
  return (
    <Modal title={title} wide={wide} onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="submit" form={id} className="btn primary" disabled={!!act.busy}>{act.busy ? 'Saving…' : button}</button>
      </>
    )}>
      <form id={id} noValidate onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
        {children}
        <ErrorBox error={act.failure} />
      </form>
    </Modal>
  );
}

/** Asks before something that can't be undone. */
export function Confirm({ title, text, button, act, onYes, onClose }) {
  return (
    <Modal title={title} onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Back</button>
        <button type="button" className="btn danger" disabled={!!act.busy} onClick={onYes}>{act.busy ? 'Saving…' : button}</button>
      </>
    )}>
      <p>{text}</p>
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

/** A page of the HR portal: only with its permission, and while the clinic uses the portal. */
export function HrGate({ need, children }) {
  const { user, to } = useClinic();
  const { modules } = useClinicMeta();
  const back = <Link to={to()} className="btn">Go to your start page</Link>;
  if (!modules?.hr) return <MessagePage icon="lock" title="HR portal" action={back}>The HR portal is turned off for this clinic.</MessagePage>;
  if (user.support || (need && !need.some((k) => granted(user.permissions?.[k])))) return <MessagePage icon="lock" title="HR portal" action={back}>Your role doesn’t include this part of HR. Ask the owner.</MessagePage>;
  return children;
}

export function saveCsv(name, text) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
