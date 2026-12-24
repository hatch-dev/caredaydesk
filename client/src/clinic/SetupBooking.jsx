// A02.6 Booking rules: notice, how far ahead, the checkout hold, one deposit rule for the clinic, the cancel and
// reschedule policy, and the waiting list. Changes apply to new bookings; existing ones keep their terms.
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { useClinicMeta } from './ClinicLayout.jsx';
import { ReadOnlyNote, SaveRow, useSaver } from './SetupKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const hoursLabel = (h) => (h >= 24 && h % 24 === 0 ? plural(h / 24, 'day') : plural(h, 'hour'));
const LABEL = {
  minNoticeHours: (h) => (h ? hoursLabel(h) : 'No minimum'),
  maxDaysAhead: (d) => `${d} days ahead`,
  checkoutHoldMinutes: (m) => `${m} minutes`,
  freeCancellationHours: (h) => (h ? `${hoursLabel(h)} before` : 'Any time before'),
  lateCancel: (k) => ({ keep: 'Keep deposit', refund: 'Refund deposit', charge: 'Keep deposit, charge no-shows in full' })[k],
  rescheduleLimit: (n) => (n ? `${n} free, before cutoff` : 'Not online: call the clinic'),
  noShowGraceMinutes: (m) => (m ? `${m} minutes after the start` : 'From the start time'),
  waitlistOfferMinutes: (m) => (m >= 60 ? `${m / 60} hour${m > 60 ? 's' : ''}` : `${m} minutes`),
};

/** The same sentence patients read before they pay (server: bookingRules.js policyText). */
const minutesText = (m) => (m < 60 ? `${m} minutes` : m === 60 ? '1 hour' : `${m / 60} hours`);

function policyOf(v) {
  const free = v.freeCancellationHours;
  const n = Number(v.rescheduleLimit);
  const moves = !n ? 'To move a booking, call the clinic.' : `You can move a booking online ${n === 1 ? 'once' : `up to ${n} times`}${free ? ', until then' : ''}.`;
  const missed = v.lateCancel === 'refund' ? 'If you miss the visit, any deposit is still refunded.'
    : v.lateCancel === 'charge' ? 'If you miss the visit, the full price is charged (any deposit counts towards it).'
      : 'If you miss the visit, any deposit is kept.';
  if (!free) return `Free cancellation any time before the visit. ${moves} ${missed}`;
  const after = v.lateCancel === 'refund' ? 'After that, any deposit is still refunded.'
    : v.lateCancel === 'charge' ? 'After that, or if you miss the visit, the full price is charged (any deposit counts towards it).'
      : 'After that, or if you miss the visit, any deposit is kept.';
  return `Free cancellation up to ${hoursLabel(free)} before. ${after} ${moves}`;
}

function Choice({ id, label, value, options, onChange, hint, disabled, error }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select id={id} className="select" value={value} disabled={disabled} onChange={(e) => onChange(/^\d+$/.test(e.target.value) ? Number(e.target.value) : e.target.value)}>
        {options.map((o) => <option key={o} value={o}>{LABEL[id](o)}</option>)}
      </select>
      {error ? <span className="error">{error}</span> : hint && <span className="hint">{hint}</span>}
    </div>
  );
}

export default function SetupBooking() {
  const { user, api, to } = useClinic();
  const meta = useClinicMeta();
  const { data, error, reload } = useClinicData('/booking-rules');
  const [v, setV] = useState(null);
  const [errors, setErrors] = useState({});
  const saver = useSaver();
  useEffect(() => {
    if (data) setV({ ...data.rules, depositValue: data.rules.depositValue ?? '' });
  }, [data]);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data || !v) return <Loading />;
  const can = user.canManageSetup;
  const set = (k) => (value) => {
    saver.clear();
    setErrors((e) => ({ ...e, [k]: undefined }));
    setV((x) => ({ ...x, [k]: value }));
  };
  const submit = async (e) => {
    e.preventDefault();
    const body = { ...v, depositValue: v.depositMode === 'none' || v.depositValue === '' ? null : Number(v.depositValue) };
    delete body.policy;
    await saver.run(() => api('/booking-rules', { method: 'PUT', body }), setErrors);
  };
  const o = data.options;
  const pick = (id, label, hint) => <Choice id={id} label={label} value={v[id]} options={o[id]} onChange={set(id)} hint={hint} disabled={!can} error={errors[id]} />;

  return (
    <>
    <form onSubmit={submit} noValidate>
      {!can && <ReadOnlyNote />}
      <section className="card setup-form-card" aria-labelledby="online-title">
        <h2 id="online-title">Online booking</h2>
        <div className="form-grid three">
          {pick('minNoticeHours', 'Minimum notice')}
          {pick('maxDaysAhead', 'Book up to')}
          {pick('checkoutHoldMinutes', 'Slot hold at checkout', 'Released if payment fails or time runs out.')}
        </div>
      </section>

      <section className="card setup-form-card mt-16" aria-labelledby="deposit-title">
        <h2 id="deposit-title">Deposit for online bookings</h2>
        <div className="form-grid three">
          <div className="field">
            <label htmlFor="depositMode">Ask for</label>
            <select id="depositMode" className="select" value={v.depositMode} disabled={!can} onChange={(e) => set('depositMode')(e.target.value)}>
              <option value="none">No deposit</option>
              <option value="fixed">A fixed amount</option>
              <option value="percent">A percentage of the price</option>
            </select>
          </div>
          {v.depositMode !== 'none' && (
            <div className="field">
              <label htmlFor="depositValue">{v.depositMode === 'percent' ? 'Percentage' : 'Amount'}</label>
              <div className={`input-suffix ${errors.depositValue ? 'bad' : ''}`}>
                {v.depositMode === 'fixed' && <span className="input-before">{meta.currency.symbol}</span>}
                <input id="depositValue" inputMode="decimal" value={v.depositValue} disabled={!can} onChange={(e) => set('depositValue')(e.target.value.replace(/[^0-9.]/g, ''))} />
                {v.depositMode === 'percent' && <span>%</span>}
              </div>
              {errors.depositValue && <span className="error">{errors.depositValue}</span>}
            </div>
          )}
        </div>
        {!data.rules.online && <p className="alert warn mt-8">Deposits are taken only once online payments are connected in <Link to={to('setup/payments')}>Payments</Link>.</p>}
        <p className="muted small mt-8">One rule for the whole clinic. Patients pay it at the deposit step and it is taken off the final bill. A service with its own deposit (in Services &amp; prices) uses that instead.</p>
      </section>

      <section className="card setup-form-card mt-16" aria-labelledby="cancel-title">
        <h2 id="cancel-title">Cancel and reschedule</h2>
        <div className="form-grid three">
          {pick('freeCancellationHours', 'Free cancel until')}
          {pick('lateCancel', 'Late cancel or no-show')}
          {pick('rescheduleLimit', 'Patient reschedules')}
          {pick('noShowGraceMinutes', 'Mark no-show')}
        </div>
      </section>

      <section className="card setup-form-card mt-16" aria-labelledby="wl-title">
        <h2 id="wl-title">Waiting list</h2>
        <label className="check">
          <input type="checkbox" checked={!!v.waitlist} disabled={!can} onChange={(e) => set('waitlist')(e.target.checked)} />
          <span>
            <span className="title">Offer freed slots to patients on the waiting list</span>
            <span className="desc" style={{ display: 'block' }}>Patients can join it when no time works for them.</span>
          </span>
        </label>
        {v.waitlist && <div className="form-grid three mt-12">{pick('waitlistOfferMinutes', 'Offer held for', 'The first to book it in this time gets it')}</div>}
      </section>

      <p className="card setup-form-card mt-16 policy-preview">
        Patients see this policy before they pay: <i>“{policyOf(v)}”</i>
      </p>

      {can && (
        <SaveRow saver={saver} note="Changes apply to new bookings. Existing ones keep their terms." />
      )}
    </form>
    <SpecialBookings can={can} />
    </>
  );
}

const DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
const priceIn = (p) => (p == null ? '' : String(p));
const priceOut = (p) => (p === '' ? null : Number(p));

/** Emergency booking (its own times, kept from regular bookings) and "Others". Saved on their own. */
function SpecialBookings({ can }) {
  const { api } = useClinic();
  const meta = useClinicMeta();
  const { data, error, reload } = useClinicData('/special-bookings');
  const [v, setV] = useState(null);
  const [errors, setErrors] = useState({});
  const saver = useSaver();
  useEffect(() => {
    if (data) setV({ emergency: { ...data.emergency, price: priceIn(data.emergency.price) }, other: { ...data.other, price: priceIn(data.other.price) } });
  }, [data]);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data || !v) return null;
  const set = (kind, k) => (value) => {
    saver.clear();
    setErrors({});
    setV((x) => ({ ...x, [kind]: { ...x[kind], [k]: value } }));
  };
  const wins = v.emergency.windows;
  const setWin = (i, k, value) => set('emergency', 'windows')(wins.map((w, j) => (j === i ? { ...w, [k]: value } : w)));
  const who = v.emergency.practitionerIds;
  const toggleWho = (id) => set('emergency', 'practitionerIds')(who.includes(id) ? who.filter((x) => x !== id) : [...who, id]);
  const toggleDay = (i, d) => setWin(i, 'days', wins[i].days.includes(d) ? wins[i].days.filter((x) => x !== d) : [...wins[i].days, d]);
  const submit = async (e) => {
    e.preventDefault();
    await saver.run(
      () => api('/special-bookings', { method: 'PUT', body: { emergency: { ...v.emergency, price: priceOut(v.emergency.price) }, other: { ...v.other, price: priceOut(v.other.price) } } }),
      setErrors,
    );
  };
  const visit = (kind) => (
    <div className="form-grid three mt-12">
      <div className="field">
        <label htmlFor={`${kind}-length`}>Visit length</label>
        <select id={`${kind}-length`} className="select" value={v[kind].durationMin} disabled={!can} onChange={(e) => set(kind, 'durationMin')(Number(e.target.value))}>
          {data.durations.map((d) => <option key={d} value={d}>{d} min</option>)}
        </select>
        {errors[`${kind}.durationMin`] && <span className="error">{errors[`${kind}.durationMin`]}</span>}
      </div>
      <div className="field">
        <label htmlFor={`${kind}-price`}>Fee <span className="opt">Optional</span></label>
        <div className={`input-suffix ${errors[`${kind}.price`] ? 'bad' : ''}`}>
          <span className="input-before">{meta.currency.symbol}</span>
          <input id={`${kind}-price`} inputMode="decimal" value={v[kind].price} disabled={!can} onChange={(e) => set(kind, 'price')(e.target.value.replace(/[^0-9.]/g, ''))} />
        </div>
        {errors[`${kind}.price`] && <span className="error">{errors[`${kind}.price`]}</span>}
      </div>
    </div>
  );
  return (
    <form onSubmit={submit} noValidate>
      <section className="card setup-form-card mt-16" aria-labelledby="emergency-title">
        <h2 id="emergency-title">Emergency booking</h2>
        <label className="check">
          <input type="checkbox" checked={v.emergency.enabled} disabled={!can} onChange={(e) => {
            set('emergency', 'enabled')(e.target.checked);
            if (e.target.checked && !wins.length) setV((x) => ({ ...x, emergency: { ...x.emergency, enabled: true, windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'], from: '13:00', to: '14:00' }] } }));
          }} />
          <span>
            <span className="title">Take emergency bookings online</span>
            <span className="desc" style={{ display: 'block' }}>Patients choose a regular or an emergency booking. Emergency visits go in the times below, which are kept free of regular bookings. Patients can also ask you to call them back.</span>
          </span>
        </label>
        {v.emergency.enabled && (
          <>
            {visit('emergency')}
            <h3 className="mt-16">Emergency times</h3>
            {wins.map((w, i) => (
              <div key={i} className="mt-8">
                <div className="row wrap">
                  <div className="chips" role="group" aria-label={`Emergency time ${i + 1}: days`}>
                    {DAYS.map(([d, label]) => (
                      <label key={d} className={`chip ${w.days.includes(d) ? 'on' : ''}`}>
                        <input type="checkbox" checked={w.days.includes(d)} disabled={!can} onChange={() => toggleDay(i, d)} />{label}
                      </label>
                    ))}
                  </div>
                  <input type="time" step={300} className="input" style={{ width: 'auto' }} aria-label={`Emergency time ${i + 1}: from`} value={w.from} disabled={!can} onChange={(e) => setWin(i, 'from', e.target.value)} />
                  <span>to</span>
                  <input type="time" step={300} className="input" style={{ width: 'auto' }} aria-label={`Emergency time ${i + 1}: to`} value={w.to} disabled={!can} onChange={(e) => setWin(i, 'to', e.target.value)} />
                  {can && <button type="button" className="btn sm" onClick={() => set('emergency', 'windows')(wins.filter((_, j) => j !== i))}>Remove</button>}
                </div>
                {errors[`emergency.windows.${i}`] && <span className="error">{errors[`emergency.windows.${i}`]}</span>}
              </div>
            ))}
            <div className="form-grid three mt-12">
              <div className="field">
                <label htmlFor="emergency-release">Unused times open to regular bookings</label>
                <select id="emergency-release" className="select" value={v.emergency.releaseMinutes} disabled={!can} onChange={(e) => set('emergency', 'releaseMinutes')(Number(e.target.value))}>
                  {data.releaseOptions.map((m) => <option key={m} value={m}>{m === 0 ? 'Never' : `${minutesText(m)} before`}</option>)}
                </select>
              </div>
              <div className="field">
                <label htmlFor="emergency-callback">Call patients back within</label>
                <select id="emergency-callback" className="select" value={v.emergency.callbackMinutes} disabled={!can} onChange={(e) => set('emergency', 'callbackMinutes')(Number(e.target.value))}>
                  {data.callbackOptions.map((m) => <option key={m} value={m}>{minutesText(m)}</option>)}
                </select>
              </div>
            </div>
            {errors['emergency.windows'] && <p className="error mt-8">{errors['emergency.windows']}</p>}
            {can && wins.length < 6 && (
              <button type="button" className="btn sm mt-8" onClick={() => set('emergency', 'windows')([...wins, { days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '18:00', to: '19:00' }])}>+ Add a time</button>
            )}
            <p className="muted small mt-8">Bookable on any day the practitioner works, even when these times fall in a break in their hours (not on leave or clinic holidays). No minimum notice and no deposit; the patient says what’s wrong when they book.</p>
            {data.practitioners.length > 1 && (
              <>
                <h3 className="mt-16">Who takes emergency visits</h3>
                <div className="chips mt-8" role="group" aria-label="Who takes emergency visits">
                  {data.practitioners.map((p) => (
                    <label key={p.id} className={`chip ${who.includes(p.id) ? 'on' : ''}`}>
                      <input type="checkbox" checked={who.includes(p.id)} disabled={!can} onChange={() => toggleWho(p.id)} />{p.name}
                    </label>
                  ))}
                </div>
                {errors['emergency.practitionerIds'] && <span className="error">{errors['emergency.practitionerIds']}</span>}
                <p className="muted small mt-8">With everyone ticked, practitioners who join later take emergency visits too.</p>
              </>
            )}
          </>
        )}
      </section>

      <section className="card setup-form-card mt-16" aria-labelledby="other-title">
        <h2 id="other-title">Others</h2>
        <label className="check">
          <input type="checkbox" checked={v.other.enabled} disabled={!can} onChange={(e) => set('other', 'enabled')(e.target.checked)} />
          <span>
            <span className="title">Offer “Others” at the end of the services</span>
            <span className="desc" style={{ display: 'block' }}>For patients who don’t find their service. They write the one they want, and any practitioner can see them.</span>
          </span>
        </label>
        {v.other.enabled && visit('other')}
      </section>

      {can && (
        <SaveRow saver={saver} label="Save emergency and Others" note="Changes apply to new bookings." />
      )}
    </form>
  );
}
