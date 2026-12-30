// A01 clinic staff sign-in: email and password, then the 6-digit code from the authenticator app. Someone whose role
// requires 2-step sign-in but who hasn't set it up sets it up here first; roles that leave it optional sign in with the
// password alone until the person turns it on.
import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router';
import { AuthAlert, AuthBack, AuthInput, AuthPage, AuthSubmit, Icon } from '../components/AuthKit.jsx';
import { initials } from '../components/AdminLayout.jsx';
import OtpInput from '../components/OtpInput.jsx';
import { useTitle } from '../title.js';
import { Loading } from '../components/ui.jsx';
import { AuthenticatorSetup, BackupCodes } from '../pages/TwoStep.jsx';
import { useClinic } from './session.jsx';

/**
 * The frame of every clinic staff access screen (sign-in, code, authenticator, password reset): the clinic's name on
 * the side panel, so staff can see whose workspace they are signing in to.
 */
export function ClinicAuthPage({ clinic, children, ...rest }) {
  return (
    <AuthPage variant="clinic" aside={clinic && <ClinicAside clinic={clinic} />} {...rest}>
      {children}
    </AuthPage>
  );
}

function ClinicAside({ clinic }) {
  return (
    <div className="invite-journey clinic-aside">
      <p className="invite-journey-kicker">Staff sign-in</p>
      <h2>{clinic.name}</h2>
      <ul>
        <li><Icon name="shield" size={18} /> Only {clinic.name}’s team can sign in here.</li>
        <li><Icon name="clock" size={18} /> You’re signed out when nobody uses it for a while, so a shared desk computer stays safe.</li>
      </ul>
    </div>
  );
}

/** The clinic's logo (or initials) and name, with a few words on what this is (staff sign-in, owner invite…). */
export function ClinicBrand({ clinic, kicker }) {
  return (
    <div className="clinic-auth-brand">
      <span className="invite-mark" aria-hidden="true">
        {clinic.logoUrl ? <img src={clinic.logoUrl} alt="" /> : initials(clinic.name)}
      </span>
      <span className="clinic-auth-name">
        <b>{clinic.name}</b>
        <span className="invite-kicker">{kicker}</span>
      </span>
    </div>
  );
}

/** The clinic's brand row, then what this screen is for. */
export function ClinicAuthHead({ clinic, kicker, title, children }) {
  useTitle(title, clinic.name);
  return (
    <div className="clinic-auth-head">
      <ClinicBrand clinic={clinic} kicker={kicker} />
      <h1>{title}</h1>
      {children && <p className="clinic-auth-lead">{children}</p>}
    </div>
  );
}

export function ClinicSignIn() {
  const { info, stage, user, notice, setNotice, refresh, api, to, after } = useClinic();
  const navigate = useNavigate();
  const location = useLocation();
  const [email, setEmail] = useState(location.state?.email ?? ''); // after a password reset: the account just reset
  const [password, setPassword] = useState('');
  const [capsLock, setCapsLock] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  if (stage === 'loading') return <Loading />;
  if (stage === 'active') return <Navigate to={after(location.state, user)} replace />;
  if (stage === 'mfa_setup') return <Navigate to={to('sign-in/setup-2fa')} replace state={location.state} />;
  const clinic = info.clinic;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api('/auth/login', { method: 'POST', body: { email, password } });
      const s = await refresh();
      if (r.next === 'done') navigate(after(location.state, s.user), { replace: true });
      else navigate(to(r.next === 'mfa_setup' ? 'sign-in/setup-2fa' : 'sign-in/verify'), { replace: true, state: location.state });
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
    <ClinicAuthPage clinic={clinic} onSubmit={submit}>
      <ClinicAuthHead clinic={clinic} kicker="Staff sign-in" title="Welcome back">Sign in with your work email and password.</ClinicAuthHead>

      {clinic.suspended && <AuthAlert tone="warn">This workspace is suspended. Contact CareDayDesk support.</AuthAlert>}
      <AuthAlert tone="info">{notice}</AuthAlert>
      <AuthAlert>{general?.message}</AuthAlert>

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
        error={fieldError('email')}
        autoFocus
        required
      />
      <AuthInput
        id="password"
        label="Password"
        labelAside={<Link to={to('forgot-password')} className="auth-link">Forgot password?</Link>}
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
      <p className="clinic-auth-foot">
        Are you a patient? <Link to={to('book')} className="auth-link">Book or manage an appointment</Link>
      </p>
    </ClinicAuthPage>
  );
}

export function ClinicVerify() {
  const { info, stage, email, refresh, api, to, after, setSignedIn, setNotice, signOut } = useClinic();
  const navigate = useNavigate();
  const location = useLocation();
  const [code, setCode] = useState('');
  const [backupCode, setBackupCode] = useState('');
  const [useBackup, setUseBackup] = useState(false);
  const [trust, setTrust] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  if (stage === 'loading') return <Loading />;
  if (stage === 'active') return <Navigate to={to()} replace />;
  if (stage !== 'mfa_pending') return <Navigate to={to('sign-in')} replace />;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api('/auth/mfa', { method: 'POST', body: { ...(useBackup ? { backupCode } : { code }), ...(trust ? { trustDevice: true } : {}) } });
      if (r.backupCodesLeft != null && r.backupCodesLeft <= 3) {
        setNotice(`You have ${r.backupCodesLeft} backup ${r.backupCodesLeft === 1 ? 'code' : 'codes'} left. Keep your phone safe: when they run out, contact CareDayDesk support.`);
      }
      setSignedIn(r.user);
      navigate(after(location.state, r.user), { replace: true });
    } catch (err) {
      setError(err);
      setCode('');
      if (err.code === 'TOO_MANY_ATTEMPTS' || err.code === 'UNAUTHENTICATED') {
        setNotice(err.code === 'TOO_MANY_ATTEMPTS' ? err.message : 'That sign-in timed out. Sign in again.');
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  };
  const ready = useBackup ? backupCode.replace(/[^0-9a-f]/gi, '').length >= 10 : code.length === 6;

  return (
    <ClinicAuthPage clinic={info.clinic} onSubmit={submit}>
      <AuthBack onClick={() => signOut()} />
      <ClinicAuthHead clinic={info.clinic} kicker="Two-step verification" title={useBackup ? 'Use a backup code' : 'Enter your code'}>
        {useBackup ? (
          'Enter one of the 10 backup codes you saved when you set up your account.'
        ) : (
          <>Open your authenticator app and enter the 6-digit code for <b>{email}</b>. It changes every 30 seconds.</>
        )}
      </ClinicAuthHead>

      {useBackup ? (
        <AuthInput
          id="backup"
          label="Backup code"
          icon="key"
          placeholder="xxxxx-xxxxx"
          value={backupCode}
          onChange={(e) => setBackupCode(e.target.value)}
          autoComplete="off"
          autoFocus
        />
      ) : (
        <div className="auth-otp">
          <OtpInput value={code} onChange={setCode} autoFocus />
        </div>
      )}

      <label className="auth-check">
        <input type="checkbox" checked={trust} onChange={(e) => setTrust(e.target.checked)} />
        <span>Keep me signed in on this device<small>No code here for 30 days. Only on a device you alone use.</small></span>
      </label>

      <AuthAlert>{error?.message}</AuthAlert>
      <AuthSubmit busy={busy} busyLabel="Verifying…" disabled={!ready}>
        Verify and sign in <Icon name="arrow" />
      </AuthSubmit>
      <div className="auth-links">
        <button
          type="button"
          className="auth-link"
          onClick={() => {
            setUseBackup(!useBackup);
            setError(null);
          }}
        >
          {useBackup ? 'Use the authenticator code' : 'Lost your phone? Use a backup code'}
        </button>
      </div>
    </ClinicAuthPage>
  );
}

/** Signed in with the password; the role requires 2-step sign-in and it isn't set up yet: scan, enter a code, go in. */
export function ClinicTwoStepSetup() {
  const { info, stage, refresh, api, to, after, setSignedIn, setNotice, signOut } = useClinic();
  const navigate = useNavigate();
  const location = useLocation();
  const [setup, setSetup] = useState(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(null);

  useEffect(() => {
    if (stage !== 'mfa_setup') return;
    api('/auth/mfa-setup').then(setSetup, setError);
  }, [stage, api]);

  if (done) {
    return (
      <ClinicAuthPage clinic={info.clinic}>
        <BackupCodes
          codes={done.backupCodes}
          doneLabel="Continue"
          onDone={() => {
            setSignedIn(done.user);
            navigate(after(location.state, done.user), { replace: true });
          }}
        />
      </ClinicAuthPage>
    );
  }
  if (stage === 'loading') return <Loading />;
  if (stage === 'active') return <Navigate to={to()} replace />;
  if (stage !== 'mfa_setup') return <Navigate to={to('sign-in')} replace />;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setDone(await api('/auth/mfa-setup', { method: 'POST', body: { code } }));
    } catch (err) {
      setError(err);
      setCode('');
      if (err.code === 'TOO_MANY_ATTEMPTS' || err.code === 'UNAUTHENTICATED') {
        setNotice(err.code === 'TOO_MANY_ATTEMPTS' ? err.message : 'That sign-in timed out. Sign in again.');
        await refresh();
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <ClinicAuthPage clinic={info.clinic} onSubmit={submit}>
      <AuthBack onClick={() => signOut()} />
      <ClinicAuthHead clinic={info.clinic} kicker="Two-step sign-in" title="Set up your authenticator">
        Your role needs 2-step sign-in. Set it up once; after that you enter a code from the app each time you sign in.
      </ClinicAuthHead>
      {!setup ? (
        error ? <AuthAlert>{error.message}</AuthAlert> : <Loading inline />
      ) : (
        <>
          <AuthenticatorSetup setup={setup.mfa} code={code} onCode={setCode} codeError={error?.fields?.code} />
          <AuthAlert>{error && !error.fields ? error.message : null}</AuthAlert>
          <AuthSubmit busy={busy} busyLabel="Verifying…" disabled={code.length !== 6}>
            Turn on and sign in <Icon name="arrow" />
          </AuthSubmit>
        </>
      )}
    </ClinicAuthPage>
  );
}
