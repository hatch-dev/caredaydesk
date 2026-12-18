// A02.8 Payments: the online gateway (deposits and bills in the patient portal) and the ways patients pay at the
// clinic. Connecting the gateway takes effect at once; the clinic methods are saved with Save changes.
import { useEffect, useState } from 'react';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { ReadOnlyNote, SaveRow, useSaver } from './SetupKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

export default function SetupPayments() {
  const { user, api } = useClinic();
  const { data, error, reload } = useClinicData('/payments');
  const [d, setD] = useState(null);
  const [on, setOn] = useState([]);
  const [errors, setErrors] = useState({});
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState(null);
  const saver = useSaver();
  useEffect(() => {
    if (data) {
      setD(data);
      setOn(data.methods.filter((m) => m.on).map((m) => m.key));
    }
  }, [data]);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!d) return <Loading />;
  const can = user.canManageSetup;
  const g = d.gateway;

  const toggle = (key) => (e) => {
    saver.clear();
    setErrors({});
    setOn((x) => (e.target.checked ? [...x, key] : x.filter((k) => k !== key)));
  };
  const submit = async (e) => {
    e.preventDefault();
    const r = await saver.run(() => api('/payments', { method: 'PUT', body: { methods: on } }), setErrors);
    if (r) setD(r);
  };
  const link = async (connected) => {
    setLinking(true);
    setLinkError(null);
    try {
      const r = await api('/payments/online', { method: 'PUT', body: { connected } });
      setD((x) => ({ ...x, gateway: r.gateway }));
    } catch (err) {
      setLinkError(err.message);
    } finally {
      setLinking(false);
    }
  };

  return (
    <form onSubmit={submit} noValidate>
      {!can && <ReadOnlyNote />}
      <section className="card setup-form-card" aria-labelledby="online-title">
        <h2 id="online-title">Online payments</h2>
        <p className="muted small">Needed for deposits and paying bills in the patient portal.</p>
        <div className="gateway-row mt-12">
          <div>
            <div className="strong">{g.name}</div>
            <div className="muted small">{g.connected ? 'Connected' : 'Not connected'} · {g.accepts}</div>
            {g.available && <div className="muted small">{g.note}</div>}
          </div>
          {can && (g.connected ? (
            <button type="button" className="btn" disabled={linking} onClick={() => link(false)}>{linking ? 'Disconnecting…' : 'Disconnect'}</button>
          ) : (
            <button type="button" className="btn primary" disabled={linking || !g.available} onClick={() => link(true)}>{linking ? 'Connecting…' : 'Connect'}</button>
          ))}
        </div>
        {!g.available && !g.connected && <p className="muted small mt-8">Online payments aren’t available yet. Patients pay at the clinic for now.</p>}
        {linkError && <p className="alert error mt-8" role="alert">{linkError}</p>}
      </section>

      <section className="card setup-form-card mt-16" aria-labelledby="clinic-pay-title">
        <h2 id="clinic-pay-title">Paid at the clinic</h2>
        <fieldset className="grid" style={{ gap: 10, border: 0, padding: 0, margin: 0 }} aria-describedby={errors.methods ? 'methods-error' : undefined}>
          <legend className="sr-only">Ways to pay at the clinic</legend>
          {d.methods.map((m) => (
            <label key={m.key} className="check">
              <input type="checkbox" checked={on.includes(m.key)} disabled={!can} onChange={toggle(m.key)} />
              <span>{m.label}</span>
            </label>
          ))}
        </fieldset>
        {errors.methods && <p id="methods-error" className="error mt-8">{errors.methods}</p>}
        <p className="muted small mt-12">Currency: {d.currency} (from country).</p>
      </section>

      {can && (
        <div className="card setup-form-card mt-16">
          <p className="muted small">Refunds go back to the original payment method.</p>
          <SaveRow saver={saver} />
        </div>
      )}
    </form>
  );
}
