// A02 Clinic setup overview: each section of the setup, whether it is done and what is saved, and the patient
// booking page's address.
import { useState } from 'react';
import { Link } from 'react-router';
import Icon from '../components/Icon.jsx';
import { CopyButton, ErrorBox, Loading } from '../components/ui.jsx';
import { ReadOnlyNote } from './SetupKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

function SectionRow({ s, canManage, to }) {
  const state = s.done ? 'done' : s.soon ? 'soon' : 'todo';
  return (
    <li className={`overview-row ${state}`}>
      <span className="overview-mark" aria-hidden="true">{s.done ? <Icon name="check" size={14} /> : s.soon ? <Icon name="clock" size={14} /> : '!'}</span>
      <div className="overview-text">
        <h3>
          {s.label}
          <span className="sr-only">{s.done ? ' (done)' : s.soon ? ' (coming soon)' : ' (to finish)'}</span>
        </h3>
        <p>{s.detail}</p>
      </div>
      {s.soon ? (
        <span className="tag">Coming soon</span>
      ) : (
        <Link to={to(s.path)} className="btn sm" aria-label={`${canManage ? (s.done ? 'Edit' : 'Finish') : 'View'} ${s.label.toLowerCase()}`}>
          {canManage ? (s.done ? 'Edit' : 'Finish') : 'View'}
        </Link>
      )}
    </li>
  );
}

export default function SetupOverview() {
  const { user, to, api } = useClinic();
  const { data, error, reload } = useClinicData('/setup');
  const [busy, setBusy] = useState(false);
  const [switchError, setSwitchError] = useState(null);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const { overview } = data;
  const bookingUrl = `${window.location.protocol}//${overview.booking.address}`;
  const { live, blocked } = overview.booking;
  const setLive = async (on) => {
    setBusy(true);
    setSwitchError(null);
    try {
      await api('/setup/booking-page', { method: 'PUT', body: { live: on } });
      await reload();
    } catch (e) {
      setSwitchError(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      {!user.canManageSetup && <ReadOnlyNote />}
      <section className="card overview-card" aria-labelledby="overview-title">
        <div className="overview-head">
          <h2 id="overview-title">Setup checklist</h2>
          <span className="muted small">{overview.done} of {overview.total} done</span>
        </div>
        <ol className="overview-list">
          {overview.sections.map((s) => <SectionRow key={s.key} s={s} canManage={user.canManageSetup} to={to} />)}
        </ol>
      </section>

      <section className="card staff-bar mt-16" aria-labelledby="booking-title">
        <div className="overview-booking">
          <h2 id="booking-title">{live ? 'Patient booking page is live' : 'Patient booking page is off'}</h2>
          <p className="muted small">
            {overview.booking.address}
            {!live && (blocked ? ` · ${blocked}` : ' · patients can’t book online yet')}
          </p>
          {switchError && <p className="error-text small mt-4" role="alert">{switchError.message}</p>}
        </div>
        <CopyButton value={bookingUrl} label="Copy link" />
        <a href={bookingUrl} target="_blank" rel="noreferrer" className="btn sm">{live ? 'Open' : 'Preview'}</a>
        {user.canManageSetup && (
          <button type="button" className={`btn sm ${live ? '' : 'primary'}`} disabled={busy || (!live && !!blocked)} onClick={() => setLive(!live)}>
            {live ? 'Turn off online booking' : 'Turn on online booking'}
          </button>
        )}
      </section>
    </>
  );
}
