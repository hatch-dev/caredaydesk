// Shared pieces of the patient portal: data loading, the signed-in patient, hold tokens, the step header,
// the "what you chose" summary and the mobile sign-in card.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { BASE, api } from '../api.js';
import Icon from '../components/Icon.jsx';
import logoLight from '../assets/logo-light.svg';
import OtpInput from '../components/OtpInput.jsx';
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
export function PatientProvider({ children }) {
  const [me, setMe] = useState(null);
  const reload = useCallback(() => portal('/me').then(setMe, () => setMe({ signedIn: false })), []);
  useEffect(() => {
    reload();
  }, [reload]);
  return <PatientContext.Provider value={{ me, reload, setMe }}>{children}</PatientContext.Provider>;
}
export const usePatient = () => useContext(PatientContext);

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
export const STEPS = ['Clinic', 'Service', 'Practitioner', 'Time', 'Details', 'Deposit', 'Done'];

/**
 * The portal page: a navy brand bar, then a navy band (the admin and clinic panels' colours) with the step bar when
 * `step` is given (labelled on wide screens) and the title with a back button, then the content. With `aside` (the booking so far), wide screens show it in a sticky column on the right;
 * phones show it above the content. `banner` (e.g. the hold countdown) goes above both.
 */
export function PortalPage({ title, subtitle, back, step, children, tabs, aside, banner, wide }) {
  const onMyPages = useLocation().pathname.startsWith('/my');
  // Steps 2 to 6 show the booking so far beside the content: wide from the first paint, so the step bar doesn't
  // stretch when the summary arrives after loading.
  const isWide = Boolean(aside || wide || (step >= 2 && step <= 6));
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
    <div className="pt" style={{ '--pt-top': `${topH}px` }}>
      <div className="pt-top-space" style={{ height: fullH }} aria-hidden="true" />
      {/* Reaching the back button with the keyboard brings the full band back. */}
      <div className={`pt-top ${compact ? 'compact' : ''}`} ref={topRef} onFocusCapture={() => setCompact(false)}>
      <header className="pt-head">
        <div className="pt-head-in">
          <Link to="/book" className="pt-logo" aria-label="CareDayDesk">
            <img src={logoLight} alt="" />
          </Link>
          {!tabs && !onMyPages && <Link to="/my" className="pt-head-link"><Icon name="calendarCheck" size={18} />My bookings</Link>}
          {tabs && <PortalTabs head />}
        </div>
      </header>
      <div className="pt-hero">
        <div className={`pt-hero-in ${isWide ? 'wide' : ''} ${step ? '' : 'no-steps'}`}>
        {step && (
          <div className="pt-steps">
            <ol className="pt-bar" aria-hidden="true">
              {STEPS.map((s, i) => (
                <li key={s} className={i < step - 1 ? 'on done' : i === step - 1 ? 'on now' : ''}>
                  <span className="pt-bar-line" />
                  <span className="pt-bar-dot">{i < step - 1 ? <Icon name="check" size={13} /> : i + 1}</span>
                  <span className="pt-bar-label">{s}</span>
                </li>
              ))}
            </ol>
            <p className="pt-step-label">Step {step} of {STEPS.length} · {STEPS[step - 1]}</p>
          </div>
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
      <main className={`pt-main ${tabs ? 'with-tabs' : ''} ${isWide ? 'wide' : ''}`}>
        {banner}
        {aside ? (
          <div className="pt-layout">
            <aside className="pt-aside" aria-label="Your booking">
              <h2 className="pt-aside-title"><Icon name="clipboardCheck" size={15} />Your booking<span className="pt-secure-badge"><Icon name="shieldCheck" size={14} />Secure booking</span></h2>
              {aside}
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

/** Signed-in navigation: in the top bar on wide screens (`head`), a bar at the bottom on phones and tablets. */
function PortalTabs({ head = false }) {
  const here = window.location.pathname.slice(BASE.length);
  const tabs = [
    { to: '/my/home', label: 'Home', short: 'Home', icon: 'grid', on: here === '/my/home' },
    { to: '/my', label: 'Bookings', short: 'Bookings', icon: 'calendar', on: here === '/my' },
    { to: '/my/bills', label: 'Bills & records', short: 'Bills', icon: 'receipt', on: here.startsWith('/my/bills') },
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

const SUMMARY_ICONS = { Clinic: 'hospital', Service: 'stethoscope', Practitioner: 'user', Time: 'clock', Patient: 'users' };

/** Avatar colour picked from the name, so each clinic or practitioner keeps one. */
export const toneOf = (name = '') => [...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7) % 6;

/** "Clinic / Service / Practitioner / Time" with Change links. Rows: [{ label, value, to | onChange }]. */
export function Summary({ rows }) {
  return (
    <dl className="pt-summary">
      {rows.filter(Boolean).map((r) => (
        <div key={r.label}>
          <span className={`pt-summary-icon tone-${r.label.toLowerCase()}`} aria-hidden="true"><Icon name={SUMMARY_ICONS[r.label] ?? 'info'} size={16} /></span>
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

/** A choice card (clinic, service, practitioner). */
export function ChoiceCard({ onClick, disabled, children, selected, label }) {
  return (
    <button type="button" className={`pt-choice ${selected ? 'on' : ''}`} onClick={onClick} disabled={disabled} aria-label={label}>
      {children}
      {!disabled && <span className="pt-go" aria-hidden="true"><Icon name="arrow" size={18} /></span>}
    </button>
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

export function SignInCard({ onSignedIn, title = 'Sign in with your mobile', page = false, country: clinicCountry }) {
  const [useEmail, setUseEmail] = useState(false);
  const countries = useSignInCountries();
  const [country, setCountry] = useState(() => clinicCountry || lastCountry() || 'IN');
  useEffect(() => {
    if (!clinicCountry) return;
    rememberCountry(clinicCountry);
    setCountry(clinicCountry);
  }, [clinicCountry]);
  // Until the list has loaded, a country other than India has no code yet: sending waits for it.
  const dial = countries.find((c) => c.code === country)?.dialCode;
  const [mobile, setMobile] = useState('');
  const [email, setEmail] = useState('');
  const [sent, setSent] = useState(null);
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);

  useEffect(() => {
    if (wait <= 0) return undefined;
    const id = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(id);
  }, [wait]);

  const who = () => (useEmail ? { email } : { mobile, dialCode: dial });
  const send = async (e) => {
    e?.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      const r = await portal('/auth/code', { method: 'POST', body: who() });
      setSent(r);
      setCode('');
      setWait(r.resendAfter);
    } catch (err) {
      setErrors(Object.keys(err.fields).length ? err.fields : { form: err.message });
      if (err.data?.resendAfter) setWait(err.data.resendAfter);
    } finally {
      setBusy(false);
    }
  };
  const verify = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      await portal('/auth/verify', { method: 'POST', body: { ...who(), code } });
      await onSignedIn?.();
    } catch (err) {
      setErrors(Object.keys(err.fields).length ? err.fields : { form: err.message });
    } finally {
      setBusy(false);
    }
  };
  const switchChannel = () => {
    setUseEmail((v) => !v);
    setSent(null);
    setErrors({});
  };
  // On the sign-in page the cursor starts in the box to type in (and moves there when switching mobile/email).
  useEffect(() => {
    if (page && !sent) document.getElementById(useEmail ? 'pt-email' : 'pt-mobile')?.focus();
  }, [page, sent, useEmail]);

  return (
    <section className={`pt-card pt-signin ${page ? 'page' : ''}`} aria-labelledby="signin-title">
      {page && <span className="pt-signin-badge" aria-hidden="true"><Icon name={sent ? 'shield' : useEmail ? 'mail' : 'phone'} size={26} /></span>}
      <h2 id="signin-title" className="pt-card-h">{!page && <span className="pt-ic blue"><Icon name={useEmail ? 'mail' : 'phone'} size={16} /></span>}{sent ? 'Enter your code' : useEmail && title === 'Sign in with your mobile' ? 'Sign in with your email' : title}</h2>
      <p className="muted small pt-card-sub">{sent ? `We sent a 6-digit code by ${sent.channel === 'sms' ? 'SMS' : 'email'}.` : "We'll send you a 6-digit code. No password needed."}</p>
      {!sent ? (
        <form onSubmit={send} className="pt-form" noValidate>
          <div className="pt-seg" role="group" aria-label="Sign in with">
            <button type="button" aria-pressed={!useEmail} className={!useEmail ? 'on' : ''} onClick={() => useEmail && switchChannel()}><Icon name="phone" size={15} />Mobile</button>
            <button type="button" aria-pressed={useEmail} className={useEmail ? 'on' : ''} onClick={() => !useEmail && switchChannel()}><Icon name="mail" size={15} />Email</button>
          </div>
          {useEmail ? (
            <div className="field">
              <label htmlFor="pt-email">Email</label>
              <input id="pt-email" className="input" type="email" inputMode="email" autoComplete="email" placeholder="e.g. name@example.com" value={email} onChange={(e) => setEmail(e.target.value.trim())} aria-describedby="pt-email-hint" />
              <p id="pt-email-hint" className="hint">The email you gave when you booked.</p>
              <FieldErr msg={errors.email} />
            </div>
          ) : (
            <div className="field">
              <label htmlFor="pt-mobile">Mobile number</label>
              <PhoneInput id="pt-mobile" mobile countries={countries} country={country} onCountryChange={(c) => setCountry(c || 'IN')} value={mobile} onChange={(v) => setMobile(v.replace(/[^0-9 ]/g, ''))} />
              <p className="hint">The number you gave when you booked.</p>
              <FieldErr msg={errors.mobile} />
            </div>
          )}
          {errors.form && <p className="alert error">{errors.form}</p>}
          <button className="btn primary block pt-icon-btn pt-signin-go" disabled={busy || (useEmail ? !email : !mobile.trim() || !dial)}>{busy ? 'Sending…' : <>Send code<Icon name="arrow" size={16} /></>}</button>
          {page && <p className="pt-signin-new"><Icon name="info" size={14} /><span>First time here? Your account is made when you sign in. There is no password to remember.</span></p>}
        </form>
      ) : (
        <form onSubmit={verify} className="pt-form" noValidate>
          <p className="pt-sent-to"><Icon name={sent.channel === 'sms' ? 'phone' : 'mail'} size={14} /><span>Code sent to <b>{sent.destination}</b></span><button type="button" className="linklike" onClick={() => setSent(null)}>Change</button></p>
          <div className="field">
            <span className="label" id="pt-code-label">6-digit code sent by {sent.channel === 'sms' ? 'SMS' : 'email'}</span>
            <div role="group" aria-labelledby="pt-code-label"><OtpInput value={code} onChange={setCode} autoFocus /></div>
            <FieldErr msg={errors.code} />
          </div>
          {sent.devCode && <p className="muted small">Development: the code is {sent.devCode}</p>}
          {errors.form && <p className="alert error">{errors.form}</p>}
          <button className="btn primary block pt-icon-btn pt-signin-go" disabled={busy || code.length !== 6}>{busy ? 'Checking…' : <>Continue<Icon name="arrow" size={16} /></>}</button>
          <p className="muted small pt-center pt-signin-help">
            Didn't get it? Check your {sent.channel === 'sms' ? 'messages' : 'spam folder'}, or{' '}
            {wait > 0 ? <span>resend in {clock(wait)}</span> : <button type="button" className="linklike" onClick={send}>resend the code</button>}
            {' · '}
            <button type="button" className="linklike" onClick={switchChannel}>{useEmail ? 'Use mobile instead' : 'Use email instead'}</button>
          </p>
        </form>
      )}
    </section>
  );
}
