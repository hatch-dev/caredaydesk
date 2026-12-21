// A practitioner's upcoming appointments, each to move to another practitioner who is free then or to cancel (the
// patient is told). Deactivating them, or a role change that stops them being bookable, waits until the list is empty
// (A03.6, A03.7).
import { useEffect, useState } from 'react';
import { ErrorBox } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';

export default function UpcomingAppointments({ staffId, onCount }) {
  const { api } = useClinic();
  const { data, error, reload, setData } = useClinicData(`/staff/${staffId}/upcoming`);
  const [pick, setPick] = useState({});
  const [busy, setBusy] = useState(null);
  const [failure, setFailure] = useState(null);
  const [done, setDone] = useState('');
  const count = data?.appointments.length;
  useEffect(() => { if (count != null) onCount?.(count); }, [count, onCount]);

  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <p className="muted mt-8">Checking their appointments…</p>;

  const act = async (a, body) => {
    setBusy(a.id);
    setFailure(null);
    try {
      const r = await api(`/staff/${staffId}/upcoming/${a.id}`, { method: 'POST', body });
      setData({ appointments: r.appointments });
      setDone(r.done);
    } catch (err) {
      setFailure(err.fields?.to ?? err.message);
    }
    setBusy(null);
  };

  return (
    <>
      <p aria-live="polite" className="muted mt-8">
        {done && <>{done} </>}
        {count ? `${count} to move or cancel first. Patients are told either way.` : 'None to move.'}
      </p>
      {failure && <div className="alert error mt-8" role="alert">{failure}</div>}
      {count > 0 && (
        <ul className="outside-list upcoming-list">
          {data.appointments.map((a) => {
            const to = pick[a.id] ?? a.alternatives[0]?.id ?? '';
            return (
              <li key={a.id}>
                <span><b>{a.when}</b> · {a.patient} · {a.service}</span>
                <span className="upcoming-actions">
                  {a.alternatives.length ? (
                    <>
                      <label className="sr-only" htmlFor={`move-${a.id}`}>Move {a.patient} to</label>
                      <select id={`move-${a.id}`} className="select sm" value={to} onChange={(e) => setPick({ ...pick, [a.id]: e.target.value })}>
                        {a.alternatives.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                      </select>
                      <button type="button" className="btn sm" disabled={!!busy} onClick={() => act(a, { action: 'move', to })}>Move</button>
                    </>
                  ) : <span className="muted small">No one else is free then</span>}
                  <button type="button" className="btn sm danger-text" disabled={!!busy} onClick={() => act(a, { action: 'cancel' })}>Cancel it</button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
