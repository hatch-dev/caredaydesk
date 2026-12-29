// Clinic setup → Modules: the Lab, Pharmacy and Expenses parts of the workspace, on or off. What was recorded stays.
import { useState } from 'react';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { ReadOnlyNote } from './SetupKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

/** Staff attendance, on or off, and when someone counts as late. */
function AttendanceRow() {
  const { user, api } = useClinic();
  const { data, error, reload } = useClinicData('/attendance/settings');
  const [minutes, setMinutes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState(null);
  if (error) return <li className="overview-row"><ErrorBox error={error} onRetry={reload} /></li>;
  if (!data) return null;
  const value = minutes ?? String(data.graceMinutes);
  const save = async (body) => {
    setBusy(true);
    setSaid(null);
    try {
      await api('/attendance/settings', { method: 'PUT', body });
      if (body.on !== undefined) { window.location.reload(); return; }
      await reload();
      setMinutes(null);
      setSaid({ ok: true, text: 'Saved.' });
    } catch (err) {
      setSaid({ text: err.fields?.graceMinutes ?? err.message });
    }
    setBusy(false);
  };
  const flip = () => {
    if (data.on && !window.confirm('Turn off Attendance? Nobody can check in or out while it is off. What was recorded is kept.')) return;
    save({ on: !data.on });
  };
  return (
    <li className="overview-row at-setup">
      <div className="overview-text">
        <h3>Attendance <span className={`badge ${data.on ? 'ok' : 'muted'}`}>{data.on ? 'On' : 'Off'}</span></h3>
        <p>Staff check in and out of work. {data.on ? 'Set each person’s hours in Staff & roles.' : 'Set staff hours in Staff & roles after turning it on; until then everyone is expected for the clinic’s opening hours. Late and absent count from the next day.'}</p>
        {data.on && user.canManageSetup && (
          <form className="at-grace" onSubmit={(e) => { e.preventDefault(); save({ graceMinutes: value }); }}>
            <label htmlFor="at-grace">Late after</label>
            <input id="at-grace" type="number" min="0" max="120" className="input" value={value} onChange={(e) => { setMinutes(e.target.value); setSaid(null); }} />
            <span>minutes</span>
            {minutes !== null && minutes !== String(data.graceMinutes) && <button type="submit" className="btn sm primary" disabled={busy}>Save</button>}
          </form>
        )}
        {data.on && user.canManageSetup && (
          <div className="at-net">
            <b>Clinic internet</b>
            <p>{data.networks.length ? 'Check-ins from any other connection are marked, never blocked.' : 'Save it at the clinic, on its own internet. Check-ins from any other connection are then marked, never blocked.'}</p>
            {data.networks.length > 0 && (
              <ul aria-label="Clinic internet">
                {data.networks.map((n) => <li key={n}><span>{n}{n === data.here && <span className="muted"> · you are on it now</span>}</span><button type="button" className="linklike" disabled={busy} aria-label={`Remove ${n}`} onClick={() => save({ removeNetwork: n })}>Remove</button></li>)}
              </ul>
            )}
            {data.here && !data.networks.includes(data.here) && <button type="button" className="btn sm" disabled={busy} onClick={() => save({ addNetwork: true })}>{data.networks.length ? 'Add this connection' : 'Save this connection'} ({data.here})</button>}
          </div>
        )}
        {said && <p className={said.ok ? 'small' : 'error small'} role="status">{said.text}</p>}
      </div>
      {user.canManageSetup && <button type="button" className={`btn sm${data.on ? '' : ' primary'}`} disabled={busy} onClick={flip} aria-label={`Turn ${data.on ? 'off' : 'on'} Attendance`}>{data.on ? 'Turn off' : 'Turn on'}</button>}
    </li>
  );
}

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
          {!user.support && <AttendanceRow />}
        </ul>
      </section>
    </>
  );
}
