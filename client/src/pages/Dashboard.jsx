import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useMeta } from '../meta.jsx';
import { Badge, ErrorBox, Loading, Stat } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { initials } from '../components/AdminLayout.jsx';
import AdminCharts from './AdminCharts.jsx';
import { fmtShortDate, greeting, STATUS_LABEL } from '../format.js';

export function DraftList({ drafts, compact }) {
  const total = Object.keys(useMeta().stepLabels).length;
  if (!drafts.length) return <p className="muted small">No setups in progress.</p>;
  return (
    <div className="list-rows">
      {drafts.map((d) => (
        <div key={d.id} className="row">
          <div style={{ flex: 1, minWidth: 0 }}>
            <div className="strong">{d.name}</div>
            <div className="small muted">
              {d.status === 'failed' ? <span className="error-text">Creation failed · </span> : compact ? '' : 'Draft · '}
              step {d.currentStep} of {total}{compact ? ` · ${d.stepLabel}` : ` · saved ${fmtShortDate(d.updatedAt)}`}
            </div>
            {compact && (
              <div className="mini-progress mt-8" aria-hidden="true">
                <div style={{ width: `${((d.currentStep - 1) / total) * 100}%` }} />
              </div>
            )}
          </div>
          <Link className="btn sm" to={`/clinics/new/${d.id}/${d.currentStep}`}>{d.status === 'failed' ? 'Retry' : 'Continue'}</Link>
        </div>
      ))}
    </div>
  );
}

// S03 Dashboard
export default function Dashboard() {
  const { admin } = useAuth();
  const meta = useMeta();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  const load = useCallback(() => {
    setError(null);
    api('/dashboard').then(setData, setError);
  }, []);
  useEffect(load, [load]);

  const now = new Date();

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>{greeting(now)}, {admin.name.split(' ')[0]}</h1>
          <p className="sub">{now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
        </div>
      </div>

      <section className="hero">
        <div className="hero-icon" aria-hidden="true">
          <Icon name="building" size={28} />
        </div>
        <div className="hero-body">
          <h2>Create a new clinic</h2>
          <p>Set up a clinic workspace in {Object.keys(meta.stepLabels).length} steps. Takes about 10 minutes and your progress saves as you go.</p>
        </div>
        <Link to="/clinics/new" className="btn hero-btn">
          Start clinic setup <Icon name="arrow" />
        </Link>
      </section>

      <ErrorBox error={error} onRetry={load} />
      {!data ? (
        !error && <Loading />
      ) : (
        <>
          <div className="stats kpis">
            <Stat icon="building" tone="primary" label="Active clinics" value={data.stats.live} hint={`${data.stats.addedThisMonth} added this month`} />
            <Link to="/clinics?status=invite_pending" className="stat-link">
              <Stat icon="mail" tone="warn" label="Invite pending" value={data.stats.invitePending} hint={data.stats.invitePending ? 'owner hasn’t set up yet' : 'all owners set up'} />
            </Link>
            <Link to="/clinics?status=suspended" className="stat-link">
              <Stat icon="lock" tone="danger" label="Suspended" value={data.stats.suspended} hint={data.stats.suspended ? 'signed out, booking closed' : 'none'} />
            </Link>
            <Stat icon="file" tone="violet" label="Setups in draft" value={data.stats.drafts.count} hint={data.stats.drafts.oldest ? `oldest ${fmtShortDate(data.stats.drafts.oldest)}` : 'none'} />
            <Link to="/clinics?status=trial" className="stat-link">
              <Stat icon="clock" tone="primary" label="On trial" value={data.stats.onTrial}
                hint={data.stats.trialEndingSoon.count ? `${data.stats.trialEndingSoon.count} ending within 3 days` : 'none ending soon'} />
            </Link>
            <Link to="/clinics?status=past_due" className="stat-link">
              <Stat icon="card" tone="danger" label="Past due" value={data.stats.pastDue} hint={data.stats.pastDue ? data.stats.pastDueNames.join(', ') : 'all paid up'} />
            </Link>
            <Stat icon="users" tone="success" label="Patients, all clinics" value={data.stats.patients.count.toLocaleString('en-GB')}
              hint={data.stats.patients.newThisMonth ? `+${data.stats.patients.newThisMonth.toLocaleString('en-GB')} this month` : 'none new this month'} />
            <Stat icon="calendar" tone="violet" label="Bookings this month" value={data.stats.bookingsThisMonth.count.toLocaleString('en-GB')}
              hint={data.stats.bookingsThisMonth.count ? `${Math.round((data.stats.bookingsThisMonth.online / data.stats.bookingsThisMonth.count) * 100)}% booked online` : 'none yet this month'} />
          </div>

          {data.charts && <AdminCharts charts={data.charts} />}

          <div className="dash-grid">
            <div className="card flush">
              <div className="card-head">
                <h2>Recent clinics</h2>
                <Link to="/clinics" className="card-link">
                  All clinics <Icon name="chevron" size={16} />
                </Link>
              </div>
              {data.recentClinics.length ? (
                <div className="table-wrap">
                  <table className="table stack-sm">
                    <thead>
                      <tr><th>Clinic</th><th>Status</th><th>Owner onboarding</th><th><span className="sr-only">Action</span></th></tr>
                    </thead>
                    <tbody>
                      {data.recentClinics.map((c) => (
                        <tr key={c.id}>
                          <td className="cell-main">
                            <div className="clinic-cell">
                              <span className="avatar sm" aria-hidden="true">{initials(c.name)}</span>
                              <div style={{ minWidth: 0 }}>
                                <div className="name">{c.name}</div>
                                <div className="meta">
                                  {c.specialties.map((s) => meta.specialtyOf(s).label).join(', ')} · created {fmtShortDate(c.createdAt)}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="cell-status"><Badge tone={c.status}>{STATUS_LABEL[c.status]}</Badge></td>
                          <td className="cell-onboarding">
                            <span className="small">{c.onboarding.label}</span>
                            {c.owner.status === 'active' && (
                              <div className="mini-progress mt-4" aria-hidden="true">
                                <div style={{ width: `${(c.onboarding.done / c.onboarding.total) * 100}%` }} />
                              </div>
                            )}
                          </td>
                          <td className="cell-action"><Link className="btn sm" to={`/clinics/${c.id}`}>Manage</Link></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="empty-state">
                  <span className="empty-icon" aria-hidden="true"><Icon name="building" size={26} /></span>
                  <b>No clinics yet</b>
                  <p>Clinics you create will show up here.</p>
                  <Link to="/clinics/new" className="btn primary sm mt-12"><Icon name="plus" size={16} /> Create clinic</Link>
                </div>
              )}
            </div>

            <div className="stack">
              <div className="card">
                <div className="card-title-row">
                  <span className="card-icon violet" aria-hidden="true"><Icon name="file" size={17} /></span>
                  <h2>Continue a setup</h2>
                </div>
                <DraftList drafts={data.drafts.slice(0, 5)} compact />
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
