// The end-of-day summary email, on Clinic setup › Payments: on or off, the hour it goes if nobody has closed the day,
// and which managers get it besides the owner. Saved on its own.
import { useEffect, useState } from 'react';
import { ErrorBox } from '../components/ui.jsx';
import { SaveRow, useSaver } from './SetupKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

export default function SetupDaySummary() {
  const { api } = useClinic();
  const { data, error, reload } = useClinicData('/day-summary');
  const [v, setV] = useState(null);
  const [errors, setErrors] = useState({});
  const saver = useSaver();
  useEffect(() => {
    if (data) setV((x) => x ?? { on: data.on, at: data.at, managers: data.managers.filter((m) => m.on).map((m) => m.id) });
  }, [data]);
  if (error) return <div className="mt-16"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data || !v) return null;
  const set = (k, value) => {
    saver.clear();
    setErrors({});
    setV((x) => ({ ...x, [k]: value }));
  };
  const toggle = (id) => set('managers', v.managers.includes(id) ? v.managers.filter((x) => x !== id) : [...v.managers, id]);
  const submit = async (e) => {
    e.preventDefault();
    await saver.run(() => api('/day-summary', { method: 'PUT', body: v }), setErrors);
  };
  return (
    <form onSubmit={submit} noValidate>
      <section className="card setup-form-card mt-16" aria-labelledby="summary-title">
        <h2 id="summary-title">End-of-day summary</h2>
        <label className="check">
          <input type="checkbox" checked={v.on} onChange={(e) => set('on', e.target.checked)} />
          <span>
            <span className="title">Email the day’s figures</span>
            <span className="desc" style={{ display: 'block' }}>Patients seen, no-shows, cancellations, money collected and refunded, what is unpaid, and the next day’s bookings. No patient names.</span>
          </span>
        </label>
        {v.on && (
          <>
            <div className="form-grid three mt-12">
              <div className="field">
                <label htmlFor="summary-at">If nobody has closed the day, send at</label>
                <select id="summary-at" className="select" value={v.at} onChange={(e) => set('at', e.target.value)}>
                  {data.hours.map((h) => <option key={h} value={h}>{h}</option>)}
                </select>
                {errors.at ? <span className="error">{errors.at}</span> : <span className="hint">Otherwise it goes when the day is closed.</span>}
              </div>
            </div>
            <h3 className="mt-16">Who gets it</h3>
            <div className="chips mt-8" role="group" aria-label="Who gets it">
              {data.owners.map((name) => <span key={name} className="chip on">{name} (owner)</span>)}
              {data.managers.map((m) => (
                <label key={m.id} className={`chip ${v.managers.includes(m.id) ? 'on' : ''}`}>
                  <input type="checkbox" checked={v.managers.includes(m.id)} onChange={() => toggle(m.id)} />{m.name}
                </label>
              ))}
            </div>
          </>
        )}
      </section>
      <SaveRow saver={saver} label="Save summary email" note="One email a day at most." />
    </form>
  );
}
