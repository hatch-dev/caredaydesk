import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { api } from '../api.js';
import { shortUrl } from '../format.js';
import { useAuth } from '../auth.jsx';
import AuthBrand from '../components/AuthBrand.jsx';
import { AuthAlert, AuthHeader, AuthInput, AuthPage, AuthSubmit, Icon } from '../components/AuthKit.jsx';

export { AuthBrand };

// S01 Admin sign-in
export default function SignIn() {
  const { notice, setNotice, refresh } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [capsLock, setCapsLock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api('/auth/login', { method: 'POST', body: { email, password } });
      await refresh();
      // next "done": two-step is switched off on this server (ADMIN_TWO_STEP=off), so the password was enough.
      if (r?.next === 'done') navigate(location.state?.from || '/', { replace: true });
      else navigate('/sign-in/verify', { replace: true, state: location.state });
    } catch (err) {
      setError(err);
      if (err.code === 'INVALID_CREDENTIALS') setPassword('');
    } finally {
      setBusy(false);
    }
  };

  const fieldError = (key) => error?.fields?.[key];
  const general = error && !fieldError('email') && !fieldError('password') ? error : null;

  return (
    <AuthPage onSubmit={submit}>
      <AuthHeader icon="lock" title="Welcome back">Sign in to the admin panel.</AuthHeader>

      <AuthAlert tone="info">{notice}</AuthAlert>
      {general && (
        <AuthAlert tone={general.code === 'NOT_PLATFORM_STAFF' ? 'warn' : 'error'}>
          {general.message}
          {general.data.signInUrl && (
            <>
              {' '}Your clinic sign-in: <a href={general.data.signInUrl}>{shortUrl(general.data.signInUrl).replace(/\/sign-in$/, '')}</a>
            </>
          )}
        </AuthAlert>
      )}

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
        error={fieldError('email')}
        autoFocus
        required
      />
      <AuthInput
        id="password"
        label="Password"
        labelAside={<Link to="/forgot-password" className="auth-link">Forgot password?</Link>}
        icon="lock"
        type="password"
        autoComplete="current-password"
        placeholder="Enter your password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
        onCapsLock={setCapsLock}
        error={fieldError('password')}
        hint={capsLock && <span className="auth-field-hint warn">Caps Lock is on</span>}
        required
      />

      <AuthSubmit busy={busy} busyLabel="Checking…" disabled={!email || !password}>
        Continue <Icon name="arrow" />
      </AuthSubmit>
    </AuthPage>
  );
}
