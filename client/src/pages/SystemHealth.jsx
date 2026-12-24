import { useCallback, useEffect, useState } from 'react';
import { api } from '../api.js';
import { Badge, ErrorBox, Loading, Stat } from '../components/ui.jsx';
import { Empty, ListTable } from '../clinic/pageKit.jsx';
import { fmtDateTime } from '../format.js';

const size = (n) => (n == null ? '' : n >= 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)} GB` : n >= 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);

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
        <button type="button" className="btn" onClick={load}>Refresh</button>
      </div>
      <ErrorBox error={error} onRetry={load} />
      {!data ? (
        !error && <Loading />
      ) : (
        <>
          <div className="stats health">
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
            {[['SMS', data.sms], ['WhatsApp', data.whatsapp]].map(([label, c]) => (
              <div className="stat" key={label}>
                <div className="label">{label}</div>
                <div className="mt-4"><Badge tone={tone(c.ok)}>{c.mode === 'dev-log' ? 'Not connected' : c.mode}</Badge></div>
                {c.mode === 'dev-log' && <div className="hint mt-4">Written to server/.outbox, not sent</div>}
              </div>
            ))}
            <div className="stat">
              <div className="label">Payments</div>
              <div className="mt-4"><Badge>{data.payments.mode}</Badge></div>
            </div>
            <div className="stat">
              <div className="label">Virus scan of documents</div>
              <div className="mt-4"><Badge tone={tone(data.virusScan.ok)}>{data.virusScan.mode}</Badge></div>
            </div>
          </div>
          <div className="stats">
            <div className="stat">
              <div className="label">Backups</div>
              <div className="mt-4"><Badge tone={tone(data.backups.ok)}>{!data.backups.configured ? 'Not set up' : data.backups.ok ? 'Up to date' : 'Needs attention'}</Badge></div>
              <div className="hint mt-4">
                {!data.backups.configured ? 'See deploy/README.md, Backups'
                  : data.backups.lastAt ? `Last ${fmtDateTime(data.backups.lastAt)}${data.backups.lastOk ? '' : ' (failed)'} · ${size((data.backups.dbBytes ?? 0) + (data.backups.filesBytes ?? 0))}`
                    : data.backups.error}
              </div>
              {data.backups.configured && (
                <div className="hint">{data.backups.restoreTestAt ? `Restore tested ${fmtDateTime(data.backups.restoreTestAt)}${data.backups.restoreTestOk ? '' : ' (failed)'}` : 'Restore not tested yet'}</div>
              )}
            </div>
            <Stat label="Patient documents" value={data.documents.count} hint={data.documents.count ? `${size(data.documents.bytes)}, encrypted` : null} />
            <Stat label="Messages sent (24 h)" value={data.messages24h.sent + data.messages24h.logged} hint={data.messages24h.logged ? `${data.messages24h.logged} in dev log` : null} />
            <Stat label="Failed (24 h)" value={data.messages24h.failed} />
            <Stat label="Admin sessions active" value={data.activeAdminSessions} />
          </div>
          <div className="card flush">
            <div className="card-head"><h2>Recent delivery failures</h2></div>
            {data.recentFailures.length ? (
              <ListTable className="compact">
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
              </ListTable>
            ) : (
              <Empty icon="check">No failures.</Empty>
            )}
          </div>
        </>
      )}
    </div>
  );
}
