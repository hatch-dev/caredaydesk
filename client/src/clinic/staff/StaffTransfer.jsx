// Transfer ownership (A03.11): the owner hands the clinic to an active clinic manager, confirmed with their own 2-step
// code. The old owner becomes a clinic manager.
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ErrorBox, Field, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { Crumbs } from './staffKit.jsx';

export default function StaffTransfer() {
  const { api, to, user } = useClinic();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData('/staff/transfer-ownership');
  const [pick, setPick] = useState('');
  const [code, setCode] = useState('');
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const crumbs = [['Staff & roles', 'staff'], [user.name, `staff/${user.id}`], ['Transfer ownership']];

  if (error) return <div className="page staff-page"><Crumbs items={crumbs} /><ErrorBox error={error} onRetry={error.status === 403 ? undefined : reload} /></div>;
  if (!data) return <Loading />;
  const to2 = pick || data.managers.find((m) => m.twoStep)?.id || '';

  const submit = async (e) => {
    e.preventDefault();
    setErrors({});
    setFailure(null);
    if (user.asksForCode && !/^\d{6}$/.test(code)) return setErrors({ code: 'Enter the 6-digit code from your authenticator app' });
    setBusy(true);
    try {
      const r = await api('/staff/transfer-ownership', { method: 'POST', body: { to: to2, ...(user.asksForCode ? { code } : {}) } });
      // Our own role changed: reload so the menu follows it.
      navigate(to(`staff/${r.owner.id}`), { replace: true });
      window.location.reload();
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
          <h1>Transfer ownership</h1>
          <p className="sub">The new owner runs the clinic and its billing. You become a clinic manager.</p>
        </div>
      </div>
      {!data.managers.length ? (
        <div className="alert info" role="note">Ownership goes to an active clinic manager. Give someone the Clinic manager role first.</div>
      ) : (
        <form className="staff-form" onSubmit={submit} noValidate>
          <section className="card role-card">
            <Field label="New owner *" htmlFor="transfer-to" error={errors.to} hint={user.asksForCode ? 'Owners need 2-step sign-in, so only managers who use it can be chosen.' : undefined}>
              <select id="transfer-to" className="select" value={to2} onChange={(e) => setPick(e.target.value)}>
                {data.managers.map((m) => <option key={m.id} value={m.id} disabled={!m.twoStep}>{m.name} · {m.email}{m.twoStep ? '' : ' (no 2-step sign-in yet)'}</option>)}
              </select>
            </Field>
            {user.asksForCode && <Field label="Your 2-step code *" htmlFor="transfer-code" error={errors.code} className="mt-12">
              <input id="transfer-code" className="input" inputMode="numeric" autoComplete="one-time-code" placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
            </Field>}
          </section>
          {failure && <div className="alert error mt-12" role="alert">{failure}</div>}
          <div className="card staff-bar mt-16">
            <p>This can only be undone by the new owner.</p>
            <Link to={to(`staff/${user.id}`)} className="btn">Cancel</Link>
            <button type="submit" className="btn danger-solid" disabled={busy || !to2}>{busy ? 'Transferring…' : 'Transfer ownership'}</button>
          </div>
        </form>
      )}
    </div>
  );
}
