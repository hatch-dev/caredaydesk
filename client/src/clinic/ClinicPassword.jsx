// A01 "Forgot your password?" for clinic staff: ask for a link by email, then choose a new password from it.
// The new password follows the clinic rules; the authenticator code is still needed to sign in afterwards.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { AuthAlert, AuthBack, AuthInput, AuthSubmit, Icon } from '../components/AuthKit.jsx';
import { PasswordRules } from '../pages/ResetPassword.jsx';
import { PASSWORD_RULES, passwordOk } from '../passwordRules.js';
import { ClinicAuthHead, ClinicAuthPage } from './ClinicSignIn.jsx';
import { useClinic } from './session.jsx';

export function ClinicForgotPassword() {
  const { info, api, to } = useClinic();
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
      <ClinicAuthPage clinic={info.clinic}>
        <ClinicAuthHead clinic={info.clinic} kicker="Password reset" title="Check your email">
          We've sent a link to <b>{email}</b> to choose a new password. It works for 1 hour.
        </ClinicAuthHead>
        <AuthAlert>{error?.message}</AuthAlert>
        <Link to={to('sign-in')} className="btn primary auth-submit">
          <Icon name="arrowLeft" /> Back to sign-in
        </Link>
        <p className="auth-muted-note center">
          Didn't get it? Check your spam folder or{' '}
          <button type="button" className="auth-link" onClick={submit} disabled={busy}>
            {busy ? 'sending…' : 'send it again'}
          </button>
          .
        </p>
      </ClinicAuthPage>
    );
  }

  return (
    <ClinicAuthPage clinic={info.clinic} onSubmit={submit}>
      <AuthBack to={to('sign-in')} />
      <ClinicAuthHead clinic={info.clinic} kicker="Password reset" title="Forgot your password?">
        Enter your work email and we'll send you a link to choose a new one.
      </ClinicAuthHead>
      <AuthAlert>{error && !error.fields?.email ? error.message : null}</AuthAlert>
      <AuthInput
        id="email"
        label="Work email"
        icon="mail"
        type="email"
        inputMode="email"
        autoComplete="username"
        placeholder="you@clinic.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        error={error?.fields?.email}
        autoFocus
      />
      <AuthSubmit busy={busy} busyLabel="Sending…" disabled={!email}>
        Send reset link <Icon name="arrow" />
      </AuthSubmit>
    </ClinicAuthPage>
  );
}

export function ClinicResetPassword() {
  const { token } = useParams();
  const { info, api, to, setNotice } = useClinic();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const valid = passwordOk(PASSWORD_RULES, password, confirm);
  const expired = error?.code === 'RESET_INVALID';

  const submit = async (e) => {
    e.preventDefault();
    if (!valid) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api('/auth/reset', { method: 'POST', body: { token, password } });
      setNotice('Your password was changed and you were signed out everywhere. Sign in with your new password.');
      navigate(to('sign-in'), { replace: true, state: { email: r.email } });
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  if (expired) {
    return (
      <ClinicAuthPage clinic={info.clinic}>
        <ClinicAuthHead clinic={info.clinic} kicker="Password reset" title="This link no longer works">
          {error.message}
        </ClinicAuthHead>
        <Link to={to('forgot-password')} className="btn primary auth-submit">
          Send a new link <Icon name="arrow" />
        </Link>
        <AuthBack to={to('sign-in')} />
      </ClinicAuthPage>
    );
  }

  return (
    <ClinicAuthPage clinic={info.clinic} onSubmit={submit}>
      <ClinicAuthHead clinic={info.clinic} kicker="Password reset" title="Choose a new password">
        After this you sign in with the new password and, as before, the code from your authenticator app.
      </ClinicAuthHead>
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
      <PasswordRules password={password} confirm={confirm} rules={PASSWORD_RULES} />
      <AuthSubmit busy={busy} busyLabel="Saving…" disabled={!valid}>
        Save new password <Icon name="arrow" />
      </AuthSubmit>
    </ClinicAuthPage>
  );
}
