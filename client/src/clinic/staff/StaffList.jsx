// Staff & roles (A03): everyone at the clinic, filtered by name, role and status. The Roles tab is StaffRoles.jsx.
import { useMemo, useState } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { Avatar, StatusBadge, inviteSentText } from './staffKit.jsx';
import { ListTable, SearchBox, Toolbar } from '../pageKit.jsx';

/** "Today, 09:14", "Yesterday", "12 Dec 2026", or "Never". */
function lastSeen(iso) {
  if (!iso) return 'Never';
  const d = new Date(iso);
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(d).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return `Today, ${d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
  if (days === 1) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
}

const STATUS_FILTERS = [
  ['current', 'Active and invited', (s) => s.status !== 'disabled'],
  ['active', 'Active', (s) => s.status === 'active'],
  ['invited', 'Invited', (s) => s.status === 'invited'],
  ['disabled', 'Deactivated', (s) => s.status === 'disabled'],
  ['all', 'Everyone', () => true],
];

export function StaffTabs() {
  const { to } = useClinic();
  return (
    <nav className="tabs staff-tabs" aria-label="Staff & roles">
      <NavLink to={to('staff')} end className={({ isActive }) => (isActive ? 'on' : '')}>Staff</NavLink>
      <NavLink to={to('staff/roles')} className={({ isActive }) => (isActive ? 'on' : '')}>Roles &amp; permissions</NavLink>
    </nav>
  );
}

/** The Staff & roles heading; `action` is the button on the right (Invite staff unless given). */
export function StaffHead({ sub, seats, action }) {
  const { to } = useClinic();
  return (
    <div className="page-head staff-head">
      <div>
        <h1>Staff &amp; roles</h1>
        {sub && <p className="sub">{sub}</p>}
        {seats?.practitioners.total != null && (
          <p className="staff-seats">
            <Seats label="Practitioner seats" {...seats.practitioners} /> · <Seats label="Staff logins" {...seats.staffLogins} />
          </p>
        )}
      </div>
      {action ?? <Link to={to('staff/invite')} className="btn primary"><Icon name="plus" size={16} /> Invite staff</Link>}
    </div>
  );
}

/** "Staff logins 1 of 1", in amber when all are in use (the next invite of that kind won't fit). */
function Seats({ label, used, total }) {
  const full = used >= total;
  return <span className={full ? 'warn-text' : ''} title={full ? 'All in use' : undefined}>{label} {used} of {total}</span>;
}

/** Clicking anywhere on a row opens it; links and buttons inside keep their own action. */
export const rowClick = (go) => (e) => {
  if (e.target.closest('a, button, input, select, label')) return;
  go();
};

function ResendButton({ s, onSent }) {
  const { api } = useClinic();
  const [busy, setBusy] = useState(false);
  const resend = async () => {
    setBusy(true);
    try {
      const r = await api(`/staff/${s.id}/invite`, { method: 'POST' });
      onSent({ ok: true, text: inviteSentText(s.email, r.invite, s.mobile) });
    } catch (err) {
      onSent({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <button type="button" className="btn sm" onClick={resend} disabled={busy} aria-label={`Resend invite to ${s.name}`}>
      {busy ? 'Sending…' : 'Resend'}
    </button>
  );
}

export default function StaffList() {
  const { to, user } = useClinic();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData('/staff');
  const [q, setQ] = useState('');
  const [role, setRole] = useState('');
  const [status, setStatus] = useState('current');
  const [notice, setNotice] = useState(location.state?.notice ? { ok: true, text: location.state.notice } : null);

  const rows = useMemo(() => {
    if (!data) return [];
    const needle = q.trim().toLowerCase();
    const keep = STATUS_FILTERS.find(([k]) => k === status)[2];
    return data.staff.filter((s) => keep(s) && (!role || (s.role === 'admin' ? 'manager' : s.role) === role) && (!needle || `${s.name} ${s.email}`.toLowerCase().includes(needle)));
  }, [data, q, role, status]);

  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const active = data.staff.filter((s) => s.status === 'active').length;
  const invited = data.staff.filter((s) => s.status === 'invited').length;
  const roleOptions = data.roles.map((r) => [r.key, r.label]);
  const count = (keep) => data.staff.filter(keep).length;
  const clear = () => { setQ(''); setRole(''); setStatus('current'); };

  return (
    <div className="page staff-page">
      <StaffHead sub={`${active} active · ${invited} invited`} seats={data.seats} />
      <StaffTabs />
      {notice && (
        <div className={`alert ${notice.ok ? 'success' : 'error'} row mb-16`} role="status">
          <span>{notice.text}</span>
          <button type="button" className="linklike" style={{ marginLeft: 'auto' }} onClick={() => { setNotice(null); navigate('.', { replace: true, state: null }); }}>Dismiss</button>
        </div>
      )}
      <Toolbar className="staff-filters">
        <SearchBox label="Search by name or email" placeholder="Search by name or email" value={q} onChange={(v) => setQ(v.replace(/^\s+/, ''))} />
        <select className="select" value={role} onChange={(e) => setRole(e.target.value)} aria-label="Filter by role">
          <option value="">All roles</option>
          {roleOptions.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
        <select className="select" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by status">
          {STATUS_FILTERS.map(([k, label, keep]) => <option key={k} value={k}>{label} ({count(keep)})</option>)}
        </select>
      </Toolbar>

      <div className="card flush">
        <ListTable className="compact staff-table">
          <thead>
            <tr><th>Name</th><th>Role</th>{user.asksForCode && <th>2-step</th>}<th>Last sign-in</th><th>Status</th><th><span className="sr-only">Action</span></th></tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id} className="row-link" onClick={rowClick(() => navigate(to(`staff/${s.id}`)))}>
                <td>
                  <div className="staff-who">
                    <Avatar name={s.name} photoUrl={s.photoUrl} size="sm" />
                    <div>
                      <Link to={to(`staff/${s.id}`)} className="staff-name">{s.name}</Link>
                      <div className="meta">{s.email}</div>
                    </div>
                  </div>
                </td>
                <td>
                  {s.roleLabel}
                  {s.isPractitioner && s.practitionerLabel && <div className="meta">{s.practitionerLabel}</div>}
                </td>
                {user.asksForCode && <td>{s.status === 'invited' ? <span className="meta">—</span> : s.twoStep ? <span className="badge ok">On</span> : <span className="badge muted">Off</span>}</td>}
                <td className="meta">{lastSeen(s.lastLoginAt)}</td>
                <td><StatusBadge s={s} /></td>
                <td className="staff-action act">
                  {s.status === 'invited' ? (
                    <ResendButton s={s} onSent={(n) => { setNotice(n); reload(); }} />
                  ) : (
                    <Link to={to(`staff/${s.id}`)} className="btn sm" aria-label={`View ${s.name}`}>View</Link>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </ListTable>
        {!rows.length && (
          <p className="empty">
            Nobody matches these filters. <button type="button" className="linklike" onClick={clear}>Clear filters</button>
          </p>
        )}
      </div>
    </div>
  );
}
