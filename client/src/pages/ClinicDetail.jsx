import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useAuth } from '../auth.jsx';
import { api } from '../api.js';
import { useMeta } from '../meta.jsx';
import { Badge, BreakableUrl, CopyButton, CopyField, ErrorBox, Field, Loading, Modal, noLeadingSpace } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { initials } from '../components/AdminLayout.jsx';
import { fmtAgo, fmtBytes, fmtDate, fmtDateTime, fmtNumber, shortUrl, statusLabel } from '../format.js';
import ClinicProfile from './ClinicProfile.jsx';
import { InviteChannels, JourneySteps } from './ClinicReady.jsx';
import { ListTable } from '../clinic/pageKit.jsx';
import '../styles/platform.css';

const TABS = [
  ['overview', 'Overview'],
  ['activity', 'Activity log'],
];

export function InviteSentModal({ invite, onClose }) {
  const failed = invite.status === 'failed';
  return (
    <Modal title={failed ? "Invite couldn't be delivered" : 'Invite sent'} onClose={onClose} actions={<button className="btn primary" onClick={onClose}>Done</button>}>
      <p className="muted">
        {failed
          ? 'Email and SMS delivery failed. You can share this link with the owner directly:'
          : `A new one-time link went to ${invite.to.name} (${invite.to.email}${invite.sms ? `, ${invite.to.mobile}` : ''}). Earlier links no longer work. It expires on ${fmtDate(invite.expiresAt)}.`}
      </p>
      <div className="mt-12"><CopyField value={invite.link} label="Copy link" /></div>
      {invite.status === 'logged' && <p className="small muted mt-8">Development mode: the email and SMS were written to server/.outbox.</p>}
    </Modal>
  );
}

function useAction(id, reload) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async (path, body, method = 'POST') => {
    setBusy(true);
    setError(null);
    try {
      const r = await api(`/clinics/${id}/${path}`, { method, body });
      reload();
      return r;
    } catch (err) {
      setError(err);
      throw err;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

function ExtendTrialModal({ clinic, onClose, reload }) {
  const [days, setDays] = useState(7);
  const { busy, error, run } = useAction(clinic.id, reload);
  return (
    <Modal
      title="Extend trial"
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={() => run('extend-trial', { days: Number(days) }).then(onClose, () => {})}>Extend</button>
        </>
      }
    >
      <Field label="Add days" htmlFor="days" error={error?.fields?.days}>
        <select id="days" className="select" value={days} onChange={(e) => setDays(e.target.value)}>
          {[3, 7, 14, 30].map((d) => <option key={d} value={d}>{d} days</option>)}
        </select>
      </Field>
      {error && !error.fields?.days && <div className="alert error mt-12">{error.message}</div>}
    </Modal>
  );
}

/** PA-20: storage and message limits for this clinic. */
function LimitsModal({ clinic, limits, onClose, reload }) {
  const [form, setForm] = useState({ storageGb: limits.storageGb, smsPerMonth: limits.smsPerMonth, whatsappPerMonth: limits.whatsappPerMonth, staffLogins: limits.staffLogins });
  const { busy, error, run } = useAction(clinic.id, reload);
  const field = (key, label, hint) => (
    <Field label={label} htmlFor={`lim-${key}`} error={error?.fields?.[key]} hint={hint}>
      <input id={`lim-${key}`} className="input" type="number" min="0" value={form[key]} onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))} />
    </Field>
  );
  return (
    <Modal
      title="Edit limits"
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={() => run('limits', { storageGb: Number(form.storageGb), smsPerMonth: Number(form.smsPerMonth), whatsappPerMonth: Number(form.whatsappPerMonth), staffLogins: Number(form.staffLogins) }, 'PUT').then(onClose, () => {})}>Save</button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        {field('storageGb', 'Document storage (GB)', 'Uploads stop when it is full')}
        {field('smsPerMonth', 'SMS a month')}
        {field('whatsappPerMonth', 'WhatsApp messages a month')}
        {field('staffLogins', 'Staff logins', 'Reception, nurses and managers; practitioners have their own seats')}
        {error && !Object.keys(error.fields ?? {}).length && <div className="alert error">{error.message}</div>}
      </div>
    </Modal>
  );
}

/** PA-19: usage against the clinic's limits. */
function UsageCard({ d, onEdit }) {
  const { usage: u, subscription: s } = d;
  const rows = [
    ['Document storage', `${fmtBytes(u.storageBytes)} of ${s.limits.storageGb} GB`, u.storageBytes / (s.limits.storageGb * 1024 ** 3 || 1)],
    ['SMS this month', `${u.sms} of ${s.limits.smsPerMonth}`, u.sms / (s.limits.smsPerMonth || 1)],
    ['WhatsApp this month', `${u.whatsapp} of ${s.limits.whatsappPerMonth}`, u.whatsapp / (s.limits.whatsappPerMonth || 1)],
    ['Staff sign-ins', `${u.staff} of ${s.staffLoginsIncluded ?? '—'} included`, s.staffLoginsIncluded ? u.staff / s.staffLoginsIncluded : 0],
  ];
  return (
    <section className="card ready-section mt-16" aria-labelledby="usage-heading">
      <div className="onboarding-head">
        <h2 className="ready-title" id="usage-heading">Usage and limits</h2>
        <button className="btn sm" onClick={onEdit}>Edit limits</button>
      </div>
      <dl className="ready-details">
        {rows.map(([label, value, share]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd><b>{value}</b>{share > 1 ? <span className="small error-text">Over the limit</span> : label === 'Document storage' && share > 0.8 && <span className="small pa-near">Close to the limit</span>}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function ChangePlanModal({ clinic, subscription, onClose, reload }) {
  const meta = useMeta();
  const [planCode, setPlanCode] = useState(subscription.planCode);
  const [seats, setSeats] = useState(subscription.seats);
  const [billingCycle, setBillingCycle] = useState(subscription.billingCycle);
  const { busy, error, run } = useAction(clinic.id, reload);
  const plan = meta.plan[planCode];
  return (
    <Modal
      title="Change plan"
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={() => run('change-plan', { planCode, seats: Number(seats), billingCycle }).then(onClose, () => {})}>Save</button>
        </>
      }
    >
      <div className="stack" style={{ gap: 12 }}>
        <Field label="Plan" htmlFor="plan" error={error?.fields?.planCode}>
          <select id="plan" className="select" value={planCode} onChange={(e) => setPlanCode(e.target.value)}>
            {meta.plans.filter((p) => p.available || p.code === subscription.planCode).map((p) => (
              <option key={p.code} value={p.code}>{p.name} · {p.priceLabel}{p.available ? '' : ' (no longer offered)'}</option>
            ))}
          </select>
        </Field>
        <Field
          label="Practitioner seats"
          htmlFor="seats"
          error={error?.fields?.seats}
          hint={`${plan.minPractitioners}${plan.maxPractitioners ? ` to ${plan.maxPractitioners}` : '+'} on ${plan.name}; ${subscription.seatsUsed} in use`}
        >
          <input id="seats" className="input" type="number" value={seats} onChange={(e) => setSeats(e.target.value)} />
        </Field>
        <Field label="Billing cycle" htmlFor="cycle">
          <select id="cycle" className="select" value={billingCycle} onChange={(e) => setBillingCycle(e.target.value)}>
            <option value="monthly">Monthly</option>
            <option value="yearly">Yearly</option>
          </select>
        </Field>
        {error && !error.fields && <div className="alert error">{error.message}</div>}
      </div>
    </Modal>
  );
}

function SuspendModal({ clinic, onClose, reload }) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction(clinic.id, reload);
  return (
    <Modal
      title={`Suspend ${clinic.name}?`}
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn danger-solid" disabled={busy || reason.trim().length < 5} onClick={() => run('suspend', { reason }).then(onClose, () => {})}>Suspend clinic</button>
        </>
      }
    >
      <p className="muted">Its staff are signed out and can’t sign in, and the booking page stops taking bookings. Data is kept. You can reactivate any time.</p>
      <Field label="Reason" htmlFor="reason" className="mt-12" error={error?.fields?.reason}>
        <textarea id="reason" className="textarea" value={reason} onChange={(e) => setReason(noLeadingSpace(e.target.value))} placeholder="e.g. Payment overdue 30 days" />
      </Field>
      {error && !error.fields?.reason && <div className="alert error mt-12">{error.message}</div>}
    </Modal>
  );
}

/** PA-23: ask the clinic to let support look at its setup; once the owner allows it, open the workspace (view only). */
function SupportModal({ clinic, support, onClose, reload }) {
  const [reason, setReason] = useState('');
  const [hours, setHours] = useState('4');
  const { busy, error, run } = useAction(clinic.id, reload);
  const open = async () => {
    const tab = window.open('', '_blank');
    try {
      const { url } = await run('support-access/open');
      tab.location.href = url;
      onClose();
    } catch {
      tab?.close();
    }
  };
  const allowed = support?.status === 'approved';
  return (
    <Modal
      title="Support access"
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>Close</button>
          {allowed && <button className="btn primary" disabled={busy} onClick={open}>Open workspace</button>}
          {!support && <button className="btn primary" disabled={busy || reason.trim().length < 5} onClick={() => run('support-access', { reason, hours: Number(hours) }).then(onClose, () => {})}>Ask the clinic</button>}
        </>
      }
    >
      {allowed && <p>The owner allowed it until {fmtDateTime(support.expiresAt)}. You can look at the setup and staff pages; you can’t change anything or see patients.</p>}
      {support?.status === 'requested' && <p>Asked {fmtDateTime(support.createdAt)}: “{support.reason}”. Waiting for the owner to allow it in Audit &amp; data.</p>}
      {!support && (
        <>
          <p className="muted">The owner decides. If they allow it, you can look at the clinic’s setup and staff pages, view only. Patients stay hidden.</p>
          <Field label="Reason (the clinic reads it)" htmlFor="support-reason" className="mt-12" error={error?.fields?.reason}>
            <textarea id="support-reason" className="textarea" value={reason} onChange={(e) => setReason(noLeadingSpace(e.target.value))} placeholder="e.g. Check why the booking page shows no times" />
          </Field>
          <Field label="For" htmlFor="support-hours" className="mt-12">
            <select id="support-hours" className="select" value={hours} onChange={(e) => setHours(e.target.value)}>
              <option value="1">1 hour</option><option value="4">4 hours</option><option value="24">24 hours</option>
            </select>
          </Field>
        </>
      )}
      {error && !error.fields?.reason && <div className="alert error mt-12">{error.message}</div>}
    </Modal>
  );
}

function DeleteModal({ clinic, onClose }) {
  const navigate = useNavigate();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const matches = typed.trim().toLowerCase() === clinic.slug;
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/clinics/${clinic.id}`, { method: 'DELETE', body: { confirmSlug: typed } });
      navigate('/clinics', { replace: true, state: { notice: `${clinic.name} was deleted.` } });
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Delete ${clinic.name}?`}
      onClose={onClose}
      actions={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn danger-solid" disabled={busy || !matches} onClick={remove}>Delete clinic permanently</button>
        </>
      }
    >
      <p className="muted">
        This permanently deletes the workspace and everything in it: its users, subscription, modules, services, roles, templates
        and forms. The owner and staff lose access straight away. This can't be undone. To keep the data, suspend the clinic instead.
      </p>
      <Field label={<>Type <b>{clinic.slug}</b> to confirm</>} htmlFor="confirmSlug" className="mt-12" error={error?.fields?.confirmSlug}>
        <input id="confirmSlug" className="input" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} />
      </Field>
      {error && !error.fields?.confirmSlug && <div className="alert error mt-12">{error.message}</div>}
    </Modal>
  );
}

function ActivityTab({ id }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const load = useCallback(() => {
    setError(null);
    api(`/clinics/${id}/activity`).then(setData, setError);
  }, [id]);
  useEffect(load, [load]);
  if (error) return <ErrorBox error={error} onRetry={load} />;
  if (!data) return <Loading />;
  return (
    <div className="card flush">
      {data.entries.length ? (
        <ListTable className="compact">
          <thead><tr><th>When</th><th>What</th><th>Who</th><th>Details</th></tr></thead>
          <tbody>
            {data.entries.map((e) => (
              <tr key={e.id}>
                <td className="nowrap">{fmtDateTime(e.at)}</td>
                <td>{e.label}</td>
                <td>{e.actor ?? (e.actorType === 'system' ? 'System' : '-')}</td>
                <td className="small muted">{e.details || null}</td>
              </tr>
            ))}
          </tbody>
        </ListTable>
      ) : (
        <div className="empty">No activity yet.</div>
      )}
    </div>
  );
}

// S13 Clinic detail
/** As on the "ready" page: the owner's invite (when and how it went out), then their steps, ticked as they finish them. */
function OwnerInvite({ d }) {
  const c = d.clinic;
  const owner = d.users.find((u) => u.role === 'owner');
  if (!owner) return null;
  const item = Object.fromEntries((d.setup?.items ?? []).map((i) => [i.key, i]));
  const accepted = owner.status === 'active' || !!owner.invite.acceptedAt;
  const SETUP = ['profile_hours', 'rooms', 'service_prices', 'schedules'];
  const setupDone = SETUP.filter((k) => item[k]?.done).length;
  const progress = [
    { done: accepted },
    { done: accepted && owner.twoFactor },
    { done: setupDone === SETUP.length, note: accepted ? `${setupDone} of ${SETUP.length} done` : null },
    { done: !!item.staff_invited?.done },
    { done: !!item.booking_published?.done },
  ];
  const doneCount = progress.filter((p) => p.done).length;
  const { delivery, sentAt, expiresAt, acceptedAt } = owner.invite;
  const channels = [['Email', delivery?.email], ['SMS', delivery?.sms]].filter(([, s]) => s).map(([l, status]) => [l, { status }]);
  const expired = !accepted && expiresAt && new Date(expiresAt) < new Date();

  return (
    <section className="card ready-section onboarding" aria-labelledby="owner-invite-heading">
      <div className="onboarding-head">
        <h2 className="ready-title" id="owner-invite-heading">Owner invite</h2>
        <span className="onboarding-count">{doneCount} of {progress.length} steps done</span>
      </div>
      <dl className="ready-details">
        <div>
          <dt><Icon name="user" size={16} /> Owner</dt>
          <dd className="ready-invite">
            <span><b>{owner.name}</b><span className="muted"> · {owner.email}</span></span>
            <span className="small muted">
              {accepted
                ? `Accepted ${fmtDate(acceptedAt ?? owner.activatedAt)}`
                : sentAt
                  ? `Sent ${fmtDate(sentAt)} · ${expired ? 'link expired' : `link expires ${fmtDate(expiresAt)}`}`
                  : 'Not sent yet'}
            </span>
            {!accepted && <InviteChannels channels={channels} />}
          </dd>
        </div>
      </dl>
      {!accepted && (expired || channels.some(([, r]) => r.status === 'failed')) && (
        <div className="alert warn mt-12">
          {expired ? 'The invite link has expired.' : "The invite couldn't be delivered everywhere."} Send a new one with "Resend owner invite" at the top.
        </div>
      )}
      {!accepted && channels.some(([, r]) => r.status === 'logged') && (
        <p className="form-note"><Icon name="info" size={15} /> Development mode: messages marked "outbox" were written to server/.outbox instead of being sent.</p>
      )}
      <h3 className="onboarding-sub">What the owner does next</h3>
      <JourneySteps name={c.name} progress={progress} />
    </section>
  );
}

export default function ClinicDetail() {
  const { id } = useParams();
  const meta = useMeta();
  const { admin } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = TABS.some(([key]) => key === params.get('tab')) ? params.get('tab') : 'overview';
  const [d, setD] = useState(null);
  const [error, setError] = useState(null);
  const [modal, setModal] = useState(null);
  const [invite, setInvite] = useState(null);
  const [inviteCopied, setInviteCopied] = useState(false);
  const [version, setVersion] = useState(0);

  const load = useCallback(() => {
    api(`/clinics/${id}`).then(
      (r) => {
        setD(r);
        setVersion((v) => v + 1);
      },
      setError,
    );
  }, [id]);
  useEffect(load, [load]);

  const actions = useAction(id, load);

  if (error) return <div className="page"><ErrorBox error={error} /><Link to="/clinics" className="btn mt-16">Back to clinics</Link></div>;
  if (!d) return <Loading />;

  const c = d.clinic;
  const owner = d.users.find((u) => u.role === 'owner');
  const country = meta.worldCountry[c.country];
  const s = d.subscription;
  const free = s.planCode === 'free';
  // Only worth offering while there is another plan to move to, or seats to change on this one.
  const plan = meta.plan[s.planCode];
  const canChangePlan = meta.plans.some((p) => p.available && p.code !== s.planCode) || plan?.minPractitioners !== plan?.maxPractitioners;
  const used = d.activity;

  const resend = () => actions.run('resend-invite').then((r) => setInvite(r.invite), () => {});
  const copyInvite = async () => {
    actions.setError(null);
    try {
      const r = await api(`/clinics/${c.id}/invite-link`);
      await navigator.clipboard.writeText(r.link);
      setInviteCopied(true);
      setTimeout(() => setInviteCopied(false), 1500);
    } catch (err) {
      actions.setError(err);
    }
  };
  const reactivate = () => actions.run('reactivate').catch(() => {});

  return (
    <div className="page">
      <div className="breadcrumbs"><Link to="/clinics">Clinics</Link> / <span>{c.name}</span></div>
      <section className="card clinic-hero" aria-label="Clinic summary">
        <div className="clinic-hero-main">
          <div className={`clinic-mark${c.logoUrl ? ' has-logo' : ''}`} aria-hidden="true">
            {c.logoUrl ? <img src={c.logoUrl} alt="" /> : initials(c.name)}
          </div>
          <div className="clinic-hero-text">
            <div className="row wrap">
              <h1>{c.name}</h1>
              <Badge tone={c.status}>{statusLabel({ status: c.status, trialEndsAt: s.trialEndsAt })}</Badge>
              {c.isPilot && <Badge>Pilot</Badge>}
            </div>
            <p className="clinic-hero-meta">
              <span><Icon name="globe" size={15} /><bdi><BreakableUrl value={shortUrl(c.signInUrl)} /></bdi></span>
              <span><Icon name="mapPin" size={15} />{[c.address.city, country?.name ?? c.country].filter(Boolean).join(', ')}</span>
              <span><Icon name="clock" size={15} />Created {fmtDate(c.createdAt)}{c.createdBy ? ` by ${c.createdBy}` : ''}</span>
            </p>
          </div>
          <div className="clinic-hero-actions">
            {owner && owner.status !== 'active' && c.status !== 'suspended' && (
              <button className="btn" onClick={resend} disabled={actions.busy}>
                <Icon name="send" size={16} /> {owner.invite.sentAt ? 'Resend owner invite' : 'Send owner invite'}
              </button>
            )}
            {owner && owner.status === 'invited' && owner.invite.sentAt && !owner.invite.acceptedAt && c.status !== 'suspended' && (
              <button className="btn" onClick={copyInvite} disabled={actions.busy}>
                <Icon name={inviteCopied ? 'check' : 'copy'} size={16} /> {inviteCopied ? 'Copied' : 'Copy invite link'}
              </button>
            )}
            {c.status === 'trial' && <button className="btn" onClick={() => setModal('trial')}>Extend trial</button>}
            {canChangePlan && <button className="btn" onClick={() => setModal('plan')}><Icon name="card" size={16} /> Change plan</button>}
            <button className="btn" onClick={() => setModal('support')}><Icon name="support" size={16} /> Support access</button>
            <span className="divider" aria-hidden="true" />
            {c.status === 'suspended' ? (
              <button className="btn" onClick={reactivate} disabled={actions.busy}>Reactivate</button>
            ) : (
              <button className="btn danger" onClick={() => setModal('suspend')}><Icon name="pause" size={16} /> Suspend</button>
            )}
            {admin?.role === 'super_admin' && <button className="btn danger" onClick={() => setModal('delete')}>Delete</button>}
          </div>
        </div>
        <dl className="clinic-facts">
          <div>
            <dt>Plan</dt>
            <dd><b>{s.planName}</b><span className="small">{free ? `Since ${fmtDate(s.startDate)}` : `${s.billingCycle === 'yearly' ? 'Yearly' : 'Monthly'} · renews ${fmtDate(s.renewsAt)}`}</span></dd>
          </div>
          <div>
            <dt>Practitioner seats</dt>
            <dd>
              <b>{s.seatsUsed} of {s.seats} in use</b>
              <span className="mini-progress" aria-hidden="true"><span style={{ width: `${Math.min(100, (s.seatsUsed / s.seats) * 100)}%` }} /></span>
            </dd>
          </div>
          <div>
            <dt>Staff sign-in</dt>
            <dd className="fact-link">
              <a href={c.signInUrl} target="_blank" rel="noreferrer"><BreakableUrl value={shortUrl(c.signInUrl)} /></a>
              <CopyButton value={c.signInUrl} label="Copy staff sign-in link" iconOnly className="btn sm ghost icon-only" />
            </dd>
          </div>
          <div>
            <dt>Booking page</dt>
            <dd><b>{c.bookingPagePublished ? 'Live' : 'Not published yet'}</b><span className="small"><BreakableUrl value={c.bookingUrl} /></span></dd>
          </div>
        </dl>
        <dl className="clinic-facts pa-use" aria-label="Activity">
          <div>
            <dt>Setup</dt>
            <dd>
              <b>{d.setup.done === d.setup.total ? 'Done' : `${d.setup.done} of ${d.setup.total} steps`}</b>
              <span className="mini-progress" aria-hidden="true"><span style={{ width: `${(d.setup.done / d.setup.total) * 100}%` }} /></span>
            </dd>
          </div>
          <div>
            <dt>Last activity</dt>
            <dd><b>{fmtAgo(used.lastActivityAt)}</b><span className="small">{used.lastSignInAt ? `Last sign-in ${fmtDateTime(used.lastSignInAt)}` : 'Nobody has signed in yet'}</span></dd>
          </div>
          <div>
            <dt>Patients</dt>
            <dd><b>{fmtNumber(used.patients)}</b></dd>
          </div>
          <div>
            <dt>Bookings, 30 days</dt>
            <dd><b>{fmtNumber(used.bookings30)}</b></dd>
          </div>
        </dl>
      </section>
      {d.attention.length > 0 && (
        <div className="alert warn mt-12"><b>Needs attention:</b> {d.attention.map((a) => a.label).join(' · ')}</div>
      )}
      {actions.error && <div className="mt-12"><ErrorBox error={actions.error} /></div>}
      {c.status === 'suspended' && <div className="alert warn mt-12">Suspended {fmtDateTime(c.suspendedAt)}. Its staff can’t sign in and online booking is closed. Nothing is deleted.</div>}

      <nav className="tabs" aria-label="Clinic sections">
        {TABS.map(([key, label]) => (
          <a
            key={key}
            href={`?tab=${key}`}
            className={tab === key ? 'on' : ''}
            onClick={(e) => {
              e.preventDefault();
              setParams(key === 'overview' ? {} : { tab: key });
            }}
          >
            {label}
          </a>
        ))}
      </nav>

      {tab === 'overview' && (
        <>
          <ClinicProfile d={d} reload={load} />
          <OwnerInvite d={d} />
          <UsageCard d={d} onEdit={() => setModal('limits')} />
        </>
      )}
      {tab === 'activity' && <ActivityTab key={version} id={id} />}

      {modal === 'trial' && <ExtendTrialModal clinic={c} onClose={() => setModal(null)} reload={load} />}
      {modal === 'plan' && <ChangePlanModal clinic={c} subscription={d.subscription} onClose={() => setModal(null)} reload={load} />}
      {modal === 'limits' && <LimitsModal clinic={c} limits={d.subscription.limits} onClose={() => setModal(null)} reload={load} />}
      {modal === 'suspend' && <SuspendModal clinic={c} onClose={() => setModal(null)} reload={load} />}
      {modal === 'support' && <SupportModal clinic={c} support={d.support} onClose={() => setModal(null)} reload={load} />}
      {modal === 'delete' && <DeleteModal clinic={c} onClose={() => setModal(null)} />}
      {invite && <InviteSentModal invite={invite} onClose={() => setInvite(null)} />}
    </div>
  );
}
