// The signed-in clinic app: a sidebar grouped in the order the work happens (setup, front desk, clinical, billing, review) that shows only what the
// person's role may use, a top bar (patient search, alerts) and the page.
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { lastActivityAt } from '../api.js';
import Icon from '../components/Icon.jsx';
import logo from '../assets/logo.svg';
import logoLight from '../assets/logo-light.svg';
import { initials } from '../components/AdminLayout.jsx';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { patientLine, usePatientSearch } from './desk/deskKit.jsx';

const IDLE_MS = 30 * 60_000;

/**
 * The menu. `perm`: the permission an item needs (see server/src/lib/clinicRoles.js); `practitioner`: only for people
 * who see patients; `dashboard`: for whoever sets the clinic up or may see reports. `match`: the path prefix that marks it
 * active. `icon`: its name in components/Icon.jsx. A group without a `section` has no heading.
 */
export const NAV = [
  {
    section: null,
    items: [{ path: 'dashboard', label: 'Dashboard', icon: 'grid', end: true, dashboard: true }],
  },
  {
    section: 'Setup',
    // Done first: the clinic itself, then its people and their hours.
    items: [
      { path: 'setup', label: 'Clinic setup', icon: 'sliders', perm: 'setup.manage' },
      { path: 'staff', label: 'Staff & roles', icon: 'badge', perm: 'setup.manage' },
      { path: 'teams', label: 'Teams & departments', icon: 'users', when: (u) => u.canManageSetup || u.leadsTeam },
      { path: 'my-hours', label: 'My hours and leave', icon: 'clock', practitioner: true },
    ],
  },
  {
    section: 'Front desk',
    // Register, book, check in on the day, answer patients.
    items: [
      { path: 'patients', label: 'Patients', icon: 'users', perm: 'patients.view' },
      { path: 'calendar', label: 'Calendar', icon: 'calendar', perm: 'calendar.view' },
      { path: 'today', label: 'Today', icon: 'sun', end: true },
      { path: 'messages', label: 'Messages', icon: 'message', perm: 'messages.reply' },
      { path: 'leave', label: 'Leave', icon: 'sunrise' },
    ],
  },
  {
    section: 'Tasks',
    // Everyone has their own tasks; leads also assign, schedule and track their team's.
    items: [
      { path: 'tasks', label: 'Tasks', icon: 'check', end: true },
      { path: 'tasks/calendar', label: 'Task calendar', icon: 'calendar' },
      { path: 'tasks/templates', label: 'Task templates', icon: 'layers', when: (u) => granted(u.permissions?.['tasks.assign']) && (u.canManageSetup || u.tracksTeam) },
    ],
  },
  {
    section: 'Clinical',
    items: [
      { path: 'visit-steps', label: 'Visit steps map', icon: 'activity', perm: 'patients.view' },
      { path: 'my-visits', label: 'My visits', icon: 'stethoscope', practitioner: true },
      { path: 'treatment-plans', label: 'Treatment plans', icon: 'clipboard', perm: 'clinical.write' },
    ],
  },
  {
    section: 'Billing',
    // Bill, collect, then refund if needed (reception requests refunds; managers approve them).
    items: [
      { path: 'invoices', label: 'Invoices', icon: 'receipt', perm: 'billing.invoices' },
      { path: 'collections', label: 'Collections', icon: 'card', perm: 'billing.invoices' },
      { path: 'refund-approvals', label: 'Refund approvals', icon: 'refund', perm: 'billing.invoices' },
    ],
  },
  {
    section: 'Review',
    items: [
      { path: 'reports', label: 'Reports', icon: 'chart', perm: 'reports.view' },
      { path: 'tasks/reports', label: 'Task reports', icon: 'clipboard', when: (u) => u.tracksTeam || granted(u.permissions?.['reports.view']) },
      { path: 'audit', label: 'Audit & data', icon: 'shield', perm: 'audit.view' },
    ],
  },
];

/** A permission is granted when it is anything but "not allowed" (false, 'none' or a 0% limit). */
export const granted = (v) => v !== false && v !== 'none' && v !== 0 && v != null;
/** The Dashboard (setup steps and overview charts) is for whoever sets the clinic up or may see reports. */
export const seesDashboard = (user) => !!user?.canManageSetup || granted(user?.permissions?.['reports.view']);
export const canSee = (user, item) => (item.dashboard ? seesDashboard(user)
  : item.practitioner ? user.isPractitioner
    : item.when ? !!item.when(user)
      : !item.perm || granted(user.permissions?.[item.perm]));

// Reference data for the clinic's forms: countries, its currency, its specialties, room types, days, time zone.
const MetaContext = createContext(null);
export const useClinicMeta = () => useContext(MetaContext);

function ClinicBrand({ clinic, to }) {
  return (
    <Link to={to} className="brand clinic-brand">
      <span className="brand-mark clinic-brand-mark" aria-hidden="true">
        {clinic.logoUrl ? <img src={clinic.logoUrl} alt="" /> : initials(clinic.name)}
      </span>
      <span className="brand-text">
        {/* Like the admin panel: the light logo on the dark sidebar, the usual one on the phone's white top bar. */}
        <img className="clinic-app-logo brand-logo on-dark" src={logoLight} alt="CareDayDesk" />
        <img className="clinic-app-logo brand-logo on-light" src={logo} alt="CareDayDesk" />
        <small className="clinic-brand-name">{clinic.name}</small>
      </span>
    </Link>
  );
}

/** Closes a popover on Escape or a click outside it. */
function usePopover() {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  return { open, setOpen, ref };
}

/** Patient search by name, mobile or patient ID: opens the record. Enter opens the first match. */
function PatientSearch() {
  const { user, to } = useClinic();
  const navigate = useNavigate();
  const location = useLocation();
  const [q, setQ] = useState('');
  const { open, setOpen, ref } = usePopover();
  const found = usePatientSearch(q);
  useEffect(() => {
    setQ('');
    setOpen(false);
  }, [location.pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!granted(user.permissions?.['patients.view'])) return <div className="topbar-search-spacer" />;
  const ready = q.trim().length >= 2;
  return (
    <div className="topbar-search" ref={ref}>
      <Icon name="search" size={17} />
      <input
        type="search"
        value={q}
        onChange={(e) => { setQ(e.target.value.replace(/^\s+/, '')); setOpen(true); }}
        onFocus={() => q && setOpen(true)}
        onKeyDown={(e) => { if (e.key === 'Enter' && found.patients[0]) navigate(to(`patients/${found.patients[0].id}`)); }}
        placeholder="Search patients by name, mobile or patient ID"
        aria-label="Search patients"
        aria-expanded={open && !!q}
        aria-controls="patient-search-results"
      />
      {open && ready && (
        <div className="topbar-pop search-pop" id="patient-search-results">
          {found.patients.length ? (
            <ul aria-label="Matching patients">
              {found.patients.slice(0, 8).map((p) => (
                <li key={p.id}>
                  <Link to={to(`patients/${p.id}`)}><b>{p.name}</b><span>{patientLine(p)}{p.alerts.length ? ` · ${p.alerts.join(', ')}` : ''}</span></Link>
                </li>
              ))}
            </ul>
          ) : <p className="topbar-pop-empty" role="status">{found.busy ? 'Searching…' : 'No patients match.'}</p>}
        </div>
      )}
    </div>
  );
}

/** When a notification came: "10:05" today, else "23 Dec". */
const noteWhen = (iso) => {
  const d = new Date(iso);
  return d.toDateString() === new Date().toDateString()
    ? d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};

/** Alerts: what needs doing (setup steps, expired invites, overdue tasks) and the person's notifications (task updates). */
function Alerts() {
  const { api, to } = useClinic();
  const location = useLocation();
  const { data, reload } = useClinicData('/alerts');
  const notes = useClinicData('/notifications');
  const { open, setOpen, ref } = usePopover();
  // Pages change what needs doing (a step saved, an invite resent): check again after each move, and every minute.
  useEffect(() => {
    reload();
    notes.reload();
    setOpen(false);
  }, [location.pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const timer = setInterval(() => { if (document.visibilityState === 'visible') notes.reload(); }, 60_000);
    return () => clearInterval(timer);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const alerts = data?.alerts ?? [];
  const items = notes.data?.items ?? [];
  const unread = notes.data?.unread ?? 0;
  const read = async (body) => {
    await api('/notifications/read', { method: 'POST', body }).catch(() => {});
    notes.reload();
  };
  const count = alerts.length + unread;
  return (
    <div className="topbar-alerts" ref={ref}>
      <button type="button" className={`btn sm${count ? ' has-alerts' : ''}`} onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="alerts-list">
        <Icon name="bell" size={15} /> Alerts{data ? ` · ${count}` : ''}
      </button>
      {open && (
        <div className="topbar-pop alerts-pop" id="alerts-list">
          <h2>Alerts</h2>
          {alerts.length ? (
            <ul>
              {alerts.map((a) => (
                <li key={a.key}>
                  <Link to={to(a.path)} onClick={() => setOpen(false)}>
                    <b>{a.title}</b>
                    <span>{a.detail}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p className="topbar-pop-empty">Nothing needs your attention.</p>
          )}
          {items.length > 0 && (
            <>
              <div className="alerts-pop-head">
                <h2>Updates{unread ? ` · ${unread} new` : ''}</h2>
                {unread > 0 && <button type="button" className="linklike small" onClick={() => read({ all: true })}>Mark all read</button>}
              </div>
              <ul className="notes-list">
                {items.slice(0, 12).map((n) => (
                  <li key={n.id} className={n.read ? '' : 'unread'}>
                    <Link to={to(n.path ?? 'tasks')} onClick={() => { setOpen(false); if (!n.read) read({ ids: [n.id] }); }}>
                      <b>{n.title}</b>
                      <span>{n.body ? `${n.body} · ` : ''}{noteWhen(n.at)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function NavItem({ item, to }) {
  const location = useLocation();
  const base = to(item.match ?? item.path);
  const active = item.match ? location.pathname === base || location.pathname.startsWith(`${base}/`) : undefined;
  return (
    <NavLink to={to(item.path)} end={item.end} className={({ isActive }) => ((active ?? isActive) ? 'active' : '')}>
      {item.icon && <Icon name={item.icon} size={18} />}
      <span>{item.label}</span>
    </NavLink>
  );
}

export default function ClinicLayout() {
  const { info, user, signOut, to } = useClinic();
  const meta = useClinicData('/meta');
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const closeRef = useRef(null);

  // The server signs staff out after 30 minutes idle; mirror that so an idle front-desk screen locks itself.
  useEffect(() => {
    let lastInput = Date.now();
    const bump = () => (lastInput = Date.now());
    const events = ['mousedown', 'keydown', 'scroll', 'touchstart'];
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const timer = setInterval(() => {
      if (Date.now() - Math.max(lastInput, lastActivityAt) > IDLE_MS) signOut('You were signed out after 30 minutes idle. Sign in again.');
    }, 30_000);
    return () => {
      clearInterval(timer);
      events.forEach((e) => window.removeEventListener(e, bump));
    };
  }, [signOut]);

  useEffect(() => setOpen(false), [location.pathname]);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [open]);

  const clinic = info.clinic;
  const sections = NAV.map((s) => ({ ...s, items: s.items.filter((i) => canSee(user, i)) })).filter((s) => s.items.length);
  return (
    <div className={`shell clinic-shell${open ? ' nav-open' : ''}`}>
      <aside className="sidebar clinic-sidebar" id="sidebar" aria-label="Main menu">
        <div className="sidebar-head">
          <ClinicBrand clinic={clinic} to={to()} />
          <button ref={closeRef} type="button" className="icon-btn sidebar-close" onClick={() => setOpen(false)} aria-label="Close menu">
            <Icon name="close" size={20} />
          </button>
        </div>

        <nav className="clinic-nav" aria-label="Main">
          {sections.map((s) => (
            <div key={s.section ?? 'top'} className="clinic-nav-group">
              {s.section && <p className="clinic-nav-section">{s.section}</p>}
              {s.items.map((item) => <NavItem key={item.path} item={item} to={to} />)}
            </div>
          ))}
        </nav>

        <div className="sidebar-user">
          <span className="avatar" aria-hidden="true">{initials(user?.name)}</span>
          <div className="sidebar-who">
            <b>{user?.name}</b>
            <span>{user?.roleLabel}</span>
          </div>
          <button type="button" className="icon-btn" onClick={() => signOut()} aria-label="Sign out" title="Sign out">
            <Icon name="logout" size={18} />
          </button>
        </div>
      </aside>
      <div className="sidebar-backdrop" onClick={() => setOpen(false)} aria-hidden="true" />

      <div className="shell-main">
        <header className="mobile-bar">
          <button type="button" className="icon-btn" onClick={() => setOpen(true)} aria-label="Open menu" aria-expanded={open} aria-controls="sidebar">
            <Icon name="menu" size={22} />
          </button>
          <ClinicBrand clinic={clinic} to={to()} />
          <span className="mobile-bar-spacer" aria-hidden="true" />
        </header>
        {meta.error ? (
          <div className="page"><ErrorBox error={meta.error} onRetry={meta.reload} /></div>
        ) : !meta.data ? (
          <Loading />
        ) : (
          <MetaContext.Provider value={meta.data}>
            <div className="clinic-topbar-wrap">
              <header className="clinic-topbar">
                <PatientSearch />
                <div className="clinic-topbar-right">
                  <Alerts />
                </div>
              </header>
            </div>
            <Outlet />
          </MetaContext.Provider>
        )}
      </div>
    </div>
  );
}
