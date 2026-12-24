// Building blocks shared by the sign-in, two-step, forgot/reset password and invite pages.
import { useState } from 'react';
import { Link } from 'react-router';
import AuthBrand, { Icon } from './AuthBrand.jsx';
import { useTitle } from '../title.js';
import { noLeadingSpace } from './ui.jsx';
import logo from '../assets/logo.svg';

export { Icon };

/** Split layout: decorative panel left, a raised card right (single column on phones). */
export function AuthPage({ children, wide, variant = 'admin', onSubmit, aside }) {
  const Tag = onSubmit ? 'form' : 'div';
  return (
    <div className="auth-wrap">
      <AuthBrand variant={variant}>{aside}</AuthBrand>
      <main className="auth-main">
        {/* Phones hide the side panel, so the logo goes above the card there. */}
        <img className="auth-phone-logo" src={logo} alt="CareDayDesk" />
        <Tag className={`auth-card${wide ? ' wide' : ''}`} onSubmit={onSubmit} noValidate={onSubmit ? true : undefined}>
          {children}
        </Tag>
      </main>
    </div>
  );
}

export function AuthHeader({ icon, tone = 'primary', title, children }) {
  useTitle(title);
  return (
    <div className="auth-head">
      {icon && (
        <span className={`auth-badge ${tone}`}>
          <Icon name={icon} size={22} />
        </span>
      )}
      <h1>{title}</h1>
      {children && <p>{children}</p>}
    </div>
  );
}

export function AuthBack({ to, onClick, children = 'Back to sign-in' }) {
  const content = (
    <>
      <Icon name="arrowLeft" size={16} /> {children}
    </>
  );
  return to ? (
    <Link to={to} className="auth-back">{content}</Link>
  ) : (
    <button type="button" className="auth-back" onClick={onClick}>{content}</button>
  );
}

export function AuthAlert({ tone = 'error', children }) {
  if (!children) return null;
  return (
    <div className={`auth-alert ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <Icon name={tone === 'error' || tone === 'warn' ? 'alert' : tone === 'success' ? 'check' : 'info'} />
      <span>{children}</span>
    </div>
  );
}

/** Labelled input with a leading icon. type="password" gets a show/hide toggle. */
export function AuthInput({ id, label, icon, error, hint, labelAside, type = 'text', onCapsLock, ...props }) {
  const [show, setShow] = useState(false);
  const isPassword = type === 'password';
  const caps = (e) => onCapsLock?.(!!e.getModifierState?.('CapsLock'));
  // Text fields drop leading spaces before the page sees the value. Passwords are kept exactly as typed.
  const onChange =
    isPassword || !props.onChange
      ? props.onChange
      : (e) => {
          const clean = noLeadingSpace(e.target.value);
          if (clean !== e.target.value) e.target.value = clean;
          props.onChange(e);
        };
  return (
    <div className={`auth-field ${error ? 'invalid' : ''}`}>
      {(label || labelAside) && (
        <div className="auth-label-row">
          {label && <label htmlFor={id}>{label}</label>}
          {labelAside}
        </div>
      )}
      <div className="auth-input">
        {icon && <Icon name={icon} />}
        <input
          id={id}
          type={isPassword && show ? 'text' : type}
          aria-invalid={!!error}
          onKeyDown={onCapsLock ? caps : undefined}
          onKeyUp={onCapsLock ? caps : undefined}
          {...props}
          onChange={onChange}
        />
        {isPassword && (
          <button type="button" className="auth-input-action" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show}>
            <Icon name={show ? 'eyeOff' : 'eye'} />
          </button>
        )}
      </div>
      {error ? <span className="auth-field-error">{error}</span> : hint}
    </div>
  );
}

export function AuthSubmit({ busy, busyLabel = 'Please wait…', children, disabled, type = 'submit', onClick }) {
  return (
    <button type={type} className="btn primary auth-submit" disabled={busy || disabled} onClick={onClick}>
      {busy ? (
        <>
          <span className="spinner light" aria-hidden="true" /> {busyLabel}
        </>
      ) : (
        children
      )}
    </button>
  );
}

/** Small "copied" feedback button. */
export function CopyButton({ text, label = 'Copy', className = 'auth-chip-btn' }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        } catch {
          /* clipboard unavailable */
        }
      }}
    >
      <Icon name={copied ? 'check' : 'copy'} size={16} /> {copied ? 'Copied' : label}
    </button>
  );
}
