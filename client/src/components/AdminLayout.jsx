import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router';
import { useAuth } from '../auth.jsx';
import { api, lastActivityAt } from '../api.js';
import { statusLabel } from '../format.js';
import { MetaProvider } from '../meta.jsx';
import Icon from './Icon.jsx';
import logo from '../assets/logo.svg';
import logoLight from '../assets/logo-light.svg';

const IDLE_MS = 15 * 60_000;

const NAV = [
  { to: '/', label: 'Dashboard', icon: 'grid', end: true },
  { to: '/clinics', label: 'Clinics', icon: 'building' },
];

export const initials = (name = '') =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('');

function Brand() {
  return (
    <Link to="/" className="brand admin-brand" aria-label="CareDayDesk Admin">
      {/* The light logo on the dark sidebar, the usual one on the phone's white top bar. */}
      <img className="brand-logo on-dark" src={logoLight} alt="" />
      <img className="brand-logo on-light" src={logo} alt="" />
      <span className="brand-text"><small>Admin</small></span>
    </Link>
  );
}

/** "Tue 22 Dec 2026 · 10:10 IST" on this computer's clock, refreshed every minute. */
function TopbarDate() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);
  const date = now.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).replace(',', '');
  const time = now.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const zone = new Intl.DateTimeFormat('en-IN', { timeZoneName: 'short' }).formatToParts(now).find((p) => p.type === 'timeZoneName')?.value;
  return <span className="topbar-date">{date} · {time}{zone ? ` ${zone}` : ''}</span>;
}

/** Clinic search by name, workspace or city: opens the clinic. Enter opens the first match. The list loads on first use. */
function ClinicSearch() {
  const navigate = useNavigate();
  const location = useLocation();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [clinics, setClinics] = useState(null);
  const ref = useRef(null);
  useEffect(() => {
    setQ('');
    setOpen(false);
  }, [location.pathname]);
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
  const load = () => clinics === null && api('/clinics').then((d) => setClinics(d.clinics), () => setClinics([]));
  const needle = q.trim().toLowerCase();
  const found = needle && clinics ? clinics.filter((c) => `${c.name} ${c.slug} ${c.city ?? ''}`.toLowerCase().includes(needle)).slice(0, 8) : [];
  return (
    <div className="topbar-search" ref={ref}>
      <Icon name="search" size={17} />
      <input
        type="search"
        value={q}
        onChange={(e) => { setQ(e.target.value.replace(/^\s+/, '')); setOpen(true); load(); }}
        onFocus={() => { load(); if (q) setOpen(true); }}
        onKeyDown={(e) => { if (e.key === 'Enter' && found[0]) navigate(`/clinics/${found[0].id}`); }}
        placeholder="Search clinics by name, workspace or city"
        aria-label="Find a clinic"
        aria-expanded={open && !!needle}
        aria-controls="clinic-search-results"
      />
      {open && needle && (
        <div className="topbar-pop search-pop" id="clinic-search-results">
          {found.length ? (
            <ul aria-label="Matching clinics">
              {found.map((c) => (
                <li key={c.id}>
                  <Link to={`/clinics/${c.id}`}><b>{c.name}</b><span>{[c.city, c.slug, statusLabel(c)].filter(Boolean).join(' · ')}</span></Link>
                </li>
              ))}
            </ul>
          ) : <p className="topbar-pop-empty" role="status">{clinics === null ? 'Searching…' : 'No clinics match.'}</p>}
        </div>
      )}
    </div>
  );
}

export default function AdminLayout() {
  const { admin, signOut } = useAuth();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const closeRef = useRef(null);

  // The server ends sessions after 15 minutes idle; mirror that so an idle tab doesn't sit on stale data.
  useEffect(() => {
    let lastInput = Date.now();
    const bump = () => (lastInput = Date.now());
    const events = ['mousedown', 'keydown', 'scroll', 'touchstart'];
    events.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const timer = setInterval(() => {
      const last = Math.max(lastInput, lastActivityAt);
      if (Date.now() - last > IDLE_MS) signOut('Your session ended after 15 minutes idle. Sign in again.');
    }, 30_000);
    return () => {
      clearInterval(timer);
      events.forEach((e) => window.removeEventListener(e, bump));
    };
  }, [signOut]);

  // Mobile drawer: close on navigation and Escape, lock page scroll while open.
  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [open]);

  const role = admin?.role === 'super_admin' ? 'Super-admin' : 'Support';

  return (
    <div className={`shell${open ? ' nav-open' : ''}`}>
      <aside className="sidebar" id="sidebar" aria-label="Main menu">
        <div className="sidebar-head">
          <Brand />
          <button ref={closeRef} type="button" className="icon-btn sidebar-close" onClick={() => setOpen(false)} aria-label="Close menu">
            <Icon name="close" size={20} />
          </button>
        </div>

        <nav className="sidebar-nav" aria-label="Main">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end}>
              <Icon name={n.icon} size={19} />
              <span>{n.label}</span>
            </NavLink>
          ))}
        </nav>

        <div className="sidebar-user">
          <span className="avatar" aria-hidden="true">{initials(admin?.name)}</span>
          <div className="sidebar-who">
            <b>{admin?.name}</b>
            <span>{role}</span>
          </div>
          <button type="button" className="icon-btn" onClick={() => signOut()} aria-label="Sign out" title="Sign out">
            <Icon name="logout" size={19} />
          </button>
        </div>
      </aside>
      <div className="sidebar-backdrop" onClick={() => setOpen(false)} aria-hidden="true" />

      <div className="shell-main">
        <header className="mobile-bar">
          <button type="button" className="icon-btn" onClick={() => setOpen(true)} aria-label="Open menu" aria-expanded={open} aria-controls="sidebar">
            <Icon name="menu" size={22} />
          </button>
          <Brand />
          <Link to="/clinics/new" className="icon-btn primary" aria-label="Create clinic" title="Create clinic">
            <Icon name="plus" size={20} strokeWidth={2.2} />
          </Link>
        </header>
        {/* The same fixed header as the clinic panel (its classes are shared). */}
        <div className="clinic-topbar-wrap">
          <header className="clinic-topbar">
            <ClinicSearch />
            <div className="clinic-topbar-right">
              <TopbarDate />
            </div>
          </header>
        </div>
        <MetaProvider>
          <Outlet />
        </MetaProvider>
      </div>
    </div>
  );
}
