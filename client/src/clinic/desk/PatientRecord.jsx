// R05 Patient record: who they are (alerts, reminders, guardian), then tabs that follow the role: Overview, Visits and
// notes, Treatment plans, Documents and consent, Billing, Messages, Tasks, Family and Activity log.
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { initials } from '../../components/AdminLayout.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { StatusBadge, formatMoney, whenIn } from './deskKit.jsx';
import PatientDocuments from './PatientDocuments.jsx';
import { TaskTable } from '../Tasks.jsx';
import { TaskForm, TaskPanel } from '../tasks/taskKit.jsx';

const DOB = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

function FormsCard({ forms, canEdit, patientId }) {
  const { to } = useClinic();
  return (
    <section className="card desk-card" aria-labelledby="forms-title">
      <h2 id="forms-title">Forms and consent</h2>
      <ul className="record-list mt-8">
        {forms.due.map((f) => (
          <li key={f.id}>
            <span>{f.title} <span className="badge warn">To fill</span></span>
            {canEdit && <Link className="btn sm" to={to(`patients/${patientId}/forms/${f.id}`)}>Fill now</Link>}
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
  );
}

function PlansTab({ patientId, money }) {
  const { data, error, reload } = useClinicData(`/treatment-plans?patient=${patientId}`);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <section className="card" aria-labelledby="plans-title">
      <h2 id="plans-title">Treatment plans</h2>
      {data.plans.length === 0 ? <p className="rooms-empty muted">No treatment plans yet.</p> : (
        <ul className="record-list mt-8">
          {data.plans.map((pl) => (
            <li key={pl.id}>
              <span>{pl.title} {pl.version ? `v${pl.version}` : ''} <span className="badge muted">{pl.statusLabel}</span>
                <span className="muted small"><br />{pl.done} of {pl.total} done · estimate {money(pl.estimate)}{pl.next ? ` · next: ${pl.next.name}` : ''}</span></span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function BillingTab({ patientId, balance, money, canRaise }) {
  const { to } = useClinic();
  const { data, error, reload } = useClinicData(`/invoices?patient=${patientId}`);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <section className="card" aria-labelledby="billing-title">
      <div className="card-title-row">
        <h2 id="billing-title">Billing</h2>
        {canRaise && <Link className="btn sm" to={to(`patients/${patientId}/invoice`)}>New invoice</Link>}
      </div>
      <p className="muted small">Balance due {money(balance?.due ?? 0)}{balance?.advance > 0 ? ` · advance ${money(balance.advance)}` : ''}</p>
      {data.invoices.length === 0 ? <p className="rooms-empty muted">No invoices yet.</p> : (
        <div className="table-wrap mt-8">
          <table className="table">
            <thead><tr><th scope="col">Invoice</th><th scope="col">Date</th><th scope="col" className="num">Total</th><th scope="col" className="num">Due</th><th scope="col">State</th></tr></thead>
            <tbody>
              {data.invoices.map((i) => (
                <tr key={i.id}>
                  <td>{i.appointmentId ? <Link to={to(`visits/${i.appointmentId}/5`)}>{i.number ?? 'Draft'}</Link> : i.number ? <Link to={to(`invoices/${i.id}`)}>{i.number}</Link> : 'Draft'}</td>
                  <td>{day(i.date)}</td>
                  <td className="num">{money(i.total)}</td>
                  <td className="num">{i.status === 'issued' ? money(i.due) : '—'}</td>
                  <td><span className="badge muted">{i.status === 'issued' ? i.paymentStateLabel : i.statusLabel}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** The patient's tasks (see Tasks.jsx): clinical roles see all of them, others those given to or by them. */
function TasksTab({ patient }) {
  const [show, setShow] = useState('open');
  const { data, error, reload } = useClinicData(`/tasks?tab=patient&patient=${patient.id}&status=${show === 'open' ? 'active' : 'closed'}`);
  const [panel, setPanel] = useState(null);
  const [message, setMessage] = useState('');
  const done = async (msg) => { setPanel(null); setMessage(msg); await reload(); };
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <section className="card desk-card" aria-labelledby="tasks-title">
      <div className="task-team-head">
        <h2 id="tasks-title">Tasks</h2>
        <p className="muted small">{show === 'open' ? (data.tasks.length ? `${data.tasks.length} open` : 'None open') : 'Closed in the last 30 days'}</p>
        {data.canGive && (
          <button type="button" className="btn sm primary" onClick={() => setPanel({ kind: 'form' })}>Assign task</button>
        )}
      </div>
      {message && <div className="alert success mb-12" role="status">{message}</div>}
      <div className="list-tools">
        <div className="seg" role="group" aria-label="Show">
          {[['open', 'Open'], ['done', 'Closed']].map(([k, l]) => (
            <button key={k} type="button" className={show === k ? 'on' : ''} aria-pressed={show === k} onClick={() => { setMessage(''); setShow(k); }}>{l}</button>
          ))}
        </div>
      </div>
      {data.tasks.length === 0
        ? <p className="muted">{show === 'open' ? 'No open tasks for this patient.' : 'Nothing completed or closed in the last 30 days.'}</p>
        : <TaskTable tasks={data.tasks} today={data.today} hidePatient closed={show !== 'open'} onOpen={(task, mode) => setPanel(mode === 'edit' ? { kind: 'form', task } : { kind: 'task', id: task.id, mode: ['done', 'not_done', 'cancel'].includes(mode) ? mode : null })} />}
      {panel?.kind === 'form' && (
        <TaskForm options={data} task={panel.task} preset={{ patient: { id: patient.id, name: patient.name, patientNo: patient.patientNo } }} onClose={() => setPanel(null)} onDone={done} />
      )}
      {panel?.kind === 'task' && (
        <TaskPanel id={panel.id} mode={panel.mode} onClose={() => setPanel(null)} onEdit={(task) => setPanel({ kind: 'form', task })} onChanged={async (m) => { setMessage(m); await reload(); }} />
      )}
    </section>
  );
}

function ActivityTab({ patientId, tz }) {
  const { data, error, reload } = useClinicData(`/audit?patient=${patientId}&period=365d`);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <section className="card" aria-labelledby="activity-title">
      <h2 id="activity-title">Activity log</h2>
      <p className="muted small">The last 12 months: changes to this patient, their appointments and their invoices.</p>
      {data.rows.length === 0 ? <p className="rooms-empty muted">Nothing recorded.</p> : (
        <div className="table-wrap mt-8">
          <table className="table audit-table">
            <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Action</th><th scope="col">Change</th></tr></thead>
            <tbody>
              {data.rows.map((r) => <tr key={r.id}><td className="nowrap">{whenIn(tz, r.at)}</td><td>{r.who}</td><td>{r.label}</td><td>{r.change || '—'}</td></tr>)}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function PatientRecord() {
  const { id } = useParams();
  const { user, to } = useClinic();
  const meta = useClinicMeta();
  const location = useLocation();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData(`/patients/${id}`);
  const [params, setParams] = useSearchParams();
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
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  const perm = user.permissions ?? {};
  const tabs = [
    ['overview', 'Overview'],
    ['visits', 'Visits and notes'],
    ...(perm['clinical.write'] === true && perm['clinical.view'] && perm['clinical.view'] !== 'none' ? [['plans', 'Treatment plans']] : []),
    ['documents', 'Documents and consent'],
    ...(data.billing ? [['billing', 'Billing']] : []),
    ['messages', 'Messages'],
    ['tasks', 'Tasks'],
    ['family', 'Family'],
    ...(perm['audit.view'] === true ? [['activity', 'Activity log']] : []),
  ];
  const tab = tabs.some(([k]) => k === params.get('tab')) ? params.get('tab') : 'overview';
  const setTab = (k) => setParams(k === 'overview' ? {} : { tab: k }, { replace: true });
  const upcoming = appointments.filter((a) => a.status === 'confirmed' && new Date(a.startsAt) > new Date()).slice(-3).reverse();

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

      <div className="tabs record-tabs" role="tablist" aria-label="Patient record">
        {tabs.map(([k, label]) => (
          <button key={k} type="button" role="tab" id={`tab-${k}`} aria-selected={tab === k} aria-controls="record-panel" className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>

      <div id="record-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === 'overview' && (
          <div className="two-col record-cols">
            <section className="card desk-card" aria-labelledby="details-title">
              <h2 id="details-title">Details</h2>
              <dl className="kv mt-8">
                <dt>Date of birth</dt><dd>{DOB(p.dateOfBirth)}</dd>
                <dt>Email</dt><dd>{p.email || '—'}</dd>
                <dt>Reminders</dt><dd>{reminders.join(', ') || 'None'}</dd>
                <dt>Consent</dt><dd>{privacy ? `${privacy.title} ${privacy.version} · signed` : 'Not signed'}</dd>
                {p.emergencyContact && <><dt>Emergency</dt><dd>{p.emergencyContact}</dd></>}
                <dt>Portal</dt><dd>{p.hasAccount ? 'Has an account' : 'No account'}</dd>
                {data.billing && <><dt>Balance due</dt><dd>{money(data.billing.due)}</dd></>}
                {data.billing?.advance > 0 && <><dt>Advance</dt><dd>{money(data.billing.advance)}</dd></>}
              </dl>
            </section>
            <div className="desk-col">
              <section className="card desk-card" aria-labelledby="next-title">
                <h2 id="next-title">Coming up</h2>
                {upcoming.length ? (
                  <ul className="record-list mt-8">
                    {upcoming.map((a) => <li key={a.id}><span>{whenIn(tz, a.startsAt)} · {a.service}</span><span className="muted small">{a.practitioner}</span></li>)}
                  </ul>
                ) : <p className="muted small mt-8">Nothing booked.</p>}
              </section>
              {forms.due.length > 0 && <FormsCard forms={{ due: forms.due, signed: [] }} canEdit={canEdit} patientId={p.id} />}
            </div>
          </div>
        )}

        {tab === 'visits' && (
          <section className="card" aria-labelledby="appts-title">
            <div className="card-title-row">
              <h2 id="appts-title">Visits and appointments</h2>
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
        )}

        {tab === 'plans' && <PlansTab patientId={p.id} money={money} />}

        {tab === 'documents' && (
          <div className="two-col record-cols">
            {data.documents ? <PatientDocuments key={p.id} patientId={p.id} docs={data.documents} /> : <div />}
            <FormsCard forms={forms} canEdit={canEdit} patientId={p.id} />
          </div>
        )}

        {tab === 'billing' && <BillingTab patientId={p.id} balance={data.billing} money={money} canRaise={user.permissions?.['billing.invoices'] === 'full'} />}

        {tab === 'messages' && (
          <section className="card" aria-labelledby="messages-title">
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
        )}

        {tab === 'family' && (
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
        )}

        {tab === 'tasks' && <TasksTab patient={p} />}

        {tab === 'activity' && <ActivityTab patientId={p.id} tz={tz} />}
      </div>
    </div>
  );
}
