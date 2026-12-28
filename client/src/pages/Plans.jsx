import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { fmtNumber } from '../format.js';
import '../styles/platform.css';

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
          <p className="sub">What each subscription includes. New clinics can only start on plans that are offered.</p>
        </div>
      </div>
      <ErrorBox error={error} onRetry={load} />
      {!plans ? (
        !error && <Loading />
      ) : (
        <div className="plan-grid pa-plans">
          {plans.map((p) => (
            <div key={p.code} className="card">
              <div className="row">
                <h2>{p.name}</h2>
                <span className="spacer" />
                {!p.available && <span className="badge muted">Not offered</span>}
                <span className="small muted">{p.clinics} clinic{p.clinics === 1 ? '' : 's'}</span>
              </div>
              {p.priceLabel !== p.name && <div className="strong mt-4">{p.priceLabel}</div>}
              <div className="small muted">{p.audience}</div>
              <dl className="kv mt-16" style={{ gridTemplateColumns: '1fr auto' }}>
                <dt>Practitioner seats</dt><dd>{p.minPractitioners === p.maxPractitioners ? p.minPractitioners : `${p.minPractitioners}${p.maxPractitioners ? ` to ${p.maxPractitioners}` : '+'}`}</dd>
                <dt>Staff logins included</dt><dd>{p.staffLoginsIncluded}</dd>
                <dt>Specialty modules</dt><dd>{p.specialtyModuleLimit ?? 'Unlimited'}</dd>
                <dt>SMS / month</dt><dd>{fmtNumber(p.smsPerMonth)}</dd>
                <dt>WhatsApp / month</dt><dd>{fmtNumber(p.whatsappPerMonth)}</dd>
                <dt>Storage</dt><dd>{p.storageGb} GB</dd>
              </dl>
              <ul className="small mt-12" style={{ paddingLeft: 18, margin: '12px 0 0' }}>
                {p.features.map((f) => <li key={f}>{f}</li>)}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
