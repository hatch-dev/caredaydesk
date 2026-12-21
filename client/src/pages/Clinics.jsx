import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { api } from '../api.js';
import { useMeta } from '../meta.jsx';
import { Badge, ErrorBox, Loading, Stat, noLeadingSpace } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { initials } from '../components/AdminLayout.jsx';
import { DraftList } from './Dashboard.jsx';
import { fmtDate, statusLabel } from '../format.js';

const FILTERS = [
  { value: '', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'invite_pending', label: 'Invite pending' },
  { value: 'trial', label: 'Trial' },
  { value: 'past_due', label: 'Past due' },
  { value: 'suspended', label: 'Suspended' },
];

// The owner hasn't set up their account yet (S04 filter).
const invitePending = (c) => c.status !== 'suspended' && c.owner?.status === 'invited';

// S04 Clinics list
export default function Clinics() {
  const meta = useMeta();
  // Set by Clinic Detail after a clinic is deleted.
  const location = useLocation();
  const notice = location.state?.notice;
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [q, setQ] = useState('');
  // The dashboard tiles open the list filtered (?status=invite_pending, ?status=suspended).
  const [status, setStatus] = useState(() => new URLSearchParams(location.search).get('status') ?? '');

  const load = useCallback(() => {
    setError(null);
    api('/clinics').then(setData, setError);
  }, []);
  useEffect(load, [load]);

  const counts = useMemo(() => {
    const c = { '': data?.clinics.length ?? 0 };
    for (const clinic of data?.clinics ?? []) {
      c[clinic.status] = (c[clinic.status] ?? 0) + 1;
      if (invitePending(clinic)) c.invite_pending = (c.invite_pending ?? 0) + 1;
    }
    return c;
  }, [data]);

  const rows = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    return data.clinics.filter(
      (c) => (!status || (status === 'invite_pending' ? invitePending(c) : c.status === status)) && (!needle || `${c.name} ${c.slug} ${c.city}`.toLowerCase().includes(needle)),
    );
  }, [data, q, status]);

  const clearFilters = () => {
    setQ('');
    setStatus('');
  };

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Clinics</h1>
          <p className="sub">Clinic workspaces and subscription status. No routine access to clinical data.</p>
        </div>
        <Link to="/clinics/new" className="btn primary head-btn">
          <Icon name="plus" size={18} strokeWidth={2.2} /> Create clinic
        </Link>
      </div>

      {notice && <div className="alert success mb-16" role="status">{notice}</div>}
      <ErrorBox error={error} onRetry={load} />
      {!data ? (
        !error && <Loading />
      ) : (
        <>
          <div className="stats kpis">
            <Stat icon="building" tone="primary" label="Active" value={data.stats.live} hint={`${data.stats.addedThisMonth} added this month`} />
            <Stat icon="clock" tone="warn" label="On trial" value={data.stats.onTrial} hint={data.stats.trialEndingSoon.count ? `${data.stats.trialEndingSoon.count} ending this week` : 'none ending this week'} />
            <Stat icon="card" tone="danger" label="Past due" value={data.stats.pastDue} hint={data.stats.pastDue ? 'payment needed' : 'all paid up'} />
          </div>

          <div className="clinics-grid">
            <div className="card flush clinics-card">
              <div className="list-toolbar">
                <div className="search-box">
                  <Icon name="search" size={18} />
                  <input
                    type="search"
                    placeholder="Search name, workspace or city"
                    value={q}
                    onChange={(e) => setQ(noLeadingSpace(e.target.value))}
                    aria-label="Search clinics"
                  />
                  {q && (
                    <button type="button" className="search-clear" onClick={() => setQ('')} aria-label="Clear search">
                      <Icon name="close" size={16} />
                    </button>
                  )}
                </div>
                <div className="seg" role="tablist" aria-label="Filter by status">
                  {FILTERS.map((f) => (
                    <button
                      key={f.value}
                      type="button"
                      role="tab"
                      aria-selected={status === f.value}
                      className={status === f.value ? 'on' : ''}
                      onClick={() => setStatus(f.value)}
                    >
                      {f.label}
                      <span className="seg-count">{counts[f.value] ?? 0}</span>
                    </button>
                  ))}
                </div>
              </div>

              {rows.length > 0 && (
                <div className="table-wrap">
                  <table className="table cards clinics-table">
                    <thead>
                      <tr>
                        <th>Clinic</th>
                        <th>Plan</th>
                        <th>Seats</th>
                        <th>Status</th>
                        <th>Renews</th>
                        <th><span className="sr-only">Action</span></th>
                      </tr>
                    </thead>
                    <tbody>
                      {rows.map((c) => (
                        <tr key={c.id}>
                          <td className="cell-main">
                            <div className="clinic-cell">
                              <span className="avatar sm" aria-hidden="true">{initials(c.name)}</span>
                              <div style={{ minWidth: 0 }}>
                                <div className="name">
                                  {c.name}
                                  {c.isPilot && <span className="pilot-tag">Pilot</span>}
                                </div>
                                <div className="meta">
                                  {c.specialties.map((s) => meta.specialtyOf(s).short).join(', ')}
                                  {c.city && ` · ${c.city}`}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td data-label="Plan"><span className="plan-chip">{c.plan.name}</span></td>
                          <td data-label="Seats">
                            <span className="nowrap">{c.seats.used} / {c.seats.total}</span>
                            <div className="mini-progress seats-bar mt-4" aria-hidden="true">
                              <div style={{ width: `${Math.min(100, (c.seats.used / Math.max(1, c.seats.total)) * 100)}%` }} />
                            </div>
                          </td>
                          <td data-label="Status"><Badge tone={c.status}>{statusLabel(c)}</Badge></td>
                          <td className="nowrap" data-label="Renews">{c.status === 'suspended' ? 'None' : fmtDate(c.renewsAt)}</td>
                          <td className="cell-action">
                            <Link className="btn sm manage-btn" to={`/clinics/${c.id}`}>
                              Manage <Icon name="chevron" size={15} />
                            </Link>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {!rows.length &&
                (data.clinics.length ? (
                  <div className="empty-state">
                    <span className="empty-icon" aria-hidden="true"><Icon name="search" size={24} /></span>
                    <b>No clinics match</b>
                    <p>Try a different search or status.</p>
                    <button type="button" className="btn sm mt-12" onClick={clearFilters}>Clear filters</button>
                  </div>
                ) : (
                  <div className="empty-state">
                    <span className="empty-icon" aria-hidden="true"><Icon name="building" size={26} /></span>
                    <b>No clinics yet</b>
                    <p>Clinics you create will show up here.</p>
                    <Link to="/clinics/new" className="btn primary sm mt-12"><Icon name="plus" size={16} /> Create clinic</Link>
                  </div>
                ))}

              {rows.length > 0 && (
                <div className="list-foot">
                  Showing {rows.length} of {data.clinics.length} clinic{data.clinics.length === 1 ? '' : 's'}
                  {(q || status) && (
                    <button type="button" className="auth-link" onClick={clearFilters}>Clear filters</button>
                  )}
                </div>
              )}
            </div>

            <div className="card">
              <div className="card-title-row">
                <span className="card-icon violet" aria-hidden="true"><Icon name="file" size={17} /></span>
                <h2>Setups in progress</h2>
                {data.drafts.length > 0 && <span className="count-pill violet">{data.drafts.length}</span>}
              </div>
              <DraftList drafts={data.drafts} />
              <p className="side-note">
                <Icon name="info" size={15} /> A draft only becomes a workspace when "Create clinic workspace" is pressed on the review step.
              </p>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
