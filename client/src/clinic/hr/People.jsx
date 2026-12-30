// Employees: the list with departments, and one person's record (details, documents, onboarding, pay). The same record is
// "My details" on everyone's own HR page, where the person keeps their address and emergency contact up to date.
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { Checkbox, ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { Avatar, CardHead, Empty, ListTable, Person, SearchBox, Seg, Toolbar } from '../pageKit.jsx';
import { Facts, PageHead, Said, plural, shortDay, useAct, useFileUrl, useFilter, useWhen } from '../ops/opsKit.jsx';
import { useSearch } from '../ops/LabOrders.jsx';
import { Confirm, FormModal, HrGate, STATUS_TONE, Tabs, nameOptions, sinceText, useFields } from './hrKit.jsx';
import { PaySlips, SalaryCard } from './Payroll.jsx';
import { PersonPerformance } from './Performance.jsx';
import { Balances } from './Leave.jsx';

const toneOf = (p) => (p.status === 'active' && p.statusLabel !== 'Confirmed' ? 'warn' : STATUS_TONE[p.status]);

// ---------------------------------------------------------------- the list
function Departments({ list, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ name: '' }, act);
  const [edit, setEdit] = useState(null);
  const save = async () => { if (await act.run('save', edit ? `/hr/departments/${edit.id}` : '/hr/departments', f.v, { method: edit ? 'PUT' : 'POST' })) { f.setV({ name: '' }); setEdit(null); onDone(); } };
  return (
    <Modal title="Departments" onClose={onClose} actions={<button type="button" className="btn" onClick={onClose}>Close</button>}>
      {list.length > 0 && (
        <ul className="hr-rows mb-12">
          {list.map((d) => (
            <li key={d.id} className="hr-row"><span><b>{d.name}</b> · {plural(d.people, 'person', 'people')}</span>
              <span className="hr-row-do">
                <button type="button" className="btn sm" onClick={() => { setEdit(d); f.setV({ name: d.name }); }} aria-label={`Rename ${d.name}`}>Rename</button>
                <button type="button" className="btn sm" disabled={!!act.busy || d.people > 0} title={d.people ? 'Move its people first' : undefined} onClick={async () => { if (await act.run(d.id, `/hr/departments/${d.id}`, undefined, { method: 'DELETE' })) onDone(); }} aria-label={`Remove ${d.name}`}>Remove</button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <form className="hr-inline" noValidate onSubmit={(e) => { e.preventDefault(); save(); }}>
        {f.input('name', edit ? `Rename ${edit.name}` : 'New department', { maxLength: 60, placeholder: 'e.g. Nursing' })}
        <button type="submit" className="btn primary" disabled={!!act.busy}>{edit ? 'Rename' : 'Add'}</button>
      </form>
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

function StepsDialog({ onClose, onDone }) {
  const { data, error } = useClinicData('/hr/onboarding-steps');
  const act = useAct();
  const [steps, setSteps] = useState(null);
  useEffect(() => { if (data) setSteps(data.steps); }, [data]);
  const set = (i, patch) => { setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s))); act.setErrors({}); };
  if (error) return <Modal title="Onboarding steps" onClose={onClose}><ErrorBox error={error} /></Modal>;
  if (!steps) return <Modal title="Onboarding steps" onClose={onClose}><Loading /></Modal>;
  const save = async () => { if (await act.run('save', '/hr/onboarding-steps', { steps }, { method: 'PUT' })) onDone('Onboarding steps saved. They count for whoever starts from now on.'); };
  return (
    <FormModal title="Onboarding steps" wide act={act} button="Save" onSubmit={save} onClose={onClose}>
      <p className="muted small mb-12">What is done for each new person, and by whom.</p>
      <div className="hr-lines">
        {steps.map((s, i) => (
          <div key={i} className="hr-line">
            <input className="input grow" aria-label={`Step ${i + 1}`} maxLength={120} value={s.title} onChange={(e) => set(i, { title: e.target.value })} />
            <select className="input narrow" aria-label={`Step ${i + 1} is for`} value={s.byEmployee ? 'them' : 'hr'} onChange={(e) => set(i, { byEmployee: e.target.value === 'them' })}><option value="hr">HR</option><option value="them">New person</option></select>
            <button type="button" className="btn sm ghost icon-only" aria-label={`Remove step ${i + 1}`} onClick={() => setSteps(steps.filter((_, j) => j !== i))}><Icon name="close" size={16} /></button>
            {act.errors[`steps.${i}`] && <span className="error">{act.errors[`steps.${i}`]}</span>}
          </div>
        ))}
        {steps.length < 30 && <button type="button" className="linklike week-add" onClick={() => setSteps([...steps, { title: '', byEmployee: false }])}><Icon name="plus" size={14} /> Add a step</button>}
      </div>
      {act.errors.steps && <p className="error">{act.errors.steps}</p>}
    </FormModal>
  );
}

export default function HrPeople() {
  return <HrGate need={['hr.people']}><List /></HrGate>;
}
function List() {
  const { to, user } = useClinic();
  const [show, setShow] = useFilter('show', 'here');
  const [department, setDepartment] = useFilter('department', '');
  const [type, setType] = useFilter('type', '');
  const [status, setStatus] = useFilter('status', '');
  const { text, setText, q } = useSearch();
  const { data, error, reload } = useClinicData(`/hr/people?${new URLSearchParams({ show, department, type, status, q })}`);
  const [dialog, setDialog] = useState(null);
  const act = useAct();
  if (error && !data) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Employees">
        {data.canManage && <>
          <button type="button" className="btn" onClick={() => setDialog('departments')}>Departments</button>
          <button type="button" className="btn" onClick={() => setDialog('steps')}>Onboarding steps</button>
        </>}
        {(user.canManageStaff || data.canManage) && <Link to={to('staff/invite')} className="btn primary"><Icon name="plus" size={15} /> Add employee</Link>}
      </PageHead>
      <Said act={act} />
      <Toolbar className="hr-people-bar">
        <Seg label="Show" options={[['here', 'Working here', data.counts.here], ['left', 'Left', data.counts.left]]} value={show} onChange={setShow} />
        <select className="input op-sel" aria-label="Department" value={department} onChange={(e) => setDepartment(e.target.value)}><option value="">All departments</option>{data.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}<option value="none">No department</option></select>
        <select className="input op-sel" aria-label="Employment" value={type} onChange={(e) => setType(e.target.value)}><option value="">Any type</option>{data.types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}</select>
        {show !== 'left' && <select className="input op-sel" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option>{[...data.statuses, { key: 'invited', label: 'Invited' }].map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>}
        <SearchBox label="Search employees" placeholder="Name, number, email or designation" value={text} onChange={setText} />
      </Toolbar>
      <section className="card pk-list" aria-label="Employees">
        {data.rows.length === 0 ? <Empty icon="users">Nobody matches.</Empty> : (
          <ListTable className="hr-short hr-people">
            <thead><tr><th>Name</th><th>Number</th><th>Department</th><th>Reports to</th><th>Employment</th><th>Joined</th><th>Status</th></tr></thead>
            <tbody>
              {data.rows.map((p) => (
                <tr key={p.id}>
                  <td><Person name={p.name} photo={p.photoUrl} to={to(`hr/people/${p.id}`)} sub={p.job || p.role} /></td>
                  <td>{p.employeeNo}</td><td>{p.department}</td><td>{p.reportsToName}</td><td>{p.typeLabel}</td><td>{shortDay(p.joinedOn)}</td><td><span className={`badge ${toneOf(p)}`}>{p.statusLabel}</span></td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        )}
      </section>
      {dialog === 'departments' && <Departments list={data.departments} onClose={() => setDialog(null)} onDone={() => reload({ background: true })} />}
      {dialog === 'steps' && <StepsDialog onClose={() => setDialog(null)} onDone={(m) => { setDialog(null); act.setNotice(m); }} />}
    </div>
  );
}

// ---------------------------------------------------------------- one person
function EditDialog({ data, onClose, onDone }) {
  const p = data.person;
  const act = useAct();
  const own = !data.can.edit;
  const f = useFields({
    job: p.job ?? '', departmentId: p.departmentId ?? '', employeeNo: p.employeeNo, joinedOn: p.joinedOn ?? '', type: p.type, employmentStatus: p.employmentStatus, probationEnds: p.probationEnds ?? '', lastDay: p.lastDay ?? '',
    reportsTo: p.reportsTo ?? '', birthDate: p.birthDate ?? '', address: p.address, emergencyName: p.emergencyName, emergencyPhone: p.emergencyPhone,
  }, act);
  const save = async () => { const r = await act.run('save', own ? '/my-hr/details' : `/hr/people/${p.id}`, f.v, { method: 'PUT' }); if (r) onDone(r.changed.length ? 'Saved.' : 'Nothing changed.'); };
  return (
    <FormModal title={own ? 'My contact details' : `Edit ${p.name}`} wide act={act} button="Save" onSubmit={save} onClose={onClose}>
      <div className="form-grid">
        {!own && <>
          {f.input('job', 'Designation (optional)', { maxLength: 80, placeholder: p.role })}
          {f.select('departmentId', 'Department (optional)', nameOptions(data.departments), { empty: 'None' })}
          {f.input('employeeNo', 'Employee number', { maxLength: 20 })}
          {f.input('joinedOn', 'Joining date (optional)', { type: 'date' })}
          {f.select('type', 'Employment', nameOptions(data.types))}
          {f.select('employmentStatus', 'Status', nameOptions(data.statuses))}
          {f.v.employmentStatus === 'probation' && f.input('probationEnds', 'Probation ends (optional)', { type: 'date' })}
          {f.v.employmentStatus === 'notice' && f.input('lastDay', 'Last day (optional)', { type: 'date' })}
          {f.select('reportsTo', 'Reports to (optional)', nameOptions(data.people), { empty: 'Nobody' })}
        </>}
        {f.input('birthDate', 'Birth date (optional)', { type: 'date', 'data-picker': 'birth', max: data.today })}
        {f.input('emergencyName', 'Emergency contact (optional)', { maxLength: 100 })}
        {f.input('emergencyPhone', 'Emergency phone (optional)', { maxLength: 24, inputMode: 'tel' })}
        {f.input('address', 'Address (optional)', { maxLength: 300, className: 'full' })}
      </div>
    </FormModal>
  );
}

function BankDialog({ data, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ bankName: '', accountName: '', accountNo: '', bankCode: '', taxNo: '', ...data.bank }, act);
  const save = async () => { if (await act.run('save', `/hr/people/${data.person.id}/bank`, f.v, { method: 'PUT' })) onDone('Bank details saved.'); };
  return (
    <FormModal title="Bank and tax" act={act} button="Save" onSubmit={save} onClose={onClose}>
      <div className="form-grid">
        {f.input('bankName', 'Bank', { maxLength: 80 })}{f.input('accountName', 'Name on the account', { maxLength: 100 })}
        {f.input('accountNo', 'Account number', { maxLength: 40, autoComplete: 'off' })}{f.input('bankCode', 'Bank code (optional)', { maxLength: 30, hint: 'IFSC, IBAN or sort code' })}
        {f.input('taxNo', 'Tax number (optional)', { maxLength: 40, autoComplete: 'off' })}
      </div>
    </FormModal>
  );
}

function DocumentDialog({ person, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ name: '', expiresOn: '', hrOnly: false, file: null }, act);
  const save = async () => {
    const form = new FormData();
    for (const k of ['name', 'expiresOn', 'hrOnly']) form.append(k, f.v[k]);
    if (f.v.file) form.append('file', f.v.file);
    if (await act.run('save', `/hr/people/${person.id}/documents`, null, { form })) onDone('Document added.');
  };
  return (
    <FormModal title="Add a document" act={act} button="Add" onSubmit={save} onClose={onClose}>
      <div className="grid">
        {f.input('name', 'What it is', { maxLength: 100, placeholder: 'e.g. Nursing licence' })}
        {f.file('file', 'File', { hint: 'PDF or photo' })}
        {f.input('expiresOn', 'Expires on (optional)', { type: 'date', hint: 'HR and the person are reminded 30 days before.' })}
        <Checkbox checked={f.v.hrOnly} onChange={(v) => f.set('hrOnly', v)} title="Only for HR" desc="The person doesn’t see it." />
      </div>
    </FormModal>
  );
}

function Documents({ data, setDialog }) {
  const url = useFileUrl();
  const when = useWhen();
  const { documents, person, can, today } = data;
  return (
    <section className="card desk-card" aria-labelledby="doc-title">
      <CardHead id="doc-title" icon="file" title="Documents">{can.documents && <button type="button" className="btn sm ml-auto" onClick={() => setDialog({ kind: 'document' })}><Icon name="plus" size={14} /> Add</button>}</CardHead>
      {documents.length === 0 ? <p className="muted">None yet.</p> : (
        <ul className="hr-rows">
          {documents.map((d) => (
            <li key={d.id} className="hr-row">
              <span>
                <a href={url(`/hr/documents/${d.id}`)} target="_blank" rel="noopener"><b>{d.name}</b></a>
                <span className="muted small block">Added {when(d.at)}{d.hrOnly ? ' · only for HR' : ''}</span>
              </span>
              <span className="hr-row-do">
                {d.expiresOn && <span className={`badge ${d.expiresOn < today ? 'danger' : 'muted'}`}>{d.expiresOn < today ? 'Expired' : 'Until'} {shortDay(d.expiresOn)}</span>}
                {can.documents && <button type="button" className="btn sm" onClick={() => setDialog({ kind: 'remove', doc: d })} aria-label={`Remove ${d.name} of ${person.name}`}>Remove</button>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Onboarding({ data, act, onDone }) {
  const { onboarding: steps, person: p, can } = data;
  if (!steps.length && !(can.edit && !can.own && p.status !== 'disabled')) return null;
  const left = steps.filter((s) => !s.doneAt).length;
  const tick = async (s, done) => { if (await act.run(s.id, `/hr/onboarding/${s.id}`, { done }, { method: 'PUT' })) onDone(null); };
  return (
    <section className="card desk-card" aria-labelledby="onb-title">
      <CardHead id="onb-title" icon="listChecks" tone="teal" title="Onboarding">{steps.length > 0 && <span className={`badge ml-auto ${left ? 'warn' : 'ok'}`}>{left ? `${left} to do` : 'Done'}</span>}</CardHead>
      {steps.length ? steps.map((s) => <Checkbox key={s.id} checked={!!s.doneAt} disabled={!!act.busy || !(can.documents || (can.own && s.byEmployee))} onChange={(v) => tick(s, v)} title={s.title} desc={s.doneAt ? `Done${s.doneBy ? ` by ${s.doneBy}` : ''}` : s.byEmployee ? (can.own ? 'For you' : 'For them') : 'For HR'} />)
        : <button type="button" className="btn" disabled={!!act.busy} onClick={async () => { if (await act.run('start', `/hr/people/${p.id}/onboarding`)) onDone('Onboarding started.'); }}>Start onboarding</button>}
    </section>
  );
}

/** One record, for HR (`id`) or the person themselves. HR's has a tab for each part; the person's own fits on one page. */
function Record({ id = null }) {
  const { to, user } = useClinic();
  const { data, error, reload } = useClinicData(id ? `/hr/people/${id}` : '/my-hr/details');
  const [dialog, setDialog] = useState(null);
  const [wanted, setTab] = useFilter('tab', 'details');
  const act = useAct();
  if (error) return <div className={id ? 'page' : ''}><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const p = data.person;
  const own = !id;
  const done = async (m) => { setDialog(null); await reload({ background: true }); if (m) act.setNotice(m); };
  const canEdit = own || data.can.edit;
  const b = data.bank;
  const edit = (mine) => canEdit && own === mine && <button type="button" className="btn sm ml-auto" onClick={() => setDialog({ kind: 'edit' })}>Edit</button>;
  const work = (
    <section className="card desk-card" aria-labelledby="det-title">
      <CardHead id="det-title" icon="badge" title="Employment">{edit(false)}</CardHead>
      <Facts rows={[
        ['Number', p.employeeNo], ['Designation', p.job || p.role], ['Role', p.job && p.role], ['Department', p.department], ['Employment', p.typeLabel],
        ['Status', <span key="s" className={`badge ${toneOf(p)}`}>{p.statusLabel}</span>], ['Probation ends', shortDay(p.probationEnds)], ['Last day', shortDay(p.lastDay)], ['Joined', shortDay(p.joinedOn)], ['Reports to', p.reportsToName],
      ]} />
    </section>
  );
  const contact = (
    <section className="card desk-card" aria-labelledby="con-title">
      <CardHead id="con-title" icon="user" tone="teal" title="Personal and contact">{edit(true)}</CardHead>
      <Facts rows={[
        ['Email', p.email], ['Mobile', p.mobile], ['Birth date', shortDay(p.birthDate)], ['Address', p.address], ['Emergency', p.emergencyName || p.emergencyPhone ? [p.emergencyName || p.emergencyPhone, p.emergencyName && p.emergencyPhone] : null],
      ]} />
    </section>
  );
  const bank = b && (
    <section className="card desk-card" aria-labelledby="bank-title">
      <CardHead id="bank-title" icon="building" tone="violet" title="Bank and tax">{data.can.bank && !own && <button type="button" className="btn sm ml-auto" onClick={() => setDialog({ kind: 'bank' })}>Edit</button>}</CardHead>
      {Object.values(b).some(Boolean) ? <Facts rows={[['Bank', b.bankName], ['Account', b.accountNo && [b.accountNo, b.accountName]], ['Bank code', b.bankCode], ['Tax number', b.taxNo]]} /> : <p className="muted">Not added yet.</p>}
      {own && !data.can.bank && <p className="muted small mt-8">Payroll changes these for you.</p>}
    </section>
  );
  const dialogs = (
    <>
      {dialog?.kind === 'edit' && <EditDialog data={data} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'bank' && <BankDialog data={data} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'document' && <DocumentDialog person={p} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'remove' && <Confirm title={`Remove ${dialog.doc.name}?`} text="The file is deleted." button="Remove" act={act} onClose={() => setDialog(null)} onYes={async () => { if (await act.run('del', `/hr/documents/${dialog.doc.id}`, undefined, { method: 'DELETE' })) done('Document removed.'); }} />}
    </>
  );
  if (own) {
    return (
      <>
        <Said act={act} />
        <div className="hr-cols">
          <div className="hr-stack">{contact}{work}{bank}</div>
          <div className="hr-stack"><Onboarding data={data} act={act} onDone={done} /><Documents data={data} setDialog={setDialog} /></div>
        </div>
        {dialogs}
      </>
    );
  }
  const seesDays = data.attendance && ['view', 'manage'].includes(user.permissions?.['attendance.staff']);
  const left = data.onboarding.filter((s) => !s.doneAt).length;
  const tabs = [
    ['details', 'Details', 'badge'], user.permissions?.['hr.people'] && ['documents', 'Documents', 'file', left], data.balances && ['leave', 'Leave', 'sunrise'],
    data.can.salary && ['pay', 'Pay', 'cash'], data.can.reviews && ['performance', 'Performance', 'activity'],
  ].filter(Boolean);
  const tab = tabs.some(([k]) => k === wanted) ? wanted : 'details';
  return (
    <div className="page desk-page pk-page">
      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <span className="crumb"><Link to={to('hr/people')}>Employees</Link></span>
        <span className="crumb"><span aria-hidden="true">/</span><span aria-current="page">{p.name}</span></span>
      </nav>
      <header className="card hr-hero">
        <div className="page-head">
          <Avatar name={p.name} photo={p.photoUrl} className="big" />
          <div>
            <h1>{p.name} <span className={`badge ${toneOf(p)}`}>{p.statusLabel}</span></h1>
            <p className="sub">{[p.job || p.role, p.department].filter(Boolean).join(' · ')}</p>
          </div>
          <div className="head-actions no-print">
            {seesDays && <Link className="btn" to={to(`attendance?tab=calendar&person=${p.id}`)}>Attendance</Link>}
            {data.can.hours && <Link className="btn" to={to(`staff/${p.id}/hours`)}>Working hours</Link>}
            {data.can.account && <Link className="btn" to={to(`staff/${p.id}`)}>Account and access</Link>}
          </div>
        </div>
        <dl className="hr-hero-facts">
          {[
            ['Employee number', p.employeeNo], ['Employment', p.typeLabel], p.joinedOn && ['Joined', shortDay(p.joinedOn), sinceText(p.joinedOn, p.lastDay && p.lastDay < data.today ? p.lastDay : data.today)], p.reportsToName && ['Reports to', p.reportsToName],
            p.mobile ? ['Mobile', <a key="m" href={`tel:${p.mobile.replace(/[^+0-9]/g, '')}`}>{p.mobile}</a>] : p.email && ['Email', <a key="e" href={`mailto:${p.email}`}>{p.email}</a>],
          ].filter(Boolean).map(([k, v, more]) => <div key={k}><dt>{k}</dt><dd>{v}{more && <span className="muted small block">{more}</span>}</dd></div>)}
        </dl>
      </header>
      <Tabs label="Record" items={tabs} value={tab} onChange={(k) => { act.setNotice(null); setTab(k); }} />
      <Said act={act} />
      {tab === 'details' && <div className="hr-cols">{work}{contact}</div>}
      {tab === 'documents' && <div className="hr-cols"><Documents data={data} setDialog={setDialog} /><Onboarding data={data} act={act} onDone={done} /></div>}
      {tab === 'leave' && <section className="card desk-card" aria-labelledby="lv-title"><CardHead id="lv-title" icon="calendar" title="Leave this year"><Link className="btn sm ml-auto" to={to(`hr/leave?show=list&person=${p.id}`)}>All leave</Link></CardHead><Balances list={data.balances} /></section>}
      {tab === 'pay' && <div className="hr-stack"><div className="hr-cols"><SalaryCard id={p.id} />{bank}</div><PaySlips id={p.id} /></div>}
      {tab === 'performance' && <PersonPerformance id={p.id} />}
      {dialogs}
    </div>
  );
}
export const MyDetails = () => <Record />;
export function HrPerson() {
  const { id } = useParams();
  return <HrGate need={['hr.people', 'hr.payroll']}><Record key={id} id={id} /></HrGate>;
}
