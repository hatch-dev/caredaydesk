// The signed-in clinic app: a sidebar grouped in the order the work happens (setup, front desk, clinical, billing, HR, review) that shows only what the
// person's role may use, a top bar (patient search, alerts) and the page.
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { lastActivityAt } from '../api.js';
import { useTitle } from '../title.js';
import Icon from '../components/Icon.jsx';
import { useScrollCue, useScrollTopOnOpen } from '../components/scroll.js';
import logo from '../assets/logo.svg';
import logoLight from '../assets/logo-light.svg';
import { initials } from '../components/AdminLayout.jsx';
import { ErrorBox, Loading, Modal } from '../components/ui.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { patientLine, usePatientSearch } from './desk/deskKit.jsx';
import TwoStepOn from './TwoStepOn.jsx';
import NotePopups, { Priority, usePopups } from '../components/NotePopups.jsx';
import { listen } from '../live.js';
import { notesChanged } from './notesSignal.js';


/**
 * The menu. `perm`: the permission an item needs (see server/src/lib/clinicRoles.js); `practitioner`: only for people
 * who see patients; `dashboard`: everyone (each role sees its own figures). `match`: the path prefix that marks it
 * active. `icon`: its name in components/Icon.jsx. `module`: hidden when that part of the workspace is off (Setup → Modules). A group without a `section` has no heading.
 */
export const NAV = [
  {
    section: null,
    items: [
      { path: 'dashboard', label: 'Dashboard', icon: 'grid', end: true, dashboard: true },
      { path: 'tasks', label: 'Tasks', icon: 'listChecks', when: (u) => u.role !== 'support' },
      // Off until the clinic turns it on, so it isn't shown before that is known.
      { path: 'attendance', label: 'Attendance', icon: 'clipboardCheck', when: (u) => u.role !== 'support', module: 'attendance', startsOff: true },
      { path: 'my-hr', label: 'HR', icon: 'user', when: (u) => u.role !== 'support', module: 'hr' },
    ],
  },
  {
    section: 'Setup',
    // Done first: the clinic itself, then its people and their hours.
    items: [
      { path: 'setup', label: 'Clinic setup', icon: 'sliders', perm: 'setup.manage' },
      { path: 'staff', label: 'Staff & roles', icon: 'badge', perm: 'setup.manage' },
      { path: 'my-hours', label: 'My hours and leave', icon: 'clock', practitioner: true },
    ],
  },
  {
    section: 'Front desk',
    // Register, book, check in on the day, answer patients.
    items: [
      { path: 'patients', label: 'Patients', icon: 'users', perm: 'patients.view' },
      { path: 'calendar', label: 'Calendar', icon: 'calendar', perm: 'calendar.view' },
      { path: 'appointments', label: 'Appointments', icon: 'calendarCheck', perm: 'calendar.view' },
      { path: 'today', label: 'Today', icon: 'sun', end: true, when: (u) => granted(u.permissions?.['calendar.view']) || u.canManageSetup },
      { path: 'questions', label: 'Patient questions', icon: 'headset', perm: 'messages.reply' },
      { path: 'messages', label: 'Messages', icon: 'message', perm: 'messages.reply' },
    ],
  },
  {
    section: 'Clinical',
    items: [
      { path: 'visit-steps', label: 'Visit steps map', icon: 'activity', when: (u) => granted(u.permissions?.['patients.view']) && granted(u.permissions?.['calendar.view']), records: true },
      { path: 'my-visits', label: 'My visits', icon: 'stethoscope', when: seesVisits, records: true },
      { path: 'treatment-plans', label: 'Treatment plans', icon: 'clipboard', perm: 'clinical.write', records: true },
      { path: 'referrals', label: 'Referrals', icon: 'transfer', perm: 'clinical.view', records: true },
    ],
  },
  {
    section: 'Lab',
    items: [
      { path: 'lab/orders', label: 'Lab orders', icon: 'chart', when: seesLab, module: 'lab' },
      { path: 'lab/tests', label: 'Test list', icon: 'listChecks', when: (u) => u.permissions?.['lab.orders'] === 'full' || u.permissions?.['setup.manage'] === true, module: 'lab' },
      { path: 'lab/finance', label: 'Lab finance', icon: 'cash', perm: 'lab.finance', module: 'lab' },
    ],
  },
  {
    section: 'Pharmacy',
    items: [
      { path: 'prescriptions', label: 'Prescriptions', icon: 'file', when: (u) => granted(u.permissions?.['pharmacy.dispense']) || granted(u.permissions?.['clinical.view']), module: 'pharmacy' },
      { path: 'stock', label: 'Stock', icon: 'stack', perm: 'pharmacy.stock', module: 'pharmacy' },
      { path: 'purchase-orders', label: 'Purchase orders', icon: 'download', when: (u) => granted(u.permissions?.['pharmacy.stock']) || granted(u.permissions?.['finance.approve']), module: 'pharmacy' },
      { path: 'suppliers', label: 'Suppliers', icon: 'building', perm: 'pharmacy.stock', module: 'pharmacy' },
    ],
  },
  {
    section: 'Billing',
    // Bill, collect, then refund if needed (reception requests refunds; managers approve them).
    items: [
      { path: 'invoices', label: 'Invoices', icon: 'receipt', perm: 'billing.invoices' },
      { path: 'collections', label: 'Collections', icon: 'card', when: seesMoney },
      { path: 'refund-approvals', label: 'Refund approvals', icon: 'refund', when: seesMoney },
      { path: 'expenses', label: 'Expenses', icon: 'cash', when: (u) => granted(u.permissions?.['finance.expenses']) || granted(u.permissions?.['finance.approve']), module: 'expenses' },
      { path: 'approvals', label: 'Approvals', icon: 'clipboardCheck', perm: 'finance.approve' },
    ],
  },
  {
    section: 'HR management',
    // The people who work here: each page by its own permission.
    items: [
      { path: 'hr', label: 'HR overview', icon: 'layers', end: true, when: (u) => HR_KEYS.some((k) => granted(u.permissions?.[k])), module: 'hr' },
      { path: 'hr/people', label: 'Employees', icon: 'users', perm: 'hr.people', module: 'hr' },
      { path: 'hr/leave', label: 'Leave', icon: 'sunrise', perm: 'hr.leave', module: 'hr' },
      { path: 'hr/shifts', label: 'Shifts', icon: 'clock', perm: 'hr.shifts', module: 'hr' },
      { path: 'hr/payroll', label: 'Payroll', icon: 'cash', perm: 'hr.payroll', module: 'hr' },
      { path: 'hr/performance', label: 'Performance', icon: 'activity', perm: 'hr.reviews', module: 'hr' },
      { path: 'hr/recruitment', label: 'Recruitment', icon: 'badge', perm: 'hr.hiring', module: 'hr' },
      { path: 'hr/announcements', label: 'Announcements', icon: 'bell', perm: 'hr.notices', module: 'hr' },
      { path: 'hr/reports', label: 'HR reports', icon: 'chart', when: (u) => HR_KEYS.some((k) => granted(u.permissions?.[k])), module: 'hr' },
    ],
  },
  {
    section: 'Review',
    items: [
      { path: 'reports', label: 'Reports', icon: 'chart', perm: 'reports.view' },
      { path: 'finance', label: 'Finance summary', icon: 'billDuo', when: (u) => u.permissions?.['reports.view'] === 'all' && (u.permissions?.['finance.expenses'] === 'all' || granted(u.permissions?.['finance.approve'])), module: 'expenses' },
      { path: 'feedback', label: 'Patient feedback', icon: 'sparkle', when: (u) => u.isPractitioner || (granted(u.permissions?.['reports.view']) && granted(u.permissions?.['patients.view'])) },
      { path: 'audit', label: 'Audit & data', icon: 'shield', perm: 'audit.view' },
    ],
  },
];

/** The parts of the HR portal, each its own permission. */
export const HR_KEYS = ['hr.people', 'hr.leave', 'hr.shifts', 'hr.payroll', 'hr.reviews', 'hr.hiring', 'hr.notices'];
/** My visits: practitioners, and the nurses and assistants who work with them. */
function seesVisits(u) { return u.isPractitioner || (granted(u.permissions?.['clinical.vitals']) && u.role !== 'owner'); }
/** Lab orders: the lab, whoever collects samples, and those who may read clinical records. */
function seesLab(u) { return ['lab.orders', 'lab.verify', 'clinical.view'].some((k) => granted(u.permissions?.[k])); }
/** The whole clinic's collections and refunds (server: billing.js seesAll). */
function seesMoney(u) { return granted(u.permissions?.['billing.invoices']) && (granted(u.permissions?.['billing.refunds']) || u.permissions?.['calendar.view'] === 'all'); }

/** Roles without patients that still have something to look up. */
const SEARCHES = ['billing.invoices', 'lab.orders', 'lab.verify', 'pharmacy.dispense', 'pharmacy.stock', 'finance.approve'];

/** A permission is granted when it is anything but "not allowed" (false, 'none' or a 0% limit). */
export const granted = (v) => v !== false && v !== 'none' && v !== 0 && v != null;
/** The Dashboard (setup steps and overview charts) is for whoever sets the clinic up or may see reports. */
export const seesDashboard = (user) => !!user?.canManageSetup || granted(user?.permissions?.['reports.view']);
export const canSee = (user, item) => (item.dashboard ? !!user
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

/** Documents and medicines matching `q` (server: services/search.js). */
function useRecordSearch(q) {
  const { api } = useClinic();
  const [state, setState] = useState({ groups: [], busy: false });
  const seq = useRef(0);
  useEffect(() => {
    const n = ++seq.current;
    const text = q.trim();
    if (text.length < 2) {
      setState({ groups: [], busy: false });
      return undefined;
    }
    setState((s) => ({ ...s, busy: true }));
    const t = setTimeout(() => api(`/search?q=${encodeURIComponent(text)}`).then(
      (r) => n === seq.current && setState({ groups: r.groups, busy: false }),
      () => n === seq.current && setState({ groups: [], busy: false }),
    ), 200);
    return () => clearTimeout(t);
  }, [q, api]);
  return state;
}

/**
 * Search: patients by name, mobile or patient ID, and documents by number (invoice, lab order, prescription, purchase
 * order). Someone who can't open patients finds their own work's documents. Enter opens the first match.
 */
function TopSearch() {
  const { user, to } = useClinic();
  const navigate = useNavigate();
  const location = useLocation();
  const [q, setQ] = useState('');
  const { open, setOpen, ref } = usePopover();
  const patients = granted(user.permissions?.['patients.view']);
  const found = usePatientSearch(patients ? q : '');
  const records = useRecordSearch(q);
  useEffect(() => {
    setQ('');
    setOpen(false);
  }, [location.pathname]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!patients && !SEARCHES.some((k) => granted(user.permissions?.[k]))) return null;
  const first = found.patients[0] ? `patients/${found.patients[0].id}` : records.groups[0]?.items[0]?.path;
  const ready = q.trim().length >= 2;
  return (
    <div className="topbar-search" ref={ref}>
      <Icon name="search" size={17} />
      <input
        type="search"
        value={q}
        onChange={(e) => { setQ(e.target.value.replace(/^\s+/, '')); setOpen(true); }}
        onFocus={() => q && setOpen(true)}
        onKeyDown={(e) => { if (e.key === 'Enter' && first) navigate(to(first)); }}
        placeholder={patients ? 'Search patients, or a document number' : 'Search by number or name'}
        aria-label={patients ? 'Search patients' : 'Search'}
        aria-expanded={open && !!q}
        aria-controls="patient-search-results"
      />
      {open && ready && (
        <div className="topbar-pop search-pop" id="patient-search-results">
          {found.patients.length > 0 && (
            <ul aria-label="Matching patients">
              {found.patients.slice(0, 8).map((p) => (
                <li key={p.id}>
                  <Link to={to(`patients/${p.id}`)}><b>{p.name}</b><span>{patientLine(p)}{p.alerts.length ? ` · ${p.alerts.join(', ')}` : ''}</span></Link>
                </li>
              ))}
            </ul>
          )}
          {records.groups.map((g) => (
            <div key={g.key}>
              <h2 className="search-pop-head">{g.label}</h2>
              <ul aria-label={g.label}>
                {g.items.map((x) => <li key={x.id}><Link to={to(x.path)}><b>{x.title}</b><span>{x.detail}</span></Link></li>)}
              </ul>
            </div>
          ))}
          {!first && <p className="topbar-pop-empty" role="status">{found.busy || records.busy ? 'Searching…' : patients ? 'No patients match.' : 'Nothing matches.'}</p>}
        </div>
      )}
    </div>
  );
}

/** When a notification came: "10:05" today, else "23 Dec". */
const noteWhen = (iso) => {
  const d = new Date(iso);
  const min = Math.floor((Date.now() - d) / 60_000);
  if (min < 1) return 'Just now';
  if (min < 60) return `${min} min ago`;
  if (d.toDateString() === new Date().toDateString()) return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  return d.toDateString() === yesterday.toDateString() ? 'Yesterday' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
};
/** What an update is about, at a glance: its category's icon and tint (server: lib/notificationKinds.js). */
const NOTE_ICONS = {
  tasks: ['listChecks', 'teal'], attendance: ['clock', 'teal'], hr: ['user', 'violet'], appointments: ['calendar', 'blue'], arrivals: ['users', 'amber'],
  messages: ['message', 'blue'], lab: ['chart', 'violet'], pharmacy: ['file', 'teal'], stock: ['package', 'amber'], referrals: ['transfer', 'amber'],
  billing: ['receipt', 'teal'], approvals: ['clipboard', 'violet'],
};

/**
 * Alerts: what needs doing (setup steps, expired invites, approvals) and the person's notifications.
 * `compact` (the phone's menu bar): the bell with its count.
 */
let lastInput = Date.now(); // typing, clicking or scrolling anywhere in the app
function Alerts({ compact = false }) {
  const { api, to, slug, user } = useClinic();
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
  // The server says when something changed; the minute's check is for when that connection can't be kept.
  useEffect(() => {
    const refresh = () => { notes.reload({ background: true }); reload({ background: true }); notesChanged(); };
    const stop = user.support ? () => {} : listen(`/clinic/${slug}/notifications/stream`, refresh);
    const timer = setInterval(() => { if (document.visibilityState === 'visible') notes.reload({ background: Date.now() - lastInput > 60_000 }); }, 60_000);
    window.addEventListener('clinic-alerts', reload); // a page dealt with one of them
    return () => { stop(); clearInterval(timer); window.removeEventListener('clinic-alerts', reload); };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [popups, closePopup] = usePopups(notes.data?.items, notes.data?.popups);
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
      <NotePopups popups={popups} to={(n) => to(n.path ?? 'notifications')} onOpen={(n) => read({ ids: [n.id] })} onClose={closePopup} />
      {compact ? (
        <button type="button" className="icon-btn alerts-bell" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="alerts-list" aria-label={`Alerts${data ? ` · ${count}` : ''}`}>
          <Icon name="bell" size={21} />
          {count > 0 && <span className="alerts-count" aria-hidden="true">{count > 99 ? '99+' : count}</span>}
        </button>
      ) : (
        <button type="button" className="alerts-btn" onClick={() => setOpen(!open)} aria-expanded={open} aria-controls="alerts-list" aria-label={`Alerts${data ? ` · ${count}` : ''}`}>
          <Icon name="bell" size={18} />
          <span>Alerts</span>
          {count > 0 && <span className="alerts-n">{count > 99 ? '99+' : count}</span>}
        </button>
      )}
      {open && (
        <div className="topbar-pop alerts-pop" id="alerts-list">
          <div className="alerts-head">
            <h2>Alerts</h2>
            {unread > 0 && <button type="button" className="linklike small" onClick={() => read({ all: true })}>Mark all read</button>}
          </div>
          <div className="alerts-body">
            {alerts.length > 0 && (
              <>
                <h3>To do</h3>
                <ul>
                  {alerts.map((a) => (
                    <li key={a.key}>
                      <Link to={to(a.path)} onClick={() => setOpen(false)}>
                        <span className="side-ic amber" aria-hidden="true"><Icon name="alert" size={16} /></span>
                        <span className="alerts-main"><b>{a.title}</b><span>{a.detail}</span></span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {items.length > 0 && (
              <>
                {alerts.length > 0 && <h3>Updates</h3>}
                <ul>
                  {items.slice(0, 12).map((n) => {
                    const [icon, tone] = n.priority === 'urgent' ? ['alert', 'red'] : NOTE_ICONS[n.category] ?? ['bell', 'blue'];
                    return (
                      <li key={n.id} className={n.read ? '' : 'unread'}>
                        <Link to={to(n.path ?? 'notifications')} onClick={() => { setOpen(false); if (!n.read) read({ ids: [n.id] }); }}>
                          <span className={`side-ic ${tone}`} aria-hidden="true"><Icon name={icon} size={16} /></span>
                          <span className="alerts-main">
                            <b>{n.title}</b>
                            {n.body && <span>{n.body}</span>}
                            <span className="alerts-when">{noteWhen(n.at)}<Priority of={n.priority} /></span>
                          </span>
                          {!n.read && <span className="alerts-dot"><span className="sr-only">New</span></span>}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
            {!alerts.length && !items.length && (
              <div className="alerts-none"><span aria-hidden="true"><Icon name="check" size={20} /></span><p>Nothing needs your attention.</p></div>
            )}
          </div>
          <Link className="alerts-all" to={to('notifications')} onClick={() => setOpen(false)}>All notifications</Link>
        </div>
      )}
    </div>
  );
}

/** Whether the sidebar shows beside the page (else a phone or tablet: a menu bar and a slide-out menu). */
const WIDE = '(min-width: 1024px)';
function useWide() {
  const [wide, setWide] = useState(() => window.matchMedia(WIDE).matches);
  useEffect(() => {
    const m = window.matchMedia(WIDE);
    const on = () => setWide(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return wide;
}

/** Pages that aren't in the menu. */
const OTHER_PAGES = [['profile', 'My profile'], ['notifications', 'Notifications'], ['appointments', 'Book appointment'], ['visits', 'Visit']];
/** The menu's name for the page at `path` (inside the workspace), for the browser tab. */
const pageLabel = (path) => NAV.flatMap((s) => s.items).filter((i) => path === i.path || path.startsWith(`${i.path}/`))
  .sort((a, b) => b.path.length - a.path.length)[0]?.label ?? OTHER_PAGES.find(([p]) => path.startsWith(p))?.[1];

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

/** Signing out while checked in to work: asked first, because closing the app doesn't end their day. */
function StillCheckedIn({ onClose }) {
  const { api, signOut } = useClinic();
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const leave = async (checkOut) => {
    setBusy(checkOut ? 'out' : 'stay');
    setError(null);
    try {
      if (checkOut) await api('/attendance/check-out', { method: 'POST' });
      await signOut();
    } catch (err) {
      setError(err);
      setBusy(null);
    }
  };
  return (
    <Modal title="Check out too?" onClose={onClose} actions={(
      <>
        <button type="button" className="btn" disabled={!!busy} onClick={() => leave(false)}>{busy === 'stay' ? 'Signing out…' : 'Only sign out'}</button>
        <button type="button" className="btn primary" disabled={!!busy} onClick={() => leave(true)}>{busy === 'out' ? 'Checking out…' : 'Check out and sign out'}</button>
      </>
    )}>
      <p>You are still checked in to work. If you only sign out, your working time goes on.</p>
      <ErrorBox error={error} />
    </Modal>
  );
}

export default function ClinicLayout() {
  const { info, user, api, signOut, to } = useClinic();
  const meta = useClinicData('/meta');
  const [twoStep, setTwoStep] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const leave = async () => {
    const mine = meta.data?.modules?.attendance && !user?.support ? await api('/attendance/me').catch(() => null) : null;
    if (mine?.openSince) setLeaving(true);
    else signOut();
  };
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const closeRef = useRef(null);
  const wide = useWide();
  const navRef = useScrollCue('a.active', `${location.pathname}${open}`);
  useScrollTopOnOpen();
  useTitle(pageLabel(location.pathname.slice(to().length).replace(/^\/+/, '')), info.clinic.name);

  // The server signs staff out after the clinic's idle time (Audit & data); mirror that so an idle front-desk screen
  // locks itself.
  const idleMinutes = meta.data?.idleMinutes ?? 30;
  useEffect(() => {
    lastInput = Date.now();
    const bump = () => (lastInput = Date.now());
    const events = ['mousedown', 'keydown', 'scroll', 'touchstart'];
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const timer = setInterval(() => {
      if (Date.now() - Math.max(lastInput, lastActivityAt) > idleMinutes * 60_000) signOut(`You were signed out after ${idleMinutes} minutes idle. Sign in again.`);
    }, 30_000);
    return () => {
      clearInterval(timer);
      events.forEach((e) => window.removeEventListener(e, bump));
    };
  }, [signOut, idleMinutes]);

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
  // CareDayDesk support sees the setup and staff pages only.
  const sections = NAV.map((s) => ({ ...s, items: s.items.filter((i) => (!user?.support || ['setup', 'staff'].includes(i.path)) && canSee(user, i) && !(i.records && meta.data?.clinicalRecords === false) && !(i.module && (meta.data?.modules?.[i.module] ?? !i.startsOff) === false)) })).filter((s) => s.items.length);
  return (
    <div className={`shell clinic-shell${open ? ' nav-open' : ''}`}>
      <aside className="sidebar clinic-sidebar" id="sidebar" aria-label="Main menu">
        <div className="sidebar-head">
          <ClinicBrand clinic={clinic} to={to()} />
          <button ref={closeRef} type="button" className="icon-btn sidebar-close" onClick={() => setOpen(false)} aria-label="Close menu">
            <Icon name="close" size={20} />
          </button>
        </div>

        <nav className="clinic-nav" aria-label="Main" ref={navRef}>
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
            {user?.support ? <b>{user.name}</b> : <Link to={to('profile')} title="My profile"><b>{user?.name}</b></Link>}
            <span>{user?.roleLabel}</span>
          </div>
          {user?.canTurnOnTwoStep && (
            <button type="button" className="icon-btn" onClick={() => setTwoStep(true)} aria-label="Turn on 2-step sign-in" title="Turn on 2-step sign-in">
              <Icon name="shield" size={18} />
            </button>
          )}
          <button type="button" className="icon-btn" onClick={leave} aria-label="Sign out" title="Sign out">
            <Icon name="logout" size={18} />
          </button>
        </div>
      </aside>
      {twoStep && <TwoStepOn onClose={() => setTwoStep(false)} />}
      {leaving && <StillCheckedIn onClose={() => setLeaving(false)} />}
      <div className="sidebar-backdrop" onClick={() => setOpen(false)} aria-hidden="true" />

      <div className="shell-main">
        <header className="mobile-bar">
          <button type="button" className="icon-btn" onClick={() => setOpen(true)} aria-label="Open menu" aria-expanded={open} aria-controls="sidebar">
            <Icon name="menu" size={22} />
          </button>
          <ClinicBrand clinic={clinic} to={to()} />
          {!wide && <Alerts compact />}
        </header>
        {meta.error ? (
          <div className="page"><ErrorBox error={meta.error} onRetry={meta.reload} /></div>
        ) : !meta.data ? (
          <Loading />
        ) : (
          <MetaContext.Provider value={meta.data}>
            <div className="clinic-topbar-wrap">
              <header className="clinic-topbar">
                {user?.support
                  ? <p className="small"><b>Support access, view only</b> until {new Date(user.support.until).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}</p>
                  : <TopSearch />}
                {wide && <div className="clinic-topbar-right"><Alerts /></div>}
              </header>
            </div>
            <Outlet />
          </MetaContext.Provider>
        )}
      </div>
    </div>
  );
}
