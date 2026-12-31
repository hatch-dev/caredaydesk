// Change role (A03.6): the new role, whether a practitioner stays bookable, the reason (kept in the audit log) and, for
// roles that run the clinic, the owner's 2-step code.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ErrorBox, Field, Loading, noLeadingSpace } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { Crumbs } from './staffKit.jsx';
import UpcomingAppointments from './UpcomingAppointments.jsx';

export default function StaffChangeRole() {
  const { id } = useParams();
  const { api, to, user } = useClinic();
  const navigate = useNavigate();
  const detail = useClinicData(`/staff/${id}`);
  const form = useClinicData('/staff/invite-form');
  const [v, setV] = useState({ role: '', keepProfile: true, specialty: '', reason: '', code: '' });
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [upcoming, setUpcoming] = useState(null);

  const loadError = detail.error ?? form.error;
  if (loadError) {
    return (
      <div className="page staff-page">
        <Crumbs items={[['Staff & roles', 'staff'], ['Change role']]} />
        <ErrorBox error={loadError} onRetry={() => { detail.reload(); form.reload(); }} />
      </div>
    );
  }
  if (!detail.data || !form.data) return <Loading />;
  const { staff: s, can } = detail.data;
  const roles = form.data.roles;
  const current = roles.find((r) => r.key === s.roleKey);
  const choices = roles.filter((r) => r.key !== s.role);
  const next = roles.find((r) => r.key === v.role) ?? null;
  const set = (k, val) => setV((x) => ({ ...x, [k]: val }));
  const leavingBookable = s.isPractitioner && next && !next.bookable;
  const becomingPractitioner = !s.isPractitioner && next?.bookable;
  // No longer bookable: their upcoming appointments are moved or cancelled first.
  const stopsBooking = leavingBookable && !v.keepProfile;
  const needsCode = user.asksForCode && !!next && (next.managesClinic || !!current?.managesClinic);
  const known = form.data.specialties.some((x) => x.key === s.specialty) ? s.specialty : null;
  const specialty = v.specialty || known || form.data.specialties[0]?.key || '';

  if (!can.changeRole) {
    return (
      <div className="page staff-page">
        <Crumbs items={[['Staff & roles', 'staff'], [s.name, `staff/${s.id}`], ['Change role']]} />
        <div className="alert info" role="note">
          {s.role === 'owner' ? 'The owner’s role can’t be changed.' : detail.data.ownerOnly ? 'Only the owner can change the role of someone who manages the clinic.' : s.status === 'disabled' ? 'Reactivate them before changing their role.' : 'You can’t change this person’s role.'}
        </div>
        <Link to={to(`staff/${s.id}`)} className="btn mt-12">Back to {s.name}</Link>
      </div>
    );
  }

  const submit = async (e) => {
    e.preventDefault();
    setErrors({});
    setFailure(null);
    const local = {};
    if (!v.role) local.role = 'Choose a role';
    if (v.reason.trim().length < 3) local.reason = 'Say why the role is changing';
    if (needsCode && !/^\d{6}$/.test(v.code)) local.code = 'Enter the 6-digit code from your authenticator app';
    if (Object.keys(local).length) return setErrors(local);
    setBusy(true);
    try {
      const body = {
        role: v.role,
        reason: v.reason.trim(),
        keepProfile: v.keepProfile,
        ...(becomingPractitioner ? { specialty } : {}),
        ...(needsCode ? { code: v.code } : {}),
      };
      await api(`/staff/${s.id}/role`, { method: 'PUT', body });
      navigate(to(`staff/${s.id}`), { state: { notice: `${s.name} is now ${next.label}. It applies from their next action.` } });
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!err.fields || !Object.keys(err.fields).length) setFailure(err.message);
      setBusy(false);
    }
  };

  return (
    <div className="page staff-page">
      <Crumbs items={[['Staff & roles', 'staff'], [s.name, `staff/${s.id}`], ['Change role']]} />
      <div className="page-head">
        <div>
          <h1>Change role</h1>
          <p className="sub">{s.name} · currently {s.roleLabel}</p>
        </div>
      </div>
      <form className="staff-form" onSubmit={submit} noValidate>
        <section className="card role-card" aria-labelledby="new-role">
          <h2 id="new-role">New role</h2>
          <Field label="Role *" htmlFor="change-role" error={errors.role} className="mt-12">
            <select id="change-role" className="select" value={v.role} onChange={(e) => set('role', e.target.value)}>
              <option value="">Choose a role</option>
              {choices.map((r) => (
                <option key={r.key} value={r.key} disabled={!r.allowed}>{r.label}{r.custom ? ' (custom)' : ''}{r.allowed ? '' : ' · owner only'}</option>
              ))}
            </select>
          </Field>
          {next && <p className="small mt-8"><Link to={to(`staff/roles/${next.key}`)}>See what this role can do</Link>{next.description ? ` · ${next.description}` : ''}</p>}

          {leavingBookable && (
            <div className="staff-checks">
              <label className="check">
                <input type="checkbox" checked={v.keepProfile} onChange={(e) => set('keepProfile', e.target.checked)} />
                <span>
                  <span className="title">Keep their practitioner profile and calendar</span>
                  <span className="desc">{v.keepProfile ? 'They stay bookable by patients and keep their practitioner seat.' : 'Patients can no longer book them. Their seat becomes a staff login.'}</span>
                </span>
              </label>
            </div>
          )}
          {stopsBooking && (
            <div className="mt-12">
              <h3 className="small-head">Upcoming appointments</h3>
              <UpcomingAppointments staffId={s.id} onCount={setUpcoming} />
            </div>
          )}
          {becomingPractitioner && (
            <Field label="Specialty *" htmlFor="change-specialty" error={errors.specialty} hint="Fill in the rest of their profile after the change." className="mt-12">
              <select id="change-specialty" className="select" value={specialty} onChange={(e) => set('specialty', e.target.value)}>
                {form.data.specialties.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
              </select>
            </Field>
          )}

          <Field label="Reason (saved in the audit log) *" htmlFor="change-reason" error={errors.reason} className="mt-12">
            <input id="change-reason" className="input" value={v.reason} maxLength={200} onChange={(e) => set('reason', noLeadingSpace(e.target.value))} placeholder="e.g. Taking over clinic operations from January" />
          </Field>
          {needsCode && (
            <Field label="Your 2-step code *" htmlFor="change-code" error={errors.code} hint="Roles that run the clinic need the owner’s confirmation with 2-step sign-in." className="mt-12">
              <input
                id="change-code"
                className="input"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="6-digit code"
                value={v.code}
                onChange={(e) => set('code', e.target.value.replace(/\D/g, '').slice(0, 6))}
              />
            </Field>
          )}
        </section>
        {failure && <div className="alert error mt-12" role="alert">{failure}</div>}
        <div className="card staff-bar">
          <p>Takes effect at their next action.</p>
          <Link to={to(`staff/${s.id}`)} className="btn">Cancel</Link>
          <button type="submit" className="btn primary" disabled={busy || (stopsBooking && upcoming !== 0)}>{busy ? 'Changing…' : 'Change role'}</button>
        </div>
      </form>
    </div>
  );
}
