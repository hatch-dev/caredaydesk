// Shared pieces of the patient portal: data loading, the signed-in patient, hold tokens, the step header,
// the "what you chose" summary and the mobile sign-in card.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { BASE, api } from '../api.js';
import { useTitle } from '../title.js';
import Icon from '../components/Icon.jsx';
import logoLight from '../assets/logo-light.svg';
import NotePopups, { usePopups } from '../components/NotePopups.jsx';
import { listen } from '../live.js';
import PhoneInput, { countryOfNumber, fullNumber, localNumber } from '../components/PhoneInput.jsx';

// ---------------------------------------------------------------- data
/** A hold made before signing in is continued with its token, kept for this tab. */
const TOKENS = 'cdd_hold_tokens';
const readTokens = () => {
  try {
    return JSON.parse(sessionStorage.getItem(TOKENS) || '{}');
  } catch {
    return {};
  }
};
export const holdTokenOf = (id) => (id ? readTokens()[id] ?? null : null);
export function rememberHold(id, token) {
  try {
    sessionStorage.setItem(TOKENS, JSON.stringify({ ...readTokens(), [id]: token }));
  } catch {
    /* private mode: the hold still works once signed in */
  }
}

/** Calls /api/portal…; `hold` adds that hold's token. */
export const portal = (path, { hold, ...opts } = {}) => {
  const token = holdTokenOf(hold);
  return api(`/portal${path}`, token ? { ...opts, headers: { 'X-Hold-Token': token } } : opts);
};

/** GET with loading and error state; `reload` fetches again. */
export function usePortal(path, { hold } = {}) {
  const [state, setState] = useState({ data: null, error: null });
  // Only the latest request's answer is used: an earlier, slower one (e.g. the list from before "Near me" was
  // turned on) must not land on top of it.
  const latest = useRef(0);
  const load = useCallback(() => {
    if (!path) return;
    const id = ++latest.current;
    portal(path, { hold }).then(
      (data) => id === latest.current && setState({ data, error: null }),
      (error) => id === latest.current && setState((s) => ({ data: s.data, error })),
    );
  }, [path, hold]);
  useEffect(() => {
    setState({ data: null, error: null });
    load();
  }, [load]);
  return { ...state, reload: load };
}

// ---------------------------------------------------------------- the signed-in patient
const PatientContext = createContext(null);
/** `me` for someone signed out, as the server sends it: the booking form needs the genders. */
export const SIGNED_OUT = { signedIn: false, genders: ['Female', 'Male'] };
const RETRY_AFTER = [1000, 2000, 4000];
export function PatientProvider({ children }) {
  const [me, setMe] = useState(null);
  // A request that fails (a restart, a dropped connection) says nothing about being signed in: ask again, and if there
  // is still no answer keep what was known.
  const reload = useCallback(async () => {
    for (let i = 0; ; i++) {
      try {
        setMe(await portal('/me'));
        return;
      } catch {
        if (i === RETRY_AFTER.length) break;
        await new Promise((done) => { setTimeout(done, RETRY_AFTER[i]); });
      }
    }
    setMe((known) => known ?? SIGNED_OUT);
  }, []);
  useEffect(() => {
    reload();
  }, [reload]);
  // The bell: loaded once signed in, and again each time the server says something changed (or every minute without it).
  const [notes, setNotes] = useState(null);
  const signedIn = !!me?.signedIn;
  const loadNotes = useCallback(() => portal('/notifications').then(setNotes, () => {}), []);
  useEffect(() => {
    if (!signedIn) { setNotes(null); return undefined; }
    loadNotes();
    const stop = listen('/portal/notifications/stream', loadNotes);
    const timer = setInterval(() => { if (document.visibilityState === 'visible') loadNotes(); }, 60_000);
    return () => { stop(); clearInterval(timer); };
  }, [signedIn, loadNotes]);
  const readNote = useCallback((body) => portal('/notifications/read', { method: 'POST', body }).then(loadNotes, () => {}), [loadNotes]);
  const [popups, closePopup] = usePopups(notes?.items, true);
  return (
    <PatientContext.Provider value={{ me, reload, setMe, notes, loadNotes, readNote }}>
      {children}
      {signedIn && <NotePopups popups={popups} to={(n) => n.path ?? '/my'} onOpen={(n) => readNote({ ids: [n.id] })} onClose={closePopup} />}
    </PatientContext.Provider>
  );
}
export const usePatient = () => useContext(PatientContext);

/** The bell in the portal's top bar, for someone signed in: how many are unread, and the way to the list. */
function Bell() {
  const { me, notes } = usePatient();
  if (!me?.signedIn) return null;
  const n = notes?.unread ?? 0;
  return (
    <Link to="/my/notifications" className="pt-bell" aria-label={`Notifications${n ? `, ${n} unread` : ''}`}>
      <Icon name="bell" size={20} />
      {n > 0 && <span className="pt-bell-count" aria-hidden="true">{n > 99 ? '99+' : n}</span>}
    </Link>
  );
}

// ---------------------------------------------------------------- formatting
export function money(amount, currency = 'INR') {
  if (amount == null) return '';
  const whole = Number(amount) % 1 === 0;
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }).format(amount);
}
export const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
export const dateLabel = (iso, opts = { weekday: 'short', day: 'numeric', month: 'short' }) =>
  new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' });
/** "Wed 16 Dec, 10:30" for an instant, in the clinic's time zone. */
export const instantLabel = (v, timeZone) =>
  new Date(v).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone }).replace(' at ', ', ');

/** Seconds left on a hold, counting down; calls onEnd once at zero. */
export function useCountdown(seconds, onEnd) {
  const [left, setLeft] = useState(seconds);
  const ended = useRef(onEnd);
  ended.current = onEnd;
  useEffect(() => {
    setLeft(seconds);
    if (seconds == null) return undefined;
    const end = Date.now() + seconds * 1000;
    const id = setInterval(() => {
      const s = Math.max(0, Math.round((end - Date.now()) / 1000));
      setLeft(s);
      if (s === 0) {
        clearInterval(id);
        ended.current?.();
      }
    }, 1000);
    return () => clearInterval(id);
  }, [seconds]);
  return left;
}

// ---------------------------------------------------------------- layout
// Each clinic has its own booking page (/book/:slug), so booking starts at the service.
export const STEPS = ['Service', 'Practitioner', 'Time', 'Details', 'Deposit', 'Done'];

// The clinic last booked with on this device: "Book" links go back to its page.
const CLINIC_KEY = 'pt-clinic';
export function rememberClinic(slug) { try { if (slug) localStorage.setItem(CLINIC_KEY, slug); } catch { /* private mode */ } }
export const lastClinicSlug = () => { try { return localStorage.getItem(CLINIC_KEY); } catch { return null; } };

/** The step bar: a numbered dot per step (a tick once done), and "Step 2 of 6 · Practitioner" for phones and screen readers. */
export function StepBar({ steps, step }) {
  return (
    <div className="pt-steps">
      <ol className="pt-bar" aria-hidden="true" style={{ gridTemplateColumns: `repeat(${steps.length}, minmax(0, 1fr))` }}>
        {steps.map((s, i) => (
          <li key={s} className={i < step - 1 ? 'on done' : i === step - 1 ? 'on now' : ''}>
            <span className="pt-bar-line" />
            <span className="pt-bar-dot">{i < step - 1 ? <Icon name="check" size={13} /> : i + 1}</span>
            <span className="pt-bar-label">{s}</span>
          </li>
        ))}
      </ol>
      <p className="pt-step-label">Step {step} of {steps.length} · {steps[step - 1]}</p>
    </div>
  );
}

/**
 * The portal page: a navy brand bar, then a navy band (the admin and clinic panels' colours) with the step bar when
 * `step` is given (labelled on wide screens) and the title with a back button, then the content. With `aside` (the booking so far), wide screens show it in a sticky column on the right;
 * phones show it above the content. `banner` (e.g. the hold countdown) goes above both.
 */
export function PortalPage({ title, subtitle, back, step, children, tabs, aside, banner }) {
  useTitle(title);
  const onMyPages = useLocation().pathname.startsWith('/my');
  // Every page is the same width, so its content lines up with the bar above. Booking steps 1 to 5 keep the "Your booking" column while they load
  // (a placeholder until the summary arrives), so nothing narrows and then stretches once the data is in.
  const bookingStep = step >= 1 && step <= 5;
  // The bar and the band are fixed at the top. Once the page scrolls they shrink to the logo bar and a slim step
  // line, and grow back near the top (two thresholds, so it doesn't flicker). A spacer keeps their full height in
  // the page, so shrinking never moves the content. Their current height keeps the booking summary and jumps to a
  // field below them.
  const topRef = useRef(null);
  const [topH, setTopH] = useState(0);
  const [fullH, setFullH] = useState(0);
  const [compact, setCompact] = useState(false);
  const compactRef = useRef(false);
  const toggledAt = useRef(0);
  if (compactRef.current !== compact) {
    compactRef.current = compact;
    toggledAt.current = Date.now();
  }
  useLayoutEffect(() => {
    const el = topRef.current;
    if (!el) return undefined;
    const measure = () => {
      const h = el.offsetHeight;
      setTopH(h);
      // While growing back, keep the largest height seen; otherwise follow it (a title that got shorter).
      if (!compactRef.current) setFullH((f) => (Date.now() - toggledAt.current > 350 ? h : Math.max(f, h)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // Grown back: once it has settled, the spacer takes the real height. A height from before (another step's title, a
  // phone that was turned) would otherwise leave an empty gap under the band.
  useEffect(() => {
    if (compact) return undefined;
    const id = setTimeout(() => { if (topRef.current) setFullH(topRef.current.offsetHeight); }, 400);
    return () => clearTimeout(id);
  }, [compact]);
  // Each page and each booking step opens at the top with the full band: the scroll left over from the step before
  // (or a reload) would otherwise open it shrunk.
  const { pathname } = useLocation();
  useLayoutEffect(() => {
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
    window.scrollTo(0, 0);
    setCompact(false);
  }, [pathname, step]);
  useEffect(() => {
    const onScroll = () => setCompact((c) => (c ? window.scrollY > 24 : window.scrollY > 72));
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);
  // The page's own scrollbar would run up beside the fixed top block; the portal scrolls without one.
  useEffect(() => {
    document.documentElement.classList.add('pt-root');
    return () => document.documentElement.classList.remove('pt-root');
  }, []);
  useEffect(() => {
    document.documentElement.style.scrollPaddingTop = topH ? `${topH + 12}px` : '';
    return () => { document.documentElement.style.scrollPaddingTop = ''; };
  }, [topH]);
  return (
    <div className={`pt ${step ? 'in-steps' : ''}`} style={{ '--pt-top': `${topH}px` }}>
      <div className="pt-top-space" style={{ height: fullH }} aria-hidden="true" />
      {/* Reaching the back button with the keyboard brings the full band back. */}
      <div className={`pt-top ${compact ? 'compact' : ''}`} ref={topRef} onFocusCapture={() => setCompact(false)}>
      <header className="pt-head">
        <div className="pt-head-in">
          <Link to="/book" className="pt-logo" aria-label="CareDayDesk">
            <img src={logoLight} alt="" />
          </Link>
          <div className="pt-head-right">
            {!tabs && !onMyPages && <Link to="/my" className="pt-head-link"><Icon name="calendarCheck" size={18} />My bookings</Link>}
            {tabs && <PortalTabs head />}
            <Bell />
          </div>
        </div>
      </header>
      <div className="pt-hero">
        <div className={`pt-hero-in wide ${step ? 'has-steps' : 'no-steps'}`}>
        {step && (
          <StepBar steps={STEPS} step={step} />
        )}
        <div className="pt-fold">
          <div className="pt-fold-in">
            <div className="pt-titles">
              {back && <Link to={back} className="pt-back" aria-label="Back"><Icon name="chevron" size={18} /></Link>}
              <div className="pt-titles-text">
                <h1>{title}</h1>
                {/* A step page keeps its subtitle line while loading, so the band doesn't grow when it arrives. */}
                {subtitle ? <p>{subtitle}</p> : step ? <p aria-hidden="true">{'\u00a0'}</p> : null}
              </div>
            </div>
          </div>
        </div>
        </div>
      </div>
      </div>
      <main className={`pt-main wide ${tabs ? 'with-tabs' : ''}`}>
        {banner}
        {aside || bookingStep ? (
          <div className={`pt-layout ${step ? 'on-step' : ''} ${step === 1 ? 'first-step' : ''}`}>
            <aside className="pt-aside" aria-label="Your booking">
              <h2 className="pt-aside-title"><Icon name="clipboardCheck" size={15} />Your booking<span className="pt-secure-badge"><Icon name="shieldCheck" size={14} />Secure booking</span></h2>
              {aside || (
                <dl className="pt-summary pt-summary-wait" aria-busy="true">
                  <div><span className="pt-summary-icon tone-clinic" aria-hidden="true"><Icon name="hospital" size={16} /></span><dt>Clinic</dt><dd><span className="pt-sk pt-sk-l1" /></dd><span /></div>
                </dl>
              )}
              <ul className="pt-aside-notes">
                <li><span className="pt-note-ic" aria-hidden="true"><Icon name="padlock" size={17} /></span>Your information is encrypted and secure</li>
                <li><span className="pt-note-ic" aria-hidden="true"><Icon name="listChecks" size={17} /></span>A simple, clear {STEPS.length}-step booking process</li>
              </ul>
            </aside>
            <div className="pt-content">{children}</div>
          </div>
        ) : children}
        {step && (
          <div className="pt-trust-bar">
          <ul className="pt-trust" aria-label="About booking here">
            <li><span className="pt-trust-ic" aria-hidden="true"><Icon name="shieldLock" size={26} /></span><span><b>Trusted &amp; secure</b><span>Your health data is protected</span></span></li>
            <li><span className="pt-trust-ic" aria-hidden="true"><Icon name="listChecks" size={26} /></span><span><b>Transparent &amp; simple</b><span>A clear {STEPS.length}-step booking process</span></span></li>
            <li><span className="pt-trust-ic" aria-hidden="true"><Icon name="supportAgent" size={26} /></span><span><b>Here to help</b><span>Your clinic helps if you get stuck</span></span></li>
          </ul>
          </div>
        )}
      </main>
      {tabs && <PortalTabs />}
    </div>
  );
}

/** "Questions?" beside a record: the clinic's number, on a card of its own. */
export function AskClinic({ title, clinic, phone }) {
  return (
    <section className="pt-card">
      <h2 className="pt-h2 mt-0">{title}</h2>
      <p className="muted small">{phone ? `Call ${clinic}.` : `Ask ${clinic}.`}</p>
      {phone && <a className="btn block mt-12 pt-icon-btn" href={`tel:${phone.replace(/[^+0-9]/g, '')}`}><Icon name="phone" size={16} />{phone}</a>}
    </section>
  );
}

/** Signed-in navigation: in the top bar on wide screens (`head`), a bar at the bottom on phones and tablets. */
function PortalTabs({ head = false }) {
  const here = window.location.pathname.slice(BASE.length);
  const tabs = [
    { to: '/my/home', label: 'Home', short: 'Home', icon: 'grid', on: here === '/my/home' },
    { to: '/my', label: 'Bookings', short: 'Bookings', icon: 'calendar', on: here === '/my' },
    { to: '/my/bills', label: 'Bills & records', short: 'Bills', icon: 'receipt', on: here.startsWith('/my/bills') },
    // On phones the bar at the bottom has room for five; messages are reached from Home and from each booking.
    ...(head ? [{ to: '/my/messages', label: 'Ask the clinic', short: 'Ask', icon: 'message', on: here.startsWith('/my/messages') }] : []),
    { to: '/my/profile', label: 'Profile & family', short: 'Profile', icon: 'users', on: here.startsWith('/my/profile') },
    { to: '/book', label: 'Book', short: 'Book', icon: 'plus', on: here.startsWith('/book'), book: true },
  ];
  return (
    <nav className={head ? 'pt-head-nav' : 'pt-tabs'} aria-label="My account">
      {tabs.map((t) => (
        <Link key={t.to} to={t.to} className={`${t.on ? 'on' : ''} ${t.book ? 'book' : ''}`} aria-current={t.on ? 'page' : undefined} aria-label={t.label}>
          <span className="pt-tab-ic" aria-hidden="true"><Icon name={t.icon} size={18} /></span>
          <span className="pt-tab-label full" aria-hidden="true">{t.label}</span>
          <span className="pt-tab-label short" aria-hidden="true">{t.short}</span>
        </Link>
      ))}
    </nav>
  );
}

const SUMMARY_ICONS = { Clinic: 'hospital', Service: 'stethoscope', Practitioner: 'user', Time: 'clock', Patient: 'users', 'Current time': 'calendar', 'New time': 'clock' };

/** Avatar colour picked from the name, so each clinic or practitioner keeps one. */
export const toneOf = (name = '') => [...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7) % 6;

/** "Clinic / Service / Practitioner / Time" with Change links. Rows: [{ label, value, to | onChange }]. */
export function Summary({ rows }) {
  return (
    <dl className="pt-summary">
      {rows.filter(Boolean).map((r) => (
        <div key={r.label}>
          <span className={`pt-summary-icon tone-${r.label.toLowerCase().replace(/\s+/g, '-')}`} aria-hidden="true"><Icon name={SUMMARY_ICONS[r.label] ?? 'info'} size={16} /></span>
          <dt>{r.label}</dt>
          <dd>{r.value}</dd>
          {r.to ? (
            <Link to={r.to} className="pt-change" aria-label={`Change ${r.label.toLowerCase()}`}>Change</Link>
          ) : r.onChange ? (
            <button type="button" className="linklike pt-change" onClick={r.onChange} aria-label={`Change ${r.label.toLowerCase()}`}>Change</button>
          ) : <span />}
        </div>
      ))}
    </dl>
  );
}

/**
 * Loading placeholders shaped like what is coming (grey shimmer blocks), in place of a spinner, so the page already
 * looks like itself and the content fades in where the shapes were. kind: cards | picker | times | form | list | detail | lines.
 */
export function Skeleton({ kind = 'list' }) {
  const head = (
    <div className="pt-sk-head">
      <span className="pt-sk pt-sk-eyebrow" />
      <span className="pt-sk pt-sk-title" />
      <span className="pt-sk pt-sk-line" />
    </div>
  );
  const rows = (n, cls) => Array.from({ length: n }, (_, i) => <span key={i} className={`pt-sk ${cls}`} />);
  const body = {
    cards: (
      <>
        {head}
        <div className="pt-sk-cards">
          {Array.from({ length: 4 }, (_, i) => (
            <div key={i} className="pt-sk-card">
              <span className="pt-sk pt-sk-ic" />
              <span className="pt-sk-text"><span className="pt-sk pt-sk-l1" /><span className="pt-sk pt-sk-l2" /></span>
            </div>
          ))}
        </div>
      </>
    ),
    picker: (
      <>
        {head}
        <div className="pt-card pt-sk-box">
          <span className="pt-sk pt-sk-l1" />
          <div className="pt-sk-days">{rows(14, 'pt-sk-day')}</div>
          <div className="pt-sk-times">{rows(6, 'pt-sk-time')}</div>
        </div>
      </>
    ),
    times: <div className="pt-sk-times">{rows(6, 'pt-sk-time')}</div>,
    form: (
      <>
        {head}
        <div className="pt-card pt-sk-box">
          {Array.from({ length: 4 }, (_, i) => <div key={i} className="pt-sk-field"><span className="pt-sk pt-sk-label" /><span className="pt-sk pt-sk-input" /></div>)}
          <span className="pt-sk pt-sk-button" />
        </div>
      </>
    ),
    list: (
      <div className="pt-sk-list">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="pt-card pt-sk-item">
            <span className="pt-sk pt-sk-date" />
            <span className="pt-sk-text"><span className="pt-sk pt-sk-l1" /><span className="pt-sk pt-sk-l2" /><span className="pt-sk pt-sk-l3" /></span>
          </div>
        ))}
      </div>
    ),
    detail: (
      <div className="pt-card pt-sk-box">
        <span className="pt-sk pt-sk-title" />
        {rows(5, 'pt-sk-row')}
      </div>
    ),
    lines: <div className="pt-sk-box plain">{rows(3, 'pt-sk-row')}</div>,
  }[kind];
  return (
    <div className={`pt-skeleton ${kind}`} role="status" aria-live="polite">
      <span className="sr-only">Loading…</span>
      <div aria-hidden="true">{body}</div>
    </div>
  );
}

/** A booking step's opening: "Book an appointment", the step's question as a large title, and one line of help. */
export function StepHead({ title, text, eyebrow = 'Book an appointment', id }) {
  return (
    <div className="pt-intro">
      <p className="pt-eyebrow">{eyebrow}</p>
      <h2 id={id}>{title}</h2>
      {text && <p>{text}</p>}
    </div>
  );
}

/**
 * The specialty tabs. On wide screens they wrap onto more rows, so every specialty shows. On phones they stay on one
 * row that scrolls sideways: a fade and an arrow on the side that has more, and the chosen tab is scrolled into view.
 */
export function SpecialtyTabs({ options, value, onChange }) {
  const row = useRef(null);
  const [more, setMore] = useState({ left: false, right: false });
  const measure = () => {
    const el = row.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setMore((m) => (m.left === left && m.right === right ? m : { left, right }));
  };
  useLayoutEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [options.length]);
  // When they pick a tab (not on load, which could move the page).
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    row.current?.querySelector('button.on')?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [value]);
  const nudge = (dir) => row.current?.scrollBy({ left: dir * row.current.clientWidth * 0.7, behavior: 'smooth' });
  return (
    <div className={`pt-spec-wrap${more.left ? ' more-left' : ''}${more.right ? ' more-right' : ''}`}>
      <div ref={row} className="pt-spec-tabs" role="group" aria-label="Specialty" onScroll={measure}>
        {options.map(([key, label, count]) => (
          <button key={key || 'all'} type="button" aria-pressed={value === key} className={value === key ? 'on' : ''} onClick={() => onChange(key)}>
            {label}
            <span className="pt-spec-count">{count}</span>
          </button>
        ))}
      </div>
      {/* Mouse users on a narrow window: the arrows scroll the row; touch users swipe. */}
      {more.left && <button type="button" className="pt-spec-arrow prev" aria-label="Earlier specialties" tabIndex={-1} onClick={() => nudge(-1)}><Icon name="chevron" size={16} /></button>}
      {more.right && <button type="button" className="pt-spec-arrow next" aria-label="More specialties" tabIndex={-1} onClick={() => nudge(1)}><Icon name="chevron" size={16} /></button>}
    </div>
  );
}

/** The practitioner's photo when there is one (and it loads), else their initials on a colour. */
export function PractitionerMark({ p }) {
  const [broken, setBroken] = useState(false);
  if (p.photoUrl && !broken) {
    return <span className="pt-avatar photo" aria-hidden="true"><img src={p.photoUrl} alt="" onError={() => setBroken(true)} /></span>;
  }
  return <span className={`pt-avatar tone-${toneOf(p.name)}`} aria-hidden="true">{p.initials}</span>;
}

/** "Time held for 9:42": counts down and calls onEnd when the time runs out. */
export function HoldTimer({ seconds, onEnd }) {
  const left = useCountdown(seconds, onEnd);
  return (
    <p className={`pt-timer ${left < 60 ? 'low' : ''}`} role="timer" aria-live={left < 60 ? 'polite' : 'off'}>
      <span className="pt-timer-ic"><Icon name="clock" size={17} /></span>
      <span>Time held for <b>{clock(left)}</b>. Released if you don't finish.</span>
    </p>
  );
}

/** A choice card (clinic, service, practitioner). */
export function ChoiceCard({ onClick, disabled, children, selected, label, pressed }) {
  return (
    <button type="button" className={`pt-choice ${selected ? 'on' : ''}`} onClick={onClick} disabled={disabled} aria-label={label} aria-pressed={pressed}>
      {children}
      {!disabled && pressed === undefined && <span className="pt-go" aria-hidden="true"><Icon name="arrow" size={18} /></span>}
    </button>
  );
}

/**
 * The kind of care an emergency or "Others" visit needs, so it goes to the right kind of practitioner. Nothing to ask
 * (one kind only): not shown.
 */
export function CareField({ options, value, onChange, error, label = 'What kind of care do you need?' }) {
  if (!options?.length) return null;
  return (
    <fieldset id="care" className="field plain-fieldset">
      <legend className="field-legend">{label} <span className="req" aria-hidden="true">*</span></legend>
      <div className="chips pt-problems pt-care">
        {options.map((k) => <label key={k.key} className={`chip ${value === k.key ? 'on' : ''}`}><input type="radio" name="care" checked={value === k.key} onChange={() => onChange(k.key)} />{k.label}</label>)}
      </div>
      <FieldErr msg={error} />
    </fieldset>
  );
}

export function FieldErr({ msg, id }) {
  return msg ? <span className="error" id={id}>{msg}</span> : null;
}

// ---------------------------------------------------------------- sign in with a code
/** Mobile number (or email) and a 6-digit code. Calls onSignedIn after the code is accepted. */
// The country list for the phone box: loaded once, with India until it arrives (and if it can't load).
const INDIA = [{ code: 'IN', name: 'India', dialCode: '+91', phoneExample: '81234 56789', phoneDigits: { max: 10, mobileMax: 10, trunk: '0' } }];
let countriesOnce = null;
function useSignInCountries() {
  const [list, setList] = useState(INDIA);
  useEffect(() => {
    let live = true;
    countriesOnce ??= portal('/countries').then((r) => r.countries).catch(() => { countriesOnce = null; return INDIA; });
    countriesOnce.then((l) => live && setList(l));
    return () => { live = false; };
  }, []);
  return list;
}

// The phone box starts on the clinic's country; on pages without a clinic, on the last clinic the patient looked at.
const COUNTRY_KEY = 'cdd.portal.country';
export function rememberCountry(code) {
  try { if (code) localStorage.setItem(COUNTRY_KEY, code); } catch { /* private mode: India is used */ }
}
const lastCountry = () => { try { return localStorage.getItem(COUNTRY_KEY); } catch { return null; } };

/**
 * A mobile number box with the country code in front, as on sign-in. `value` and onChange use the international
 * format ("+91 98450 12345"); the country starts from the saved number, else the clinic's (or the last one looked at).
 */
export function MobileField({ id, label = 'Mobile number', required = false, optional = false, hint, value, onChange, error, country: clinicCountry }) {
  const countries = useSignInCountries();
  const start = clinicCountry || lastCountry() || 'IN';
  const [country, setCountry] = useState(() => countryOfNumber(value, countries, start));
  const find = (code) => countries.find((c) => c.code === code);
  const chosen = find(country);
  // What is typed, without the country code (kept as typed, spaces and all).
  const [typed, setTyped] = useState(() => localNumber(value, chosen));
  // A number from outside (another person picked, the saved one loaded, or the full country list arriving).
  useEffect(() => {
    if (fullNumber(typed, chosen) === String(value ?? '').trim()) return;
    const code = countryOfNumber(value, countries, country);
    setCountry(code);
    setTyped(localNumber(value, find(code)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, countries]);
  return (
    <div className="field">
      <label htmlFor={id}>{label} {required && <span className="req" aria-hidden="true">*</span>}{optional && <span className="opt">Optional</span>}</label>
      <div className={error ? 'invalid' : ''}>
        <PhoneInput id={id} mobile countries={countries} value={typed}
          country={country}
          onCountryChange={(c) => {
            const next = c || 'IN';
            setCountry(next);
            onChange(fullNumber(typed, find(next)));
          }}
          onChange={(v) => {
            const t = v.replace(/[^0-9 ]/g, '');
            setTyped(t);
            onChange(fullNumber(t, chosen));
          }} />
      </div>
      {hint && !error && <span className="hint">{hint}</span>}
      <FieldErr msg={error} />
    </div>
  );
}

/** A password box with a Show / Hide button. */
export function PasswordField({ id, label, value, onChange, error, hint, autoComplete = 'current-password', placeholder = 'Your password', autoFocus = false }) {
  const [show, setShow] = useState(false);
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="pt-pass">
        <input id={id} className="input" type={show ? 'text' : 'password'} autoComplete={autoComplete} placeholder={placeholder} value={value}
          onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} aria-describedby={hint ? `${id}-hint` : undefined} />
        <button type="button" className="pt-pass-eye" aria-label={show ? 'Hide password' : 'Show password'} aria-pressed={show} onClick={() => setShow((v) => !v)}>
          <Icon name={show ? 'eyeOff' : 'eye'} size={18} />
        </button>
      </div>
      {hint && <p id={`${id}-hint`} className="hint">{hint}</p>}
      <FieldErr msg={error} />
    </div>
  );
}

const errorsOf = (err) => (Object.keys(err.fields ?? {}).length ? err.fields : { form: err.message });

/**
 * Sign in with email and password, with "Forgot password?" (a reset link by email). A first booking makes the account,
 * so there is no sign-up here.
 */
export function SignInCard({ onSignedIn, title = 'Sign in', page = false, email: startEmail = '', note = null }) {
  const [mode, setMode] = useState('login'); // login | forgot | sent
  const [email, setEmail] = useState(startEmail);
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [devToken, setDevToken] = useState(null);
  useEffect(() => { if (startEmail) setEmail(startEmail); }, [startEmail]);
  useEffect(() => {
    if (!page) return;
    document.getElementById(mode === 'login' && email ? 'pt-password' : 'pt-email')?.focus();
  }, [page, mode]); // eslint-disable-line react-hooks/exhaustive-deps

  const login = async (e) => {
    e.preventDefault();
    const missing = {};
    if (!email) missing.email = 'Enter your email';
    if (!password) missing.password = 'Enter your password';
    if (Object.keys(missing).length) return setErrors(missing);
    setBusy(true);
    setErrors({});
    try {
      await portal('/auth/login', { method: 'POST', body: { email, password } });
      await onSignedIn?.();
    } catch (err) {
      setErrors(errorsOf(err));
    } finally {
      setBusy(false);
    }
  };
  const forgot = async (e) => {
    e.preventDefault();
    if (!email) return setErrors({ email: 'Enter your email' });
    setBusy(true);
    setErrors({});
    try {
      const r = await portal('/auth/forgot', { method: 'POST', body: { email } });
      setDevToken(r.devToken ?? null);
      setMode('sent');
    } catch (err) {
      setErrors(errorsOf(err));
    } finally {
      setBusy(false);
    }
  };
  const go = (m) => { setMode(m); setErrors({}); };

  const heading = mode === 'login' ? title : mode === 'forgot' ? 'Reset your password' : 'Check your email';
  const sub = mode === 'login'
    ? 'Sign in with the email and password from your booking email.'
    : mode === 'forgot' ? 'We’ll email you a link to choose a new password.' : `If ${email} has an account, a reset link is on its way. It works for 1 hour.`;

  return (
    <section className={`pt-card pt-signin ${page ? 'page' : ''}`} aria-labelledby="signin-title">
      {page && <span className="pt-signin-badge" aria-hidden="true"><Icon name={mode === 'login' ? 'shieldLock' : 'mail'} size={26} /></span>}
      <h2 id="signin-title" className="pt-card-h">{!page && <span className="pt-ic blue"><Icon name="lock" size={16} /></span>}{heading}</h2>
      <p className="muted small pt-card-sub">{sub}</p>
      {note && mode === 'login' && <p className="alert info pt-signin-note">{note}</p>}
      {mode === 'sent' ? (
        <div className="pt-form">
          <p className="pt-sent-to"><Icon name="mail" size={14} /><span>Sent to <b>{email}</b></span></p>
          {devToken && <p className="muted small">Development: <a href={`${BASE}/my/reset-password?token=${devToken}`}>open the reset link</a></p>}
          <p className="muted small">Not there? Look in your spam folder, or <button type="button" className="linklike" onClick={() => go('forgot')}>send it again</button>.</p>
          <button type="button" className="btn primary block pt-icon-btn pt-signin-go" onClick={() => go('login')}><Icon name="arrowLeft" size={16} />Back to sign in</button>
        </div>
      ) : (
        <form onSubmit={mode === 'login' ? login : forgot} className="pt-form" noValidate>
          <div className="field">
            <label htmlFor="pt-email">Email</label>
            <input id="pt-email" className="input" type="email" inputMode="email" autoComplete="email" placeholder="e.g. name@example.com"
              value={email} onChange={(e) => setEmail(e.target.value.trim())} />
            <FieldErr msg={errors.email} />
          </div>
          {mode === 'login' && (
            <>
              <PasswordField id="pt-password" label="Password" value={password} onChange={setPassword} error={errors.password} />
              <p className="pt-forgot"><button type="button" className="linklike" onClick={() => go('forgot')}>Forgot password?</button></p>
            </>
          )}
          {errors.form && <p className="alert error">{errors.form}</p>}
          <button className="btn primary block pt-icon-btn pt-signin-go" disabled={busy}>
            {mode === 'login' ? (busy ? 'Signing in…' : <>Sign in<Icon name="arrow" size={16} /></>) : (busy ? 'Sending…' : <>Send reset link<Icon name="arrow" size={16} /></>)}
          </button>
          {mode === 'forgot' && <p className="muted small pt-center"><button type="button" className="linklike" onClick={() => go('login')}>Back to sign in</button></p>}
        </form>
      )}
    </section>
  );
}

/** Choose a new password: after a reset link (token), or (inline) to change it on the Profile page. */
export function NewPasswordCard({ token = null, current = false, inline = false, title, sub, onDone, onCancel }) {
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [old, setOld] = useState('');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  // A field's message goes once they change that field.
  const edited = (set, key) => (v) => { set(v); setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e)); };
  const save = async (e) => {
    e.preventDefault();
    const missing = {};
    if (current && !old) missing.current = 'Enter your current password';
    if (password.length < 8) missing.password = 'Use at least 8 characters';
    else if (again !== password) missing.again = 'The two passwords don’t match';
    if (Object.keys(missing).length) return setErrors(missing);
    setBusy(true);
    setErrors({});
    try {
      if (token) await portal('/auth/reset', { method: 'POST', body: { token, password } });
      else await portal('/me/password', { method: 'PUT', body: { password, ...(current ? { current: old } : {}) } });
      await onDone?.();
    } catch (err) {
      setErrors(errorsOf(err));
    } finally {
      setBusy(false);
    }
  };
  // New password and Type it again: side by side in the Profile card.
  const pair = (
    <>
      <PasswordField id="pt-new" label="New password" value={password} onChange={edited(setPassword, 'password')} error={errors.password}
        autoComplete="new-password" placeholder="At least 8 characters" autoFocus={!current} />
      <PasswordField id="pt-again" label="Type it again" value={again} onChange={edited(setAgain, 'again')} error={errors.again} autoComplete="new-password" placeholder="The same password" />
    </>
  );
  const fields = (
    <>
      {current && <PasswordField id="pt-old" label="Current password" value={old} onChange={edited(setOld, 'current')} error={errors.current} autoFocus />}
      {inline ? <div className="pt-pass-pair">{pair}</div> : pair}
      {/* Ticked as they type, so they know before saving. */}
      <ul className="pt-pass-checks" aria-label="Password checks">
        {[[password.length >= 8, 'At least 8 characters'], [!!again && again === password, 'Both passwords match']].map(([ok, text]) => (
          <li key={text} className={ok ? 'ok' : ''}>
            <span className="pt-pass-check" aria-hidden="true">{ok && <Icon name="check" size={12} />}</span>
            {text}<span className="sr-only">{ok ? ': done' : ': not yet'}</span>
          </li>
        ))}
      </ul>
      {errors.form && <p className="alert error">{errors.form}</p>}
    </>
  );
  // In a card on the Profile page: a heading row, the fields, then Cancel and Save side by side.
  if (inline) {
    return (
      <div className="pt-pass-inline" role="group" aria-labelledby="newpass-title">
        <div className="pt-pass-inline-head">
          <span className="pt-row-ic blue" aria-hidden="true"><Icon name="key" size={16} /></span>
          <span><b id="newpass-title">{title}</b>{sub && <small>{sub}</small>}</span>
        </div>
        <form onSubmit={save} className="pt-form" noValidate>
          {fields}
          <div className="pt-pass-actions">
            {onCancel && <button type="button" className="btn" onClick={onCancel}>Cancel</button>}
            <button className="btn primary pt-icon-btn" disabled={busy}>{busy ? 'Saving…' : <><Icon name="check" size={16} />Save password</>}</button>
          </div>
        </form>
      </div>
    );
  }
  return (
    <section className="pt-card pt-signin page" aria-labelledby="newpass-title">
      <span className="pt-signin-badge" aria-hidden="true"><Icon name="key" size={26} /></span>
      <h2 id="newpass-title" className="pt-card-h">{title}</h2>
      <p className="muted small pt-card-sub">{sub ?? 'You’ll sign in with it from now on.'}</p>
      <form onSubmit={save} className="pt-form" noValidate>
        {fields}
        <button className="btn primary block pt-icon-btn pt-signin-go" disabled={busy}>{busy ? 'Saving…' : <>Save password<Icon name="arrow" size={16} /></>}</button>
        {onCancel && <p className="muted small pt-center"><button type="button" className="linklike" onClick={onCancel}>Cancel</button></p>}
      </form>
    </section>
  );
}
