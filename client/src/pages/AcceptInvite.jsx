import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';
import { api } from '../api.js';
import { Loading } from '../components/ui.jsx';
import { AuthAlert, AuthHeader, AuthInput, AuthPage, AuthSubmit, Icon } from '../components/AuthKit.jsx';
import OtpInput from '../components/OtpInput.jsx';
import { fmtDate } from '../format.js';
import { BackupCodes, QrKey, codeHelp } from './TwoStep.jsx';
import { PasswordRules } from './ResetPassword.jsx';
import { PASSWORD_RULES, passwordOk as meetsRules } from '../passwordRules.js';
import { ClinicAuthHead, ClinicBrand } from '../clinic/ClinicSignIn.jsx';

/** Left panel: where this page sits in getting the clinic going; `at` is the current step (0: this page). */
function Journey({ clinic, staff, at = 0, twoStepOff }) {
  const steps = staff
    ? [
        ['Secure your account', twoStepOff ? 'Choose your own password.' : 'A password and, for most roles, an authenticator app.'],
        ['Sign in', twoStepOff ? 'At your clinic’s own address, with your email and password.' : 'At your clinic’s own address, with your email, password and a code from the app.'],
        ['Start your day', 'Your menu shows what your role uses at the clinic.'],
      ]
    : [
        ['Secure your account', twoStepOff ? 'Choose your own password.' : 'A password and an authenticator app.'],
        ['Set up the clinic', 'A checklist walks you through hours, rooms, prices and schedules.'],
        ['Invite your team', 'Managers, reception, practitioners and nurses, each with their own sign-in.'],
      ];
  return (
    <div className="invite-journey">
      <p className="invite-journey-kicker">Welcome to CareDayDesk</p>
      <h2>{clinic.name} is ready for you</h2>
      <ol>
        {steps.map(([title, text], i) => (
          <li key={title} className={i < at ? 'done' : i === at ? 'current' : ''} aria-current={i === at ? 'step' : undefined}>
            <span aria-hidden="true">{i < at ? <Icon name="check" size={14} /> : i + 1}</span>
            <div>
              <b>{title}</b>
              <p>{text}</p>
            </div>
          </li>
        ))}
      </ol>
    </div>
  );
}

const STEPS = [
  { short: 'Password', title: 'Choose a password' },
  { short: 'Scan QR', title: 'Scan the QR code', text: 'Open Google Authenticator, Microsoft Authenticator or 1Password and add an account.' },
  { short: 'Enter code', title: 'Enter the 6-digit code' },
];

/** Progress across the steps. Finished steps are buttons, to go back and change them. */
function Stepper({ steps, step, onGo }) {
  return (
    <ol className="invite-stepper" aria-label="Setup progress">
      {steps.map((st, i) => {
        const n = i + 1;
        const state = n < step ? 'done' : n === step ? 'current' : 'todo';
        const inner = (
          <>
            <span className="invite-stepper-num" aria-hidden="true">{state === 'done' ? <Icon name="check" size={13} /> : n}</span>
            <span className="invite-stepper-label">{st.short}</span>
            {state === 'done' && <span className="sr-only"> (done, go back to change it)</span>}
          </>
        );
        return (
          <li key={st.short} className={state} aria-current={state === 'current' ? 'step' : undefined}>
            {state === 'done' ? <button type="button" onClick={() => onGo(n)}>{inner}</button> : <div>{inner}</div>}
          </li>
        );
      })}
    </ol>
  );
}

// A00 / A03.4: the clinic owner or a member of staff opens the one-time invite link, agrees to keep patient information
// confidential, sets a password and (unless their role leaves it optional and they choose "Not now") 2-step sign-in.
const kickerOf = (role) => (role === 'owner' ? 'Owner invite' : role === 'admin' ? 'Admin invite' : 'Staff invite');

/** ST-06: before anything else, the mobile on the invite is confirmed with a code by SMS. */
function ConfirmMobile({ token, invite, onDone }) {
  const [sent, setSent] = useState(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      setSent(await api(`/invites/${token}/mobile-code`, { method: 'POST' }));
      setCode('');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const verify = async (e) => {
    e.preventDefault();
    if (code.length !== 6) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/invites/${token}/mobile-verify`, { method: 'POST', body: { code } });
      onDone();
    } catch (err) {
      setError(err);
      setCode('');
      setBusy(false);
    }
  };
  const staff = !['owner', 'admin'].includes(invite.user.role);
  return (
    <AuthPage variant="clinic" onSubmit={verify} aside={<Journey twoStepOff={invite.twoStepOff} clinic={invite.clinic} staff={staff} />}>
      <ClinicAuthHead clinic={invite.clinic} kicker={kickerOf(invite.user.role)} title="Confirm your mobile">
        Hi {invite.user.name}. We'll text a code to {invite.mobile.masked}, the number your invite was sent with.
      </ClinicAuthHead>
      {sent && (
        <>
          <div className="auth-otp">
            <OtpInput value={code} onChange={setCode} autoFocus />
          </div>
          {error?.fields?.mobileCode && <span className="auth-field-error">{error.fields.mobileCode}</span>}
        </>
      )}
      <AuthAlert>{error && !error.fields?.mobileCode ? error.message : null}</AuthAlert>
      {sent ? (
        <>
          <AuthSubmit busy={busy} busyLabel="Checking…" disabled={code.length !== 6}>Confirm <Icon name="arrow" /></AuthSubmit>
          <button type="button" className="linklike small mt-8" disabled={busy} onClick={send}>Send a new code</button>
        </>
      ) : (
        <AuthSubmit type="button" busy={busy} busyLabel="Sending…" onClick={send}>Send code <Icon name="arrow" /></AuthSubmit>
      )}
      <p className="auth-muted-note">Wrong number? Ask whoever invited you to correct it and resend the invite.</p>
    </AuthPage>
  );
}

export default function AcceptInvite() {
  const { token } = useParams();
  const [invite, setInvite] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [agree, setAgree] = useState(false);
  const [twoStep, setTwoStep] = useState('app');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [finished, setFinished] = useState(false);
  // One step at a time: 1 password, 2 scan the QR code, 3 enter the code. All three stay in the form (hidden when not
  // current), so what was typed survives going back, and password managers see the new password when it is sent.
  const [step, setStep] = useState(1);
  const panels = useRef(null);
  const moved = useRef(false);

  useEffect(() => {
    api(`/invites/${token}`).then((inv) => { setInvite(inv); if (inv.twoStepOff) setTwoStep('later'); }, setLoadError);
  }, [token]);

  // After a step change, focus goes to the new step: its first field, or its heading when it has none.
  useEffect(() => {
    if (!moved.current || !panels.current) return;
    const panel = panels.current.querySelector(`[data-step="${step}"]`);
    (panel?.querySelector('input') ?? panel?.querySelector('h2'))?.focus();
  }, [step]);
  const go = (n) => {
    moved.current = true;
    setError(null);
    setStep(n);
  };

  const passwordOk = meetsRules(PASSWORD_RULES, password, confirm);
  const codeOk = code.length === 6;
  const withApp = twoStep === 'app';
  const steps = withApp ? STEPS : STEPS.slice(0, 1);
  const last = step === steps.length;

  const submit = async (e) => {
    e.preventDefault();
    if (step === 1 && !(passwordOk && agree)) return;
    if (!last) return go(step + 1);
    if (withApp && !codeOk) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api(`/invites/${token}/accept`, { method: 'POST', body: { password, agree, twoStep, ...(withApp ? { code } : {}) } });
      setResult(r);
      if (!r.backupCodes.length) setFinished(true);
    } catch (err) {
      setError(err);
      if (err.fields?.password || err.fields?.agree || err.fields?.twoStep) {
        moved.current = true;
        setStep(1);
      }
      if (err.fields?.code) setCode('');
    } finally {
      setBusy(false);
    }
  };

  if (loadError) {
    return (
      <AuthPage variant="clinic">
        <AuthHeader icon="alert" tone="danger" title="This link can't be used">{loadError.message}</AuthHeader>
        <p className="auth-muted-note">Invite links work once and for 7 days. Ask whoever invited you to send a new one.</p>
        {loadError.data?.signInUrl && (
          <a href={loadError.data.signInUrl} className="btn primary auth-submit">
            Go to sign-in <Icon name="arrow" />
          </a>
        )}
      </AuthPage>
    );
  }
  if (!invite) return <Loading />;
  if (invite.mobile && !invite.mobile.verified) {
    return <ConfirmMobile token={token} invite={invite} onDone={() => setInvite((v) => ({ ...v, mobile: { ...v.mobile, verified: true } }))} />;
  }

  const staff = !['owner', 'admin'].includes(invite?.user.role);
  if (finished) {
    return (
      <AuthPage variant="clinic" aside={<Journey twoStepOff={invite.twoStepOff} clinic={invite.clinic} staff={staff} at={1} />}>
        <ClinicAuthHead clinic={invite.clinic} kicker={kickerOf(invite.user.role)} title="You're all set">
          Your account is ready. Bookmark your staff sign-in page; it's where you sign in from now on.
        </ClinicAuthHead>
        {!result.twoStep && <p className="auth-muted-note center">You sign in with your email and password.{!invite.twoStepOff && ' If your clinic later requires 2-step sign-in, you’ll set it up when you sign in.'}</p>}
        {/* Breaks only after a slash, so the address stays readable when it wraps. */}
        <div className="auth-url invite-url">{result.signInUrl.split('/').map((part, i, all) => <span key={i}>{part}{i < all.length - 1 && <>/<wbr /></>}</span>)}</div>
        <a href={result.signInUrl} className="btn primary auth-submit">
          Open sign-in page <Icon name="arrow" />
        </a>
        <p className="auth-muted-note center">
          {['owner', 'admin'].includes(invite.user.role)
            ? 'Next, the setup checklist walks you through hours, rooms, prices and schedules, then inviting your staff.'
            : 'Your menu shows what your role uses at the clinic.'}
        </p>
      </AuthPage>
    );
  }

  if (result) {
    return (
      <AuthPage variant="clinic" aside={<Journey twoStepOff={invite.twoStepOff} clinic={invite.clinic} staff={staff} />}>
        <ClinicBrand clinic={invite.clinic} kicker={kickerOf(invite.user.role)} />
        <BackupCodes codes={result.backupCodes} onDone={() => setFinished(true)} doneLabel="Finish" />
      </AuthPage>
    );
  }

  const general = error && !Object.keys(error.fields || {}).length ? error.message : null;
  const { clinic, user } = invite;
  const role = user.role === 'owner' ? 'owner' : user.role === 'admin' ? 'admin' : null;
  const canContinue = step === 1 ? passwordOk && agree : step === 2 ? true : codeOk;
  const hint = {
    1: !passwordOk
      ? 'To continue, choose a password that meets every rule.'
      : !agree
        ? 'To continue, agree to keep patient information confidential.'
        : withApp ? 'Next: link your authenticator app.' : 'Ready: you’ll sign in with your email and password.',
    2: 'Scanned it, or entered the key? Continue to enter the code the app shows.',
    3: codeOk ? "Next you'll save backup codes for a lost phone." : 'To finish, enter the 6-digit code from the app.',
  }[step];
  return (
    <AuthPage variant="clinic" wide onSubmit={submit} aside={<Journey twoStepOff={invite.twoStepOff} clinic={clinic} staff={!role} />}>
      <ClinicAuthHead clinic={clinic} kicker={kickerOf(user.role)} title="Set up your account">
        {step === 1 && (
          <span className="invite-lead">
            Hi {user.name}, {role ? <>you're the {role} of this workspace.</> : <>you've been added as {user.roleLabel.toLowerCase()}.</>}
          </span>
        )}
      </ClinicAuthHead>
      {step === 1 && (
        <dl className="invite-facts">
          <div>
            <dt><Icon name="mail" size={15} /> You'll sign in as</dt>
            <dd>{user.email}</dd>
          </div>
          <div>
            <dt><Icon name="clock" size={15} /> Link expires</dt>
            <dd>{fmtDate(invite.expiresAt)} <span className="muted">· works once</span></dd>
          </div>
        </dl>
      )}

      {steps.length > 1 && <Stepper steps={steps} step={step} onGo={go} />}

      {/* For password managers: the account the new password belongs to. */}
      <input type="email" name="username" autoComplete="username" value={user.email} readOnly hidden />

      <div ref={panels}>
        {steps.map((st, i) => (
          <section
            key={st.short}
            data-step={i + 1}
            className="invite-panel"
            hidden={step !== i + 1}
            aria-labelledby={`invite-step-${i + 1}`}
          >
            {/* The progress bar shows the step; screen readers hear it with the heading. */}
            {steps.length > 1 && <p className="invite-step-count sr-only">Step {i + 1} of {steps.length}</p>}
            <h2 id={`invite-step-${i + 1}`} tabIndex={-1}>{st.title}</h2>
            {(i === 2 || st.text) && <p className="invite-step-text">{i === 2 ? codeHelp(invite.mfa) : st.text}</p>}
            {i === 0 && (
              <>
                <AuthInput
                  id="pw"
                  label="Password"
                  icon="lock"
                  type="password"
                  autoComplete="new-password"
                  placeholder="e.g. Smile-Clinic-2026"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  error={error?.fields?.password}
                />
                <AuthInput
                  id="pw2"
                  label="Repeat password"
                  icon="lock"
                  type="password"
                  autoComplete="new-password"
                  placeholder="Type it again"
                  value={confirm}
                  onChange={(e) => setConfirm(e.target.value)}
                />
                <PasswordRules password={password} confirm={confirm} rules={PASSWORD_RULES} />
                {!invite.twoStepRequired && !invite.twoStepOff && (
                  <fieldset className="invite-choice">
                    <legend>2-step sign-in</legend>
                    <label>
                      <input type="radio" name="twoStep" value="app" checked={withApp} onChange={() => setTwoStep('app')} />
                      <span><b>Authenticator app</b> (recommended): a code from your phone each time you sign in</span>
                    </label>
                    <label>
                      <input type="radio" name="twoStep" value="later" checked={!withApp} onChange={() => setTwoStep('later')} />
                      <span><b>Not now</b>: sign in with your password only</span>
                    </label>
                    {error?.fields?.twoStep && <span className="auth-field-error">{error.fields.twoStep}</span>}
                  </fieldset>
                )}
                <label className="auth-confirm">
                  <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
                  <span>I agree to keep patient information confidential.</span>
                </label>
                {error?.fields?.agree && <span className="auth-field-error">{error.fields.agree}</span>}
              </>
            )}
            {i === 1 && <QrKey setup={invite.mfa} />}
            {i === 2 && (
              <>
                <div className="auth-otp">
                  <OtpInput value={code} onChange={setCode} />
                </div>
                {error?.fields?.code && <span className="auth-field-error">{error.fields.code}</span>}
              </>
            )}
          </section>
        ))}
      </div>

      <AuthAlert>{general}</AuthAlert>
      <div className="invite-submit">
        <div className="invite-nav">
          {step > 1 && (
            <button type="button" className="btn invite-back" onClick={() => go(step - 1)} disabled={busy}>
              <Icon name="arrowLeft" size={16} /> Back
            </button>
          )}
          <AuthSubmit busy={busy} busyLabel="Setting up…" disabled={!canContinue}>
            {last ? 'Create my account' : 'Continue'} <Icon name="arrow" />
          </AuthSubmit>
        </div>
        <p className={`invite-submit-hint${canContinue && step !== 2 ? ' ready' : ''}`} aria-live="polite">
          {canContinue && step !== 2 && <Icon name="check" size={14} />} {hint}
        </p>
      </div>
    </AuthPage>
  );
}
