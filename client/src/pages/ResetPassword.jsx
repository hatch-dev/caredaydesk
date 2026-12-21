import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api.js';
import { PASSWORD_RULES, passwordOk } from '../passwordRules.js';
import { AuthAlert, AuthBack, AuthHeader, AuthInput, AuthPage, AuthSubmit, Icon } from '../components/AuthKit.jsx';

/** Live checklist under the password fields. A rule turns green once it passes. */
export function PasswordRules({ password, confirm, rules = PASSWORD_RULES }) {
  const checks = [...rules.map(([label, test]) => [label, test(password)]), ['Both passwords match', !!confirm && password === confirm]];
  return (
    <ul className={`auth-rules${checks.length > 2 ? ' grid' : ''}`} aria-label="Password rules">
      {checks.map(([label, ok]) => (
        <li key={label} className={ok ? 'ok' : ''}>
          <Icon name="check" size={14} /> {label}
          <span className="sr-only">{ok ? ': done' : ': not yet'}</span>
        </li>
      ))}
    </ul>
  );
}

export default function ResetPassword() {
  const { token } = useParams();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const valid = passwordOk(PASSWORD_RULES, password, confirm);

  const submit = async (e) => {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      await api('/auth/reset', { method: 'POST', body: { token, password } });
      setDone(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (done) {
    return (
      <AuthPage>
        <AuthHeader icon="check" tone="success" title="Password changed">
          Your new password is set and all other sessions were signed out.
        </AuthHeader>
        <Link to="/sign-in" className="btn primary auth-submit">
          Sign in <Icon name="arrow" />
        </Link>
      </AuthPage>
    );
  }

  return (
    <AuthPage onSubmit={submit}>
      <AuthBack to="/sign-in" />
      <AuthHeader icon="lock" title="Choose a new password">A passphrase of a few words works well.</AuthHeader>
      <AuthAlert>{error && !error.fields?.password ? error.message : null}</AuthAlert>
      <AuthInput
        id="pw"
        label="New password"
        icon="lock"
        type="password"
        autoComplete="new-password"
        placeholder="At least 12 characters"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        error={error?.fields?.password}
        autoFocus
      />
      <AuthInput
        id="pw2"
        label="Repeat new password"
        icon="lock"
        type="password"
        autoComplete="new-password"
        placeholder="Type it again"
        value={confirm}
        onChange={(e) => setConfirm(e.target.value)}
      />
      <PasswordRules password={password} confirm={confirm} />
      <AuthSubmit busy={busy} busyLabel="Saving…" disabled={!valid}>
        Save new password <Icon name="arrow" />
      </AuthSubmit>
    </AuthPage>
  );
}
