// One member of staff: their role and status, what patients see (practitioners), who they assist (nurses), sign-in
// and security, and the actions: change role (its own page), deactivate or reactivate, resend or cancel an invite.
import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { Badge, Checkbox, ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { fmtDate } from '../../format.js';
import { useClinic, useClinicData } from '../session.jsx';
import { Avatar, Crumbs, StatusBadge, fmtSeen, inviteSentText } from './staffKit.jsx';

const fmtDay = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
export const fmtRange = (a, b) => {
  if (a === b) return fmtDay(a);
  const [ya, ma] = a.split('-');
  const [yb, mb] = b.split('-');
  return ya === yb && ma === mb ? `${Number(a.slice(8))}–${fmtDay(b)}` : `${fmtDay(a)} – ${fmtDay(b)}`;
};

function Fact({ label, wide, children }) {
  return (
    <div className={`staff-fact${wide ? ' wide' : ''}`}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Runs an action with busy state and its error. */
function useAction() {
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const run = async (key, fn) => {
    setBusy(key);
    setError(null);
    try {
      return await fn();
    } catch (err) {
      setError(err);
      return null;
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, run, setError };
}

function ConfirmDialog({ title, children, confirm, danger, onClose, onConfirm }) {
  const act = useAction();
  return (
    <Modal
      title={title}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={!!act.busy}>Keep as is</button>
          <button type="button" className={`btn ${danger ? 'danger-solid' : 'primary'}`} disabled={!!act.busy} onClick={() => act.run('go', onConfirm)}>
            {act.busy ? 'Working…' : confirm}
          </button>
        </>
      }
    >
      <div className="muted">{children}</div>
      {act.error && <div className="alert error mt-12" role="alert">{act.error.message}</div>}
    </Modal>
  );
}

function AssistsDialog({ s, onClose, onDone }) {
  const { api } = useClinic();
  const { data } = useClinicData('/staff/invite-form');
  const [ids, setIds] = useState(s.assists.map((a) => a.id));
  const act = useAction();
  const save = async () => {
    const r = await act.run('save', () => api(`/staff/${s.id}/assists`, { method: 'PUT', body: { assists: ids } }));
    if (r) onDone(r.changed.length ? 'Saved who they assist.' : null);
  };
  return (
    <Modal
      title="Who they assist"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" onClick={save} disabled={!!act.busy || !data}>{act.busy ? 'Saving…' : 'Save'}</button>
        </>
      }
    >
      <p className="muted small mb-12">Leave all unticked if they assist every practitioner.</p>
      {!data ? <Loading /> : (
        <ul className="service-ticks" role="group" aria-label="Practitioners">
          {data.practitioners.map((p) => (
            <li key={p.id}>
              <label>
                <input type="checkbox" checked={ids.includes(p.id)} onChange={(e) => setIds(e.target.checked ? [...ids, p.id] : ids.filter((x) => x !== p.id))} />
                <span>{p.name}</span>
                <span className="service-mins">{p.label}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {act.error && <div className="alert error mt-12" role="alert">{act.error.fields?.assists ?? act.error.message}</div>}
    </Modal>
  );
}

const bookingText = (p) => (p.showOnline ? 'On · shown on the patient booking page' : 'Off · not on the patient booking page');

/** Attendance: the hours they are expected, whether they can be late or absent, and their records. */
function AttendanceCard({ s, can, act, action }) {
  const { api, to, user } = useClinic();
  const a = s.attendance;
  const level = user.permissions?.['attendance.staff'];
  return (
    <section className="card staff-card" aria-labelledby="attendance-title">
      <h2 id="attendance-title">Attendance</h2>
      <dl className="staff-facts">
        <Fact label="Working hours">{[a.workDays, a.hoursSet ? null : 'Clinic hours', leaveLine(a)].filter(Boolean).join(' · ') || <span className="warn-text">Not set yet</span>}</Fact>
      </dl>
      <div className="mt-12">
        <Checkbox
          checked={a.counted} disabled={!can.attendanceCounted || !!act.busy} title="Can be late or absent" desc="Off: they can still check in, and are never marked."
          onChange={(counted) => action('counted', () => api(`/staff/${s.id}/attendance`, { method: 'PUT', body: { counted } }), null)}
        />
      </div>
      {!s.isPractitioner && s.status !== 'disabled' && <Link to={to(`staff/${s.id}/hours`)} className="btn sm mt-12">Working hours and leave</Link>}
      {(level === 'view' || level === 'manage') && s.status !== 'invited' && <p className="staff-side-link"><Link to={to(`attendance?tab=calendar&person=${s.id}`)}>View their attendance</Link></p>}
    </section>
  );
}

function leaveLine(p) {
  const next = p.leave[0];
  if (!next) return null;
  return next.kind === 'leave' ? `on leave ${fmtRange(next.startDate, next.endDate)}` : `changed hours ${fmtRange(next.startDate, next.endDate)}`;
}

export default function StaffDetail() {
  const { id } = useParams();
  const { api, to, user } = useClinic();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData(`/staff/${id}`);
  const [dialog, setDialog] = useState(null);
  const [notice, setNotice] = useState(location.state?.notice ? { ok: true, text: location.state.notice } : null);
  const act = useAction();

  if (error) {
    return (
      <div className="page staff-page">
        <Crumbs items={[['Staff & roles', 'staff'], ['Not found']]} />
        <ErrorBox error={error} onRetry={error.status === 404 ? undefined : reload} />
      </div>
    );
  }
  if (!data) return <Loading />;
  const { staff: s, can } = data;
  const p = s.practitioner;
  const done = (text) => {
    setDialog(null);
    if (text) setNotice({ ok: true, text });
    reload();
  };
  const action = async (key, fn, text) => {
    setNotice(null);
    const r = await act.run(key, fn);
    if (r) done(typeof text === 'function' ? text(r) : text);
  };

  return (
    <div className="page staff-page">
      <Crumbs items={[['Staff & roles', 'staff'], [s.name]]} />
      <div className="page-head staff-person-head">
        <div className="staff-person">
          <Avatar name={s.name} photoUrl={s.photoUrl} size="xl" />
          <div className="staff-person-text">
            <h1>{s.name}{s.id === user.id && <span className="you-tag">You</span>}</h1>
            <ul className="staff-contact">
              {s.email && <li><Icon name="mail" size={15} /><a href={`mailto:${s.email}`}>{s.email}</a></li>}
              {s.mobile && <li><Icon name="phone" size={15} /><a href={`tel:${s.mobile.replace(/\s/g, '')}`}>{s.mobile}</a></li>}
            </ul>
            <div className="staff-badges">
              <Badge tone="info">{s.roleLabel}</Badge>
              <StatusBadge s={s} />
              {s.isPractitioner && s.roleKey !== 'practitioner' && <Badge tone="muted">Also sees patients</Badge>}
            </div>
          </div>
        </div>
        <div className="staff-actions">
          {can.changeRole && <Link to={to(`staff/${s.id}/role`)} className="btn">Change role</Link>}
          {s.role === 'owner' && s.id === user.id && <Link to={to('staff/transfer-ownership')} className="btn">Transfer ownership</Link>}
          {can.resendInvite && (
            <button type="button" className="btn" disabled={!!act.busy} onClick={() => action('invite', () => api(`/staff/${s.id}/invite`, { method: 'POST' }), (r) => inviteSentText(s.email, r.invite, s.mobile))}>
              {act.busy === 'invite' ? 'Sending…' : 'Resend invite'}
            </button>
          )}
          {can.cancelInvite && <button type="button" className="btn danger" onClick={() => setDialog('cancel')}>Cancel invite</button>}
          {can.deactivate && s.status === 'active' && <Link to={to(`staff/${s.id}/deactivate`)} className="btn danger">Deactivate</Link>}
          {can.reactivate && (
            <button type="button" className="btn primary" disabled={!!act.busy} onClick={() => action('reactivate', () => api(`/staff/${s.id}/reactivate`, { method: 'POST' }), (r) => (r.status === 'invited' ? `${s.name} is back on the team. They never set up their account: resend the invite.` : `${s.name} can sign in again.`))}>
              {act.busy === 'reactivate' ? 'Reactivating…' : 'Reactivate'}
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div className={`alert ${notice.ok ? 'success' : 'error'} row mb-16`} role="status">
          <span>{notice.text}</span>
          <button type="button" className="linklike" style={{ marginLeft: 'auto' }} onClick={() => { setNotice(null); navigate('.', { replace: true, state: null }); }}>Dismiss</button>
        </div>
      )}
      {act.error && <div className="alert error mb-16" role="alert">{act.error.message}</div>}
      {s.status === 'disabled' && (
        <div className="alert info mb-16" role="note">
          Deactivated{s.deactivatedAt ? ` on ${fmtDate(s.deactivatedAt)}` : ''}{s.deactivationReason ? ` · ${s.deactivationReason}` : ''}. They can’t sign in and don’t use a seat. Their records stay.
        </div>
      )}

      <div className="staff-layout">
        <div className="staff-main">
          {p && (
            <section className="card staff-card" aria-labelledby="profile-title">
              <div className="staff-card-head">
                <h2 id="profile-title">Practitioner profile</h2>
                {can.editProfile && <Link to={to(`staff/${s.id}/profile`)} className="btn sm">Edit</Link>}
              </div>
              <dl className="staff-facts two">
                <Fact label="Shown to patients as" wide>{[p.displayName, s.practitionerLabel, p.qualifications].filter(Boolean).join(' · ')}</Fact>
                <Fact label="Registration">{p.registrationNo || <span className="warn-text">Not added yet</span>}</Fact>
                <Fact label="Languages">{p.languages.length ? p.languages.join(', ') : <span className="muted">Not added</span>}</Fact>
                <Fact label="Online booking">{bookingText(p)}</Fact>
                <Fact label="Working hours">
                  {[p.workDays, p.hoursSet ? null : 'Clinic hours', leaveLine(p)].filter(Boolean).join(' · ') || <span className="warn-text">Not set yet</span>}
                </Fact>
                <Fact label="Services" wide>{p.services.length ? p.services.join(', ') : <span className="warn-text">None ticked</span>}</Fact>
              </dl>
              {s.status !== 'disabled' && <Link to={to(`staff/${s.id}/hours`)} className="btn sm mt-16">Working hours and leave</Link>}
            </section>
          )}

          <section className="card staff-card" aria-labelledby="access-title">
            <div className="staff-card-head">
              <h2 id="access-title">What they can do</h2>
              {user.canManageStaff && <Link to={to(`staff/roles/${s.roleKey}`)} className="small">See the role’s permissions</Link>}
            </div>
            <p className="staff-card-sub">From the {s.roleLabel} role.</p>
            <div className="access-groups">
              {s.accessGroups.map((g) => (
                <div key={g.group} className="access-group">
                  <h3>{g.group}</h3>
                  <ul className="access-list">
                    {g.items.map((i) => (
                      <li key={i.label}>
                        <Icon name="check" size={14} />
                        <span>{i.label}{i.value && <span className="access-value"> · {i.value}</span>}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </section>
        </div>

        <aside className="staff-side">
          <section className="card staff-card" aria-labelledby="security-title">
            <h2 id="security-title">Sign-in and security</h2>
            {s.status === 'invited' ? (
              <dl className="staff-facts">
                <Fact label="Invite">
                  {s.invite
                    ? s.invite.expired
                      ? <span className="error-text">Expired {fmtDate(s.invite.expiresAt)}. Resend it so they can set up their account.</span>
                      : `Sent ${fmtDate(s.invite.sentAt)}${s.invitedBy ? ` by ${s.invitedBy}` : ''} · works until ${fmtDate(s.invite.expiresAt)}`
                    : 'No open invite. Resend it so they can set up their account.'}
                </Fact>
                {user.asksForCode && <Fact label="2-step sign-in">Set up when they accept the invite</Fact>}
              </dl>
            ) : (
              <dl className="staff-facts">
                {user.asksForCode && <Fact label="2-step sign-in">
                  {s.twoStep
                    ? 'On · authenticator app'
                    : s.twoStepRequired ? <span className="warn-text">Off · their role requires it, so they set it up at their next sign-in</span> : 'Off'}
                </Fact>}
                <Fact label="Last sign-in">{s.lastLoginAt ? [fmtSeen(s.lastLoginAt), s.device].filter(Boolean).join(' · ') : 'Not yet'}</Fact>
                {s.status === 'active' && <Fact label="Signed in now">{s.signedInDevices ? `On ${s.signedInDevices === 1 ? '1 device' : `${s.signedInDevices} devices`}` : 'Not signed in'}</Fact>}
                {s.activatedAt && <Fact label="Joined">{fmtDate(s.activatedAt)}{s.invitedBy ? ` · invited by ${s.invitedBy}` : ''}</Fact>}
              </dl>
            )}
            {(can.passwordReset || can.signOut) && (
              <div className="staff-buttons">
                {can.passwordReset && (
                  <button type="button" className="btn sm" disabled={!!act.busy} onClick={() => action('reset', () => api(`/staff/${s.id}/password-reset`, { method: 'POST' }), (r) => `Password reset link sent to ${r.email}. It works for 1 hour.`)}>
                    {act.busy === 'reset' ? 'Sending…' : 'Send password reset'}
                  </button>
                )}
                {can.signOut && (
                  <button type="button" className="btn sm" disabled={!!act.busy} onClick={() => action('signout', () => api(`/staff/${s.id}/sign-out`, { method: 'POST' }), `${s.name} was signed out on every device.`)}>
                    {act.busy === 'signout' ? 'Signing out…' : 'Sign out everywhere'}
                  </button>
                )}
              </div>
            )}
            {can.auditLog && s.status !== 'invited' && <p className="staff-side-link"><Link to={to(`audit?who=${s.id}`)}>View their activity in the audit log</Link></p>}
          </section>

          {s.attendance && <AttendanceCard s={s} can={can} act={act} action={action} />}

          {s.assists && (
            <section className="card staff-card" aria-labelledby="assists-title">
              <div className="staff-card-head">
                <h2 id="assists-title">Assists</h2>
                {can.editAssists && <button type="button" className="btn sm" onClick={() => setDialog('assists')}>Edit</button>}
              </div>
              <p>{s.assists.length ? s.assists.map((a) => a.name).join(', ') : 'Every practitioner'}</p>
            </section>
          )}
        </aside>
      </div>


      {dialog === 'assists' && <AssistsDialog s={s} onClose={() => setDialog(null)} onDone={done} />}
      {dialog === 'cancel' && (
        <ConfirmDialog
          title={`Cancel the invite to ${s.name}?`}
          confirm="Cancel invite"
          danger
          onClose={() => setDialog(null)}
          onConfirm={async () => {
            await api(`/staff/${s.id}/invite`, { method: 'DELETE' });
            navigate(to('staff'), { state: { notice: `The invite to ${s.email} was cancelled.` } });
          }}
        >
          The link in their email stops working and they’re removed from the staff list. You can invite them again later.
        </ConfirmDialog>
      )}
    </div>
  );
}
