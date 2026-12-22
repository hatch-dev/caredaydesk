// Invite sent (A03.3): where the invite went, the link to copy, resend or cancel, and what to do next (a practitioner's
// working hours, so patients can book them).
import { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { fmtDate } from '../../format.js';
import { useClinic, useClinicData } from '../session.jsx';
import { Crumbs, inviteSentText } from './staffKit.jsx';

export default function StaffInviteSent() {
  const { id } = useParams();
  const { api, to } = useClinic();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData(`/staff/${id}`);
  const [sent, setSent] = useState(location.state?.invite ?? null);
  const [link, setLink] = useState(location.state?.invite?.link ?? null);
  const [notice, setNotice] = useState(location.state?.photoProblem ? { ok: false, text: location.state.photoProblem } : null);
  const [busy, setBusy] = useState(null);
  const [confirmCancel, setConfirmCancel] = useState(false);

  if (error) {
    return (
      <div className="page staff-page">
        <Crumbs items={[['Staff & roles', 'staff'], ['Invite sent']]} />
        <ErrorBox error={error} onRetry={error.status === 404 ? undefined : reload} />
      </div>
    );
  }
  if (!data) return <Loading />;
  const { staff: s, can } = data;

  const getLink = async () => {
    if (link) return link;
    const r = await api(`/staff/${s.id}/invite-link`);
    setLink(r.link);
    return r.link;
  };
  const resend = async () => {
    setBusy('resend');
    setNotice(null);
    try {
      const r = await api(`/staff/${s.id}/invite`, { method: 'POST' });
      setSent(r.invite);
      setLink(r.invite.link);
      setNotice({ ok: true, text: `${inviteSentText(s.email, r.invite, s.mobile)} The earlier link no longer works.` });
      reload();
    } catch (err) {
      setNotice({ ok: false, text: err.message });
    } finally {
      setBusy(null);
    }
  };
  const cancel = async () => {
    setBusy('cancel');
    try {
      await api(`/staff/${s.id}/invite`, { method: 'DELETE' });
      navigate(to('staff'), { state: { notice: `The invite to ${s.email} was cancelled.` } });
    } catch (err) {
      setConfirmCancel(false);
      setNotice({ ok: false, text: err.message });
      setBusy(null);
    }
  };

  const joined = s.status === 'active';
  const failed = sent?.status === 'failed';
  const smsWent = s.mobile && sent?.sms && sent.sms !== 'failed';
  const expiresAt = sent?.expiresAt ?? s.invite?.expiresAt;

  return (
    <div className="page staff-page staff-form-page">
      <Crumbs items={[['Staff & roles', 'staff'], [s.name, `staff/${s.id}`], ['Invite sent']]} />
      <div className="page-head">
        <div>
          <h1>{joined ? `${s.name} has joined` : failed ? 'Invite not sent' : 'Invite sent'}</h1>
          <p className="sub">{s.name} · {s.roleLabel}</p>
        </div>
      </div>

      {notice && (
        <div className={`alert ${notice.ok ? 'success' : 'error'} mb-16`} role="status">{notice.text}</div>
      )}

      <section className="card invite-sent" aria-labelledby="sent-title">
        <span className={`invite-sent-mark${failed ? ' bad' : ''}`} aria-hidden="true"><Icon name={failed ? 'alert' : 'check'} size={18} /></span>
        <div className="invite-sent-body">
          {joined ? (
            <>
              <h2 id="sent-title">They set up their account</h2>
              <p className="muted">They can sign in now. <Link to={to(`staff/${s.id}`)}>Open their profile</Link></p>
            </>
          ) : s.status !== 'invited' ? (
            <>
              <h2 id="sent-title">No open invite</h2>
              <p className="muted">They’re deactivated. Reactivate them from their profile to invite them again.</p>
            </>
          ) : (
            <>
              <h2 id="sent-title">
                {failed ? `The invite to ${s.email} couldn’t be sent` : <>Invite sent to {s.email}{smsWent ? <> and {s.mobile}</> : null}</>}
              </h2>
              <p className="muted">
                {failed
                  ? 'Copy the link and send it to them yourself, or try Resend in a few minutes.'
                  : <>The link works once{expiresAt ? ` and expires on ${fmtDate(expiresAt)}` : ''} (7 days). They show as Invited until they join.</>}
                {sent?.status === 'logged' && ' No email or SMS server here: it was written to the dev outbox.'}
              </p>
              <div className="staff-buttons">
                <CopyLink getLink={getLink} />
                {can.resendInvite && <button type="button" className="btn" onClick={resend} disabled={!!busy}>{busy === 'resend' ? 'Sending…' : 'Resend'}</button>}
                {can.cancelInvite && <button type="button" className="btn danger" onClick={() => setConfirmCancel(true)} disabled={!!busy}>Cancel invite</button>}
              </div>
            </>
          )}
        </div>
      </section>

      {s.status !== 'disabled' && (
        <section className="card staff-card mt-16" aria-labelledby="next-title">
          {s.isPractitioner ? (
            <>
              <p id="next-title"><b>Next:</b> they work the clinic’s opening hours. Change them if theirs differ.</p>
              <Link to={to(`staff/${s.id}/hours`)} className="btn mt-12">Working hours</Link>
            </>
          ) : s.assists ? (
            <>
              <p id="next-title"><b>Next:</b> check which practitioners they assist on their profile.</p>
              <Link to={to(`staff/${s.id}`)} className="btn mt-12">Open their profile</Link>
            </>
          ) : (
            <p id="next-title"><b>Next:</b> they set their password{s.twoStepRequired ? ' and 2-step sign-in' : ''}. Their menu follows the {s.roleLabel} role.</p>
          )}
        </section>
      )}

      <div className="card staff-bar mt-16">
        <p />
        <Link to={to('staff/invite')} className="btn">Invite another person</Link>
        <Link to={to('staff')} className="btn primary">Back to staff list</Link>
      </div>

      {confirmCancel && (
        <Modal
          title={`Cancel the invite to ${s.name}?`}
          onClose={() => setConfirmCancel(false)}
          actions={
            <>
              <button type="button" className="btn" onClick={() => setConfirmCancel(false)} disabled={!!busy}>Keep as is</button>
              <button type="button" className="btn danger-solid" onClick={cancel} disabled={!!busy}>{busy === 'cancel' ? 'Cancelling…' : 'Cancel invite'}</button>
            </>
          }
        >
          <p className="muted">The link stops working and they’re removed from the staff list. You can invite them again later.</p>
        </Modal>
      )}
    </div>
  );
}

/** "Copy invite link": fetches the open invite's link when it isn't known yet, then copies it. */
function CopyLink({ getLink }) {
  const [state, setState] = useState(null);
  const copy = async () => {
    try {
      const link = await getLink();
      await navigator.clipboard.writeText(link);
      setState('copied');
    } catch (err) {
      setState(err?.message ?? 'Couldn’t copy the link.');
    }
    setTimeout(() => setState(null), 4000);
  };
  return (
    <>
      <button type="button" className="btn" onClick={copy}>
        <Icon name={state === 'copied' ? 'check' : 'copy'} size={15} /> {state === 'copied' ? 'Link copied' : 'Copy invite link'}
      </button>
      {state && state !== 'copied' && <span className="error-text small" role="alert">{state}</span>}
    </>
  );
}

