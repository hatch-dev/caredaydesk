// R05 Patient record: who they are (alerts, reminders, guardian), their appointments, details, forms, documents and family.
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { initials } from '../../components/AdminLayout.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { StatusBadge, formatMoney, whenIn } from './deskKit.jsx';
import PatientDocuments from './PatientDocuments.jsx';

const DOB = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

export default function PatientRecord() {
  const { id } = useParams();
  const { user, to } = useClinic();
  const meta = useClinicMeta();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData(`/patients/${id}`);
  const [notice] = useState(location.state?.notice ?? null);
  useEffect(() => {
    if (location.state?.notice) navigate('.', { replace: true, state: null });
  }, [location.state, navigate]);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const { patient: p, appointments, family, forms } = data;
  const tz = meta.timezone;
  const reminders = [['whatsapp', 'WhatsApp'], ['sms', 'SMS'], ['email', 'email']].filter(([k]) => p.prefs[k]).map(([, l]) => l);
  const canBook = user.permissions?.['appointments.manage'] && user.permissions['appointments.manage'] !== 'none';
  const canEdit = user.permissions?.['patients.edit'] === true;
  const dependents = family.filter((f) => f.label !== 'guardian' && f.label !== 'account holder');
  const privacy = forms.signed.find((s) => /privacy/i.test(s.title));

  return (
    <div className="page desk-page">
      {notice && <div className="alert success mb-16" role="status"><Icon name="check" size={16} /> {notice}</div>}
      <section className="card record-head">
        <span className="record-avatar" aria-hidden="true">{initials(p.name)}</span>
        <div className="record-who">
          <h1>{p.name} <span className="record-line">{[p.patientNo, p.age != null ? `${p.age}${p.gender ? ` ${p.gender[0]}` : ''}` : null, p.mobile].filter(Boolean).join(' · ')}</span></h1>
          <div className="alert-chips">
            {p.alerts.map((a) => <span key={a.id} className={`badge ${a.kind === 'allergy' ? 'danger' : 'warn'}`}>{a.label}</span>)}
            {reminders[0] && <span className="badge muted">Prefers {reminders[0]}</span>}
            {p.guardian && <span className="badge muted">Guardian: {p.guardian.name}</span>}
            {dependents.length > 0 && <span className="badge muted">Guardian of {dependents.map((d) => d.name.split(' ')[0]).join(', ')}</span>}
          </div>
        </div>
        <div className="head-actions">
          {canBook && <Link to={to(`appointments/new?patient=${p.id}`)} className="btn primary">Book</Link>}
          {user.permissions?.['billing.invoices'] === 'full' && <Link to={to(`patients/${p.id}/invoice`)} className="btn">New invoice</Link>}
          {canEdit && <Link to={to(`patients/${p.id}/edit`)} className="btn">Edit</Link>}
        </div>
      </section>

      <div className="two-col record-cols mt-16">
        <section className="card" aria-labelledby="appts-title">
          <div className="card-title-row">
            <h2 id="appts-title">Appointments</h2>
            <Link to={to('calendar')}>Calendar</Link>
          </div>
          {appointments.length === 0 ? <p className="rooms-empty muted">No appointments yet.</p> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th scope="col">Date</th><th scope="col">Service</th><th scope="col">With</th><th scope="col">Status</th></tr></thead>
                <tbody>
                  {appointments.map((a) => (
                    <tr key={a.id}>
                      <td>{whenIn(tz, a.startsAt)}</td>
                      <td>{a.service}</td>
                      <td>{a.practitioner}</td>
                      <td>
                        <StatusBadge status={a.status} label={a.statusLabel} />
                        {a.series && <span className="muted small"> {a.series}</span>}
                        {a.status === 'cancelled' && a.cancelReason && <span className="muted small"> {a.cancelReason}</span>}
                        {['arrived', 'in_treatment', 'completed'].includes(a.status) && <> <Link className="small" to={to(`visits/${a.id}`)}>Visit</Link></>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <div className="desk-col">
          <section className="card desk-card" aria-labelledby="details-title">
            <h2 id="details-title">Details</h2>
            <dl className="kv mt-8">
              <dt>Date of birth</dt><dd>{DOB(p.dateOfBirth)}</dd>
              <dt>Email</dt><dd>{p.email || '—'}</dd>
              <dt>Reminders</dt><dd>{reminders.join(', ') || 'None'}</dd>
              <dt>Consent</dt><dd>{privacy ? `${privacy.title} ${privacy.version} · signed` : 'Not signed'}</dd>
              {p.emergencyContact && <><dt>Emergency</dt><dd>{p.emergencyContact}</dd></>}
              <dt>Portal</dt><dd>{p.hasAccount ? 'Has an account' : 'No account'}</dd>
              {data.billing && <><dt>Balance due</dt><dd>{formatMoney(data.billing.due, meta.currency?.code || 'INR')}</dd></>}
              {data.billing?.advance > 0 && <><dt>Advance</dt><dd>{formatMoney(data.billing.advance, meta.currency?.code || 'INR')}</dd></>}
            </dl>
          </section>

          <section className="card desk-card" aria-labelledby="forms-title">
            <h2 id="forms-title">Forms</h2>
            <ul className="record-list mt-8">
              {forms.due.map((f) => (
                <li key={f.id}>
                  <span>{f.title} <span className="badge warn">To fill</span></span>
                  {canEdit && <Link className="btn sm" to={to(`patients/${p.id}/forms/${f.id}`)}>Fill now</Link>}
                </li>
              ))}
              {forms.signed.map((s) => (
                <li key={s.id}>
                  <span>{s.title} {s.version}</span>
                  <span className="muted small">{s.kind === 'consent' ? 'Signed' : 'Filled'} {day(s.signedAt)}{s.capturedBy !== 'Patient' ? ` · at the desk (${s.capturedBy})` : ''}</span>
                </li>
              ))}
              {!forms.due.length && !forms.signed.length && <li className="muted">No forms yet.</li>}
            </ul>
          </section>

          {data.documents && <PatientDocuments key={p.id} patientId={p.id} docs={data.documents} />}

          <section className="card desk-card" aria-labelledby="family-title">
            <h2 id="family-title">Family</h2>
            {family.length ? (
              <ul className="record-list mt-8">
                {family.map((f) => (
                  <li key={f.id}>
                    <span>{f.name} · {f.label}{f.age != null ? `, ${f.age}` : ''}</span>
                    <Link to={to(`patients/${f.id}`)}>Open</Link>
                  </li>
                ))}
              </ul>
            ) : <p className="muted small mt-8">No family linked.</p>}
          </section>
        </div>
      </div>

      <section className="card mt-16" aria-labelledby="messages-title">
        <h2 id="messages-title">Messages</h2>
        {data.messages.length === 0 ? <p className="rooms-empty muted">No messages sent yet.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th scope="col">Sent</th><th scope="col">Message</th><th scope="col">Channel</th><th scope="col">Result</th></tr></thead>
              <tbody>
                {data.messages.map((m) => (
                  <tr key={m.id}>
                    <td>{whenIn(tz, m.at)}</td>
                    <td>{m.message}{m.retry && <span className="muted small"> · sent again{m.by ? ` by ${m.by}` : ''}</span>}</td>
                    <td>{m.channelLabel}</td>
                    <td>{m.status === 'failed' ? <span className="badge danger">Failed</span> : m.result}{m.error && <span className="muted small"> {m.error}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
