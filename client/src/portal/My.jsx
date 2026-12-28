// Signed-in patient pages: My bookings (P08) and Profile & family (P10), and the sign-in page they share.
import { useEffect, useState } from 'react';
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router';
import { BASE } from '../api.js';
import { DayStatus, RateDialog } from './VisitDay.jsx';
import Icon from '../components/Icon.jsx';
import TagInput from '../components/TagInput.jsx';
import { ErrorBox, Modal } from '../components/ui.jsx';
import { dateLabel, FieldErr, MobileField, money, NewPasswordCard, portal, PortalPage, rememberHold, SignInCard, Skeleton, toneOf, usePatient, usePortal } from './kit.jsx';

const initialsOf = (name = '') => name.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w)).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

const longDate = (iso) => dateLabel(String(iso).slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' });

/** Shows the sign-in card until the patient is signed in. */
/** `subtitle`, `back`, `tabs` and `wide` are the page's own band, so the band doesn't change size once the account loads. */
export function SignedIn({ title, subtitle, back, tabs, wide, children }) {
  const { me, reload } = usePatient();
  if (!me) return <PortalPage title={title} subtitle={subtitle} back={back} tabs={tabs} wide={wide}><Skeleton kind="list" /></PortalPage>;
  if (!me.signedIn) {
    return (
      <PortalPage title={title} back="/book" wide>
        <SignInPanel onSignedIn={reload} />
      </PortalPage>
    );
  }
  if (me.account?.mustChangePassword) return <FirstPassword />;
  return children;
}

/** Signed in with the temporary password from the booking email: they choose their own before anything else. */
function FirstPassword() {
  const { me, reload } = usePatient();
  return (
    <PortalPage title="Welcome" subtitle="One last step to finish your account" wide>
      <PasswordPanel>
        <NewPasswordCard sub="Your account was made with a temporary password. Choose your own to keep using it." email={me?.account?.email} onDone={reload} />
      </PasswordPanel>
    </PortalPage>
  );
}

/** Choosing a password, beside what the account is for (as on the sign-in page) and a tip for a good one. */
function PasswordPanel({ children }) {
  return (
    <div className="pt-signin-split">
      {children}
      <aside className="pt-signin-side" aria-labelledby="pass-side-title">
        <span className="pt-signin-side-kicker">Your patient account</span>
        <h2 id="pass-side-title">Once it’s saved, it’s all here</h2>
        <ul>
          {ACCOUNT_PARTS.map(([icon, tone, title, text]) => (
            <li key={title}>
              <span className={`pt-signin-side-ic ${tone}`} aria-hidden="true"><Icon name={icon} size={24} /></span>
              <span><b>{title}</b><small>{text}</small></span>
            </li>
          ))}
        </ul>
        <div className="pt-signin-side-new">
          <span className="pt-signin-side-ic teal" aria-hidden="true"><Icon name="key" size={22} /></span>
          <span><b>A tip for a good password</b><small>A short sentence is easy to remember and hard to guess. Don’t reuse the one for your email.</small></span>
        </div>
        <p className="pt-signin-side-safe"><Icon name="shieldLock" size={18} /><span>Your details are private: only you and your clinic can see them.</span></p>
      </aside>
    </div>
  );
}

/** /my/reset-password?token=…: the link from the "Forgot password?" email. */
export function MyResetPassword() {
  const { reload } = usePatient();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token');
  return (
    <PortalPage title="New password" subtitle="Choose the password you’ll sign in with" back="/my/sign-in" wide={!!token}>
      {token ? (
        <PasswordPanel>
          <NewPasswordCard title="Choose a new password" token={token} onDone={async () => { await reload(); navigate('/my', { replace: true }); }} />
        </PasswordPanel>
      ) : (
        <p className="alert error">This link is missing its code. Open the link from the email again, or ask for a new one on <Link to="/my/sign-in">Sign in</Link>.</p>
      )}
    </PortalPage>
  );
}

/** /my/sign-in?next=…: sign in, then go back where you were. */
export function MySignIn() {
  const { me, reload } = usePatient();
  const [params] = useSearchParams();
  const next = params.get('next')?.startsWith('/') ? params.get('next') : '/my';
  if (me?.signedIn && !me.account?.mustChangePassword) return <Navigate to={next} replace />;
  if (me?.signedIn) return <FirstPassword />;
  return (
    <PortalPage title="Sign in" subtitle="See your bookings, bills and family in one place" back={next} wide>
      <SignInPanel onSignedIn={reload} />
    </PortalPage>
  );
}

const ACCOUNT_PARTS = [
  ['calendarCheck', 'blue', 'Your bookings', 'See, move or cancel your visits'],
  ['billDuo', 'amber', 'Bills & receipts', 'Pay online and download receipts'],
  ['familyDuo', 'rose', 'Your family', 'Book for children, parents and others'],
];

/** The sign-in page: the form, beside what the account is for and a way in for new patients. */
function SignInPanel({ onSignedIn }) {
  return (
    <div className="pt-signin-split">
      <SignInCard onSignedIn={onSignedIn} title="Welcome back" page />
      <aside className="pt-signin-side" aria-labelledby="signin-side-title">
        <span className="pt-signin-side-kicker">Your patient account</span>
        <h2 id="signin-side-title">Everything about your visits, in one place</h2>
        <ul>
          {ACCOUNT_PARTS.map(([icon, tone, title, text]) => (
            <li key={title}>
              <span className={`pt-signin-side-ic ${tone}`} aria-hidden="true"><Icon name={icon} size={24} /></span>
              <span><b>{title}</b><small>{text}</small></span>
            </li>
          ))}
        </ul>
        <div className="pt-signin-side-new">
          <span className="pt-signin-side-ic teal" aria-hidden="true"><Icon name="sparkle" size={22} /></span>
          <span><b>New here?</b><small>Book your first visit. We’ll email you your sign-in details.</small></span>
          <Link to="/book" className="btn primary pt-icon-btn pt-signin-book">Book an appointment<Icon name="arrow" size={16} /></Link>
        </div>
        <p className="pt-signin-side-safe"><Icon name="shieldLock" size={18} /><span>Your details are private: only you and your clinic can see them.</span></p>
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------- P08 my bookings
export function MyBookings() {
  return (
    <SignedIn title="My bookings" subtitle="Your visits, waiting list and what to do before each one" tabs wide>
      <Bookings />
    </SignedIn>
  );
}

function Bookings() {
  const { data, error, reload } = usePortal('/bookings');
  const [tab, setTab] = useState('upcoming');
  const [cancelling, setCancelling] = useState(null);
  const [rating, setRating] = useState(null);
  const location = useLocation();
  const navigate = useNavigate();
  const [notice, setNotice] = useState(location.state?.notice ?? null); // e.g. after filling in a form
  useEffect(() => {
    if (location.state?.notice) navigate(location.pathname, { replace: true, state: null });
  }, [location, navigate]);
  const list = data?.[tab] ?? [];
  const leave = async (id) => {
    setOfferError(null);
    try {
      await portal(`/waitlist/${id}`, { method: 'DELETE' });
      setNotice('You’re off the waiting list.');
    } catch (e) {
      setOfferError(e.message);
    }
    reload();
  };
  const last = data?.past[0] ?? data?.upcoming.at(-1);
  const decline = async (id) => {
    setOfferError(null);
    try {
      await portal(`/waitlist/${id}/decline`, { method: 'POST' });
      setNotice('Offer turned down. You stay on the waiting list.');
    } catch (e) {
      setOfferError(e.message);
    }
    reload();
  };
  // A waiting-list offer: booking it holds the time like any other booking (the first to do so gets it).
  const [offerError, setOfferError] = useState(null);
  const bookOffer = async (w) => {
    setOfferError(null);
    try {
      const r = await portal(`/c/${w.slug}/holds`, { method: 'POST', body: { serviceId: w.serviceId, practitionerId: w.offer.practitionerId, date: w.offer.date, time: w.offer.time } });
      rememberHold(r.hold.id, r.holdToken);
      navigate(`/book/hold/${r.hold.id}`);
    } catch (e) {
      setOfferError(e.code === 'TAKEN' ? 'Someone else booked that time first. You stay on the waiting list.' : e.message);
      reload();
    }
  };

  return (
    <PortalPage title="My bookings" subtitle="Your visits, waiting list and what to do before each one" tabs wide>
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Skeleton kind="list" />}
      {data && (
        <>
          <div className="pt-my-bar">
            <div className="pt-tabbar" role="tablist" aria-label="Bookings">
              {[['upcoming', 'Upcoming'], ['past', 'Past']].map(([k, label]) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
                  {label} <span className="pt-tab-count">{data[k].length}</span>
                </button>
              ))}
            </div>
            <Link className="btn primary pt-my-book" to={last ? `/book/${last.clinic.slug}` : '/book'}><Icon name="plus" size={16} />Book an appointment</Link>
          </div>
          {notice && <p className="alert success mt-12" role="status">{notice}</p>}
          <div className={`pt-list pt-my-list mt-12 ${list.length ? '' : 'empty'}`}>
            {list.map((b) => (
              <BookingCard key={b.id} b={b} onCancel={() => setCancelling(b)} onChange={reload} onRate={() => setRating(b)} />
            ))}
            {!list.length && (
              <div className="pt-card pt-empty-card">
                <span className="pt-ic blue lg" aria-hidden="true"><Icon name="calendar" size={22} /></span>
                <p className="muted">{tab === 'upcoming' ? 'No upcoming bookings. Book a visit and it shows here.' : 'No past bookings yet.'}</p>
              </div>
            )}
          </div>
          {data.waiting.length > 0 && (
            <section className="mt-24">
              <h2 className="pt-card-h pt-section-h"><span className="pt-ic amber"><Icon name="clock" size={16} /></span>Waiting list</h2>
              {offerError && <p className="alert error" role="alert">{offerError}</p>}
              <div className="pt-list pt-my-list">
                {data.waiting.map((w) => (
                  <div key={w.id} className={`pt-booking pt-wl ${w.offer ? 'has-offer' : 'waiting'}`}>
                    <div className="pt-booking-top">
                      <span className="pt-wl-tile" aria-hidden="true"><Icon name={w.offer ? 'bell' : 'clock'} size={20} /></span>
                      <div className="pt-booking-main">
                        <div className="pt-booking-head">
                          <b className="pt-booking-svc">{w.service}</b>
                          <span className={`badge ${w.offer ? 'ok' : 'warn'} pt-wl-badge`}><i aria-hidden="true" />{w.offer ? 'Time free now' : 'Waiting'}</span>
                        </div>
                        <span className="pt-booking-meta"><Icon name="user" size={14} />{w.practitioner ?? 'Any practitioner'}{w.patient ? ` · for ${w.patient}` : ''}</span>
                        <span className="pt-booking-meta"><Icon name="building" size={14} />{w.clinic}{w.since ? ` · joined ${longDate(w.since)}` : ''}</span>
                      </div>
                    </div>
                    {w.offer ? (
                      <div className="pt-offer">
                        <div className="pt-offer-when">
                          <b>{w.offer.when}</b>
                          {w.offer.practitioner && <span>with {w.offer.practitioner}</span>}
                        </div>
                        <span className="pt-offer-left"><Icon name="clock" size={13} />{w.offer.minutesLeft} min left</span>
                        <p>The first to book it gets it.</p>
                      </div>
                    ) : (
                      <p className="pt-booking-meta"><Icon name="info" size={14} /><span>We’ll message you when a time opens.</span></p>
                    )}
                    <div className="pt-actions pt-booking-actions">
                      {w.offer && <button type="button" className="btn sm primary pt-icon-btn" onClick={() => bookOffer(w)}><Icon name="check" size={14} />Book this time</button>}
                      {w.offer && <button type="button" className="btn sm" onClick={() => decline(w.id)}>Not this time</button>}
                      <button type="button" className="btn sm pt-icon-btn" onClick={() => leave(w.id)}><Icon name="logout" size={14} />Leave</button>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
      {rating && <RateDialog b={rating} onClose={() => setRating(null)} onDone={() => { setRating(null); setNotice('Thank you. The clinic sees your answer.'); reload(); }} />}
      {cancelling && (
        <CancelDialog
          b={cancelling}
          reasons={data.cancelReasons}
          onClose={() => setCancelling(null)}
          onDone={(msg) => {
            setCancelling(null);
            setNotice(msg);
            reload();
            navigate(location.pathname, { replace: true });
          }}
        />
      )}
    </PortalPage>
  );
}

const STATUS = { cancelled: ['Cancelled', 'danger'], completed: ['Completed', 'ok'], no_show: ['Missed', 'warn'], confirmed: ['Booked', 'ok'],
  arrived: ['Checked in', 'ok'], in_treatment: ['In treatment', 'ok'] };

function BookingCard({ b, onCancel, onChange, onRate }) {
  const [label, tone] = STATUS[b.status] ?? [b.status, 'muted'];
  const cur = b.clinic.currency;
  return (
    <article className={`pt-booking ${b.upcoming ? 'upcoming' : `past ${b.status}`}`} aria-label={`${b.service}, ${b.when}`}>
      <div className="pt-booking-top">
        <div className="pt-date-tile sm" aria-hidden="true">
          <span className="pt-date-month">{dateLabel(b.date, { month: 'short' })}</span>
          <b className="pt-date-day">{Number(b.date.slice(8))}</b>
          <span className="pt-date-wday">{dateLabel(b.date, { weekday: 'short' })}</span>
        </div>
        <div className="pt-booking-main">
          <div className="pt-booking-head">
            <b className="pt-booking-time">{b.time} – {b.endTime}</b>
            <span className={`badge ${tone}`}>{label}</span>
          </div>
          <b className="pt-booking-svc">{b.service}</b>
          <span className="pt-booking-meta"><Icon name="user" size={14} />{b.practitioner} · for {b.forSelf ? 'you' : b.patient}</span>
          <span className="pt-booking-meta"><Icon name="building" size={14} /><span>{b.clinic.name} · <span className="pt-nowrap">Ref {b.ref}</span></span></span>
        </div>
      </div>
      <div className="pt-booking-notes">
        {b.deposit && (
          <span className="pt-booking-meta">
            <Icon name="card" size={14} />
            <span>
              Deposit {money(b.deposit.amount, cur)}{' '}
              {b.deposit.status === 'refunded' ? 'refunded' : b.depositOutcome === 'kept' ? 'kept by the clinic' : b.depositOutcome === 'refund_pending' ? 'refund on its way (the clinic approves it)' : 'paid'}
              {b.deposit.receiptNo && <> · <Link to={`/my/deposit-receipts/${b.deposit.paymentId}`}>Receipt</Link></>}
            </span>
          </span>
        )}
        {b.upcoming && b.rescheduleNote && (
          <span className="pt-booking-meta pt-booking-call">
            <Icon name="info" size={14} />
            <span>{b.rescheduleNote}{b.clinic.phone && <> <a href={`tel:${b.clinic.phone.replace(/\s+/g, '')}`} className="pt-nowrap">{b.clinic.phone}</a></>}</span>
          </span>
        )}
        {b.upcoming && b.forms?.length > 0 && (
          <span className="pt-forms small">
            <Icon name="clipboard" size={15} />
            <span>Forms to fill: {b.forms.map((f, i) => <span key={f.id}>{i ? ', ' : ''}<Link to={`/my/bookings/${b.id}/forms/${f.id}`}>{f.title}</Link></span>)}</span>
          </span>
        )}
      </div>
      {b.upcoming && b.isToday && <DayStatus b={b} onChange={onChange} />}
      <div className="pt-actions pt-booking-actions">
        {b.upcoming ? (
          <>
            {b.canReschedule && <Link className="btn sm" to={`/book/${b.clinic.slug}/${b.serviceIds}/time?with=${b.practitionerId}&reschedule=${b.id}`}><Icon name="calendar" size={14} />Reschedule</Link>}
            {b.canCancel && <button type="button" className="btn sm danger" onClick={onCancel}><Icon name="close" size={14} />Cancel</button>}
          </>
        ) : (
          <>
            {/* The same service and practitioner, straight to the times, while the clinic still offers both. */}
            <Link className="btn sm" to={b.sameAgain ? `/book/${b.clinic.slug}/${b.serviceIds}/time?with=${b.practitionerId}` : `/book/${b.clinic.slug}`}><Icon name="refund" size={14} />Book again</Link>
            {b.canRate && <button type="button" className="btn sm" onClick={onRate}><Icon name="sparkle" size={14} />Rate this visit</button>}
            {b.rating && <span className="muted small">You gave {b.rating} of 5 stars</span>}
          </>
        )}
        <Link className="btn sm ghost" to={`/my/messages?clinic=${b.clinic.slug}`}><Icon name="message" size={14} />Ask the clinic</Link>
      </div>
    </article>
  );
}

/** Cancel sheet: what happens to the deposit, and a reason. */
function CancelDialog({ b, reasons, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const paid = b.deposit?.status === 'paid' ? b.deposit.amount : 0;
  const cur = b.clinic.currency;
  const instead = b.canReschedule ? ' You can reschedule for free instead.' : '';
  // The clinic's "charge" rule bills a late cancel at the full price, with or without a deposit.
  const charged = b.insideCutoff && b.lateCancel === 'charge' && b.price !== 0;
  const message = charged
    ? `It's less than ${b.freeCancellationHours} hours to go, so the full price${b.price ? ` (${money(b.price, cur)})` : ''} is charged.${paid ? ` Your ${money(paid, cur)} deposit counts towards it.` : ''}${instead}`
    : !paid
    ? 'There is no charge for cancelling.'
    : b.insideCutoff && b.lateCancel !== 'refund'
      ? `It's less than ${b.freeCancellationHours} hours to go, so the ${money(paid, cur)} deposit is kept.${instead}`
      : `Your ${money(paid, cur)} deposit will be refunded in full.`;
  const submit = async () => {
    setBusy(true);
    try {
      const r = await portal(`/bookings/${b.id}/cancel`, { method: 'POST', body: { reason } });
      onDone(r.depositOutcome === 'refunded' ? `Booking cancelled. ${money(r.amount, cur)} will be refunded.` : r.depositOutcome === 'refund_pending' ? `Booking cancelled. The clinic will refund ${money(r.amount, cur)} once it is approved.` : 'Booking cancelled.');
    } catch (e) {
      setError(e);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Cancel this booking?"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>Keep booking</button>
          <button type="button" className="btn danger-solid" disabled={busy || !reason} onClick={submit}>{busy ? 'Cancelling…' : 'Cancel booking'}</button>
        </>
      }
    >
      <p>{b.service} · {b.when}</p>
      <p className={`alert ${charged || (paid && b.insideCutoff) ? 'warn' : 'info'} mt-12`}>{message}</p>
      <div className="field mt-12">
        <label htmlFor="cancel-reason">Reason</label>
        <select id="cancel-reason" className="select" value={reason} onChange={(e) => setReason(e.target.value)}>
          <option value="">Choose a reason</option>
          {reasons.map((r) => <option key={r}>{r}</option>)}
        </select>
      </div>
      <ErrorBox error={error} />
    </Modal>
  );
}

// ---------------------------------------------------------------- P10 profile & family
export function MyProfile() {
  return (
    <SignedIn title="Profile & family" subtitle="Your details, the people you book for, and how the clinic contacts you" tabs wide>
      <Profile />
    </SignedIn>
  );
}

const personForm = (p, mobile = '') => ({
  name: p?.name ?? '', dateOfBirth: p?.dateOfBirth ?? '', gender: p?.gender ?? '', mobile: p?.mobile || mobile, address: p?.address ?? '',
  allergies: p?.allergies ?? '', conditions: p?.conditions ?? '', relation: p?.relation && p.relation !== 'self' ? p.relation : 'child',
});

/** PP-28: what the patient agreed to, per clinic (each booking records it again; the latest date is shown). */
function Consents() {
  const [open, setOpen] = useState(false);
  const { data, error } = usePortal(open ? '/me/consents' : null);
  const byClinic = new Map();
  for (const c of data?.consents ?? []) {
    const m = byClinic.get(c.clinic) ?? new Map();
    if (!m.has(c.detail)) m.set(c.detail, c.givenAt); // newest first from the server
    byClinic.set(c.clinic, m);
  }
  return (
    <details className="pt-consents" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary><span className="pt-row-ic violet" aria-hidden="true"><Icon name="check" size={16} /></span><span className="pt-link-text">Consents I’ve given</span><Icon name="chevron" size={16} /></summary>
      <ErrorBox error={error} />
      {open && !data && !error && <Skeleton kind="lines" />}
      {data && !byClinic.size && <p className="muted small mt-4">None yet. You agree to a clinic’s terms when you book.</p>}
      {[...byClinic].map(([clinic, items]) => (
        <div key={clinic} className="mt-8">
          <b className="small">{clinic}</b>
          <ul className="muted small">
            {[...items].map(([detail, at]) => <li key={detail}>{detail} · {longDate(new Date(at).toISOString())}</li>)}
          </ul>
        </div>
      ))}
    </details>
  );
}

function Profile() {
  const { me, reload, setMe } = usePatient();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(null); // 'self' | family id | 'new'
  const [closing, setClosing] = useState(false);
  const [changingPw, setChangingPw] = useState(false);
  const [pwSaved, setPwSaved] = useState(false);
  const [prefError, setPrefError] = useState(null);
  const [closeError, setCloseError] = useState(null);
  const signOut = async () => {
    await portal('/auth/sign-out', { method: 'POST' }).catch(() => {});
    setMe({ signedIn: false });
    navigate('/book');
  };
  const savePref = async (k, on) => {
    setPrefError(null);
    try {
      const r = await portal('/me/prefs', { method: 'PUT', body: { [k]: on } });
      setMe((m) => ({ ...m, account: { ...m.account, prefs: r.prefs } }));
    } catch (e) {
      setPrefError(e);
    }
  };
  const self = me.self;
  const prefs = me.account.prefs;

  return (
    <PortalPage title="Profile & family" subtitle="Your details, the people you book for, and how the clinic contacts you" tabs wide>
      <div className="pt-profile-grid">
      <div className="pt-stack">
      <section className="pt-card pt-me">
        <div className="pt-me-head">
          <span className={`pt-avatar xl tone-${toneOf(self?.name || 'Me')}`} aria-hidden="true">{initialsOf(self?.name) || <Icon name="user" size={24} />}</span>
          <div className="pt-me-name">
            <h2>{self?.name ?? 'Your profile'}</h2>
            <div className="pt-me-chips">
              {self?.patientNo && <span className="pt-chip"><Icon name="badge" size={13} />Patient ID {self.patientNo}</span>}
              {(self?.mobile || me.account.mobile) && <span className="pt-chip"><Icon name="phone" size={13} />{self?.mobile || me.account.mobile}</span>}
            </div>
          </div>
          {editing !== 'self' && <button type="button" className="btn sm pt-icon-btn" onClick={() => setEditing('self')}><Icon name="edit" size={14} />Edit</button>}
        </div>
        {editing === 'self' ? (
          <PersonForm person={self} self email={me.account.email} accountMobile={me.account.mobile ?? ''} onCancel={() => setEditing(null)} onSaved={async () => { await reload(); setEditing(null); }} genders={me.genders} />
        ) : (
          <dl className="pt-facts pt-me-facts">
            {[
              ['calendar', 'Date of birth', self?.dateOfBirth ? longDate(self.dateOfBirth) : null, 'Not added'],
              ['user', 'Gender', self?.gender, 'Not added'],
              ['phone', 'Mobile', self?.mobile || me.account.mobile, 'Not added'],
              ['mail', 'Email', me.account.email, 'Not added'],
              ['mapPin', 'Address', self?.address, 'Not added'],
              ['alert', 'Allergies', self?.allergies, 'None noted'],
              ['activity', 'Medicines or conditions', self?.conditions, 'None noted'],
            ].map(([icon, label, value, none]) => (
              <div key={label}>
                <span className="pt-row-ic blue" aria-hidden="true"><Icon name={icon} size={15} /></span>
                <dt>{label}</dt>
                <dd className={value ? '' : 'none'}>{value || none}</dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      <section className="pt-card" aria-labelledby="family-title">
        <div className="pt-card-top">
          <h2 id="family-title" className="pt-card-h"><span className="pt-ic teal"><Icon name="users" size={16} /></span>Family members</h2>
          {editing !== 'new' && me.family.length > 0 && <button type="button" className="btn sm pt-icon-btn" onClick={() => setEditing('new')}><Icon name="plus" size={14} />Add family member</button>}
        </div>
        {editing === 'new' && <PersonForm relations={me.relations} genders={me.genders} onCancel={() => setEditing(null)} onSaved={async () => { await reload(); setEditing(null); }} />}
        {!me.family.length && editing !== 'new' && (
          <button type="button" className="pt-add-tile" onClick={() => setEditing('new')}>
            <span className="pt-ic teal" aria-hidden="true"><Icon name="plus" size={18} /></span>
            <span><b>Add someone you book for</b><small>Children, parents or anyone else. You can then book visits for them.</small></span>
          </button>
        )}
        <ul className="pt-people pt-family">
          {me.family.map((f) => (
            <li key={f.id} className={editing === f.id ? 'editing' : ''}>
              {editing === f.id ? (
                <PersonForm person={f} relations={me.relations} genders={me.genders} onCancel={() => setEditing(null)} onSaved={async () => { await reload(); setEditing(null); }} />
              ) : (
                <div className="pt-member">
                  <span className={`pt-avatar sm tone-${toneOf(f.name)}`} aria-hidden="true">{initialsOf(f.name)}</span>
                  <span className="pt-person">
                    <b>{f.name}</b>
                    <small>{f.relationLabel}{f.age != null && `, ${f.age} yrs`}</small>
                  </span>
                  <button type="button" className="btn sm pt-icon-btn" onClick={() => setEditing(f.id)} aria-label={`Edit ${f.name}`}><Icon name="edit" size={14} />Edit</button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </section>

      </div>
      <div className="pt-stack">
      <section className="pt-card" aria-labelledby="prefs-title">
        <h2 id="prefs-title" className="pt-card-h"><span className="pt-ic amber"><Icon name="bell" size={16} /></span>Contact preferences</h2>
        <p className="muted small pt-card-sub">Booking confirmations are always sent, even with these off.</p>
        {prefError && <p className="alert error mt-8" role="alert">That wasn’t saved: {prefError.message}</p>}
        <div className="pt-switches mt-12">
          {[['whatsapp', 'Reminders by WhatsApp', 'message'], ['sms', 'Reminders by SMS', 'phone'], ['email', 'Receipts and reminders by email', 'mail'], ['followups', 'Follow-up reminders from my clinic', 'bell']].map(([k, label, icon]) => (
            <label key={k} className="pt-switch-row">
              <span className="pt-row-ic" aria-hidden="true"><Icon name={icon} size={15} /></span>
              <span className="pt-link-text">{label}</span>
              <input type="checkbox" role="switch" className="pt-switch" checked={!!prefs[k]} onChange={(e) => savePref(k, e.target.checked)} />
            </label>
          ))}
        </div>
      </section>

      <section className="pt-card" aria-labelledby="privacy-title">
        <h2 id="privacy-title" className="pt-card-h"><span className="pt-ic blue"><Icon name="shield" size={16} /></span>Privacy</h2>
        <ul className="pt-links pt-link-rows mt-12">
          <li>
            {/* The row opens the form in its place, inside this card. */}
            {changingPw ? (
              <NewPasswordCard inline current title="Change password" sub="Enter the one you use now, then the new one."
                onCancel={() => setChangingPw(false)} onDone={() => { setChangingPw(false); setPwSaved(true); }} />
            ) : (
              <button type="button" className="pt-link-row" onClick={() => { setChangingPw(true); setPwSaved(false); }}>
                <span className="pt-row-ic blue" aria-hidden="true"><Icon name="key" size={16} /></span>
                <span className="pt-link-text">Change password</span>
                {pwSaved && <span className="badge ok" role="status">Password saved</span>}
                <Icon name="chevron" size={16} />
              </button>
            )}
          </li>
          <li><Consents /></li>
          <li>
            <a className="pt-link-row" href={`${BASE}/api/portal/me/export`} download>
              <span className="pt-row-ic teal" aria-hidden="true"><Icon name="download" size={16} /></span><span className="pt-link-text">Download my data</span><Icon name="chevron" size={16} />
            </a>
          </li>
          <li>
            {me.account.closeRequestedAt
              ? <span className="pt-link-row muted"><span className="pt-row-ic" aria-hidden="true"><Icon name="info" size={16} /></span><span className="pt-link-text">Account closure requested on {longDate(new Date(me.account.closeRequestedAt).toISOString())}</span></span>
              : (
                <button type="button" className="pt-link-row danger" onClick={() => setClosing(true)}>
                  <span className="pt-row-ic danger" aria-hidden="true"><Icon name="close" size={16} /></span><span className="pt-link-text">Close my account</span><Icon name="chevron" size={16} />
                </button>
              )}
          </li>
        </ul>
      </section>

      <button type="button" className="btn block pt-icon-btn pt-signout" onClick={signOut}><Icon name="logout" size={16} />Sign out</button>
      </div>
      </div>

      {closing && (
        <Modal
          title="Close your account?"
          onClose={() => setClosing(false)}
          actions={
            <>
              <button type="button" className="btn" onClick={() => setClosing(false)}>Keep account</button>
              <button type="button" className="btn danger-solid" onClick={async () => { try { await portal('/me/close', { method: 'POST' }); await reload(); setClosing(false); } catch (e) { setCloseError(e); } }}>Request closure</button>
            </>
          }
        >
          <p>We'll close your account and remove your details. Clinics keep the medical records they must keep by law.</p>
          <ErrorBox error={closeError} />
        </Modal>
      )}
    </PortalPage>
  );
}

/** Edit yourself or a family member, or add one. */
function PersonForm({ person, self = false, email: emailNow = '', accountMobile = '', relations, genders, onCancel, onSaved }) {
  const [v, setV] = useState(personForm(person, accountMobile));
  const [email, setEmail] = useState(emailNow ?? '');
  const [currentPassword, setCurrentPassword] = useState('');
  const emailChanged = self && !!emailNow && email.toLowerCase() !== emailNow.toLowerCase();
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const [removeError, setRemoveError] = useState(null);
  useEffect(() => setV(personForm(person, accountMobile)), [person, accountMobile]);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.value }));
  const idp = person?.id ?? (self ? 'self' : 'new');
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    try {
      if (self) await portal('/me', { method: 'PUT', body: { ...v, email, ...(emailChanged ? { currentPassword } : {}) } });
      else if (person) await portal(`/me/family/${person.id}`, { method: 'PUT', body: v });
      else await portal('/me/family', { method: 'POST', body: v });
      await onSaved();
    } catch (err) {
      setErrors(err.fields ?? { form: err.message });
      setBusy(false);
    }
  };
  const remove = async () => {
    try {
      await portal(`/me/family/${person.id}`, { method: 'DELETE' });
      await onSaved();
    } catch (err) {
      setRemoveError(err);
    }
  };
  return (
    <form className="pt-form mt-12" onSubmit={submit} noValidate>
      {!self && (
        <div className="field">
          <label htmlFor={`${idp}-relation`}>Relation to you</label>
          <select id={`${idp}-relation`} className="select" value={v.relation} onChange={set('relation')}>
            {relations.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
          </select>
        </div>
      )}
      <div className="field">
        <label htmlFor={`${idp}-name`}>Full name <span className="req" aria-hidden="true">*</span></label>
        <input id={`${idp}-name`} className="input" placeholder="e.g. Priya Sharma" required aria-required="true" value={v.name} onChange={set('name')} aria-invalid={!!errors.name} />
        <FieldErr msg={errors.name} />
      </div>
      <div className="pt-two">
        <div className="field">
          <label htmlFor={`${idp}-dob`}>Date of birth <span className="req" aria-hidden="true">*</span></label>
          <input id={`${idp}-dob`} className="input" type="date" data-picker="birth" required aria-required="true" max={new Date().toISOString().slice(0, 10)} value={v.dateOfBirth} onChange={set('dateOfBirth')} aria-invalid={!!errors.dateOfBirth} />
          <FieldErr msg={errors.dateOfBirth} />
        </div>
        <div className="field">
          <label htmlFor={`${idp}-gender`}>Gender <span className="req" aria-hidden="true">*</span></label>
          <select id={`${idp}-gender`} className="select" required aria-required="true" value={v.gender} onChange={set('gender')} aria-invalid={!!errors.gender}>
            <option value="">Choose</option>
            {genders.map((g) => <option key={g}>{g}</option>)}
          </select>
          <FieldErr msg={errors.gender} />
        </div>
      </div>
      {self ? (
        <>
          <div className="pt-two">
            <MobileField id="self-mobile" required value={v.mobile} error={errors.mobile} onChange={(m) => setV((x) => ({ ...x, mobile: m }))} />
            <div className="field">
              <label htmlFor="self-email">Email {emailNow ? <span className="req" aria-hidden="true">*</span> : <span className="opt">Optional</span>}</label>
              <input id="self-email" className="input" type="email" placeholder="e.g. priya@gmail.com" value={email} onChange={(e) => setEmail(e.target.value.trim())} aria-invalid={!!errors.email} />
              <FieldErr msg={errors.email} />
            </div>
          </div>
          {emailChanged && (
            <div className="field">
              <label htmlFor="self-password">Your password <span className="req" aria-hidden="true">*</span></label>
              <input id="self-password" className="input" type="password" autoComplete="current-password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} aria-invalid={!!errors.currentPassword} aria-describedby="self-password-hint" />
              {!errors.currentPassword && <p id="self-password-hint" className="hint">To change the email you sign in with. We’ll tell your old address.</p>}
              <FieldErr msg={errors.currentPassword} />
            </div>
          )}
          <div className="field">
            <label htmlFor="self-address">Address <span className="opt">Optional</span></label>
            <input id="self-address" className="input" placeholder="e.g. 14, 2nd Cross, Indiranagar, Bengaluru" value={v.address} onChange={set('address')} />
          </div>
        </>
      ) : (
        <MobileField id={`${idp}-mobile`} optional hint="Leave empty to use yours" value={v.mobile} error={errors.mobile} onChange={(m) => setV((x) => ({ ...x, mobile: m }))} />
      )}
      <div className="field">
        <label htmlFor={`${idp}-allergies`}>Allergies <span className="opt">Optional</span></label>
        <TagInput id={`${idp}-allergies`} placeholder="Type one and press Enter" maxLength={300} value={v.allergies} onChange={(t) => set('allergies')({ target: { value: t } })} />
      </div>
      <div className="field">
        <label htmlFor={`${idp}-conditions`}>Current medicines or conditions <span className="opt">Optional</span></label>
        <TagInput id={`${idp}-conditions`} placeholder="Type one and press Enter" maxLength={500} value={v.conditions} onChange={(t) => set('conditions')({ target: { value: t } })} />
      </div>
      {errors.form && <p className="alert error">{errors.form}</p>}
      {removeError && <p className="alert error">{removeError.message}</p>}
      <div className="row wrap">
        <button className="btn primary sm" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        <button type="button" className="btn sm" onClick={onCancel}>Cancel</button>
        {person && !self && <button type="button" className="btn sm danger" style={{ marginLeft: 'auto' }} onClick={remove}>Remove</button>}
      </div>
    </form>
  );
}
