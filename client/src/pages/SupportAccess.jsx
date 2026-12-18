import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.js';
import { Badge, ErrorBox, Loading } from '../components/ui.jsx';
import { fmtDateTime } from '../format.js';

const TONE = { requested: 'warn', approved: 'ok', denied: 'error', expired: 'muted', revoked: 'muted' };

export default function SupportAccess() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    api('/support-access').then((r) => setRows(r.requests), setError);
  }, []);
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Support access log</h1>
          <p className="sub">Every request to see inside a clinic workspace. Owners approve for a limited time; clinics see the same log (A05).</p>
        </div>
      </div>
      <ErrorBox error={error} />
      {!rows ? (
        !error && <Loading />
      ) : (
        <div className="card flush">
          {rows.length ? (
            <table className="table">
              <thead><tr><th>Requested</th><th>Clinic</th><th>By</th><th>Reason</th><th>Duration</th><th>Status</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="nowrap">{fmtDateTime(r.createdAt)}</td>
                    <td><Link to={`/clinics/${r.clinicId}`}>{r.clinic}</Link></td>
                    <td>{r.requestedBy ?? '-'}</td>
                    <td>{r.reason}</td>
                    <td>{r.hours} h</td>
                    <td><Badge tone={TONE[r.status]}>{r.status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="empty">No support access requests yet. Request access from a clinic's page.</div>
          )}
        </div>
      )}
    </div>
  );
}
