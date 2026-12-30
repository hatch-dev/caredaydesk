import { useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.js';
import { AuthAlert, AuthBack, AuthHeader, AuthInput, AuthPage, AuthSubmit, Icon } from '../components/AuthKit.jsx';

export default function ForgotPassword() {
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  const submit = async (e) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api('/auth/forgot', { method: 'POST', body: { email } });
      setSent(true);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (sent) {
    return (
      <AuthPage>
        <AuthHeader icon="mail" tone="success" title="Check your email">
          We've sent a link to <b>{email}</b> to choose a new password. It works for 1 hour.
        </AuthHeader>
        <AuthAlert>{error?.fields?.email ?? error?.message}</AuthAlert>
        <Link to="/sign-in" className="btn primary auth-submit">
          <Icon name="arrowLeft" /> Back to sign-in
        </Link>
        <p className="auth-muted-note center">
          Didn't get it? Check your spam folder or{' '}
          <button type="button" className="auth-link" onClick={submit} disabled={busy}>
            {busy ? 'sending…' : 'send it again'}
          </button>
          .
        </p>
      </AuthPage>
    );
  }

  return (
    <AuthPage onSubmit={submit}>
      <AuthBack to="/sign-in" />
      <AuthHeader icon="key" title="Forgot your password?">
        Enter your work email and we'll send you a link to choose a new one.
      </AuthHeader>
      <AuthAlert>{error && !error.fields?.email ? error.message : null}</AuthAlert>
      <AuthInput
        id="email"
        label="Work email"
        icon="mail"
        type="email"
        inputMode="email"
        autoComplete="username"
        placeholder="you@company.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={error?.fields?.email}
        autoFocus
      />
      <AuthSubmit busy={busy} busyLabel="Sending…" disabled={!email}>
        Send reset link <Icon name="arrow" />
      </AuthSubmit>
    </AuthPage>
  );
}
