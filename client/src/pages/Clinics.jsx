import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { api } from '../api.js';
import { useMeta } from '../meta.jsx';
import { Badge, ErrorBox, Loading, Stat, noLeadingSpace } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { initials } from '../components/AdminLayout.jsx';
import { DraftList } from './Dashboard.jsx';
import { fmtAgo, fmtBytes, fmtDate, fmtDateTime, fmtNumber, statusLabel } from '../format.js';
import '../styles/platform.css';

const FILTERS = [
  { value: '', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'invite_pending', label: 'Invite pending' },
  { value: 'attention', label: 'Needs attention' },
  // Shown only while a clinic is in it: the Free plan has no trial and no bill.
  { value: 'trial', label: 'Trial', rare: true },
  { value: 'past_due', label: 'Past due', rare: true },
  { value: 'suspended', label: 'Suspended' },
];

// The owner hasn't set up their account yet (S04 filter).
const invitePending = (c) => c.status !== 'suspended' && c.owner?.status === 'invited';
const filterOf = (c) => (invitePending(c) ? 'invite_pending' : c.status);
const matches = (c, status) => !status || (status === 'attention' ? c.attention.length > 0 : filterOf(c) === status);

const time = (v) => (v ? new Date(v).getTime() : 0);
const byName = (a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' });
// The list arrives newest first.
const SORTS = [
  { value: '', label: 'Newest first' },
  { value: 'name', label: 'Name, A to Z', by: byName },
  { value: 'activity', label: 'Quiet for longest', by: (a, b) => time(a.activity.lastActivityAt) - time(b.activity.lastActivityAt) },
  { value: 'setup', label: 'Least set up', by: (a, b) => a.onboarding.done / a.onboarding.total - b.onboarding.done / b.onboarding.total },
  { value: 'patients', label: 'Most patients', by: (a, b) => b.activity.patients - a.activity.patients },
  { value: 'bookings', label: 'Most bookings', by: (a, b) => b.activity.bookings30 - a.activity.bookings30 },
  { value: 'storage', label: 'Most storage used', by: (a, b) => b.activity.storage.share - a.activity.storage.share },
];

/** A thin bar; amber from 80%, when the clinic is close to its limit. */
function Bar({ share, limit }) {
  return (
    <div className={`mini-progress mt-4${limit && share > 0.8 ? ' warn' : ''}`} aria-hidden="true">
      <div style={{ width: `${Math.min(100, share * 100)}%` }} />
    </div>
  );
}

// S04 Clinics list
export default function Clinics() {
  const meta = useMeta();
  // Set by Clinic Detail after a clinic is deleted.
  const location = useLocation();
  const notice = location.state?.notice;
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  // Search, filter and order are in the address: the dashboard opens the list filtered (?status=attention), and coming
  // back from a clinic shows the same list again.
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const status = FILTERS.some((f) => f.value === params.get('status')) ? params.get('status') : '';
  const sort = SORTS.some((s) => s.value === params.get('sort')) ? params.get('sort') : '';
  const set = (key, value) => setParams((p) => {
    const next = new URLSearchParams(p);
    if (value) next.set(key, value);
    else next.delete(key);
    return next;
  }, { replace: true, state: location.state });

  const load = useCallback(() => {
    setError(null);
    api('/clinics').then(setData, setError);
  }, []);
  useEffect(load, [load]);
  // The dashboard's "Setups in draft" opens the page at its list of setups.
  const loaded = !!data;
  useEffect(() => {
    if (loaded && location.hash === '#setups') document.getElementById('setups')?.scrollIntoView();
  }, [loaded, location.hash]);

  const counts = useMemo(() => {
    const c = { '': data?.clinics.length ?? 0 };
    for (const clinic of data?.clinics ?? []) {
      c[filterOf(clinic)] = (c[filterOf(clinic)] ?? 0) + 1;
      if (matches(clinic, 'attention')) c.attention = (c.attention ?? 0) + 1;
    }
    return c;
  }, [data]);

  const rows = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    const found = data.clinics.filter((c) => matches(c, status) && (!needle || `${c.name} ${c.slug} ${c.city ?? ''}`.toLowerCase().includes(needle)));
    const by = SORTS.find((s) => s.value === sort)?.by;
    return by ? found.sort(by) : found;
  }, [data, q, status, sort]);
  // Plans are worth a column only when clinics are on different ones.
  const plans = useMemo(() => new Set((data?.clinics ?? []).map((c) => c.plan.code)).size > 1, [data]);

  const clearFilters = () => setParams((p) => {
    const next = new URLSearchParams(p);
    next.delete('q');
    next.delete('status');
    return next;
  }, { replace: true });

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Clinics</h1>
          <p className="sub">Every clinic workspace, how far its setup is and how much it is used. Counts only, never patient details.</p>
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
          {(data.stats.onTrial > 0 || data.stats.pastDue > 0) && <div className="stats kpis">
            <Stat icon="clock" tone="warn" label="On trial" value={data.stats.onTrial} hint={data.stats.trialEndingSoon.count ? `${data.stats.trialEndingSoon.count} ending this week` : 'none ending this week'} />
            <Stat icon="card" tone="danger" label="Past due" value={data.stats.pastDue} hint={data.stats.pastDue ? 'payment needed' : 'all paid up'} />
          </div>}

          <div className="clinics-grid">
            <div className="card flush clinics-card">
              <div className="list-toolbar">
                <div className="search-box">
                  <Icon name="search" size={18} />
                  <input
                    type="search"
                    placeholder="Search name, workspace or city"
                    value={q}
                    onChange={(e) => set('q', noLeadingSpace(e.target.value))}
                    aria-label="Search clinics"
                  />
                  {q && (
                    <button type="button" className="search-clear" onClick={() => set('q', '')} aria-label="Clear search">
                      <Icon name="close" size={16} />
                    </button>
                  )}
                </div>
                <div className="seg" role="tablist" aria-label="Filter by status">
                  {FILTERS.filter((f) => !f.rare || counts[f.value] || status === f.value).map((f) => (
                    <button
                      key={f.value}
                      type="button"
                      role="tab"
                      aria-selected={status === f.value}
                      className={status === f.value ? 'on' : ''}
                      onClick={() => set('status', f.value)}
                    >
                      {f.label}
                      <span className="seg-count">{counts[f.value] ?? 0}</span>
                    </button>
                  ))}
                </div>
                <select className="select pa-sort" aria-label="Order" value={sort} onChange={(e) => set('sort', e.target.value)}>
                  {SORTS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                </select>
              </div>

              {rows.length > 0 && (
                <div className="table-wrap">
                  <table className="table cards clinics-table">
                    <thead>
                      <tr>
                        <th>Clinic</th>
                        {plans && <th>Plan</th>}
                        <th>Status</th>
                        <th>Setup</th>
                        <th>Last activity</th>
                        <th>Patients</th>
                        <th>Bookings, 30 days</th>
                        <th>Storage</th>
                        <th>Seats</th>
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
                                {c.attention.length > 0 && (
                                  <div className="pa-why"><Icon name="alert" size={14} /> {c.attention.map((a) => a.label).join(' · ')}</div>
                                )}
                              </div>
                            </div>
                          </td>
                          {plans && (
                            <td data-label="Plan">
                              <span className="plan-chip">{c.plan.name}</span>
                              {c.plan.code !== 'free' && c.status !== 'suspended' && c.renewsAt && <div className="small muted mt-4">renews {fmtDate(c.renewsAt)}</div>}
                            </td>
                          )}
                          <td data-label="Status"><Badge tone={c.status}>{statusLabel(c)}</Badge></td>
                          <td data-label="Setup">
                            <span className="nowrap">{c.onboarding.done === c.onboarding.total ? 'Done' : `${c.onboarding.done} of ${c.onboarding.total}`}</span>
                            <Bar share={c.onboarding.done / c.onboarding.total} />
                          </td>
                          <td className="nowrap" data-label="Last activity">
                            <span title={fmtDateTime(c.activity.lastActivityAt) || undefined}>{fmtAgo(c.activity.lastActivityAt)}</span>
                          </td>
                          <td data-label="Patients">{fmtNumber(c.activity.patients)}</td>
                          <td data-label="Bookings, 30 days">{fmtNumber(c.activity.bookings30)}</td>
                          <td data-label="Storage">
                            <span>{fmtBytes(c.activity.storage.bytes)} of {c.activity.storage.limitGb} GB</span>
                            <Bar share={c.activity.storage.share} limit />
                          </td>
                          <td data-label="Seats"><span className="nowrap">{c.seats.used} of {c.seats.total}</span></td>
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

            <div className="card" id="setups">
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
