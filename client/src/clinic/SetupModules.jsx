// Clinic setup → Modules: the Lab, Pharmacy and Expenses parts of the workspace, on or off. What was recorded stays.
import { useState } from 'react';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { ReadOnlyNote } from './SetupKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

export default function SetupModules() {
  const { user, api } = useClinic();
  const { data, error, reload } = useClinicData('/modules');
  const [busy, setBusy] = useState(null);
  const [failure, setFailure] = useState(null);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const flip = async (m) => {
    if (m.on && !window.confirm(`Turn off ${m.label}? It leaves everyone’s menu. What was recorded is kept and comes back when you turn it on again.`)) return;
    setBusy(m.key);
    setFailure(null);
    try {
      await api('/modules', { method: 'PUT', body: { [m.key]: !m.on } });
      // The menu is drawn from what is on: load the workspace again.
      window.location.reload();
    } catch (err) {
      setFailure(err);
      setBusy(null);
    }
  };
  return (
    <>
      {!user.canManageSetup && <ReadOnlyNote />}
      <ErrorBox error={failure} />
      <section className="card overview-card" aria-label="Modules">
        <ul className="overview-list op-modules">
          {data.modules.map((m) => {
            const blocked = m.needsRecords && !data.clinicalRecords;
            return (
              <li key={m.key} className="overview-row">
                <div className="overview-text"><h3>{m.label} <span className={`badge ${m.on && !blocked ? 'ok' : 'muted'}`}>{m.on && !blocked ? 'On' : 'Off'}</span></h3><p>{blocked ? 'Needs clinical records, which are off for this clinic.' : m.desc}</p></div>
                {user.canManageSetup && !blocked && <button type="button" className={`btn sm${m.on ? '' : ' primary'}`} disabled={!!busy} onClick={() => flip(m)} aria-label={`Turn ${m.on ? 'off' : 'on'} ${m.label}`}>{busy === m.key ? '…' : m.on ? 'Turn off' : 'Turn on'}</button>}
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}
