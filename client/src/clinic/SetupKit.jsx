// Pieces shared by the setup pages: the frame with the setup menu, saving with feedback.
import { createContext, useContext, useEffect, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import Icon from '../components/Icon.jsx';
import { useScrollCue } from '../components/scroll.js';
import { useClinicMeta } from './ClinicLayout.jsx';
import { useClinic } from './session.jsx';

/**
 * The setup pages (A02): their menu, and the heading each one gets. Sections built later show as "Coming soon".
 * sub(meta) gives the line under the title.
 */
export const SETUP_PAGES = [
  { path: 'setup', label: 'Overview', title: 'Clinic setup', sub: () => 'Everything patients and staff rely on. Booking, billing and the patient portal use it everywhere.' },
  { path: 'setup/profile', label: 'Clinic profile', sub: () => 'Name, contact and address patients see' },
  { path: 'setup/hours', label: 'Hours & holidays', sub: (meta) => `When the clinic is open. Time zone: ${meta.timezone} (from country).` },
  { path: 'setup/rooms', label: 'Rooms & equipment', sub: () => 'A booking is offered only when its room and equipment are free.' },
  { path: 'setup/services', label: 'Services & prices', sub: (meta) => `What patients can book, how long it takes and what it costs, in ${meta.currency.code} (${meta.currency.symbol}).` },
  { path: 'setup/booking', label: 'Booking rules', sub: () => 'Notice, cancellation and no-shows' },
  { path: 'setup/tax', label: 'Tax & invoices', sub: () => 'Tax rates, registration and invoice numbering' },
  { path: 'setup/payments', label: 'Payments', sub: () => 'How patients pay online and at the clinic' },
  { path: 'setup/forms', label: 'Forms & consent', sub: () => 'Intake and consent forms patients sign' },
  { path: 'setup/modules', label: 'Modules', sub: () => 'Parts of the workspace you can turn off when your clinic doesn’t use them' },
];

// Lets a page inside the frame (the service editor) set its own title, line under it and breadcrumb.
const HeadContext = createContext(() => {});

/** head: { title, sub, crumbs: [[label, path?], ...] } after "Clinic setup". Back to the page's own on unmount. */
export function useSetupHead(head) {
  const setHead = useContext(HeadContext);
  const key = JSON.stringify(head);
  useEffect(() => {
    setHead(JSON.parse(key));
    return () => setHead(null);
  }, [key, setHead]);
}

/**
 * Clinic setup's frame (A02): the breadcrumb and title of the page open, the menu of setup pages beside it, and
 * the page itself.
 */
export function SetupShell() {
  const { to } = useClinic();
  const meta = useClinicMeta();
  const { pathname } = useLocation();
  const here = pathname.replace(/\/+$/, '');
  const page = [...SETUP_PAGES].reverse().find((p) => here === to(p.path) || here.startsWith(`${to(p.path)}/`)) ?? SETUP_PAGES[0];
  const overview = page.path === 'setup';
  const menuRef = useScrollCue('a.on', pathname);
  const [head, setHead] = useState(null);
  const crumbs = head?.crumbs ?? [[page.label]];
  return (
    <HeadContext.Provider value={setHead}>
    <div className="page setup-page">
      {!overview && (
        <nav className="breadcrumbs" aria-label="Breadcrumb">
          <span className="crumb"><Link to={to('setup')}>Clinic setup</Link></span>
          {crumbs.map(([label, path], i) => (
            <span key={i} className="crumb">
              <span aria-hidden="true">/</span>
              {path && i < crumbs.length - 1 ? <Link to={to(path)}>{label}</Link> : <span aria-current="page">{label}</span>}
            </span>
          ))}
        </nav>
      )}
      <div className="page-head">
        <div>
          <h1>{head?.title ?? page.title ?? page.label}</h1>
          <p className="sub">{head?.sub ?? page.sub(meta)}</p>
        </div>
      </div>
      <div className="setup-layout">
        <aside className="card setup-side">
          <nav aria-label="Clinic setup" ref={menuRef}>
            {SETUP_PAGES.map((p) => (
              <NavLink key={p.path} to={to(p.path)} end={p.path === 'setup'} className={({ isActive }) => (isActive ? 'on' : '')}>
                {p.label}
                {p.soon && <span className="setup-side-soon">Soon</span>}
              </NavLink>
            ))}
          </nav>
          <p className="setup-side-note">Practitioner hours and leave are on each person in <Link to={to('staff')}>Staff &amp; roles</Link>.</p>
        </aside>
        <div className="setup-main">
          <Outlet />
        </div>
      </div>
    </div>
    </HeadContext.Provider>
  );
}

/** A setup section not built yet. */
export function SetupSoon() {
  const { to } = useClinic();
  return (
    <div className="card empty-state">
      <span className="empty-icon" aria-hidden="true"><Icon name="clock" size={22} /></span>
      <h2>Coming soon</h2>
      <p className="muted">This part of the clinic setup is on its way. Everything else in the setup works today.</p>
      <Link to={to('setup')} className="btn mt-12">Back to the overview</Link>
    </div>
  );
}

/** Shown instead of Save buttons to staff who can see but not change the setup. */
export function ReadOnlyNote() {
  return (
    <div className="alert info row mb-16" role="note">
      <Icon name="lock" size={15} /> Only the owner, managers and clinic admins can change the clinic setup.
    </div>
  );
}

/** "A, B, C and 4 more": long lists of what was saved stay on one line. */
const listShort = (items, max = 3) => (items.length <= max + 1 ? items.join(', ') : `${items.slice(0, max).join(', ')} and ${items.length - max} more`);

/** What happened to the last save, as a message: the error, or what was saved. */
export function SaveMessage({ saver }) {
  const fieldErrors = Object.keys(saver.error?.fields ?? {}).length > 0;
  if (saver.error) return <span className="error-text" role="alert">{fieldErrors ? "Some fields need attention. They're marked in red." : saver.error.message}</span>;
  if (saver.message) return <span className="success-text"><Icon name="check" size={14} /> {saver.message}</span>;
  return null;
}

/**
 * Runs a save: busy while it runs, field errors to the form, a short "Saved" or "No changes" message after.
 * run(fn, setErrors) where fn returns the API result ({ changed: [...] } when there is one).
 */
export function useSaver() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [message, setMessage] = useState(null);
  const run = async (fn, setErrors) => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const r = await fn();
      setErrors?.({});
      const changed = r?.changed;
      setMessage(changed && !changed.length ? 'No changes to save.' : changed ? `Saved: ${listShort(changed)}.` : 'Saved.');
      return r;
    } catch (err) {
      setErrors?.(err.fields ?? {});
      setError(err);
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, message, run, clear: () => { setError(null); setMessage(null); } };
}

/** The bar that ends a setup page: what saving does (`note`), the result (the general error, or what was saved), Save. */
export function SaveRow({ saver, label = 'Save changes', note, disabled }) {
  return (
    <div className="card staff-bar mt-16">
      {note && <p>{note}</p>}
      <span className="setup-save-msg" aria-live="polite"><SaveMessage saver={saver} /></span>
      <button type="submit" className="btn primary" disabled={saver.busy || disabled}>{saver.busy ? 'Saving…' : label}</button>
    </div>
  );
}
