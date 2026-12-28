// Booking steps 5–7 on a held time: details (sign in, who it's for, their answers), the deposit when the service
// has one, and the confirmation. Also the hold-expired and payment-failed screens, and the test payment page.
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import Icon from '../components/Icon.jsx';
import OtpInput from '../components/OtpInput.jsx';
import TagInput from '../components/TagInput.jsx';
import { ErrorBox } from '../components/ui.jsx';
import { BASE, api } from '../api.js';
import { clock, dateLabel, FieldErr, instantLabel, MobileField, money, portal, PortalPage, SignInCard, Skeleton, StepHead, Summary, toneOf, useCountdown, usePatient, usePortal } from './kit.jsx';

const initialsOf = (name = '') => name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

const timePath = (h, extra = '') => `/book/${h.clinic.slug}/${h.serviceIds}/time?with=${h.practitionerId ?? 'any'}${extra}`;

/** /book/hold/:id: whichever step the held time is at. */
export function HoldPage() {
  const { id } = useParams();
  const { data, error, reload } = usePortal(`/holds/${id}`, { hold: id });
  const navigate = useNavigate();
  const hold = data?.hold;
  useEffect(() => {
    if (hold?.status === 'confirmed') navigate(`/book/done/${id}`, { replace: true });
  }, [hold?.status, id, navigate]);

  if (error) {
    return (
      <PortalPage title="Booking" back="/book">
        <ErrorBox error={error} onRetry={error.code === 'HOLD_NOT_FOUND' ? null : reload} />
        <Link className="btn primary block mt-16" to="/book">Start again</Link>
      </PortalPage>
    );
  }
  // Loading: the same band as the details step, so it doesn't change size when the hold arrives.
  if (!hold || hold.status === 'confirmed') return <PortalPage title="Your details" back="/book" step={4}><Skeleton kind="form" /></PortalPage>;
  if (hold.status !== 'held') return <HoldEnded hold={hold} />;
  if (hold.rescheduleOf) return <ConfirmMove hold={hold} reload={reload} />;
  if (hold.payment && hold.payment.status !== 'paid') return <Deposit hold={hold} reload={reload} />;
  return <Details hold={hold} reload={reload} />;
}

/** "Slot held for 9:42" banner; reloads the hold when time runs out. */
function HoldTimer({ hold, reload }) {
  const left = useCountdown(hold.secondsLeft, reload);
  return (
    <p className={`pt-timer ${left < 60 ? 'low' : ''}`} role="timer" aria-live={left < 60 ? 'polite' : 'off'}>
      <span className="pt-timer-ic"><Icon name="clock" size={17} /></span>
      <span>Time held for <b>{clock(left)}</b>. Released if you don't finish.</span>
    </p>
  );
}

/** The booking summary with Change links. Changing clinic, service or practitioner lets the held time go. */
function HoldSummary({ hold, locked = false }) {
  const navigate = useNavigate();
  const release = (to) => async () => {
    await portal(`/holds/${hold.id}`, { method: 'DELETE', hold: hold.id }).catch(() => {});
    navigate(to);
  };
  return (
    <Summary
      rows={[
        { label: 'Clinic', value: [hold.clinic.name, hold.clinic.area].filter(Boolean).join(', ') },
        { label: 'Service', value: `${hold.service} · ${hold.durationMin} min`, onChange: locked ? undefined : release(`/book/${hold.clinic.slug}`) },
        { label: 'Practitioner', value: hold.practitioner ?? 'Any available', onChange: locked ? undefined : release(`/book/${hold.clinic.slug}/${hold.serviceIds}`) },
        { label: 'Time', value: hold.when, to: locked ? undefined : timePath(hold, `&hold=${hold.id}`) },
        ...(hold.patient ? [{ label: 'Patient', value: hold.patient }] : []),
      ]}
    />
  );
}

/** "Send a new code", after a short wait. */
function NewCode({ after, onSend }) {
  const wait = useCountdown(after);
  return wait > 0 ? <>New code in {wait} s</> : <button type="button" className="linklike" onClick={onSend}>Send a new code</button>;
}

/**
 * The email of a first booking, verified before booking: "Verify" sends a 6-digit code to it, and the code is checked
 * once its last digit is typed. Another email starts again. `onExists`: the email has an account (sign in instead).
 */
function VerifiedEmail({ hold, email, setEmail, error, setError, onExists, onExpired }) {
  const [step, setStep] = useState('type'); // type | code | done
  const [code, setCode] = useState('');
  const [codeError, setCodeError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [resend, setResend] = useState({ n: 0, after: 0 });
  const [tries, setTries] = useState(0); // a wrong code empties the boxes and starts at the first again
  const call = async (path, body, failed) => {
    setBusy(true);
    try {
      return await portal(`/holds/${hold.id}/${path}`, { method: 'POST', body: { email, ...body }, hold: hold.id });
    } catch (e) {
      if (e.code === 'HOLD_EXPIRED') onExpired();
      else if (e.code === 'ACCOUNT_EXISTS') onExists();
      else failed(e);
      return null;
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    if (busy) return;
    setError(null);
    setCodeError(null);
    const show = (r) => {
      setCode('');
      setStep(r.verified ? 'done' : 'code');
      setResend((x) => ({ n: x.n + 1, after: r.resendAfter ?? 0 }));
    };
    const r = await call('email-code', {}, (e) => {
      if (e.code === 'TOO_SOON') show(e.data); // the code just sent to this email still works
      else (step === 'code' ? setCodeError : setError)(e.fields?.email ?? e.message);
    });
    if (r) show(r);
  };
  const check = async (typed) => {
    setCode(typed);
    setCodeError(null);
    if (typed.length < 6 || busy) return;
    const r = await call('email-verify', { code: typed }, (e) => { setCode(''); setTries((n) => n + 1); setCodeError(e.fields?.code ?? e.message); });
    if (r?.verified) { setStep('done'); setError(null); }
  };
  const type = (e) => {
    setEmail(e.target.value.trim());
    setError(null);
    setStep('type');
  };
  return (
    <>
    <div className="field">
      <label htmlFor="d-email">Email <span className="req" aria-hidden="true">*</span></label>
      <div className="pt-verify">
        <input id="d-email" className="input" type="email" placeholder="e.g. priya@gmail.com" autoComplete="email" required aria-required="true"
          value={email} onChange={type} onKeyDown={(e) => { if (e.key === 'Enter' && step === 'type') { e.preventDefault(); send(); } }}
          readOnly={busy} aria-invalid={!!error} aria-describedby="d-email-hint" />
        {step === 'type' && <button type="button" className="btn sm" disabled={busy || !email} onClick={send}>{busy ? 'Sending…' : 'Verify'}</button>}
        {step === 'done' && <span className="pt-verified" role="status"><Icon name="check" size={15} strokeWidth={2.4} />Verified</span>}
      </div>
      <FieldErr msg={error} />
      {!error && step !== 'code' && <p id="d-email-hint" className="hint">{step === 'done' ? 'Your booking and sign-in details are sent here.' : 'Press Verify and we’ll email you a code to check it’s yours.'}</p>}
    </div>
    {/* A strip across the form, under the mobile number and the email. */}
    {step === 'code' && (
      <div className="pt-code" role="group" aria-label="Email code" onKeyDown={(e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.preventDefault(); }}>
        <span className="pt-ic teal" aria-hidden="true"><Icon name="mail" size={16} /></span>
        <p id="d-email-hint" className="pt-code-text">Enter the 6-digit code we sent to <b>{email}</b></p>
        <div className="pt-code-entry">
          <OtpInput key={tries} value={code} onChange={check} autoFocus />
          <FieldErr msg={codeError} />
          <p className="muted small pt-code-foot">
            <span>{busy ? 'One moment…' : 'Not there? Check spam.'}</span>
            <span hidden={busy}><NewCode key={resend.n} after={resend.after} onSend={send} /></span>
          </p>
        </div>
      </div>
    )}
    </>
  );
}

const blankPerson = { name: '', dateOfBirth: '', gender: '', mobile: '', allergies: '', conditions: '', relation: 'child' };
const personValues = (p, mobile = '') => ({ ...blankPerson, name: p.name, dateOfBirth: p.dateOfBirth ?? '', gender: p.gender ?? '', mobile: p.mobile || mobile, allergies: p.allergies, conditions: p.conditions });

/** Step 5 (P05): sign in, who it's for, their details and health answers, then confirm or go to the deposit. */
function Details({ hold, reload }) {
  const { me, reload: reloadMe } = usePatient();
  const navigate = useNavigate();
  const [forId, setForId] = useState('self');
  const [v, setV] = useState(blankPerson);
  const [email, setEmail] = useState('');
  const [reason, setReason] = useState(hold.reason ?? '');
  const [agree, setAgree] = useState(false);
  const [reminders, setReminders] = useState({ whatsapp: true, sms: false });
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  // Signed out: a first booking needs no account (it's made from the email). Booked before? Sign in instead.
  const [signingIn, setSigningIn] = useState(null); // null, or { email, note }
  const guest = me && !me.signedIn;

  // Fill the form from the chosen person once the account is known.
  useEffect(() => {
    if (!me?.signedIn) return;
    const p = forId === 'self' ? me.self : me.family.find((f) => f.id === forId);
    // Your own mobile starts as the one you signed in with.
    const own = forId === 'self' ? me.account.mobile ?? '' : '';
    setV(p ? personValues(p, own) : { ...blankPerson, mobile: own });
    setErrors({});
  }, [me, forId]);
  useEffect(() => {
    if (me?.signedIn) {
      setEmail(me.account.email ?? '');
      setReminders({ whatsapp: me.account.prefs.whatsapp !== false, sms: !!me.account.prefs.sms });
    }
  }, [me]);

  const clearError = (k) => setErrors((x) => {
    if (!x[k]) return x;
    const { [k]: _gone, ...rest } = x;
    return rest;
  });
  const set = (k) => (e) => {
    setV((x) => ({ ...x, [k]: e.target.value }));
    clearError(k);
  };
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    const details = { name: v.name, dateOfBirth: v.dateOfBirth, gender: v.gender, mobile: v.mobile, allergies: v.allergies, conditions: v.conditions };
    const body = {
      agree,
      reason,
      reminders,
      patientId: forId,
      ...(forId === 'new' ? { newMember: { ...details, relation: v.relation } } : { details }),
      ...(forId === 'self' ? { email } : {}),
    };
    try {
      const r = await portal(`/holds/${hold.id}/details`, { method: 'POST', body, hold: hold.id });
      await reloadMe();
      if (r.next === 'confirmed') navigate(`/book/done/${hold.id}`);
      else reload();
    } catch (err) {
      if (err.code === 'HOLD_EXPIRED') return reload();
      if (err.code === 'ACCOUNT_EXISTS') return signInInstead();
      setErrors(err.fields ?? { form: err.message });
      // The email is far up the form from the button: go to it when it is what's missing.
      if (err.fields?.email) document.getElementById('d-email')?.focus();
    } finally {
      setBusy(false);
    }
  };
  const signInInstead = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    setSigningIn({ email, note: 'You already have an account with this email. Sign in to finish booking.' });
  };

  const end = hold.endTime ? ` to ${hold.endTime}` : '';
  return (
    <PortalPage
      title="Your details"
      subtitle={`${hold.when}${end}`}
      back={timePath(hold, `&hold=${hold.id}`)}
      step={4}
      banner={<HoldTimer hold={hold} reload={reload} />}
      aside={<HoldSummary hold={hold} />}
    >
      {me && <StepHead title="Your details" text={me.signedIn ? 'Tell us who the appointment is for. Fields marked * are needed to book.' : 'Fill in your details to book. Fields marked * are needed.'} />}
      {!me ? (
        <Skeleton kind="form" />
      ) : guest && signingIn ? (
        <div className="pt-stack">
          <SignInCard onSignedIn={reloadMe} title="Sign in to finish booking" email={signingIn.email} note={signingIn.note} />
          <p className="muted small pt-center"><button type="button" className="linklike" onClick={() => setSigningIn(null)}>Back to the form: I’m new here</button></p>
        </div>
      ) : (
        <form onSubmit={submit} noValidate className="pt-stack">
          {guest && (
            <section className="pt-card pt-returning">
              <span className="pt-ic blue" aria-hidden="true"><Icon name="lock" size={16} /></span>
              <span><b>Booked with us before?</b><small>Sign in to use your saved details and book for your family.</small></span>
              <button type="button" className="btn sm pt-icon-btn" onClick={() => setSigningIn({ email: '', note: null })}>Sign in</button>
            </section>
          )}
          {!guest && (
          <section className="pt-card">
            <fieldset className="pt-who">
              <legend className="pt-card-h"><span className="pt-ic blue"><Icon name="users" size={16} /></span>Who is this appointment for?</legend>
              <p className="muted small pt-card-sub">Signed in as <b>{me.account.email ?? me.account.mobile}</b></p>
              <div className="pt-people">
                <label className={`pt-radio ${forId === 'self' ? 'on' : ''}`}>
                  <input type="radio" name="who" checked={forId === 'self'} onChange={() => setForId('self')} />
                  <span className={`pt-avatar sm tone-${toneOf(me.self?.name || 'Me')}`} aria-hidden="true">{initialsOf(me.self?.name) || <Icon name="user" size={16} />}</span>
                  <span className="pt-person"><b>Me</b>{me.self?.name && <small>{me.self.name}</small>}</span>
                </label>
                {me.family.map((f) => (
                  <label key={f.id} className={`pt-radio ${forId === f.id ? 'on' : ''}`}>
                    <input type="radio" name="who" checked={forId === f.id} onChange={() => setForId(f.id)} />
                    <span className={`pt-avatar sm tone-${toneOf(f.name)}`} aria-hidden="true">{initialsOf(f.name)}</span>
                    <span className="pt-person"><b>{f.name}</b><small>{f.relationLabel}{f.age != null && `, ${f.age} yrs`}</small></span>
                  </label>
                ))}
                <label className={`pt-radio add ${forId === 'new' ? 'on' : ''}`}>
                  <input type="radio" name="who" checked={forId === 'new'} onChange={() => setForId('new')} />
                  <span className="pt-avatar sm add" aria-hidden="true"><Icon name="plus" size={16} /></span>
                  <span className="pt-add">Add a family member</span>
                </label>
              </div>
            </fieldset>
          </section>
          )}

          <section className="pt-card">
            <h2 className="pt-card-h"><span className="pt-ic teal"><Icon name="user" size={16} /></span>Patient details</h2>
            <div className="pt-form mt-12">
              {forId === 'new' && (
                <div className="field">
                  <label htmlFor="d-relation">Relation to you</label>
                  <select id="d-relation" className="select" value={v.relation} onChange={set('relation')}>
                    {me.relations.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
                  </select>
                  <FieldErr msg={errors.relation} />
                </div>
              )}
              <div className="field">
                <label htmlFor="d-name">Full name <span className="req" aria-hidden="true">*</span></label>
                <input id="d-name" className="input" placeholder="e.g. Priya Sharma" required aria-required="true" autoComplete={forId === 'self' ? 'name' : 'off'} value={v.name} onChange={set('name')} aria-invalid={!!errors.name} />
                <FieldErr msg={errors.name} />
              </div>
              <div className="pt-two">
                <div className="field">
                  <label htmlFor="d-dob">Date of birth <span className="req" aria-hidden="true">*</span></label>
                  <input id="d-dob" className="input" type="date" data-picker="birth" required aria-required="true" value={v.dateOfBirth} max={new Date().toISOString().slice(0, 10)} onChange={set('dateOfBirth')} aria-invalid={!!errors.dateOfBirth} />
                  <FieldErr msg={errors.dateOfBirth} />
                </div>
                <div className="field">
                  <label htmlFor="d-gender">Gender <span className="req" aria-hidden="true">*</span></label>
                  <select id="d-gender" className="select" required aria-required="true" value={v.gender} onChange={set('gender')} aria-invalid={!!errors.gender}>
                    <option value="">Choose</option>
                    {me.genders.map((g) => <option key={g}>{g}</option>)}
                  </select>
                  <FieldErr msg={errors.gender} />
                </div>
              </div>
              {forId === 'self' ? (
                <div className="pt-two">
                  <MobileField id="d-mobile" required country={hold.clinic.country} value={v.mobile} error={errors.mobile}
                    onChange={(m) => { setV((x) => ({ ...x, mobile: m })); clearError('mobile'); }} />
                  {guest ? (
                    <VerifiedEmail hold={hold} email={email} setEmail={setEmail} error={errors.email} onExists={signInInstead} onExpired={reload}
                      setError={(msg) => (msg ? setErrors((x) => ({ ...x, email: msg })) : clearError('email'))} />
                  ) : (
                  <div className="field">
                    <label htmlFor="d-email">Email <span className="req" aria-hidden="true">*</span></label>
                    {/* Signed in: the sign-in email is changed on the Profile page, with the password. */}
                    <input id="d-email" className="input" type="email" placeholder="e.g. priya@gmail.com" autoComplete="email" required aria-required="true" readOnly={!!me.account.email}
                      value={email} onChange={(e) => { setEmail(e.target.value.trim()); clearError('email'); }} aria-invalid={!!errors.email} aria-describedby="d-email-hint" />
                    {!errors.email && <p id="d-email-hint" className="hint">You sign in with this email.</p>}
                    <FieldErr msg={errors.email} />
                  </div>
                  )}
                </div>
              ) : (
                <MobileField id="d-mobile" optional hint="Leave empty to use yours" country={hold.clinic.country} value={v.mobile} error={errors.mobile}
                  onChange={(m) => { setV((x) => ({ ...x, mobile: m })); clearError('mobile'); }} />
              )}
              <div className="field">
                {/* An emergency or "Others" booking needs to say what it's for. */}
                {hold.kind === 'emergency' || hold.kind === 'other' ? (
                  <label htmlFor="d-reason">{hold.kind === 'emergency' ? 'What’s the emergency?' : 'Which service do you need?'}</label>
                ) : (
                  <label htmlFor="d-reason">Reason for visit <span className="opt">Optional</span></label>
                )}
                <input id="d-reason" className="input" maxLength={300} value={reason} aria-invalid={!!errors.reason}
                  placeholder={hold.kind === 'emergency' ? 'e.g. severe toothache since last night, swelling' : 'e.g. sensitivity in lower teeth'}
                  onChange={(e) => { setReason(e.target.value); clearError('reason'); }} />
                <FieldErr msg={errors.reason} />
              </div>
            </div>
          </section>

          <section className="pt-card">
            <h2 className="pt-card-h"><span className="pt-ic rose"><Icon name="activity" size={16} /></span>Health questions</h2>
            <p className="muted small pt-card-sub">Helps the practitioner prepare. Only the clinic sees this. Type each one and press Enter.</p>
            <div className="pt-form mt-12">
              <div className="field">
                <label htmlFor="d-allergies">Allergies <span className="opt">Optional</span></label>
                <TagInput id="d-allergies" placeholder="e.g. Penicillin (leave empty if none)" maxLength={300} value={v.allergies} onChange={(t) => set('allergies')({ target: { value: t } })} />
              </div>
              <div className="field">
                <label htmlFor="d-conditions">Current medicines or conditions <span className="opt">Optional</span></label>
                <TagInput id="d-conditions" placeholder="e.g. Diabetes or Metformin daily" maxLength={500} value={v.conditions} onChange={(t) => set('conditions')({ target: { value: t } })} />
              </div>
            </div>
          </section>

          <section className="pt-card">
            <h2 className="pt-card-h"><span className="pt-ic amber"><Icon name="bell" size={16} /></span>Reminders</h2>
            <div className="pt-remind mt-12">
              <label className={`pt-radio ${reminders.whatsapp ? 'on' : ''}`}>
                <input type="checkbox" checked={reminders.whatsapp} onChange={(e) => setReminders((r) => ({ ...r, whatsapp: e.target.checked }))} />
                <Icon name="message" size={17} />
                <span>Send reminders by WhatsApp</span>
              </label>
              <label className={`pt-radio ${reminders.sms ? 'on' : ''}`}>
                <input type="checkbox" checked={reminders.sms} onChange={(e) => setReminders((r) => ({ ...r, sms: e.target.checked }))} />
                <Icon name="phone" size={17} />
                <span>Send reminders by SMS</span>
              </label>
            </div>
            <div className="pt-policy mt-16">
              <Icon name="info" size={16} />
              <p><b>Cancellation policy.</b> {hold.rules.policy}</p>
            </div>
            <div className="pt-checks mt-12">
              <label className="pt-check">
                <input type="checkbox" checked={agree} onChange={(e) => { setAgree(e.target.checked); clearError('agree'); }} aria-invalid={!!errors.agree} />
                <span>I agree to the clinic's terms, privacy notice and cancellation policy.</span>
              </label>
              <FieldErr msg={errors.agree} />
            </div>
          </section>
          {errors.form && <p className="alert error" role="alert">{errors.form}</p>}
          {Object.keys(errors).length > 0 && !errors.form && <p className="alert error" role="alert">Check the highlighted fields.</p>}
          <button className="btn primary lg block" disabled={busy}>
            {busy ? 'Saving…' : hold.deposit > 0 ? 'Continue to deposit' : 'Confirm booking'}
          </button>
        </form>
      )}
    </PortalPage>
  );
}

/** Moving a booking: confirm the new time (the patient, answers and deposit stay). */
function ConfirmMove({ hold, reload }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const confirm = async () => {
    setBusy(true);
    try {
      await portal(`/holds/${hold.id}/details`, { method: 'POST', body: {}, hold: hold.id });
      navigate(`/book/done/${hold.id}`);
    } catch (e) {
      if (e.code === 'HOLD_EXPIRED') return reload();
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <PortalPage
      title="Confirm new time"
      subtitle={hold.service}
      back={timePath(hold, `&hold=${hold.id}&reschedule=${hold.rescheduleOf}`)}
      banner={<HoldTimer hold={hold} reload={reload} />}
      aside={
        <Summary
          rows={[
            { label: 'Clinic', value: hold.clinic.name },
            { label: 'Service', value: hold.service },
            hold.practitioner && { label: 'Practitioner', value: hold.practitioner },
            { label: 'Patient', value: hold.patient },
          ]}
        />
      }
    >
      <StepHead eyebrow="Move your booking" title="Confirm your new time" text="Your answers, notes and any deposit move with the booking." />
      <section className="pt-card pt-move">
        <div className="pt-move-row">
          {hold.movingFrom && (
            <div className="pt-move-from">
              <span className="pt-move-label">Current time</span>
              <b>{hold.movingFrom}</b>
              <span className="muted small">Freed once you confirm</span>
            </div>
          )}
          {hold.movingFrom && <span className="pt-move-arrow" aria-hidden="true"><Icon name="chevron" size={20} /></span>}
          <div className="pt-move-to">
            <span className="pt-move-label">New time</span>
            <b>{hold.when} to {hold.endTime}</b>
            <Link className="pt-move-change" to={timePath(hold, `&hold=${hold.id}&reschedule=${hold.rescheduleOf}`)}>Pick another time</Link>
          </div>
        </div>
        <ErrorBox error={error} />
        <button type="button" className="btn primary lg block mt-16" disabled={busy} onClick={confirm}>{busy ? 'Moving…' : 'Move my booking'}</button>
      </section>
    </PortalPage>
  );
}

/** Step 6 (P06, P06a): the deposit through the payment provider's checkout; failed and pending payments. */
function Deposit({ hold, reload }) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const cur = hold.clinic.currency;
  const pay = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await portal(`/payments/${hold.payment.id}/checkout`, { method: 'POST' });
      window.location.assign(r.url.startsWith('/') ? `${BASE}${r.url}` : r.url);
    } catch (e) {
      if (e.code === 'HOLD_EXPIRED') return reload();
      setError(e);
      setBusy(false);
    }
  };
  const pickAnother = async () => {
    await portal(`/holds/${hold.id}`, { method: 'DELETE', hold: hold.id }).catch(() => {});
    navigate(timePath(hold));
  };
  const status = hold.payment.status;
  const atClinic = hold.price != null ? Math.max(0, hold.price - hold.deposit) : null;
  const share = hold.price ? Math.min(100, Math.max(4, Math.round((hold.deposit / hold.price) * 100))) : 100;
  return (
    <PortalPage
      title={status === 'failed' ? "Payment didn't go through" : 'Deposit'}
      subtitle={`${hold.when} to ${hold.endTime}`}
      back={timePath(hold, `&hold=${hold.id}`)}
      step={5}
      banner={<HoldTimer hold={hold} reload={reload} />}
      aside={<HoldSummary hold={hold} locked={status === 'pending'} />}
    >
      <StepHead title="Pay the deposit" text="This visit needs a deposit before it’s booked. Your time stays held while you pay." />
      {status === 'failed' && <p className="alert error" role="alert">The payment was declined or cancelled. Nothing was charged and your time is still held.</p>}
      {status === 'pending' && (
        <p className="alert warn" role="status">
          Waiting for your bank to confirm the payment. Your time stays held while we wait.{' '}
          <button type="button" className="linklike" onClick={reload}>Check again</button>
        </p>
      )}
      <section className={`pt-card ${status === 'failed' || status === 'pending' ? 'mt-12' : ''}`} aria-labelledby="dep-title">
        <h2 id="dep-title" className="pt-card-h"><span className="pt-ic blue"><Icon name="card" size={16} /></span>Pay the deposit to confirm</h2>
        <p className="muted small pt-card-sub">Your booking is confirmed as soon as the deposit is paid.</p>
        <div className="pt-due">
          <span>Due now</span>
          <b>{money(hold.deposit, cur)}</b>
        </div>
        {hold.price != null && (
          <>
            <div className="pt-split" aria-hidden="true"><span style={{ width: `${share}%` }} /></div>
            <dl className="pt-facts pt-bill">
              <div><dt>Estimated price</dt><dd>{money(hold.price, cur)}</dd></div>
              <div className="strong"><dt><i className="pt-key now" aria-hidden="true" />Deposit now</dt><dd>{money(hold.deposit, cur)}</dd></div>
              <div><dt><i className="pt-key later" aria-hidden="true" />Pay at clinic</dt><dd>{money(atClinic, cur)}</dd></div>
            </dl>
          </>
        )}
        <div className="pt-policy mt-16">
          <Icon name="info" size={16} />
          <p><b>Cancellation policy.</b> {hold.rules.policy}</p>
        </div>
        <ErrorBox error={error} />
        {status !== 'pending' && (
          <button type="button" className="btn primary lg block mt-16 pt-pay" disabled={busy} onClick={pay}>
            <Icon name="lock" size={17} />
            {busy ? 'Opening checkout…' : status === 'failed' ? 'Try again' : `Pay ${money(hold.deposit, cur)} securely`}
          </button>
        )}
        {status === 'failed' && <button type="button" className="btn block mt-8" onClick={pickAnother}>Pick another time</button>}
      </section>
    </PortalPage>
  );
}

/** P06b: the hold ran out (or was let go). Choices are kept; see the times again. */
function HoldEnded({ hold }) {
  const refunded = hold.payment?.status === 'refunded';
  return (
    <PortalPage title={`Your hold on ${hold.time} has ended`} subtitle={hold.service} back={timePath(hold)}>
      <section className="pt-card pt-center">
        <span className="pt-icon warn" aria-hidden="true"><Icon name="clock" size={22} /></span>
        <p className="mt-12">Someone else may book {dateLabel(hold.date)}, {hold.time} now. Your clinic, service and practitioner are kept.</p>
        {refunded && <p className="alert info mt-12">Your payment of {money(hold.payment.amount, hold.clinic.currency)} arrived after the hold ended, so it is being refunded in full.</p>}
        <Link className="btn primary lg block mt-16" to={timePath(hold)}>See available times again</Link>
      </section>
    </PortalPage>
  );
}

/** Step 7 (P07): booked. */
export function Done() {
  const { id } = useParams();
  const { data, error, reload } = usePortal(`/holds/${id}`, { hold: id });
  // Forms the service asks for before the visit (P07): the same list as on My bookings.
  const mine = usePortal('/bookings');
  const { me } = usePatient();
  // A first booking just made the account: its sign-in details went by email.
  const h = data?.hold;
  const newAccount = h?.newAccount && me?.signedIn ? me.account.email : null;
  const forms = (mine.data?.upcoming ?? []).find((b) => b.id === h?.id)?.forms ?? [];
  if (error) return <PortalPage title="Booking"><ErrorBox error={error} onRetry={reload} /></PortalPage>;
  if (!h) return <PortalPage title="You're booked" step={6}><Skeleton kind="detail" /></PortalPage>;
  if (h.status !== 'confirmed') return <PortalPage title="Booking"><p>This booking isn't confirmed. <Link to={`/book/hold/${id}`}>Continue booking</Link></p></PortalPage>;
  const cur = h.clinic.currency;
  const tel = h.clinic.phone;
  // Inside the free-change window the patient can still move or cancel it here; after it, only the clinic can.
  const freeToChange = new Date(h.freeUntil) > new Date();
  return (
    <PortalPage title={h.rescheduleOf ? 'Booking moved' : "You're booked"} subtitle={`Ref ${h.ref}`} step={6} wide>
      <div className="pt-done-grid">
        <div className="pt-done-main">
          <section className="pt-card pt-done">
            <span className="pt-done-check" aria-hidden="true"><Icon name="check" size={28} strokeWidth={2.4} /></span>
            <div className="pt-done-text">
              <h2>See you on {dateLabel(h.date, { weekday: 'long', day: 'numeric', month: 'long' })} at {h.time}</h2>
              <p className="muted">{h.rescheduleOf ? 'Your booking is moved. ' : ''}We’ve sent you the details.</p>
            </div>
            <span className="pt-ref">Booking ref <b>{h.ref}</b></span>
          </section>
          {newAccount && (
            <section className="pt-card pt-welcome" role="status">
              <span className="pt-ic teal" aria-hidden="true"><Icon name="mail" size={16} /></span>
              <span><b>Your patient account is ready</b><small>We’ve emailed <b>{newAccount}</b> a sign-in link and your password. You’re signed in here already.</small></span>
            </section>
          )}
          <section className="pt-card pt-ticket" aria-label="Booking details">
            <div className="pt-ticket-top">
              <div className="pt-date-tile" aria-hidden="true">
                <span className="pt-date-month">{dateLabel(h.date, { month: 'short' })}</span>
                <b className="pt-date-day">{Number(h.date.slice(8))}</b>
                <span className="pt-date-wday">{dateLabel(h.date, { weekday: 'short' })}</span>
              </div>
              <div className="pt-ticket-main">
                <b>{h.time} – {h.endTime}</b>
                <span>{h.service} · {h.durationMin} min</span>
              </div>
            </div>
            <dl className="pt-facts pt-ticket-rows">
              <div><span className="pt-summary-icon tone-practitioner" aria-hidden="true"><Icon name="user" size={16} /></span><dt>Practitioner</dt><dd>{h.practitioner}</dd></div>
              <div><span className="pt-summary-icon tone-patient" aria-hidden="true"><Icon name="users" size={16} /></span><dt>Patient</dt><dd>{h.patient}</dd></div>
              <div><span className="pt-summary-icon tone-clinic" aria-hidden="true"><Icon name="hospital" size={16} /></span><dt>Clinic</dt><dd>{h.clinic.name}<span className="muted small">{h.clinic.address}</span></dd></div>
              {h.payment?.status === 'paid' && (
                <div><span className="pt-summary-icon tone-paid" aria-hidden="true"><Icon name="card" size={16} /></span><dt>Deposit paid</dt><dd>{money(h.payment.amount, cur)} · <Link to={`/my/deposit-receipts/${h.payment.id}`}>Receipt</Link></dd></div>
              )}
            </dl>
          </section>
        </div>
        <div className="pt-done-side">
          {forms.length > 0 && (
            <section className="pt-card pt-forms-due" aria-labelledby="forms-due">
              <h2 id="forms-due" className="pt-card-h"><span className="pt-ic amber"><Icon name="clipboard" size={16} /></span>Before your visit</h2>
              <p className="muted small pt-card-sub">Fill in {forms.length === 1 ? 'this form' : 'these forms'} now to save time at the clinic.</p>
              <ul className="pt-rows flat mt-8">
                {forms.map((f) => (
                  <li key={f.id} className="pt-row">
                    <span>{f.title}</span>
                    <Link className="btn sm primary" to={`/my/bookings/${h.id}/forms/${f.id}`}>Fill in</Link>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="pt-card pt-whatnext" aria-labelledby="next-h">
            <h2 id="next-h" className="pt-card-h"><span className="pt-ic teal"><Icon name="listChecks" size={16} /></span>What’s next</h2>
            <div className="pt-next-actions">
              <a className="btn" href={`${BASE}/api/portal/bookings/${h.id}/calendar.ics`}><Icon name="calendar" size={17} />Add to calendar</a>
              <a className="btn" href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${h.clinic.name}, ${h.clinic.address}`)}`} target="_blank" rel="noreferrer">
                <Icon name="mapPin" size={17} />Get directions
              </a>
              {tel && <a className="btn" href={`tel:${tel.replace(/\s+/g, '')}`}><Icon name="phone" size={17} />Call the clinic</a>}
            </div>
            <p className={`pt-change-note ${freeToChange ? '' : 'late'}`}>
              <Icon name="info" size={15} />
              <span>
                {freeToChange
                  ? <>Free to reschedule or cancel until <b>{instantLabel(h.freeUntil, h.clinic.timezone)}</b>, from My bookings.</>
                  : <>It’s less than {h.rules.freeCancellationHours} hours to go. To change it, call the clinic{tel ? <> on <a href={`tel:${tel.replace(/\s+/g, '')}`}>{tel}</a></> : ''}.</>}
              </span>
            </p>
          </section>
          <Link className="btn primary lg block" to="/my">View my bookings</Link>
          <Link className="btn lg block pt-done-again" to={`/book/${h.clinic.slug}`}>Book another visit</Link>
        </div>
      </div>
    </PortalPage>
  );
}

/** The test payment provider's checkout (development only): choose what the provider reports. */
const PAID_NOTICE = {
  paid: 'Payment received. Your receipt is with the bill below.',
  failed: 'The payment didn’t go through. Nothing was taken.',
  pending: 'Your bank is confirming the payment. The bill shows as paid once it’s confirmed.',
};

export function TestGateway() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const { data, error } = usePortal(`/test-gateway/${id}`);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const report = async (outcome) => {
    setBusy(true);
    await api(`/portal/test-gateway/${id}`, { method: 'POST', body: { outcome } }).catch(() => {});
    const bill = data.payment.kind === 'balance';
    const link = /^[\w-]{20,100}$/.exec(params.get('link') ?? '')?.[0]; // paid from a link the clinic sent
    navigate(link ? `/pay/${link}` : data.payment.returnTo ?? `/book/hold/${data.payment.holdId}`, { replace: true, state: bill ? { notice: PAID_NOTICE[outcome] } : undefined });
  };
  return (
    <PortalPage title="Test payment" subtitle="Development only · no money moves">
      <ErrorBox error={error} />
      {!data && !error && <Skeleton kind="detail" />}
      {data && (
        <section className="pt-card">
          <p className="muted small">Paying</p>
          <p className="pt-amount">{money(data.payment.amount, data.payment.currency)}</p>
          <p>{data.payment.merchant} · {data.payment.kind === 'balance' ? 'bill payment' : 'deposit'}</p>
          <div className="pt-stack mt-16">
            <button type="button" className="btn primary block" disabled={busy} onClick={() => report('paid')}>Pay successfully</button>
            <button type="button" className="btn block" disabled={busy} onClick={() => report('failed')}>Decline payment</button>
            <button type="button" className="btn block" disabled={busy} onClick={() => report('pending')}>Leave pending (bank confirming)</button>
          </div>
        </section>
      )}
    </PortalPage>
  );
}
