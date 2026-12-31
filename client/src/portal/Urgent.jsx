// "Need to be seen today?" (chart 6): what the problem is, how bad the pain is and any danger signs; a danger sign shows
// the emergency number before anything else. Then one of today's emergency times, or ask the clinic to call back and
// follow the request on its own page (no account needed).
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox } from '../components/ui.jsx';
import { CareField, FieldErr, MobileField, money, portal, PortalPage, rememberHold, Skeleton, StepHead, usePatient, usePortal } from './kit.jsx';

const tel = (phone) => `tel:${String(phone ?? '').replace(/[^+0-9]/g, '')}`;

/** On every urgent screen. */
function SafetyLine({ number }) {
  return (
    <p className="pt-emer-warn"><Icon name="alert" size={18} /><span><b>Life-threatening?</b> <a href={tel(number)}>Call {number} now</a>. A clinic is not an emergency department.</span></p>
  );
}

const PAIN_WORD = (n) => (n === 0 ? 'No pain' : n <= 3 ? 'Mild' : n <= 6 ? 'Moderate' : n <= 8 ? 'Severe' : 'Worst possible');

export function UrgentFlow({ slug, clinic, emergency, onRegular }) {
  const { data, error, reload } = usePortal(`/c/${slug}/urgent`);
  const { me } = usePatient();
  const navigate = useNavigate();
  const [step, setStep] = useState('problem'); // problem → danger (a danger sign) → options
  const [v, setV] = useState({ care: '', problem: '', description: '', pain: null, flags: [], name: '', mobile: '' });
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(null);
  useEffect(() => {
    if (me?.signedIn) setV((x) => ({ ...x, name: x.name || me.self?.name || '', mobile: x.mobile || me.account.mobile || '' }));
  }, [me]);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Skeleton kind="form" />;
  const set = (k, val) => {
    setV((x) => ({ ...x, [k]: val }));
    setErrors((e) => (e[k] ? { ...e, [k]: undefined } : e));
  };
  const go = (to) => { setStep(to); setFailure(null); window.scrollTo(0, 0); };
  const next = (e) => {
    e.preventDefault();
    const bad = { ...(data.care.length && !v.care ? { care: 'Choose the kind of care you need' } : {}), ...(v.problem ? {} : { problem: 'Choose what the problem is' }), ...(v.pain == null ? { pain: 'Choose how bad the pain is' } : {}) };
    setErrors(bad);
    if (Object.keys(bad).length) {
      document.getElementById(bad.care ? 'care' : bad.problem ? 'u-problem' : 'u-pain')?.scrollIntoView({ block: 'center' });
      return;
    }
    go(v.flags.length ? 'danger' : 'options');
  };
  const times = data.care.length ? data.care.find((k) => k.key === v.care)?.times ?? [] : data.times;
  // What the clinic reads with the booking.
  const signs = data.flags.filter((f) => v.flags.includes(f.key)).map((f) => f.label);
  const reason = [signs.length > 0 && `Danger signs: ${signs.join('; ')}`, v.problem, `pain ${v.pain}/10`, v.description.trim()].filter(Boolean).join(' · ').slice(0, 1000);
  const book = async (time) => {
    setBusy(time);
    setFailure(null);
    try {
      const r = await portal(`/c/${slug}/holds`, { method: 'POST', body: { serviceId: data.serviceId, practitionerId: 'any', care: v.care || undefined, date: data.today, time, reason } });
      rememberHold(r.hold.id, r.holdToken);
      navigate(`/book/hold/${r.hold.id}`);
    } catch (err) {
      setFailure(err);
      reload();
      setBusy(null);
    }
  };
  const ask = async (e) => {
    e.preventDefault();
    setBusy('call');
    setFailure(null);
    setErrors({});
    try {
      const r = await portal(`/c/${slug}/urgent`, { method: 'POST', body: v });
      navigate(`/book/urgent/${r.token}`);
    } catch (err) {
      setErrors(err.fields ?? {});
      if (err.fields?.care) { reload(); go('problem'); } else if (!err.fields) setFailure(err);
      setBusy(null);
    }
  };

  if (step === 'danger') {
    return (
      <>
        <StepHead eyebrow="Emergency" title={`Call ${data.emergencyNumber} now`} text="What you ticked can be life-threatening. Don’t wait for a clinic visit." />
        <section className="pt-card pt-emer pt-danger" role="alert">
          <ul className="pt-danger-list">{data.flags.filter((f) => v.flags.includes(f.key)).map((f) => <li key={f.key}><Icon name="alert" size={16} />{f.label}</li>)}</ul>
          <a className="btn lg block pt-emergency-btn" href={tel(data.emergencyNumber)}><Icon name="phone" size={18} />Call {data.emergencyNumber}</a>
          <button type="button" className="btn lg block" onClick={() => go('options')}>It isn’t life-threatening: continue</button>
          <button type="button" className="linklike" onClick={() => go('problem')}>Back to the questions</button>
        </section>
      </>
    );
  }
  if (step === 'options') {
    return (
      <>
        <StepHead eyebrow="Emergency booking" title={times.length ? 'Choose a time today' : 'No emergency time left today'} text={times.length ? 'Pick an emergency time, or ask the clinic to call you.' : 'Ask the clinic to call you, or look at the next days.'} />
        <section className="pt-card pt-emer">
          <SafetyLine number={data.emergencyNumber} />
          {times.length > 0 && (
            <div className="pt-time-grid" role="group" aria-label="Emergency times today">
              {times.map((t) => <button key={t} type="button" className="pt-time" disabled={!!busy} onClick={() => book(t)}>{t}</button>)}
            </div>
          )}
          <Link className="btn pt-icon-btn" to={`/book/${slug}/${data.serviceId}/time?with=any${v.care ? `&care=${encodeURIComponent(v.care)}` : ''}&need=${encodeURIComponent(reason)}`}><Icon name="calendar" size={16} />Emergency times on other days</Link>
          {failure && <p className="alert error" role="alert">{failure.message}</p>}
        </section>
        <form className="pt-card mt-16" onSubmit={ask} noValidate>
          <h2 className="pt-card-h"><span className="pt-ic teal"><Icon name="phone" size={16} /></span>Ask the clinic to call you</h2>
          <p className="muted small pt-card-sub">{clinic.name} calls you back {data.callback}.</p>
          <div className="pt-form mt-12">
            <div className="field">
              <label htmlFor="u-name">Your name <span className="req" aria-hidden="true">*</span></label>
              <input id="u-name" className="input" autoComplete="name" maxLength={80} value={v.name} onChange={(e) => set('name', e.target.value)} aria-invalid={!!errors.name} />
              <FieldErr msg={errors.name} />
            </div>
            <MobileField id="u-mobile" required country={clinic.country} value={v.mobile} error={errors.mobile} onChange={(m) => set('mobile', m)} />
            <button className="btn primary lg block" disabled={!!busy}>{busy === 'call' ? 'Sending…' : 'Ask for a call'}</button>
          </div>
        </form>
        <p className="pt-center mt-16"><button type="button" className="linklike" onClick={() => go('problem')}>Change your answers</button></p>
      </>
    );
  }
  return (
    <>
      <StepHead eyebrow="Emergency booking" title="What’s the problem?" text="For pain, swelling, bleeding or an injury that can’t wait. Answer these, then pick a time today or ask for a call." />
      <form className="pt-card pt-emer" onSubmit={next} noValidate>
        <SafetyLine number={data.emergencyNumber} />
        <dl className="pt-emer-facts">
          <div><span className="pt-emer-fact-ic" aria-hidden="true"><Icon name="calendarCheck" size={18} /></span><dt>Emergency times</dt><dd>{emergency.times}</dd></div>
          {emergency.price != null && <div><span className="pt-emer-fact-ic" aria-hidden="true"><Icon name="card" size={18} /></span><dt>Fee</dt><dd>{money(emergency.price, clinic.currency)}</dd></div>}
        </dl>
        <CareField options={data.care} value={v.care} onChange={(x) => set('care', x)} error={errors.care} />
        <fieldset id="u-problem" className="field plain-fieldset">
          <legend className="field-legend">Problem <span className="req" aria-hidden="true">*</span></legend>
          <div className="chips pt-problems">
            {data.problems.map((p) => <label key={p} className={`chip ${v.problem === p ? 'on' : ''}`}><input type="radio" name="problem" checked={v.problem === p} onChange={() => set('problem', p)} />{p}</label>)}
          </div>
          <FieldErr msg={errors.problem} />
        </fieldset>
        <div className="field">
          <label htmlFor="u-desc">Describe it <span className="opt">Optional</span></label>
          <textarea id="u-desc" className="input" rows={3} maxLength={500} placeholder="e.g. severe toothache since last night, swollen cheek" value={v.description} onChange={(e) => set('description', e.target.value)} />
        </div>
        <fieldset id="u-pain" className="field plain-fieldset">
          <legend className="field-legend">Pain now <span className="req" aria-hidden="true">*</span>{v.pain != null && <span className="muted"> · {v.pain}/10, {PAIN_WORD(v.pain).toLowerCase()}</span>}</legend>
          <div className="pt-pain" role="radiogroup" aria-label="Pain from 0 (none) to 10 (worst)">
            {Array.from({ length: 11 }, (_, n) => (
              <button key={n} type="button" role="radio" aria-checked={v.pain === n} aria-label={`${n}, ${PAIN_WORD(n)}`} className={`${n >= 7 ? 'high' : n >= 4 ? 'mid' : ''}${v.pain === n ? ' on' : ''}`} onClick={() => set('pain', n)}>{n}</button>
            ))}
          </div>
          <p className="pt-pain-ends" aria-hidden="true"><span>No pain</span><span>Worst possible</span></p>
          <FieldErr msg={errors.pain} />
        </fieldset>
        <fieldset className="field plain-fieldset">
          <legend className="field-legend">Is any of this happening? <span className="muted">Tick all that apply</span></legend>
          <div className="pt-checks pt-flags">
            {data.flags.map((f) => (
              <label key={f.key} className="pt-check">
                <input type="checkbox" checked={v.flags.includes(f.key)} onChange={(e) => set('flags', e.target.checked ? [...v.flags, f.key] : v.flags.filter((x) => x !== f.key))} />
                <span>{f.label}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <button className="btn lg block pt-emergency-btn">Continue<Icon name="arrow" size={18} /></button>
      </form>
      <div className="pt-skip-cta">
        <span className="pt-skip-ic" aria-hidden="true"><Icon name="calendarCheck" size={22} /></span>
        <span className="pt-skip-text"><b>Not an emergency?</b><span>Book a check-up, treatment or other planned visit instead.</span></span>
        <button type="button" className="btn pt-skip-btn" onClick={onRegular}>Book a regular visit<Icon name="arrow" size={16} /></button>
      </div>
    </>
  );
}

const STATUS = {
  waiting: ['clock', 'amber', 'The clinic will call you'],
  called: ['phone', 'teal', 'The clinic called you'],
  booked: ['check', 'teal', 'You’re booked'],
  emergency: ['siren', 'red', 'Go to an emergency department'],
  closed: ['check', 'blue', 'This request is closed'],
};

/** The request's own page: updates by itself while the patient waits. */
export function UrgentStatus() {
  const { token } = useParams();
  const { data: r, error, reload } = usePortal(`/urgent/${token}`);
  const open = r && ['waiting', 'called'].includes(r.status);
  useEffect(() => {
    if (!open) return undefined;
    const t = setInterval(reload, 30_000);
    return () => clearInterval(t);
  }, [open, reload]);
  const [icon, tone, title] = STATUS[r?.status] ?? STATUS.waiting;
  return (
    <PortalPage title="Your urgent request" subtitle={r?.clinic.name ?? '\u00a0'} back={r ? `/book/${r.clinic.slug}` : null}>
      <ErrorBox error={error} onRetry={reload} />
      {!r && !error && <Skeleton kind="detail" />}
      {r && (
        <div className="pt-cols">
        <section className="pt-card pt-emer" aria-live="polite">
          <SafetyLine number={r.emergencyNumber} />
          <div className="pt-emer-head">
            <span className={`pt-tile ${tone}`} aria-hidden="true"><Icon name={icon} size={24} /></span>
            <div>
              <h2 className="pt-emer-title">{title}</h2>
              <p className="muted small">
                {r.status === 'waiting' && (r.late ? `Sorry for the wait. We have asked the clinic to call ${r.mobile}. You can also call them.` : `On ${r.mobile}, ${r.callBy}.`)}
                {r.status === 'called' && 'They will book you in, or tell you what to do next.'}
                {r.status === 'booked' && (r.booking ? `${r.booking.when} with ${r.booking.practitioner}.` : 'Call the clinic for the time.')}
                {r.status === 'emergency' && `The clinic asked you to go to an emergency department. If it gets worse, call ${r.emergencyNumber}.`}
                {r.status === 'closed' && 'Still need help? Call the clinic or ask again.'}
              </p>
            </div>
          </div>
          <dl className="pt-facts">
            <div><dt>Problem</dt><dd>{r.problem} · pain {r.pain}/10</dd></div>
            <div><dt>Asked</dt><dd>{r.askedAt}</dd></div>
          </dl>
        </section>
        {r.clinic.phone && <div className="pt-side"><a className="btn primary lg block" href={tel(r.clinic.phone)}><Icon name="phone" size={18} />Call the clinic</a></div>}
        </div>
      )}
    </PortalPage>
  );
}
