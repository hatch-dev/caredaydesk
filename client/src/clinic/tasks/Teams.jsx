// Teams & departments. Setup roles set up the clinic's departments, its teams (name, department, lead, members),
// each person's department and job title, and the task categories. A lead who isn't a setup role sees the teams they
// lead and changes who is on them; anyone who gives tasks can start a team of their own. A lead covers the members
// of their teams and of the teams those members lead (see server/src/services/taskTeams.js).
import { useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { Drawer, plural } from './taskKit.jsx';

function TeamForm({ team, page, onClose, onDone }) {
  const { api } = useClinic();
  const manage = page.canManage;
  const [f, setF] = useState({
    name: team?.name ?? '', departmentId: team?.departmentId ?? '', leadId: team?.lead.id ?? (manage ? '' : page.me), members: team?.members.map((m) => m.id) ?? [],
  });
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); setErrors((e) => ({ ...e, [k]: undefined })); };
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFailure(null);
    try {
      const r = await api(team ? `/tasks/teams/${team.id}` : '/tasks/teams', {
        method: team ? 'PUT' : 'POST', body: { name: f.name, departmentId: f.departmentId || null, leadId: f.leadId || null, members: f.members },
      });
      await onDone(team ? (r.changed.length ? 'Team saved.' : 'Nothing changed.') : 'Team added.');
    } catch (err) {
      if (Object.keys(err.fields ?? {}).length) setErrors(err.fields);
      else setFailure(err);
      setBusy(false);
    }
  };
  const people = page.people.filter((p) => p.id !== f.leadId);
  return (
    <Drawer title={team ? 'Edit team' : 'New team'} onClose={onClose} footer={
      <>
        <span className="drawer-foot-gap" />
        <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" form="team-form" className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save team'}</button>
      </>
    }>
      <form id="team-form" className="task-form" onSubmit={save} noValidate>
        <div className="field">
          <label htmlFor="team-name">Team name <span className="req" aria-hidden="true">*</span></label>
          <input id="team-name" className="input" maxLength={60} placeholder="e.g. Ward A nurses" value={f.name} onChange={(e) => set('name', e.target.value)} aria-invalid={!!errors.name} />
          {errors.name && <span className="error">{errors.name}</span>}
        </div>
        {manage && (
          <div className="task-row2">
            <div className="field">
              <label htmlFor="team-dept">Department</label>
              <select id="team-dept" className="input" value={f.departmentId} onChange={(e) => set('departmentId', e.target.value)}>
                <option value="">None</option>
                {page.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </div>
            <div className="field">
              <label htmlFor="team-lead">Lead <span className="req" aria-hidden="true">*</span></label>
              <select id="team-lead" className="input" value={f.leadId} onChange={(e) => set('leadId', e.target.value)} aria-invalid={!!errors.leadId}>
                <option value="">Choose…</option>
                {page.people.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.jobTitle || p.role})</option>)}
              </select>
              {errors.leadId && <span className="error">{errors.leadId}</span>}
            </div>
          </div>
        )}
        <fieldset className="field">
          <legend>Members</legend>
          <p className="muted small">The lead gives them tasks and tracks theirs. A member who leads a team of their own brings that team under this lead too.</p>
          <div className="task-people">
            {people.map((p) => (
              <label key={p.id} className="inline-check">
                <input type="checkbox" checked={f.members.includes(p.id)} onChange={(e) => set('members', e.target.checked ? [...f.members, p.id] : f.members.filter((x) => x !== p.id))} />
                {p.name}<span className="muted small"> · {p.jobTitle || p.role}{p.invited ? ' · invite not accepted' : ''}</span>
              </label>
            ))}
          </div>
          {errors.members && <span className="error">{errors.members}</span>}
        </fieldset>
        {failure && <ErrorBox error={failure} />}
      </form>
    </Drawer>
  );
}

function TeamsTab({ page, reload, setMessage }) {
  const { api } = useClinic();
  const [editing, setEditing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [busy, setBusy] = useState(false);
  const done = async (m) => { setEditing(null); setRemoving(null); setMessage(m); await reload(); };
  return (
    <>
      <div className="task-sec-head">
        <p className="muted">{page.canManage ? 'Every team in the clinic.' : 'The teams you lead.'}</p>
        {(page.canManage || page.canStart) && <button type="button" className="btn sm primary" onClick={() => setEditing({})}><Icon name="plus" size={14} /> New team</button>}
      </div>
      {page.assisting.length > 0 && <p className="small mb-12">Nurses who assist you are always on your team: {page.assisting.map((a) => a.name).join(', ')}.</p>}
      {page.teams.length === 0 ? <p className="empty">No teams yet.</p> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th scope="col">Team</th><th scope="col">Department</th><th scope="col">Lead</th><th scope="col">Members</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {page.teams.map((t) => (
                <tr key={t.id}>
                  <td><b>{t.name}</b></td>
                  <td>{t.department ?? '—'}</td>
                  <td>{t.lead.name}{t.lead.disabled ? <span className="badge muted task-badge">Deactivated</span> : null}</td>
                  <td className="small">{t.members.length ? t.members.map((m) => m.name).join(', ') : <span className="muted">Nobody yet</span>}</td>
                  <td className="num task-row-actions">
                    <button type="button" className="btn sm" onClick={() => setEditing(t)}>Edit</button>
                    <button type="button" className="btn sm ghost danger-text" onClick={() => setRemoving(t)}>Remove</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <TeamForm team={editing.id ? editing : null} page={page} onClose={() => setEditing(null)} onDone={done} />}
      {removing && (
        <Modal title="Remove this team?" onClose={() => setRemoving(null)} actions={
          <>
            <button type="button" className="btn" onClick={() => setRemoving(null)} disabled={busy}>Keep it</button>
            <button type="button" className="btn danger-solid" disabled={busy} onClick={async () => { setBusy(true); try { await api(`/tasks/teams/${removing.id}`, { method: 'DELETE' }); await done('Team removed.'); } finally { setBusy(false); } }}>Remove team</button>
          </>
        }>
          <p><b>{removing.name}</b>. Its people keep their tasks; {removing.lead.name} no longer covers them through this team.</p>
        </Modal>
      )}
    </>
  );
}

function DepartmentsTab({ page, reload, setMessage }) {
  const { api } = useClinic();
  const [name, setName] = useState('');
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async (fn, m) => {
    setBusy(true);
    setError('');
    try { await fn(); setName(''); setEditing(null); setMessage(m); await reload(); } catch (err) { setError(err.fields?.name ?? err.message); } finally { setBusy(false); }
  };
  return (
    <>
      <form className="inline-add" onSubmit={(e) => { e.preventDefault(); run(() => api('/tasks/departments', { method: 'POST', body: { name } }), 'Department added.'); }}>
        <label htmlFor="dept-name" className="sr-only">New department</label>
        <input id="dept-name" className="input" maxLength={60} placeholder="e.g. Nursing, Physiotherapy, Front office" value={name} onChange={(e) => setName(e.target.value)} />
        <button type="submit" className="btn primary" disabled={busy || name.trim().length < 2}>Add department</button>
      </form>
      {error && <p className="error">{error}</p>}
      {page.departments.length === 0 ? <p className="empty">No departments yet.</p> : (
        <ul className="plain-list">
          {page.departments.map((d) => (
            <li key={d.id}>
              {editing?.id === d.id ? (
                <form className="inline-add" onSubmit={(e) => { e.preventDefault(); run(() => api(`/tasks/departments/${d.id}`, { method: 'PUT', body: { name: editing.name } }), 'Department renamed.'); }}>
                  <input className="input" aria-label="Department name" maxLength={60} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
                  <button type="submit" className="btn sm primary" disabled={busy}>Save</button>
                  <button type="button" className="btn sm" onClick={() => setEditing(null)}>Cancel</button>
                </form>
              ) : (
                <>
                  <b>{d.name}</b> <span className="muted small">{plural(d.people, 'person', 'people')}</span>
                  <span className="task-row-actions">
                    <button type="button" className="btn sm" onClick={() => setEditing({ id: d.id, name: d.name })}>Rename</button>
                    <button type="button" className="btn sm ghost danger-text" disabled={busy} onClick={() => run(() => api(`/tasks/departments/${d.id}`, { method: 'DELETE' }), 'Department removed.')}>Remove</button>
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function PersonRow({ p, page, onSaved }) {
  const { api } = useClinic();
  const [dept, setDept] = useState(p.departmentId ?? '');
  const [title, setTitle] = useState(p.jobTitle);
  const [state, setState] = useState('');
  const dirty = dept !== (p.departmentId ?? '') || title !== p.jobTitle;
  const save = async () => {
    setState('saving');
    try {
      await api(`/tasks/people/${p.id}`, { method: 'PUT', body: { departmentId: dept || null, jobTitle: title } });
      setState('saved');
      onSaved();
    } catch (err) {
      setState(err.fields?.jobTitle ?? err.message);
    }
  };
  return (
    <tr>
      <td><b>{p.name}</b><span className="task-sub">{p.role}{p.invited ? ' · invite not accepted' : ''}</span></td>
      <td>
        <select className="input" aria-label={`Department of ${p.name}`} value={dept} onChange={(e) => { setDept(e.target.value); setState(''); }}>
          <option value="">None</option>
          {page.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      </td>
      <td><input className="input" aria-label={`Job title of ${p.name}`} maxLength={60} placeholder="e.g. Senior nurse" value={title} onChange={(e) => { setTitle(e.target.value); setState(''); }} /></td>
      <td className="num">
        {dirty ? <button type="button" className="btn sm primary" onClick={save} disabled={state === 'saving'}>Save</button> : state === 'saved' ? <span className="ok-text small">Saved</span> : null}
        {state && !['saving', 'saved'].includes(state) && <span className="error small">{state}</span>}
      </td>
    </tr>
  );
}

function CategoriesTab({ page, reload, setMessage }) {
  const { api } = useClinic();
  const [editing, setEditing] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError('');
    try {
      await api(editing.id ? `/tasks/categories/${editing.id}` : '/tasks/categories', { method: editing.id ? 'PUT' : 'POST', body: { name: editing.name, medication: editing.medication, departmentId: editing.departmentId || null, archived: editing.archived } });
      setMessage(editing.id ? 'Category saved.' : 'Category added.');
      setEditing(null);
      await reload();
    } catch (err) {
      setError(err.fields?.name ?? err.fields?.departmentId ?? err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="task-sec-head">
        <p className="muted">Categories group tasks in lists and reports. A medication category asks for the medicine, dose and route, and only clinical roles give or do its tasks.</p>
        <button type="button" className="btn sm primary" onClick={() => setEditing({ name: '', medication: false, departmentId: '', archived: false })}><Icon name="plus" size={14} /> New category</button>
      </div>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th scope="col">Category</th><th scope="col">Medication</th><th scope="col">Department</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {page.categories.map((c) => (
              <tr key={c.id} className={c.archived ? 'muted-row' : ''}>
                <td><b>{c.name}</b>{c.archived && <span className="badge muted task-badge">Archived</span>}</td>
                <td>{c.medication ? 'Yes' : '—'}</td>
                <td>{c.department ?? 'All'}</td>
                <td className="num"><button type="button" className="btn sm" onClick={() => setEditing({ ...c, departmentId: c.departmentId ?? '' })}>Edit</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {editing && (
        <Modal title={editing.id ? 'Edit category' : 'New category'} onClose={() => setEditing(null)} actions={
          <>
            <button type="button" className="btn" onClick={() => setEditing(null)} disabled={busy}>Cancel</button>
            <button type="button" className="btn primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
          </>
        }>
          <div className="task-form">
            <div className="field">
              <label htmlFor="cat-name">Name</label>
              <input id="cat-name" className="input" maxLength={40} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} />
            </div>
            <div className="field">
              <label htmlFor="cat-dept">Department</label>
              <select id="cat-dept" className="input" value={editing.departmentId} onChange={(e) => setEditing({ ...editing, departmentId: e.target.value })}>
                <option value="">All departments</option>
                {page.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </div>
            <label className="inline-check"><input type="checkbox" checked={editing.medication} onChange={(e) => setEditing({ ...editing, medication: e.target.checked })} /> Medication (medicine, dose and route; clinical roles only)</label>
            {editing.id && <label className="inline-check"><input type="checkbox" checked={editing.archived} onChange={(e) => setEditing({ ...editing, archived: e.target.checked })} /> Archived (no longer offered for new tasks)</label>}
            {error && <p className="error">{error}</p>}
          </div>
        </Modal>
      )}
    </>
  );
}

export default function Teams() {
  const { to } = useClinic();
  const { data, error, reload } = useClinicData('/tasks/teams');
  const [tab, setTab] = useState('teams');
  const [message, setMessage] = useState('');
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const tabs = [['teams', 'Teams'], data.canManage && ['departments', 'Departments'], data.canManage && ['people', 'People'], data.canManage && ['categories', 'Task categories']].filter(Boolean);
  return (
    <div className="page desk-page tasks-page">
      <div className="page-head">
        <div>
          <p className="breadcrumbs"><Link to={to('tasks')}>Tasks</Link></p>
          <h1>Teams & departments</h1>
          <p className="sub">{data.canManage ? 'How the clinic is organised: who leads whom, and in which department.' : 'Who is on your teams.'} Who may give tasks is set per role in Staff & roles.</p>
        </div>
      </div>
      {message && <div className="alert success mb-12" role="status">{message}</div>}
      <section className="card desk-card">
        {tabs.length > 1 && (
          <div className="tabs" role="tablist" aria-label="Teams and departments">
            {tabs.map(([k, l]) => <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => { setMessage(''); setTab(k); }}>{l}</button>)}
          </div>
        )}
        {tab === 'teams' && <TeamsTab page={data} reload={reload} setMessage={setMessage} />}
        {tab === 'departments' && <DepartmentsTab page={data} reload={reload} setMessage={setMessage} />}
        {tab === 'people' && (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th scope="col">Person</th><th scope="col">Department</th><th scope="col">Job title</th><th scope="col"><span className="sr-only">Save</span></th></tr></thead>
              <tbody>{data.people.map((p) => <PersonRow key={`${p.id}${p.departmentId}${p.jobTitle}`} p={p} page={data} onSaved={reload} />)}</tbody>
            </table>
          </div>
        )}
        {tab === 'categories' && <CategoriesTab page={data} reload={reload} setMessage={setMessage} />}
      </section>
    </div>
  );
}
