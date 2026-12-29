// The open tasks of someone who is being deactivated, each to give to someone else or to cancel. Deactivating them
// waits until the list is empty. Shows nothing when they have none.
import { useEffect, useState } from 'react';
import { ErrorBox } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';

export default function OpenTasks({ staffId, onCount }) {
  const { api } = useClinic();
  const { data, error, reload, setData } = useClinicData(`/staff/${staffId}/tasks`);
  const [pick, setPick] = useState({});
  const [busy, setBusy] = useState(null);
  const [failure, setFailure] = useState(null);
  const [done, setDone] = useState('');
  const count = data?.tasks.length;
  useEffect(() => { if (count != null) onCount(count); }, [count, onCount]);

  if (!error && !count && !done) return null;
  const act = async (t, body) => {
    setBusy(t.id);
    setFailure(null);
    try {
      const r = await api(`/staff/${staffId}/tasks/${t.id}`, { method: 'POST', body });
      setData(r);
      setDone(r.done);
    } catch (err) {
      setFailure(err.fields?.to ?? err.message);
    }
    setBusy(null);
  };

  return (
    <section className="card role-card mt-16" aria-labelledby="tasks-title">
      <h2 id="tasks-title">Open tasks</h2>
      <ErrorBox error={error} onRetry={reload} />
      {data && <p aria-live="polite" className="muted mt-8">{done && <>{done} </>}{count ? `${count} to give to someone else or cancel first.` : 'None left.'}</p>}
      {failure && <div className="alert error mt-8" role="alert">{failure}</div>}
      {count > 0 && (
        <ul className="outside-list upcoming-list">
          {data.tasks.map((t) => {
            const people = data.people.filter((p) => p.id !== t.by.id);
            return (
              <li key={t.id}>
                <span className="tk-hand"><b>{t.title}</b><span className="muted small block">{t.repeats ?? t.due} · from {t.by.name}{t.overdue && <> <span className="badge danger">Overdue</span></>}</span></span>
                <span className="upcoming-actions">
                  {people.length ? (
                    <>
                      <label className="sr-only" htmlFor={`give-${t.id}`}>Give {t.title} to</label>
                      <select id={`give-${t.id}`} className="select sm" value={pick[t.id] ?? ''} onChange={(e) => setPick({ ...pick, [t.id]: e.target.value })}>
                        <option value="">Choose someone…</option>
                        {people.map((p) => <option key={p.id} value={p.id}>{p.name}{p.role ? ` · ${p.role}` : ''}</option>)}
                      </select>
                      <button type="button" className="btn sm" disabled={!!busy || !pick[t.id]} onClick={() => act(t, { action: 'give', to: pick[t.id] })}>Give</button>
                    </>
                  ) : <span className="muted small">No one else can take it</span>}
                  <button type="button" className="btn sm danger-text" disabled={!!busy} onClick={() => act(t, { action: 'cancel' })}>{t.repeats ? 'Stop it' : 'Cancel it'}</button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
