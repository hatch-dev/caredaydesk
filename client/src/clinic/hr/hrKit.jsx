// Shared pieces of the HR pages: a form's fields, its dialog, day ranges, tabs, and what a page shows without permission.
import { useId, useState } from 'react';
import { Link } from 'react-router';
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
