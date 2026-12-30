import { useEffect, useState } from 'react';
import { Navigate, useLocation, useNavigate } from 'react-router';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import OtpInput from '../components/OtpInput.jsx';
import { Loading } from '../components/ui.jsx';
import { AuthAlert, AuthBack, AuthHeader, AuthInput, AuthPage, AuthSubmit, CopyButton, Icon } from '../components/AuthKit.jsx';

/** Shows the 10 one-time backup codes after 2FA setup. Used here and on the clinic invite page. */
export function BackupCodes({ codes, onDone, doneLabel = 'Continue to dashboard' }) {
  const [saved, setSaved] = useState(false);
  const download = () => {
    const blob = new Blob([`CareDayDesk backup codes\nEach code works once.\n\n${codes.join('\n')}\n`], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'caredaydesk-backup-codes.txt';
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <>
      <AuthHeader icon="check" tone="success" title="Two-step verification is on">
        Save these backup codes somewhere safe. Each one works once if you lose your phone, and they won't be shown again.
      </AuthHeader>
      <div className="backup-codes">
        {codes.map((c, i) => (
          <span key={c}>
            <em>{String(i + 1).padStart(2, '0')}</em>
            {c}
          </span>
        ))}
      </div>
      <div className="auth-actions-row">
        <button type="button" className="auth-chip-btn" onClick={download}>
          <Icon name="download" size={16} /> Download
        </button>
        <CopyButton text={codes.join('\n')} label="Copy all" />
      </div>
      <label className="auth-confirm">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <span>I've stored my backup codes safely</span>
      </label>
      <AuthSubmit type="button" disabled={!saved} onClick={onDone}>
        {doneLabel} <Icon name="arrow" />
      </AuthSubmit>
    </>
  );
}

/** The QR code with the key to type in when the code can't be scanned. */
export function QrKey({ setup }) {
  return (
    <div className="auth-qr">
      <img src={setup.qr} alt="QR code for your authenticator app" />
      <div className="auth-qr-side">
        <span className="auth-qr-label">Can't scan? Enter this key in the app instead</span>
        <code className="auth-secret">{setup.secret}</code>
        <CopyButton text={setup.secret.replace(/\s/g, '')} label="Copy key" />
      </div>
    </div>
  );
}

/** Text for the code step: names the account in the app when the server says what it is called. */
export const codeHelp = (setup) =>
  setup.issuer ? <>The code the app shows under <b>{setup.issuer}</b>.</> : 'The code the app shows for this account.';

/** QR code + manual key, then the code: admin enrolment. A code typed in means the app was set up. */
export function AuthenticatorSetup({ setup, code, onCode, start = 1, codeError }) {
  const entered = code.length === 6;
  return (
    <>
      <AuthStep n={start} done={entered} title="Scan the QR code" text="Use Google Authenticator, Microsoft Authenticator or 1Password.">
        <QrKey setup={setup} />
      </AuthStep>
      <AuthStep
        n={start + 1}
        done={entered}
        title="Enter the 6-digit code"
        text={codeHelp(setup)}
      >
        <div className="auth-otp">
          <OtpInput value={code} onChange={onCode} />
        </div>
        {codeError && <span className="auth-field-error">{codeError}</span>}
      </AuthStep>
    </>
  );
}

/** A numbered setup step. done: the number turns into a check, and the line to the next step turns green. */
export function AuthStep({ n, title, text, done, children }) {
  return (
    <section className={`auth-step${done ? ' done' : ''}`}>
      <span className="auth-step-num" aria-hidden="true">{done ? <Icon name="check" size={16} /> : n}</span>
      <div className="auth-step-body">
        <h2>
          <span className="sr-only">Step {n}{done ? ', done' : ''}: </span>
          {title}
        </h2>
        {text && <p>{text}</p>}
        {children}
      </div>
    </section>
  );
}

// S02 Two-step verification (and first-sign-in authenticator setup)
export default function TwoStep() {
  const auth = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [code, setCode] = useState('');
  const [backupCode, setBackupCode] = useState('');
  const [useBackup, setUseBackup] = useState(false);
  const [setup, setSetup] = useState(null);
  const [setupError, setSetupError] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null); // { admin, backupCodes }

  const enrolling = auth.stage === 'mfa_pending' && !auth.mfaEnrolled;

  useEffect(() => {
    if (!enrolling || setup) return;
    api('/auth/mfa/setup').then(setSetup, setSetupError);
  }, [enrolling, setup]);

  if (auth.stage === 'loading') return <Loading />;

  function finish(admin) {
    auth.setSignedIn(admin);
    navigate(location.state?.from || '/', { replace: true });
  }

  if (result) {
    return (
      <AuthPage>
        <BackupCodes codes={result.backupCodes} onDone={() => finish(result.admin)} />
      </AuthPage>
    );
  }
  if (auth.stage === 'active') return <Navigate to="/" replace />;
  if (auth.stage !== 'mfa_pending') return <Navigate to="/sign-in" replace />;

  const onFail = (err) => {
    setError(err);
    setCode('');
    if (err.code === 'TOO_MANY_ATTEMPTS' || err.code === 'UNAUTHENTICATED' || err.code === 'SESSION_EXPIRED') {
      auth.setNotice(err.code === 'TOO_MANY_ATTEMPTS' ? err.message : 'That sign-in timed out. Sign in again.');
      auth.refresh();
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (enrolling) {
        setResult(await api('/auth/mfa/setup', { method: 'POST', body: { code } }));
      } else {
        const r = await api('/auth/mfa/verify', { method: 'POST', body: useBackup ? { backupCode } : { code } });
        if (r.backupCodesLeft != null && r.backupCodesLeft <= 3) {
          alert(`You have ${r.backupCodesLeft} backup codes left. Ask another super-admin to reset your two-step verification to get new ones.`);
        }
        finish(r.admin);
      }
    } catch (err) {
      onFail(err);
    } finally {
      setBusy(false);
    }
  };

  const back = async () => {
    await auth.signOut();
    navigate('/sign-in', { replace: true });
  };

  const ready = useBackup ? backupCode.replace(/[^0-9a-f]/gi, '').length >= 10 : code.length === 6;

  return (
    <AuthPage onSubmit={submit}>
      <AuthBack onClick={back} />

      {enrolling ? (
        <>
          <AuthHeader icon="phone" title="Set up two-step verification">
            Link an authenticator app to <b>{auth.email}</b>. You'll use it every time you sign in.
          </AuthHeader>
          <AuthAlert>{setupError?.message}</AuthAlert>
          {setup ? <AuthenticatorSetup setup={setup} code={code} onCode={setCode} /> : !setupError && <Loading inline />}
        </>
      ) : useBackup ? (
        <>
          <AuthHeader icon="key" title="Use a backup code">
            Enter one of the 10 backup codes you saved when you set up two-step verification.
          </AuthHeader>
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
        </>
      ) : (
        <>
          <AuthHeader icon="shield" title="Two-step verification">
            Enter the 6-digit code from your authenticator app for <b>{auth.email}</b>.
          </AuthHeader>
          <div className="auth-otp">
            <OtpInput value={code} onChange={setCode} autoFocus />
          </div>
        </>
      )}

      <AuthAlert>{error?.message}</AuthAlert>

      <AuthSubmit busy={busy} busyLabel="Verifying…" disabled={!ready}>
        {enrolling ? 'Turn on and sign in' : 'Verify and sign in'} <Icon name="arrow" />
      </AuthSubmit>

      {!enrolling && (
        <div className="auth-links">
          <button
            type="button"
            className="auth-link"
            onClick={() => {
              setUseBackup(!useBackup);
              setError(null);
            }}
          >
            {useBackup ? 'Use authenticator code' : 'Use a backup code'}
          </button>
        </div>
      )}
    </AuthPage>
  );
}
