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
  depositRefunds: (k) => ({ queue: 'To Refunds, for a manager to approve', auto: 'Back through the gateway at once' })[k],
  noShowGraceMinutes: (m) => (m ? `${m} minutes after the start` : 'From the start time'),
  waitlistOfferMinutes: (m) => (m >= 60 ? `${m / 60} hour${m > 60 ? 's' : ''}` : `${m} minutes`),
};

/** The same sentence patients read before they pay (server: bookingRules.js policyText). */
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
          {pick('depositRefunds', 'Deposit refunds due')}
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
        <div className="card setup-form-card mt-16">
          <p className="muted small">Changes apply to new bookings. Existing ones keep their terms.</p>
          <SaveRow saver={saver} />
        </div>
      )}
    </form>
  );
}
