// R05 Patient record: who they are (alerts, contact, guardian), then tabs that follow the role: Overview, Visits and
// notes, Treatment plans, Documents and consent, Billing, Messages, Tasks, Family and Activity log. Every tab is a card
// with its heading, its main action and, when empty, what to do next; the tabs show how many items they hold.
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { initials } from '../../components/AdminLayout.jsx';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { StatusBadge, formatMoney, whenIn } from './deskKit.jsx';
import PatientDocuments from './PatientDocuments.jsx';
import Letters from '../visit/Letters.jsx';
import { TaskTable } from '../Tasks.jsx';
import { TaskForm, TaskPanel } from '../tasks/taskKit.jsx';
import { ListTable } from '../pageKit.jsx';
import Measurements from '../visit/Measurements.jsx';
import { LabCard, ReferralsCard, RxCard } from '../ops/CareCards.jsx';
import MergePatients, { mayMerge } from './MergePatients.jsx';

const DOB = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '—');
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
// The same colour for a person everywhere (as the patient portal picks it).
const toneOf = (name = '') => [...name].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7) % 6;
const partsIn = (tz, iso) => {
  const f = (o) => new Intl.DateTimeFormat('en-GB', { ...o, timeZone: tz }).format(new Date(iso));
  return { d: f({ day: 'numeric' }), m: f({ month: 'short' }), wd: f({ weekday: 'short' }), t: f({ hour: '2-digit', minute: '2-digit', hour12: false }) };
};

/** A card's heading row: icon, title, a short line under it, and the card's actions on the right. */
function CardHead({ id, icon, tone, title, sub, children }) {
  return (
    <div className="rec-card-head">
      <span className={`pt-ic ${tone}`} aria-hidden="true"><Icon name={icon} size={16} /></span>
      <div className="rec-card-title">
        <h2 id={id}>{title}</h2>
        {sub != null && <p className="muted small">{sub}</p>}
      </div>
      {children && <div className="rec-card-actions">{children}</div>}
    </div>
  );
}

/** What an empty card says, and the next step when there is one. */
function Empty({ icon, text, hint, children }) {
  return (
    <div className="rec-empty">
      <span className="rec-empty-ic" aria-hidden="true"><Icon name={icon} size={20} /></span>
      <p className="rec-empty-text">{text}</p>
      {hint && <p className="muted small">{hint}</p>}
      {children && <div className="rec-empty-actions">{children}</div>}
    </div>
  );
}

/** A form as the patient filled it in. */
export function SignedForm({ patientId, id, onClose }) {
  const { data, error, reload } = useClinicData(`/patients/${patientId}/signed-forms/${id}`);
  const f = data?.form;
  return (
    <Modal title={f ? `${f.title} ${f.version}` : 'Form'} onClose={onClose} actions={<button type="button" className="btn" onClick={onClose}>Close</button>}>
      <ErrorBox error={error} onRetry={reload} />
      {!f && !error && <Loading />}
      {f && (
        <div className="signed-form">
          {f.body && <p className="consent-text">{f.body}</p>}
          {f.answers.length > 0 && (
            <dl className="kv rec-kv">
              {f.answers.map((a, i) => <div key={i}><dt>{a.label}</dt><dd>{{ yes: 'Yes', no: 'No' }[a.answer] ?? (String(a.answer ?? '') || '—')}</dd></div>)}
            </dl>
          )}
          <p className="muted small">{f.signedName ? `Signed by ${f.signedName}` : 'Filled in'} on {day(`${f.date}T00:00:00`)}, {f.time}{f.capturedBy ? ` · at the desk (${f.capturedBy})` : ''}</p>
        </div>
      )}
    </Modal>
  );
}

function FormsCard({ forms, canEdit, patientId }) {
  const { to } = useClinic();
  const [open, setOpen] = useState(null);
  const empty = !forms.due.length && !forms.signed.length;
  return (
    <section className="card rec-card" aria-labelledby="forms-title">
      <CardHead id="forms-title" icon="clipboard" tone="amber" title={forms.signed.length ? 'Forms and consent' : 'Forms to fill'}
        sub={forms.due.length ? `${forms.due.length} to fill` : null} />
      {empty ? <Empty icon="clipboard" text="No forms yet." /> : (
        <ul className="rec-rows">
          {forms.due.map((f) => (
            <li key={f.id}>
              <span className="rec-row-main"><b>{f.title}</b><span className="badge warn">To fill</span></span>
              {canEdit && <Link className="btn sm primary" to={to(`patients/${patientId}/forms/${f.id}`)}>Fill now</Link>}
            </li>
          ))}
          {forms.signed.map((s) => (
            <li key={s.id}>
              <span className="rec-row-main"><b>{s.title} {s.version}</b><span className="badge ok">{s.kind === 'consent' ? 'Signed' : 'Filled'}</span></span>
              <span className="rec-row-end">
                <span className="muted small">{day(s.signedAt)}{s.capturedBy !== 'Patient' ? ` · at the desk (${s.capturedBy})` : ' · by the patient'}</span>
                <button type="button" className="btn sm" onClick={() => setOpen(s.id)} aria-label={`View ${s.title}`}>View</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {open && <SignedForm patientId={patientId} id={open} onClose={() => setOpen(null)} />}
    </section>
  );
}

function PlansTab({ patientId, money }) {
  const { data, error, reload } = useClinicData(`/treatment-plans?patient=${patientId}`);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <section className="card rec-card" aria-labelledby="plans-title">
      <CardHead id="plans-title" icon="clipboard" tone="violet" title="Treatment plans" sub={data.plans.length ? `${data.plans.length} plan${data.plans.length === 1 ? '' : 's'}` : null} />
      {data.plans.length === 0 ? <Empty icon="clipboard" text="No treatment plans yet." hint="A practitioner adds one during a visit." /> : (
        <ul className="rec-rows">
          {data.plans.map((pl) => (
            <li key={pl.id}>
              <span className="rec-row-main">
                <b>{pl.title} {pl.version ? `v${pl.version}` : ''}</b><span className="badge muted">{pl.statusLabel}</span>
              </span>
              <span className="rec-plan-meta">
                <span className="rec-bar" aria-hidden="true"><span style={{ width: `${pl.total ? Math.round((pl.done / pl.total) * 100) : 0}%` }} /></span>
                <span className="muted small">{pl.done} of {pl.total} done · estimate {money(pl.estimate)}{pl.next ? ` · next: ${pl.next.name}` : ''}</span>
              </span>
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
  const newInvoice = canRaise && <Link className="btn sm primary" to={to(`patients/${patientId}/invoice`)}><Icon name="plus" size={14} /> New invoice</Link>;
  return (
    <section className="card rec-card" aria-labelledby="billing-title">
      <CardHead id="billing-title" icon="receipt" tone="rose" title="Billing" sub={data.invoices.length ? `${data.invoices.length} invoice${data.invoices.length === 1 ? '' : 's'}` : null}>{newInvoice}</CardHead>
      <div className="rec-tiles">
        <div className={`rec-tile ${balance?.due > 0 ? 'due' : ''}`}><span>Balance due</span><b>{money(balance?.due ?? 0)}</b></div>
        {balance?.advance > 0 && <div className="rec-tile"><span>Advance</span><b>{money(balance.advance)}</b></div>}
      </div>
      {data.invoices.length === 0 ? <Empty icon="receipt" text="No invoices yet." hint="Invoices from visits and ones raised here show in this list." /> : (
        <ListTable className="compact">
          <thead><tr><th scope="col">Invoice</th><th scope="col">Date</th><th scope="col" className="num">Total</th><th scope="col" className="num">Due</th><th scope="col">State</th></tr></thead>
          <tbody>
            {data.invoices.map((i) => (
              <tr key={i.id}>
                <td>{i.appointmentId ? <Link to={to(`visits/${i.appointmentId}/5`)}>{i.number ?? 'Draft'}</Link> : i.number ? <Link to={to(`invoices/${i.id}`)}>{i.number}</Link> : 'Draft'}</td>
                <td>{day(i.date)}</td>
                <td className="num">{money(i.total)}</td>
                <td className="num">{i.status === 'issued' ? money(i.due) : '—'}</td>
                <td><span className={`badge ${i.status === 'issued' && i.due > 0 ? 'warn' : 'muted'}`}>{i.status === 'issued' ? i.paymentStateLabel : i.statusLabel}</span></td>
              </tr>
            ))}
          </tbody>
        </ListTable>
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
    <section className="card rec-card" aria-labelledby="tasks-title">
      <CardHead id="tasks-title" icon="check" tone="teal" title="Tasks"
        sub={show === 'open' ? (data.tasks.length ? `${data.tasks.length} open` : 'None open') : 'Closed in the last 30 days'}>
        {data.canGive && <button type="button" className="btn sm primary" onClick={() => setPanel({ kind: 'form' })}><Icon name="plus" size={14} /> Assign task</button>}
      </CardHead>
      {message && <div className="alert success mb-12" role="status">{message}</div>}
      <div className="list-tools">
        <div className="seg" role="group" aria-label="Show">
          {[['open', 'Open'], ['done', 'Closed']].map(([k, l]) => (
            <button key={k} type="button" className={show === k ? 'on' : ''} aria-pressed={show === k} onClick={() => { setMessage(''); setShow(k); }}>{l}</button>
          ))}
        </div>
      </div>
      {data.tasks.length === 0
        ? <Empty icon="check" text={show === 'open' ? 'No open tasks for this patient.' : 'Nothing completed or closed in the last 30 days.'} />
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
    <section className="card rec-card" aria-labelledby="activity-title">
      <CardHead id="activity-title" icon="log" tone="blue" title="Activity log" sub="The last 12 months: changes to this patient, their appointments and their invoices." />
      {data.rows.length === 0 ? <Empty icon="log" text="Nothing recorded." /> : (
        <ListTable className="compact audit-table">
          <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Action</th><th scope="col">Change</th></tr></thead>
          <tbody>
            {data.rows.map((r) => <tr key={r.id}><td className="nowrap">{whenIn(tz, r.at)}</td><td>{r.who}</td><td>{r.label}</td><td>{r.change || '—'}</td></tr>)}
          </tbody>
        </ListTable>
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
  const [notice, setNotice] = useState(location.state?.notice ?? null);
  const [merging, setMerging] = useState(false);
  useEffect(() => {
    if (location.state?.notice) navigate('.', { replace: true, state: null });
  }, [location.state, navigate]);
  // A record merged into another: an old link leads to the one kept.
  const mergedInto = error?.code === 'MERGED' ? error.data?.mergedInto : null;
  useEffect(() => {
    if (!mergedInto) return;
    setNotice('The record you opened was a duplicate. It was merged into this one.');
    navigate(to(`patients/${mergedInto}`), { replace: true });
  }, [mergedInto]); // eslint-disable-line react-hooks/exhaustive-deps
  if (mergedInto) return <Loading />;
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const { patient: p, appointments, family, forms } = data;
  const tz = meta.timezone;
  const reminders = [['whatsapp', 'WhatsApp'], ['sms', 'SMS'], ['email', 'Email']].filter(([k]) => p.prefs[k]).map(([, l]) => l);
  const canBook = user.permissions?.['appointments.manage'] && user.permissions['appointments.manage'] !== 'none';
  const canEdit = user.permissions?.['patients.edit'] === true;
  const canInvoice = user.permissions?.['billing.invoices'] === 'full';
  const dependents = family.filter((f) => f.label !== 'guardian' && f.label !== 'account holder');
  const privacy = forms.signed.find((s) => /privacy/i.test(s.title));
  // Agreed when booking online: the clinic's terms, privacy notice and cancellation rules.
  const online = data.onlineConsents ?? [];
  const onlineAt = online.length ? online.reduce((m, c) => (c.givenAt > m ? c.givenAt : m), online[0].givenAt) : null;
  const consentText = privacy ? `${privacy.title} ${privacy.version} · signed`
    : onlineAt ? `Agreed online ${new Date(onlineAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: meta.timezone })} (${online.map((c) => (c.kind === 'cancellation' ? 'cancellation rules' : c.detail.toLowerCase())).join(', ')})`
    : 'Not signed';
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  const perm = user.permissions ?? {};
  const count = (n) => (n > 0 ? n : null);
  const seesCare = meta.clinicalRecords !== false && perm['clinical.view'] && perm['clinical.view'] !== 'none';
  const tabs = [
    ['overview', 'Overview'],
    ['visits', 'Visits and notes', count(appointments.length)],
    ...(perm['clinical.write'] === true && perm['clinical.view'] && perm['clinical.view'] !== 'none' ? [['plans', 'Treatment plans']] : []),
    ...(seesCare ? [['care', 'Lab and medicines']] : []),
    ['documents', 'Documents and consent', count((data.documents?.items.length ?? 0) + forms.due.length)],
    ...(data.billing ? [['billing', 'Billing']] : []),
    ['messages', 'Messages', count(data.messages.length)],
    ['tasks', 'Tasks'],
    ['family', 'Family', count(family.length)],
    ...(perm['audit.view'] === true ? [['activity', 'Activity log']] : []),
  ];
  const tab = tabs.some(([k]) => k === params.get('tab')) ? params.get('tab') : 'overview';
  const setTab = (k) => setParams(k === 'overview' ? {} : { tab: k }, { replace: true });
  const upcoming = appointments.filter((a) => a.status === 'confirmed' && new Date(a.startsAt) > new Date()).slice(-3).reverse();
  const bookTo = to(`appointments/new?patient=${p.id}`);
  const editTo = to(`patients/${p.id}/edit`);
  const allergies = p.alerts.filter((a) => a.kind === 'allergy');
  const otherAlerts = p.alerts.filter((a) => a.kind !== 'allergy');
  const facts = [
    ['Date of birth', p.dateOfBirth ? `${DOB(p.dateOfBirth)}${p.age != null ? ` (${p.age} yrs)` : ''}` : '—'],
    ['Gender', p.gender || '—'],
    ['Mobile', p.mobile || (p.guardian ? 'Uses the guardian’s' : '—')],
    ['Email', p.email ? <span className="rec-email">{p.email.split('@')[0]}@<wbr />{p.email.split('@').slice(1).join('@')}</span> : '—'],
    ['Reminders', reminders.join(', ') || 'None'],
    ['Consent', consentText],
    ['Portal', p.hasAccount ? 'Has an account' : 'No account'],
    ...(p.guardian ? [['Guardian', p.guardian.name]] : []),
    ...(p.emergencyContact ? [['Emergency contact', p.emergencyContact]] : []),
    ...(p.address ? [['Address', p.address]] : []),
    ...(p.govId ? [['Government ID', p.govId]] : []),
    ...(p.language ? [['Language', p.language]] : []),
  ];

  return (
    <div className="page desk-page rec-page">
      {notice && <div className="alert success mb-16" role="status"><Icon name="check" size={16} /> {notice}</div>}
      <section className="card record-head rec-head">
        <span className={`pt-avatar xl tone-${toneOf(p.name)}`} aria-hidden="true">{initials(p.name)}</span>
        <div className="record-who">
          <h1>{p.name}</h1>
          <ul className="rec-facts" aria-label="Patient">
            <li><Icon name="badge" size={14} />{p.patientNo}</li>
            {(p.age != null || p.gender) && <li><Icon name="user" size={14} />{[p.age != null ? `${p.age} yrs` : null, p.gender].filter(Boolean).join(' · ')}</li>}
            {p.mobile && <li><Icon name="phone" size={14} /><a href={`tel:${p.mobile.replace(/\s/g, '')}`}>{p.mobile}</a></li>}
            {p.email && <li><Icon name="mail" size={14} /><a href={`mailto:${p.email}`}>{p.email}</a></li>}
          </ul>
          {(p.alerts.length > 0 || p.guardian || dependents.length > 0) && (
            <div className="alert-chips">
              {p.alerts.map((a) => <span key={a.id} className={`badge ${a.kind === 'allergy' ? 'danger' : 'warn'}`}><Icon name="alert" size={12} /> {a.label}</span>)}
              {p.guardian && <Link className="badge muted" to={to(`patients/${p.guardian.id}`)}>Guardian: {p.guardian.name}</Link>}
              {dependents.length > 0 && <span className="badge muted">Guardian of {dependents.map((d) => d.name.split(' ')[0]).join(', ')}</span>}
            </div>
          )}
        </div>
        <div className="head-actions">
          {canBook && <Link to={bookTo} className="btn primary"><Icon name="calendar" size={15} /> Book</Link>}
          {canInvoice && <Link to={to(`patients/${p.id}/invoice`)} className="btn"><Icon name="receipt" size={15} /> New invoice</Link>}
          {canEdit && <Link to={editTo} className="btn"><Icon name="edit" size={15} /> Edit</Link>}
          {mayMerge(user) && <button type="button" className="linklike small" onClick={() => setMerging(true)}>Merge duplicate…</button>}
        </div>
        {merging && (
          <MergePatients patient={p} onClose={() => setMerging(false)} onDone={(r) => {
            setMerging(false);
            setNotice(`${r.removed.name} (${r.removed.patientNo}) was merged into this record.`);
            if (r.patient.id === id) reload();
            else navigate(to(`patients/${r.patient.id}`), { replace: true });
          }} />
        )}
      </section>

      <div className="tabs record-tabs" role="tablist" aria-label="Patient record">
        {tabs.map(([k, label, n]) => (
          <button key={k} type="button" role="tab" id={`tab-${k}`} aria-selected={tab === k} aria-controls="record-panel" className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
            {label}{n != null && <span className="tab-n">{n}</span>}
          </button>
        ))}
      </div>

      <div id="record-panel" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === 'overview' && (
          <div className="rec-grid">
            <div className="rec-col">
              <section className="card rec-card" aria-labelledby="details-title">
                <CardHead id="details-title" icon="user" tone="teal" title="Details">
                  {canEdit && <Link className="btn sm" to={editTo}><Icon name="edit" size={14} /> Edit</Link>}
                </CardHead>
                <dl className="kv rec-kv">
                  {facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
                </dl>
              </section>
              <section className="card rec-card" aria-labelledby="health-title">
                <CardHead id="health-title" icon="activity" tone="rose" title="Health alerts" sub="Shown on the queue, the calendar and the visit." />
                {p.alerts.length === 0 ? (
                  <Empty icon="activity" text="No allergies or conditions recorded.">
                    {canEdit && <Link className="btn sm" to={editTo}>Add in Edit</Link>}
                  </Empty>
                ) : (
                  <div className="rec-health">
                    <div><span className="rec-label">Allergies</span><div className="alert-chips">{allergies.length ? allergies.map((a) => <span key={a.id} className="badge danger">{a.text}</span>) : <span className="muted small">None recorded</span>}</div></div>
                    <div><span className="rec-label">Medicines and conditions</span><div className="alert-chips">{otherAlerts.length ? otherAlerts.map((a) => <span key={a.id} className="badge warn">{a.text}</span>) : <span className="muted small">None recorded</span>}</div></div>
                  </div>
                )}
              </section>
            </div>
            <div className="rec-col">
              <section className="card rec-card" aria-labelledby="next-title">
                <CardHead id="next-title" icon="calendar" tone="blue" title="Coming up">
                  {upcoming.length > 0 && canBook && <Link className="btn sm" to={bookTo}><Icon name="plus" size={14} /> Book</Link>}
                </CardHead>
                {upcoming.length ? (
                  <ul className="rec-appts">
                    {upcoming.map((a) => {
                      const w = partsIn(tz, a.startsAt);
                      return (
                        <li key={a.id}>
                          <span className="rec-date" aria-hidden="true"><b>{w.d}</b>{w.m}</span>
                          <span className="rec-appt-main"><b>{a.service}</b><span className="muted small">{w.wd} {w.t} · {a.practitioner}</span></span>
                          <span className="sr-only">{whenIn(tz, a.startsAt)}</span>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <Empty icon="calendar" text="Nothing booked.">
                    {canBook && <Link className="btn sm primary" to={bookTo}>Book an appointment</Link>}
                  </Empty>
                )}
                {appointments.length > 0 && <button type="button" className="linklike rec-more" onClick={() => setTab('visits')}>All visits ({appointments.length})</button>}
              </section>
              {data.billing && (
                <section className="card rec-card" aria-labelledby="money-title">
                  <CardHead id="money-title" icon="receipt" tone="rose" title="Balance">
                    <button type="button" className="btn sm" onClick={() => setTab('billing')}>Invoices</button>
                  </CardHead>
                  <div className="rec-tiles">
                    <div className={`rec-tile ${data.billing.due > 0 ? 'due' : ''}`}><span>Balance due</span><b>{money(data.billing.due)}</b></div>
                    {data.billing.advance > 0 && <div className="rec-tile"><span>Advance</span><b>{money(data.billing.advance)}</b></div>}
                  </div>
                </section>
              )}
              {forms.due.length > 0 && <FormsCard forms={{ due: forms.due, signed: [] }} canEdit={canEdit} patientId={p.id} />}
            </div>
          </div>
        )}

        {tab === 'visits' && (
          <>
          {data.urgentRequests?.length > 0 && (
            <section className="card rec-card" aria-labelledby="urgent-req-title">
              <CardHead id="urgent-req-title" icon="siren" tone="rose" title="Urgent requests" sub="Asked online with “Need to be seen today?”" />
              <ul className="rec-rows">
                {data.urgentRequests.map((u) => (
                  <li key={u.id}>
                    <span className="rec-row-main"><b>{u.problem} · pain {u.pain}/10</b><span className="muted small">{whenIn(tz, u.at)}{u.description ? ` · ${u.description}` : ''}</span></span>
                    <span className="muted small">{{ waiting: 'Waiting for a call', called: 'Called back', booked: 'Booked in', emergency: 'Sent to an emergency department', closed: 'Closed without a visit' }[u.status] ?? u.status}{u.outcome ? `: ${u.outcome}` : ''}{u.by ? ` · ${u.by}` : ''}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <Measurements list={data.measurements} />
          <section className="card rec-card" aria-labelledby="appts-title">
            <CardHead id="appts-title" icon="calendar" tone="blue" title="Visits and appointments" sub={appointments.length ? `${appointments.length} in all` : null}>
              <Link className="btn sm" to={to('calendar')}>Calendar</Link>
              {canBook && <Link className="btn sm primary" to={bookTo}><Icon name="plus" size={14} /> Book</Link>}
            </CardHead>
            {appointments.length === 0 ? (
              <Empty icon="calendar" text="No appointments yet.">{canBook && <Link className="btn sm primary" to={bookTo}>Book an appointment</Link>}</Empty>
            ) : (
              <ListTable className="compact">
                <thead><tr><th scope="col">Date</th><th scope="col">Service</th><th scope="col">With</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Open</span></th></tr></thead>
                <tbody>
                  {appointments.map((a) => (
                    <tr key={a.id}>
                      <td className="nowrap">{whenIn(tz, a.startsAt)}</td>
                      <td>
                        {a.service}
                        {a.source === 'online' && <span className="muted small"> · Booked online</span>}
                        {a.reason && <div className="small"><span className="muted">Reason:</span> {a.reason}</div>}
                        {a.intake?.allergies && <div className="small"><span className="muted">Allergies:</span> {a.intake.allergies}</div>}
                        {a.intake?.conditions && <div className="small"><span className="muted">Medicines or conditions:</span> {a.intake.conditions}</div>}
                        {a.note?.restricted && <div className="small muted">Restricted note</div>}
                        {a.note?.diagnoses.length > 0 && <div className="small"><span className="muted">Diagnosis:</span> {a.note.diagnoses.join(', ')}</div>}
                        {a.note?.notes && <div className="small rec-note"><span className="muted">Notes:</span> {a.note.notes}</div>}
                      </td>
                      <td>{a.practitioner}</td>
                      <td>
                        <StatusBadge status={a.status} label={a.statusLabel} />
                        {a.series && <span className="muted small"> {a.series}</span>}
                        {a.status === 'cancelled' && a.cancelReason && <span className="muted small"> {a.cancelReason}</span>}
                      </td>
                      <td className="act">{['arrived', 'in_treatment', 'completed'].includes(a.status) && <Link className="btn sm" to={to(`visits/${a.id}`)}>Visit</Link>}</td>
                    </tr>
                  ))}
                </tbody>
              </ListTable>
            )}
          </section>
          </>
        )}

        {tab === 'care' && (
          <div className="rec-grid">
            <div className="rec-col">
              {meta.modules?.lab !== false && <LabCard patient={p} canOrder={perm['clinical.write'] === true} />}
              <RxCard patient={p} />
            </div>
            <div className="rec-col"><ReferralsCard patient={p} canRefer={perm['clinical.write'] === true} /></div>
          </div>
        )}

        {tab === 'plans' && <PlansTab patientId={p.id} money={money} />}

        {tab === 'documents' && (
          <div className="rec-grid">
            {data.documents ? (
              <div className="desk-col">
                <PatientDocuments key={p.id} patientId={p.id} docs={data.documents} icon />
                <Letters key={`l-${p.id}`} patient={p} />
              </div>
            ) : <div />}
            <FormsCard forms={forms} canEdit={canEdit} patientId={p.id} />
          </div>
        )}

        {tab === 'billing' && <BillingTab patientId={p.id} balance={data.billing} money={money} canRaise={canInvoice} />}

        {tab === 'messages' && (
          <section className="card rec-card" aria-labelledby="messages-title">
            <CardHead id="messages-title" icon="message" tone="violet" title="Messages" sub={data.messages.length ? 'Confirmations, reminders and forms sent to the patient' : null} />
            {data.messages.length === 0 ? <Empty icon="message" text="No messages sent yet." hint="Booking confirmations and reminders show here once they go out." /> : (
              <ListTable className="compact">
                <thead><tr><th scope="col">Sent</th><th scope="col">Message</th><th scope="col">Channel</th><th scope="col">Result</th></tr></thead>
                <tbody>
                  {data.messages.map((m) => (
                    <tr key={m.id}>
                      <td className="nowrap">{whenIn(tz, m.at)}</td>
                      <td>{m.message}{m.retry && <span className="muted small"> · sent again{m.by ? ` by ${m.by}` : ''}</span>}</td>
                      <td>{m.channelLabel}</td>
                      <td>{m.status === 'failed' ? <span className="badge danger">Failed</span> : m.result}{m.error && <span className="muted small"> {m.error}</span>}</td>
                    </tr>
                  ))}
                </tbody>
              </ListTable>
            )}
          </section>
        )}

        {tab === 'family' && (
          <section className="card rec-card" aria-labelledby="family-title">
            <CardHead id="family-title" icon="users" tone="teal" title="Family" sub={family.length ? `${family.length} linked` : null} />
            {family.length ? (
              <ul className="rec-rows">
                {family.map((f) => (
                  <li key={f.id}>
                    <span className="rec-person">
                      <span className={`pt-avatar sm tone-${toneOf(f.name)}`} aria-hidden="true">{initials(f.name)}</span>
                      <span><b>{f.name}</b><span className="muted small">{f.label[0].toUpperCase() + f.label.slice(1)}{f.age != null ? ` · ${f.age} yrs` : ''}</span></span>
                    </span>
                    <Link className="btn sm" to={to(`patients/${f.id}`)}>Open</Link>
                  </li>
                ))}
              </ul>
            ) : (
              <Empty icon="users" text="No family linked." hint="Link a parent, child or other relative under “Family member of” in Edit.">
                {canEdit && <Link className="btn sm" to={editTo}>Edit</Link>}
              </Empty>
            )}
          </section>
        )}

        {tab === 'tasks' && <TasksTab patient={p} />}

        {tab === 'activity' && <ActivityTab patientId={p.id} tz={tz} />}
      </div>
    </div>
  );
}
