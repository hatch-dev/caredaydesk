import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { fmtNumber } from '../format.js';
import '../styles/platform.css';

const seats = (p) => (p.minPractitioners === p.maxPractitioners ? p.minPractitioners : `${p.minPractitioners}${p.maxPractitioners ? ` to ${p.maxPractitioners}` : '+'}`);
const perMonth = (n) => (n ? <>{fmtNumber(n)} <small>/ month</small></> : <span className="none">Not included</span>);

/** Feature lines that only repeat a number from the limits ("1 staff login", "500 SMS / month") are left out. */
const REPEATS_LIMIT = /\b(sms|whatsapp|staff logins?)\b/i;

function Plan({ plan: p }) {
  const limits = [
    ['Practitioners', seats(p)],
    ['Staff logins', p.staffLoginsIncluded],
    ['Specialty modules', p.specialtyModuleLimit ?? 'Unlimited'],
    ['SMS', perMonth(p.smsPerMonth)],
    ['WhatsApp', perMonth(p.whatsappPerMonth)],
    ['Storage', <>{p.storageGb} <small>GB</small></>],
  ];
  const features = p.features.filter((f) => !REPEATS_LIMIT.test(f));
  return (
    <section className="card flush pa-plan" aria-labelledby={`plan-${p.code}`}>
      <header>
        <span className="pa-plan-icon"><Icon name="layers" size={20} /></span>
        <div className="pa-plan-name">
          <h2 id={`plan-${p.code}`}>{p.name}</h2>
          {p.priceLabel !== p.name && <div className="small muted">{p.priceLabel}</div>}
        </div>
        {!p.available && <span className="badge muted">Not offered</span>}
        <span className="pa-plan-clinics"><b>{fmtNumber(p.clinics)}</b> clinic{p.clinics === 1 ? '' : 's'}</span>
      </header>
      <dl>
        {limits.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
      </dl>
      {features.length > 0 && (
        <ul aria-label={`Included in ${p.name}`}>
          {features.map((f) => <li key={f}><Icon name="check" size={16} strokeWidth={2.4} />{f}</li>)}
        </ul>
      )}
    </section>
  );
}

export default function Plans() {
  const [plans, setPlans] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(() => {
    setError(null);
    // A plan that is no longer offered matters only while a clinic is still on it.
    api('/plans').then((r) => setPlans(r.plans.filter((p) => p.available || p.clinics > 0)), setError);
  }, []);
  useEffect(load, [load]);
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Plans</h1>
          <p className="sub">What each plan includes.</p>
        </div>
      </div>
      <ErrorBox error={error} onRetry={load} />
      {!plans ? (
        !error && <Loading />
      ) : (
        <div className="pa-plans">
          {plans.map((p) => <Plan key={p.code} plan={p} />)}
        </div>
      )}
    </div>
  );
}
