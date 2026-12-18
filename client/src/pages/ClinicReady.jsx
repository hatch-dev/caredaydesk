import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { api } from '../api.js';
import { Badge, CopyButton, ErrorBox, Loading } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import { fmtDate, fmtShortDate, shortUrl } from '../format.js';

// How one delivery channel of the invite went (email or SMS).
export const CHANNEL = {
  sent: ['ok', 'Sent'],
  logged: ['warn', 'Written to outbox (dev)'],
  failed: ['error', 'Failed'],
};

const OWNER_STEPS = [
  { title: 'Opens the invite', text: (name) => `"Set up ${name} on CareDayDesk" by email and SMS, with a one-time link.` },
  { title: 'Sets password and 2FA', text: () => 'Signs in to the staff app for the first time.', ref: 'A00' },
  { title: 'Clinic setup checklist', text: () => 'Hours, rooms, prices and schedules.', ref: 'A02' },
  { title: 'Invites the team', text: () => 'Managers, reception, practitioners and nurses.', ref: 'A03' },
  { title: 'Publishes the booking page', text: () => 'Patients can start booking online.', ref: 'P02' },
];

/** The owner's steps. With `progress` ([{ done, note }] per step), finished steps are ticked and the next one stands out. */
export function JourneySteps({ name, progress }) {
  const next = progress ? progress.findIndex((p) => !p.done) : -1;
  return (
    <ol className={`journey${progress ? ' tracked' : ''}`}>
      {OWNER_STEPS.map((s, i) => {
        const p = progress?.[i];
        const state = p?.done ? 'done' : i === next ? 'current' : '';
        return (
          <li key={s.title} className={state}>
            <span className="journey-num" aria-hidden="true">{p?.done ? <Icon name="check" size={16} strokeWidth={3} /> : i + 1}</span>
            <div>
              <b>{s.title}{p && <span className="sr-only">{p.done ? ' (done)' : ' (not yet)'}</span>}</b>
              <p>{s.text(name)}</p>
              {p?.note && <span className={`journey-note${p.done ? ' done' : ''}`}>{p.note}</span>}
              {s.ref && <span className="journey-ref">{s.ref}</span>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

export function OwnerJourney({ name }) {
  return (
    <section className="card ready-section">
      <h2 className="ready-title">What the owner does next</h2>
      <JourneySteps name={name} />
    </section>
  );
}

/** Email and SMS badges for how an invite was delivered: [['Email', { status }], ['SMS', { status }]]. */
export function InviteChannels({ channels }) {
  if (!channels.length) return null;
  return (
    <span className="ready-channels">
      {channels.map(([label, r]) => {
        const [tone, text] = CHANNEL[r.status] ?? ['muted', r.status];
        return <Badge key={label} tone={tone}>{label}: {text}</Badge>;
      })}
    </span>
  );
}

// S12 Created, invite sent
export default function ClinicReady() {
  const { id } = useParams();
  const result = useLocation().state;
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(null);

  // Opened straight from the wizard, the creation result comes with the page; on a reload, the clinic is fetched.
  useEffect(() => {
    if (!result) api(`/clinics/${id}`).then(setDetail, setError);
  }, [id, result]);

  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!result && !detail) return <Loading />;

  const clinic = result?.clinic ?? {
    id, name: detail.clinic.name, slug: detail.clinic.slug, status: detail.clinic.status,
    trialEndsAt: detail.subscription.trialEndsAt, signInUrl: detail.clinic.signInUrl, bookingUrl: detail.clinic.bookingUrl,
  };
  const invite = result?.invite;
  const ownerRow = detail?.users.find((u) => u.role === 'owner');
  const owner = invite?.to ?? ownerRow;
  const expiresAt = invite?.expiresAt ?? ownerRow?.invite.expiresAt;
  const inviteFailed = invite?.status === 'failed';
  const delivery = ownerRow?.invite.delivery;
  const channels = invite
    ? [['Email', invite.email], ['SMS', invite.sms]].filter(([, r]) => r)
    : [['Email', delivery?.email && { status: delivery.email }], ['SMS', delivery?.sms && { status: delivery.sms }]].filter(([, r]) => r);
  const anyLogged = channels.some(([, r]) => r.status === 'logged');
  // A channel that failed while the other went through (e.g. email down, SMS sent) is worth saying plainly.
  const failedChannels = inviteFailed ? [] : channels.filter(([, r]) => r.status === 'failed').map(([label]) => label === 'SMS' ? 'SMS' : 'email');

  return (
    <div className="page narrow ready-page">
      <div className="breadcrumbs"><Link to="/clinics">Clinics</Link> / <span>{clinic.name}</span></div>

      <section className="card ready-hero">
        <span className="ready-check" aria-hidden="true"><Icon name="check" size={28} strokeWidth={2.6} /></span>
        <div className="ready-hero-text">
          <h1>{clinic.name} is ready</h1>
          <p>
            The workspace is set up.{' '}
            {inviteFailed
              ? `The invite to ${owner?.name} couldn't be delivered: copy the link below or resend it from the clinic page.`
              : owner
                ? `${owner.name} has been invited to finish setting it up${failedChannels.length ? ` (the ${failedChannels.join(' and ')} didn't go through)` : ''}.`
                : ''}
          </p>
        </div>
        <div className="ready-actions">
          <Link to={`/clinics/${clinic.id}`} className="btn primary">Open clinic <Icon name="arrow" size={16} /></Link>
          {invite?.link && <CopyButton value={invite.link} label="Copy invite link" className="btn" />}
          <Link to="/clinics/new" className="btn ghost"><Icon name="plus" size={16} /> Create another clinic</Link>
        </div>
      </section>

        <section className="card ready-section">
          <h2 className="ready-title">Clinic details</h2>
          <dl className="ready-details">
            <div>
              <dt><Icon name="globe" size={16} /> Staff sign-in</dt>
              <dd>
                <a href={clinic.signInUrl} target="_blank" rel="noreferrer">{shortUrl(clinic.signInUrl)}</a>
                <CopyButton value={clinic.signInUrl} />
              </dd>
            </div>
            <div>
              <dt><Icon name="clock" size={16} /> Booking page</dt>
              <dd>
                <span className="ready-url">{clinic.bookingUrl}</span>
                <Badge tone="muted">Off until the owner publishes</Badge>
              </dd>
            </div>
            <div>
              <dt><Icon name="activity" size={16} /> Status</dt>
              <dd>
                {clinic.status === 'trial'
                  ? <Badge tone="trial">Trial · ends {fmtShortDate(clinic.trialEndsAt)}</Badge>
                  : <Badge tone="active">Active</Badge>}
              </dd>
            </div>
            <div>
              <dt><Icon name="mail" size={16} /> Owner invite</dt>
              <dd className="ready-invite">
                <span>
                  <b>{owner?.name}</b>
                  {owner?.email && <span className="muted"> · {owner.email}</span>}
                </span>
                {expiresAt && <span className="small muted">Link expires {fmtDate(expiresAt)}</span>}
                <InviteChannels channels={channels} />
              </dd>
            </div>
          </dl>
          {failedChannels.length > 0 && (
            <div className="alert warn mt-16" role="alert">
              The invite {failedChannels.join(' and ')} couldn't be sent. Copy the invite link above, or resend the invite from the clinic page.
            </div>
          )}
          {anyLogged && (
            <p className="form-note"><Icon name="info" size={15} /> Development mode: messages marked "outbox" were written to server/.outbox instead of being sent.</p>
          )}
        </section>

      <OwnerJourney name={clinic.name} />
    </div>
  );
}
