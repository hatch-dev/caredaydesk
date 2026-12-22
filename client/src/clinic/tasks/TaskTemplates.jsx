// Task templates: a task set up once (what, category, priority, medication, instructions, length, reminder) and
// picked in "Assign task". Anyone who gives tasks makes them; who made one, or a setup role, changes it.
import { useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { Drawer, PRIORITY_LABEL } from './taskKit.jsx';

const blank = { name: '', title: '', instructions: '', categoryId: '', priority: 'medium', medication: { name: '', dose: '', route: '', frequency: '' }, durationMin: '', remindMin: '' };

function TemplateForm({ template, options, onClose, onDone }) {
  const { api } = useClinic();
  const [f, setF] = useState(() => (template ? { ...blank, ...template, categoryId: template.categoryId ?? '', medication: template.medication ?? blank.medication, durationMin: template.durationMin ?? '', remindMin: template.remindMin ?? '' } : blank));
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); setErrors((e) => ({ ...e, [k]: undefined })); };
  const setMed = (k, v) => setF((x) => ({ ...x, medication: { ...x.medication, [k]: v } }));
  const medication = !!options.categories.find((c) => c.id === f.categoryId)?.medication;
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFailure(null);
    const body = {
      name: f.name, title: f.title, instructions: f.instructions, categoryId: f.categoryId || null, priority: f.priority,
      medication: medication ? f.medication : null, durationMin: f.durationMin ? Number(f.durationMin) : null, remindMin: f.remindMin === '' ? null : Number(f.remindMin),
    };
    try {
      await api(template ? `/tasks/templates/${template.id}` : '/tasks/templates', { method: template ? 'PUT' : 'POST', body });
      await onDone(template ? 'Template saved.' : 'Template added.');
    } catch (err) {
      if (Object.keys(err.fields ?? {}).length) setErrors(Object.fromEntries(Object.entries(err.fields).map(([k, v]) => [k.replace(/^medication\./, 'med.'), v])));
      else setFailure(err);
      setBusy(false);
    }
  };
  const err = (k) => errors[k] && <span className="error">{errors[k]}</span>;
  return (
    <Drawer title={template ? 'Edit template' : 'New template'} onClose={onClose} footer={
      <>
        <span className="drawer-foot-gap" />
        <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="submit" form="template-form" className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save template'}</button>
      </>
    }>
      <form id="template-form" className="task-form" onSubmit={save} noValidate>
        <div className="field">
          <label htmlFor="tpl-name">Template name <span className="req" aria-hidden="true">*</span></label>
          <input id="tpl-name" className="input" maxLength={60} placeholder="e.g. Post-extraction care" value={f.name} onChange={(e) => set('name', e.target.value)} aria-invalid={!!errors.name} />
          {err('name')}
        </div>
        <div className="field">
          <label htmlFor="tpl-title">Task title <span className="req" aria-hidden="true">*</span></label>
          <input id="tpl-title" className="input" maxLength={120} value={f.title} onChange={(e) => set('title', e.target.value)} aria-invalid={!!errors.title} />
          {err('title')}
        </div>
        <div className="task-row2">
          <div className="field">
            <label htmlFor="tpl-category">Category</label>
            <select id="tpl-category" className="input" value={f.categoryId} onChange={(e) => set('categoryId', e.target.value)} aria-invalid={!!errors.categoryId}>
              <option value="">None</option>
              {options.categories.map((c) => <option key={c.id} value={c.id} disabled={c.medication && !options.canGiveMedication}>{c.name}</option>)}
            </select>
            {err('categoryId')}
          </div>
          <div className="field">
            <label htmlFor="tpl-priority">Priority</label>
            <select id="tpl-priority" className="input" value={f.priority} onChange={(e) => set('priority', e.target.value)}>
              {Object.entries(PRIORITY_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
        </div>
        {medication && (
          <fieldset className="task-med">
            <legend><Icon name="clipboard" size={15} /> Medication</legend>
            <div className="task-row2">
              <div className="field"><label htmlFor="tm-name">Medicine *</label><input id="tm-name" className="input" value={f.medication.name} onChange={(e) => setMed('name', e.target.value)} />{err('med.name')}</div>
              <div className="field"><label htmlFor="tm-dose">Dose *</label><input id="tm-dose" className="input" value={f.medication.dose} onChange={(e) => setMed('dose', e.target.value)} />{err('med.dose')}</div>
              <div className="field">
                <label htmlFor="tm-route">Route *</label>
                <select id="tm-route" className="input" value={f.medication.route} onChange={(e) => setMed('route', e.target.value)}>
                  <option value="">Choose…</option>
                  {options.routes.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
                {err('med.route')}
              </div>
              <div className="field"><label htmlFor="tm-freq">Frequency</label><input id="tm-freq" className="input" value={f.medication.frequency} onChange={(e) => setMed('frequency', e.target.value)} /></div>
            </div>
          </fieldset>
        )}
        <div className="field">
          <label htmlFor="tpl-instructions">Instructions</label>
          <textarea id="tpl-instructions" className="input" rows={4} maxLength={2000} value={f.instructions} onChange={(e) => set('instructions', e.target.value)} />
        </div>
        <div className="task-row2">
          <div className="field">
            <label htmlFor="tpl-length">Takes</label>
            <select id="tpl-length" className="input" value={f.durationMin} onChange={(e) => set('durationMin', e.target.value)}>
              <option value="">Not set</option>
              {[15, 30, 45, 60, 90, 120].map((m) => <option key={m} value={m}>{m} minutes</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="tpl-remind">Reminder</label>
            <select id="tpl-remind" className="input" value={f.remindMin} onChange={(e) => set('remindMin', e.target.value)}>
              <option value="">None</option>
              {options.reminders.map((m) => <option key={m} value={m}>{m === 0 ? 'At the time' : m < 60 ? `${m} minutes before` : m === 1440 ? '1 day before' : `${m / 60} hour${m > 60 ? 's' : ''} before`}</option>)}
            </select>
          </div>
        </div>
        {failure && <ErrorBox error={failure} />}
      </form>
    </Drawer>
  );
}

export default function TaskTemplates() {
  const { api, to } = useClinic();
  const options = useClinicData('/tasks/options');
  const { data, error, reload } = useClinicData('/tasks/templates');
  const [editing, setEditing] = useState(null);
  const [removing, setRemoving] = useState(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  if (error || options.error) return <div className="page"><ErrorBox error={error ?? options.error} onRetry={reload} /></div>;
  if (!data || !options.data) return <Loading />;
  const done = async (m) => { setEditing(null); setRemoving(null); setMessage(m); await reload(); };
  return (
    <div className="page desk-page tasks-page">
      <div className="page-head">
        <div>
          <p className="breadcrumbs"><Link to={to('tasks')}>Tasks</Link></p>
          <h1>Task templates</h1>
          <p className="sub">Tasks you give often, set up once. Pick one in “Assign task”.</p>
        </div>
        <div className="head-actions"><button type="button" className="btn primary" onClick={() => setEditing({})}><Icon name="plus" size={16} /> New template</button></div>
      </div>
      {message && <div className="alert success mb-12" role="status">{message}</div>}
      <section className="card desk-card">
        {data.templates.length === 0 ? <p className="empty">No templates yet.</p> : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th scope="col">Template</th><th scope="col">Task</th><th scope="col">Category</th><th scope="col">Priority</th><th scope="col">Made by</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {data.templates.map((t) => (
                  <tr key={t.id}>
                    <td><b>{t.name}</b></td>
                    <td>{t.title}{t.medication && <span className="task-sub">{t.medication.name} {t.medication.dose} · {t.medication.route}</span>}</td>
                    <td>{t.category ?? '—'}</td>
                    <td>{PRIORITY_LABEL[t.priority]}</td>
                    <td>{t.creator ?? '—'}</td>
                    <td className="num task-row-actions">
                      {t.can.edit && <button type="button" className="btn sm" onClick={() => setEditing(t)}>Edit</button>}
                      {t.can.edit && <button type="button" className="btn sm ghost danger-text" onClick={() => setRemoving(t)}>Remove</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {editing && <TemplateForm template={editing.id ? editing : null} options={options.data} onClose={() => setEditing(null)} onDone={done} />}
      {removing && (
        <Modal title="Remove this template?" onClose={() => setRemoving(null)} actions={
          <>
            <button type="button" className="btn" onClick={() => setRemoving(null)} disabled={busy}>Keep it</button>
            <button type="button" className="btn danger-solid" disabled={busy} onClick={async () => { setBusy(true); try { await api(`/tasks/templates/${removing.id}`, { method: 'DELETE' }); await done('Template removed.'); } finally { setBusy(false); } }}>Remove</button>
          </>
        }>
          <p><b>{removing.name}</b>. Tasks already given from it don’t change.</p>
        </Modal>
      )}
    </div>
  );
}
