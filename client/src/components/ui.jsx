import Icon from './Icon.jsx';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { PageLoading } from './LoadingScreen.jsx';

/** Inside a dialog, loading stays in the dialog: it can still be closed. */
const InDialog = createContext(false);

/** Something is loading: the loading screen over the whole page, or, `inline`, a small sign in the card that loads. */
export function Loading({ inline = false }) {
  const inDialog = useContext(InDialog);
  if (!inline && !inDialog) return <PageLoading />;
  return (
    <div className="loading-block" role="status">
      <span className="spinner" aria-hidden="true" />
      <span className="muted" style={{ marginLeft: 10 }}>Loading…</span>
    </div>
  );
}

/** A page that only says something (not found, not for your role), with a way back. */
export function MessagePage({ icon = 'info', title, children, action }) {
  return (
    <div className="page">
      <div className="card empty-state message-page">
        <span className="empty-icon" aria-hidden="true"><Icon name={icon} size={22} /></span>
        <h1>{title}</h1>
        <p>{children}</p>
        {action}
      </div>
    </div>
  );
}

export function ErrorBox({ error, onRetry }) {
  if (!error) return null;
  return (
    <div className="alert error row" role="alert">
      <span>{error.message ?? String(error)}</span>
      {/* Trying again doesn't change what a role may see. */}
      {onRetry && error.code !== 'FORBIDDEN' && error.code !== 'OWNER_ONLY' && (
        <button type="button" className="linklike" onClick={onRetry} style={{ marginLeft: 'auto' }}>
          Try again
        </button>
      )}
    </div>
  );
}

/** 'Name *' gets a red asterisk; 'Name (optional)' gets an Optional tag. */
function FieldLabel({ label }) {
  if (typeof label !== 'string') return label;
  let text = label;
  const required = text.endsWith(' *');
  if (required) text = text.slice(0, -2);
  const optional = /\s*\(optional\)$/i.test(text);
  if (optional) text = text.replace(/\s*\(optional\)$/i, '');
  return (
    <>
      {text}
      {required && (
        <>
          <span className="req" aria-hidden="true">*</span>
          <span className="sr-only"> (required)</span>
        </>
      )}
      {optional && <span className="opt">Optional</span>}
    </>
  );
}

/** A form card with an icon, title and one-line description. */
export function Section({ icon, title, desc, aside, children, className = '' }) {
  return (
    <section className={`card form-section ${className}`}>
      <header className="section-head">
        {icon && (
          <span className="section-icon" aria-hidden="true">
            <Icon name={icon} size={18} />
          </span>
        )}
        <div className="section-titles">
          <h2>{title}</h2>
          {desc && <p>{desc}</p>}
        </div>
        {aside}
      </header>
      {children}
    </section>
  );
}

export function Field({ label, error, hint, children, className = '', htmlFor }) {
  return (
    <div className={`field ${error ? 'invalid' : ''} ${className}`}>
      {label && <label htmlFor={htmlFor}><FieldLabel label={label} /></label>}
      {children}
      {error ? <span className="error">{error}</span> : hint ? <span className="hint">{hint}</span> : null}
    </div>
  );
}

export function Stat({ label, value, hint, icon, tone = 'primary' }) {
  if (!icon) {
    return (
      <div className="stat">
        <div className="label">{label}</div>
        <div className="value">{value}</div>
        {hint && <div className="hint">{hint}</div>}
      </div>
    );
  }
  return (
    <div className="stat with-icon">
      <div className="stat-top">
        <div className="label">{label}</div>
        <span className={`stat-icon ${tone}`}>
          <Icon name={icon} size={19} />
        </span>
      </div>
      <div className="value">{value}</div>
      {hint && <div className="hint">{hint}</div>}
    </div>
  );
}

export function Badge({ tone = 'muted', children }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}

export function Checkbox({ checked, onChange, title, desc, disabled, right }) {
  return (
    <label className={`check ${disabled ? 'disabled' : ''}`}>
      <input type="checkbox" checked={!!checked} onChange={(e) => onChange?.(e.target.checked)} disabled={disabled} />
      <span style={{ flex: 1 }}>
        <span className="title">{title}</span>
        {desc && <span className="desc" style={{ display: 'block' }}>{desc}</span>}
      </span>
      {right}
    </label>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** `wide`: for a form with several columns. */
export function Modal({ title, children, onClose, actions, wide = false }) {
  const box = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  // On open: focus the first field (or the dialog), and the page behind stops scrolling. On close: focus goes back.
  useEffect(() => {
    const before = document.activeElement;
    const el = box.current;
    (el?.querySelector('input:not([disabled]), select:not([disabled]), textarea:not([disabled])') ?? el)?.focus({ preventScroll: true });
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = overflow;
      if (before instanceof HTMLElement && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') { closeRef.current?.(); return; }
      if (e.key !== 'Tab' || !box.current) return;
      // Tab stays inside the dialog.
      const items = [...box.current.querySelectorAll(FOCUSABLE)].filter((x) => x.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className={`modal${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={box} tabIndex={-1} style={{ outline: 'none' }}>
        <h2>{title}</h2>
        <InDialog.Provider value>{children}</InDialog.Provider>
        {actions && <div className="actions">{actions}</div>}
      </div>
    </div>
  );
}

export function CopyField({ value, label = 'Copy' }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked: the field is selectable */
    }
  };
  return (
    <div className="copy-field">
      <input className="input" readOnly value={value} onFocus={(e) => e.target.select()} />
      <button type="button" className="btn" onClick={copy}>
        {copied ? 'Copied' : label}
      </button>
    </div>
  );
}

/**
 * A dropdown that holds several choices: a select-style button opens a list of checkboxes.
 * `options` is [{ value, label }]; `value` is the array of chosen values.
 */
/**
 * Checkboxes in a dropdown. With `other` (e.g. "Type a specialty"), a last row lets people add a choice that isn't
 * listed: its text becomes the value, and the parent keeps it in `options` while it is chosen.
 */
export function MultiSelect({ id, options, value, onChange, placeholder = 'Select…', other = null, otherMax = 60 }) {
  const [open, setOpen] = useState(false);
  const [adding, setAdding] = useState(false);
  const [otherText, setOtherText] = useState('');
  const rootRef = useRef(null);
  const buttonRef = useRef(null);
  const listId = `${id}-list`;

  useEffect(() => {
    if (!open) return undefined;
    const outside = (e) => !rootRef.current?.contains(e.target) && setOpen(false);
    document.addEventListener('mousedown', outside);
    document.addEventListener('focusin', outside);
    return () => {
      document.removeEventListener('mousedown', outside);
      document.removeEventListener('focusin', outside);
    };
  }, [open]);

  // A typed choice that matches a listed one (ignoring case) picks that one instead of adding a copy.
  const addOther = () => {
    const text = otherText.replace(/\s+/g, ' ').trim();
    if (!text) return;
    const same = options.find((o) => o.label.toLowerCase() === text.toLowerCase() || String(o.value).toLowerCase() === text.toLowerCase());
    const key = same ? same.value : text;
    if (!value.includes(key)) onChange([...value, key]);
    setOtherText('');
    setAdding(false);
  };
  const onOtherKey = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault(); // not the surrounding form
      addOther();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      setAdding(false);
      setOtherText('');
    }
  };

  const onKeyDown = (e) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    }
  };

  const toggle = (key, on) => onChange(on ? [...value, key] : value.filter((v) => v !== key));
  const chosen = options.filter((o) => value.includes(o.value));
  // "Select all": ticked when every option is chosen, half-ticked when some are; it chooses all, or clears all.
  const allOn = options.length > 0 && chosen.length === options.length;
  const allRef = useRef(null);
  useEffect(() => {
    if (allRef.current) allRef.current.indeterminate = chosen.length > 0 && !allOn;
  });

  return (
    <div className={`multi-select${open ? ' open' : ''}`} ref={rootRef} onKeyDown={onKeyDown}>
      <button
        type="button"
        id={id}
        ref={buttonRef}
        className="select multi-select-button"
        aria-haspopup="true"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen((o) => !o)}
      >
        <span className={`multi-select-text${chosen.length ? '' : ' placeholder'}`}>
          {chosen.length ? chosen.map((o) => o.label).join(', ') : placeholder}
        </span>
        {chosen.length > 1 && <span className="multi-select-count">{chosen.length}</span>}
      </button>
      {open && (
        <div className="multi-select-list" id={listId} role="group" aria-label={placeholder}>
          {options.length > 2 && (
            <label className={`multi-select-option multi-select-all${allOn ? ' on' : ''}`}>
              <input
                type="checkbox"
                ref={allRef}
                checked={allOn}
                onChange={() => onChange(allOn ? [] : options.map((o) => o.value))}
              />
              <span>Select all</span>
            </label>
          )}
          {options.map((o) => {
            const on = value.includes(o.value);
            return (
              <label key={o.value} className={`multi-select-option${on ? ' on' : ''}`}>
                <input type="checkbox" checked={on} onChange={(e) => toggle(o.value, e.target.checked)} />
                <span>{o.label}</span>
              </label>
            );
          })}
          {other && (
            <div className="multi-select-other">
              {adding ? (
                <div className="multi-select-other-row">
                  <input
                    className="input"
                    aria-label={other}
                    placeholder={other}
                    value={otherText}
                    maxLength={otherMax}
                    autoFocus
                    onChange={(e) => setOtherText(noLeadingSpace(e.target.value))}
                    onKeyDown={onOtherKey}
                  />
                  <button type="button" className="btn sm primary" disabled={!otherText.trim()} onClick={addOther}>Add</button>
                </div>
              ) : (
                <button type="button" className="multi-select-option multi-select-add" onClick={() => setAdding(true)}>
                  <Icon name="plus" size={16} /> Other (not in the list)
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

/** Text fields never start with whitespace: a leading space typed, pasted or left behind by a deletion is dropped. */
export const noLeadingSpace = (value) => (typeof value === 'string' ? value.replace(/^\s+/, '') : value);

/** Simple form state with server-side field errors. String values never start with whitespace. */
export function useForm(initial) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState({});
  const set = (key, value) => {
    setValues((v) => ({ ...v, [key]: noLeadingSpace(value) }));
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
  };
  const bind = (key) => ({
    value: values[key] ?? '',
    onChange: (e) => set(key, e.target.value),
    id: key,
  });
  return { values, setValues, set, bind, errors, setErrors };
}

/** Copies a value; shows Copied for a moment. With `iconOnly`, give `label` as the accessible name. */
export function CopyButton({ value, label = 'Copy', className = 'btn sm', iconOnly = false }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button type="button" className={className} onClick={copy} aria-label={iconOnly ? (copied ? 'Copied' : label) : undefined} title={iconOnly ? label : undefined}>
      <Icon name={copied ? 'check' : 'copy'} size={15} />{iconOnly ? null : <> {copied ? 'Copied' : label}</>}
    </button>
  );
}

/** A web address that may wrap only after a "/" or "." (never mid-word), e.g. in a narrow column. */
export function BreakableUrl({ value }) {
  // Plain text with break points, no wrapping elements, so styles meant for spans around it don't apply to its parts.
  const parts = String(value ?? '').split(/(?<=[/.])/);
  return parts.flatMap((p, i) => (i ? [<wbr key={i} />, p] : [p]));
}
