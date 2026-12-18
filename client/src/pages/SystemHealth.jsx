import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Badge, ErrorBox, Loading, Stat } from '../components/ui.jsx';
import { fmtDateTime } from '../format.js';

export default function SystemHealth() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(() => {
    setError(null);
    api('/system-health').then(setData, setError);
  }, []);
  useEffect(load, [load]);

  const tone = (ok) => (ok === true ? 'ok' : ok === false ? 'error' : 'muted');
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>System health</h1>
          <p className="sub">Platform services and message delivery. No clinical data.</p>
        </div>
        <button className="btn" onClick={load}>Refresh</button>
      </div>
      <ErrorBox error={error} onRetry={load} />
      {!data ? (
        !error && <Loading />
      ) : (
        <>
          <div className="stats">
            <div className="stat">
              <div className="label">Database</div>
              <div className="row mt-4"><Badge tone="ok">Up</Badge><span className="small muted">{data.database.latencyMs} ms</span></div>
              <div className="hint mt-4">{data.database.version}</div>
            </div>
            <div className="stat">
              <div className="label">Email</div>
              <div className="mt-4"><Badge tone={tone(data.email.ok)}>{data.email.mode}</Badge></div>
              <div className="hint mt-4">{data.email.mode === 'dev-log' ? 'Written to server/.outbox' : 'SMTP'}</div>
            </div>
            <div className="stat">
              <div className="label">SMS</div>
              <div className="mt-4"><Badge tone={tone(data.sms.ok)}>{data.sms.mode}</Badge></div>
            </div>
            <div className="stat">
              <div className="label">Payments</div>
              <div className="mt-4"><Badge>{data.payments.mode}</Badge></div>
            </div>
            <Stat label="Admin sessions active" value={data.activeAdminSessions} />
          </div>
          <div className="stats">
            <Stat label="Messages sent (24 h)" value={data.messages24h.sent + data.messages24h.logged} hint={data.messages24h.logged ? `${data.messages24h.logged} in dev log` : null} />
            <Stat label="Failed (24 h)" value={data.messages24h.failed} />
          </div>
          <div className="card flush">
            <div className="card-head"><h2>Recent delivery failures</h2></div>
            {data.recentFailures.length ? (
              <table className="table">
                <thead><tr><th>When</th><th>Clinic</th><th>Channel</th><th>To</th><th>Error</th></tr></thead>
                <tbody>
                  {data.recentFailures.map((f) => (
                    <tr key={f.id}>
                      <td className="nowrap">{fmtDateTime(f.createdAt)}</td>
                      <td>{f.clinic ?? 'Platform'}</td>
                      <td>{f.channel}</td>
                      <td>{f.recipient}</td>
                      <td className="small error-text">{f.error}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="empty">No failures.</div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
