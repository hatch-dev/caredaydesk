import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.js';
import { Badge, ErrorBox, Loading } from '../components/ui.jsx';
import { Empty, ListTable } from '../clinic/pageKit.jsx';
import { fmtDateTime } from '../format.js';

const TONE = { requested: 'warn', approved: 'ok', denied: 'error', expired: 'muted', revoked: 'muted' };
const LABEL = { requested: 'Waiting for the owner', approved: 'Allowed', denied: 'Declined', expired: 'Time over', revoked: 'Ended by the owner' };

export default function SupportAccess() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(() => {
    setError(null);
    api('/support-access').then((r) => setRows(r.requests), setError);
  }, []);
  useEffect(load, [load]);
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Support access log</h1>
          <p className="sub">Every request to look at a clinic’s setup. The owner allows it for a limited time, view only.</p>
        </div>
      </div>
      <ErrorBox error={error} onRetry={load} />
      {!rows ? (
        !error && <Loading />
      ) : (
        <div className="card flush">
          {rows.length ? (
            <ListTable className="compact">
              <thead><tr><th>Requested</th><th>Clinic</th><th>By</th><th>Reason</th><th>Duration</th><th>Status</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="nowrap">{fmtDateTime(r.createdAt)}</td>
                    <td><Link to={`/clinics/${r.clinicId}`}>{r.clinic}</Link></td>
                    <td>{r.requestedBy ?? '-'}</td>
                    <td>{r.reason}</td>
                    <td>{r.hours} hour{r.hours === 1 ? '' : 's'}</td>
                    <td><Badge tone={TONE[r.status]}>{LABEL[r.status] ?? r.status}</Badge></td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
          ) : (
            <Empty icon="support">No support access requests yet. Request access from a clinic’s page.</Empty>
          )}
        </div>
      )}
    </div>
  );
}
