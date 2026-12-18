// Deactivate (A03.7): they lose access at once; their records and history stay. Upcoming appointments are listed to
// move or cancel once the calendar exists; until then there are none. A security concern also clears their password and
// 2-step sign-in.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ErrorBox, Field, Loading, noLeadingSpace } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { Crumbs } from './staffKit.jsx';

export default function StaffDeactivate() {
  const { id } = useParams();
  const { api, to } = useClinic();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData(`/staff/${id}`);
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);

  if (error) {
    return (
      <div className="page staff-page">
        <Crumbs items={[['Staff & roles', 'staff'], ['Deactivate']]} />
        <ErrorBox error={error} onRetry={error.status === 404 ? undefined : reload} />
      </div>
    );
  }
  if (!data) return <Loading />;
  const { staff: s, can, deactivationReasons } = data;
  const crumbs = [['Staff & roles', 'staff'], [s.name, `staff/${s.id}`], ['Deactivate']];

  if (!can.deactivate) {
    return (
      <div className="page staff-page">
        <Crumbs items={crumbs} />
        <div className="alert info" role="note">
          {s.status === 'disabled' ? `${s.name} is already deactivated.` : s.role === 'owner' ? 'The owner can’t be deactivated.' : data.ownerOnly ? 'Only the owner can deactivate someone who manages the clinic.' : 'You can’t deactivate this person.'}
        </div>
        <Link to={to(`staff/${s.id}`)} className="btn mt-12">Back to {s.name}</Link>
      </div>
    );
  }

  const submit = async (e) => {
    e.preventDefault();
    setErrors({});
    setFailure(null);
    if (!reason) return setErrors({ reason: 'Choose a reason' });
    if (reason === 'other' && !note.trim()) return setErrors({ note: 'Say why they are being deactivated' });
    setBusy(true);
    try {
      const r = await api(`/staff/${s.id}/deactivate`, { method: 'POST', body: { reason, note: note.trim() } });
      const extra = r.changed.includes('Password and 2-step sign-in cleared') ? ' Their password and 2-step sign-in were cleared.' : '';
      navigate(to(`staff/${s.id}`), { state: { notice: `${s.name} was deactivated and signed out.${extra}` } });
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!err.fields) setFailure(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="page staff-page staff-form-page">
      <Crumbs items={crumbs} />
      <div className="page-head">
        <div>
          <h1>Deactivate {s.name}</h1>
          <p className="sub">They lose access straight away. Their records and history stay.</p>
        </div>
      </div>
      <form className="staff-form" onSubmit={submit} noValidate>
        <section className="card role-card" aria-labelledby="appts-title">
          <h2 id="appts-title">Upcoming appointments</h2>
          <p className="muted mt-8">
            {s.isPractitioner
              ? 'None to move: appointments aren’t booked in CareDayDesk yet. Once they are, each one is listed here to move to another practitioner or cancel, and patients are told.'
              : 'None to move.'}
          </p>
          {s.isPractitioner && <p className="muted small mt-8">They’re taken off the patient booking page.</p>}
        </section>

        <section className="card role-card mt-16" aria-labelledby="reason-title">
          <h2 id="reason-title" className="sr-only">Reason</h2>
          <Field label="Reason *" htmlFor="deactivate-reason" error={errors.reason} hint="A security concern also clears their password and 2-step sign-in.">
            <select id="deactivate-reason" className="select" value={reason} onChange={(e) => setReason(e.target.value)}>
              <option value="">Choose a reason</option>
              {deactivationReasons.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}
            </select>
          </Field>
          <Field label={reason === 'other' ? 'Details *' : 'Details (optional)'} htmlFor="deactivate-note" error={errors.note} className="mt-12">
            <input id="deactivate-note" className="input" value={note} maxLength={200} onChange={(e) => setNote(noLeadingSpace(e.target.value))} placeholder="Saved in the audit log" />
          </Field>
        </section>
        {failure && <div className="alert error mt-12" role="alert">{failure}</div>}
        <div className="card staff-bar mt-16">
          <p>Frees their {s.isPractitioner ? 'practitioner seat' : 'staff login'}. They can be reactivated later.</p>
          <Link to={to(`staff/${s.id}`)} className="btn">Cancel</Link>
          <button type="submit" className="btn danger-solid" disabled={busy}>{busy ? 'Deactivating…' : 'Deactivate'}</button>
        </div>
      </form>
    </div>
  );
}
