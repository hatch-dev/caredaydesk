// Shared pieces of the task screens: the side panel, the "Assign task" form (new, edit, bulk, recurring), the task's
// own panel (details, patient, medication, files, history and what the person can do next), badges and formats.
// See server/src/services/tasks.js for the rules.
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { BASE } from '../../api.js';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { addDays, longDate, patientLine, usePatientSearch } from '../desk/deskKit.jsx';

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const initialsOf = (name = '') => name.replace(/^(Dr\.?|Mr\.?|Mrs\.?|Ms\.?)\s+/i, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
const shortDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
export const dayLabel = (iso, today) => (iso === today ? 'Today' : iso === addDays(today, 1) ? 'Tomorrow' : iso === addDays(today, -1) ? 'Yesterday' : shortDate(iso));
/** "Today, 10:00", "24 Dec" (by the end of the day) or "No due time". */
export const dueText = (t, today) => (!t.dueDate ? 'No due time' : t.dueTime ? `${dayLabel(t.dueDate, today)}, ${t.dueTime}` : `${dayLabel(t.dueDate, today)} (by end of day)`);
export const stamp = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const PRIORITY_LABEL = { low: 'Low', medium: 'Medium', high: 'High' };
const STATUS_TONE = { open: 'warn', in_progress: 'info', done: 'ok', not_done: 'error', cancelled: 'muted' };
const REMIND_LABEL = { 0: 'At the time', 15: '15 minutes before', 30: '30 minutes before', 60: '1 hour before', 120: '2 hours before', 1440: '1 day before' };
const LENGTHS = [15, 30, 45, 60, 90, 120];
const WEEKDAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [7, 'Sun']];

export function StatusBadge({ task }) {
  return (
    <span className="task-status">
      <span className={`badge ${STATUS_TONE[task.status]}`}>{task.statusLabel}</span>
      {task.overdue && <span className="badge error">Overdue</span>}
    </span>
  );
}
export function PriorityTag({ priority }) {
  return <span className={`task-priority ${priority}`}><Icon name="alert" size={13} /> {PRIORITY_LABEL[priority]}</span>;
}
export function Person({ name, sub }) {
  return (
    <span className="task-person">
      <span className="avatar sm" aria-hidden="true">{initialsOf(name)}</span>
      <span><b>{name}</b>{sub && <small>{sub}</small>}</span>
    </span>
  );
}
/** A line under the task's title: the medicine and dose, or the first line of the instructions. */
export const taskSub = (t) => (t.medication ? [`${t.medication.name} ${t.medication.dose}`, t.medication.route].filter(Boolean).join(' · ') : (t.instructions || '').split('\n')[0]);

// ---------------------------------------------------------------- the side panel
const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** A panel on the right (full screen on phones) with a title, a scrolling body and fixed actions at the foot. */
export function Drawer({ title, onClose, children, footer, wide = false }) {
  const box = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const before = document.activeElement;
    box.current?.focus({ preventScroll: true });
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape') { closeRef.current?.(); return; }
      if (e.key !== 'Tab' || !box.current) return;
      const items = [...box.current.querySelectorAll(FOCUSABLE)].filter((x) => x.offsetParent !== null);
      if (!items.length) return;
      if (e.shiftKey && (document.activeElement === items[0] || document.activeElement === box.current)) { e.preventDefault(); items.at(-1).focus(); }
      else if (!e.shiftKey && document.activeElement === items.at(-1)) { e.preventDefault(); items[0].focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = overflow;
      if (before instanceof HTMLElement && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, []);
  return (
    <div className="drawer-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <aside className={`drawer${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={box} tabIndex={-1}>
        <header className="drawer-head">
          <h2>{title}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="close" size={20} /></button>
        </header>
        <div className="drawer-body">{children}</div>
        {footer && <footer className="drawer-foot">{footer}</footer>}
      </aside>
    </div>
  );
}

// ---------------------------------------------------------------- the patient picker
function PatientPicker({ value, onChange, error, required }) {
  const [q, setQ] = useState('');
  const found = usePatientSearch(value ? '' : q);
  return (
    <div className="field patient-picker">
      <label htmlFor="task-patient">Patient {required ? <span className="req" aria-hidden="true">*</span> : <span className="muted">(optional)</span>}</label>
      {value ? (
        <div className="picked">
          <span><Icon name="user" size={15} /> {value.patientNo ? `${value.patientNo} – ` : ''}{value.name}</span>
          <button type="button" className="linklike small" onClick={() => { onChange(null); setQ(''); }}>Change</button>
        </div>
      ) : (
        <>
          <input id="task-patient" className="input" placeholder="Name, mobile or patient ID" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} aria-invalid={!!error} />
          {q.trim().length >= 2 && !found.busy && found.q === q.trim() && (
            <ul className="picker-results">
              {found.patients.length === 0 && <li className="muted">No patients match.</li>}
              {found.patients.slice(0, 8).map((p) => (
                <li key={p.id}><button type="button" onClick={() => onChange(p)}>{p.name} <span>{patientLine(p)}</span></button></li>
              ))}
            </ul>
          )}
        </>
      )}
      {error && <span className="error">{error}</span>}
    </div>
  );
}

// ---------------------------------------------------------------- the "Assign task" form
const blankMed = { name: '', dose: '', route: '', frequency: '' };

function startState({ task, schedule, preset, options }) {
  const today = options.today;
  if (task) {
    return {
      assignees: [task.assignedTo.id], title: task.title, instructions: task.instructions, categoryId: task.category?.id ?? '', priority: task.priority,
      medication: task.medication ?? blankMed, durationMin: task.durationMin ?? '', remindMin: task.remindMin ?? '', mode: 'once',
      date: task.dueDate ?? '', time: task.dueTime ?? '', deadlineDate: task.deadlineDate ?? '', deadlineTime: task.deadlineTime ?? '', slots: [], notify: true,
      freq: 'daily', weekdays: [], monthDay: '', everyDays: '', times: [''], startsOn: today, endsOn: '',
    };
  }
  if (schedule) {
    return {
      assignees: [schedule.assignedTo.id], title: schedule.title, instructions: schedule.instructions, categoryId: schedule.category?.id ?? '', priority: schedule.priority,
      medication: schedule.medication ?? blankMed, durationMin: schedule.durationMin ?? '', remindMin: schedule.remindMin ?? '', mode: 'recurring',
      freq: schedule.freq, weekdays: schedule.weekdays ?? [], monthDay: schedule.monthDay ?? '', everyDays: schedule.everyDays ?? '', times: schedule.times?.length ? schedule.times : [''],
      startsOn: schedule.startsOn, endsOn: schedule.endsOn ?? '', date: '', time: '', deadlineDate: '', deadlineTime: '', slots: [], notify: true,
    };
  }
  const single = options.assignees.length === 1 ? [options.assignees[0].id] : [];
  return {
    assignees: preset?.assignees ?? single, title: '', instructions: '', categoryId: '', priority: 'medium', medication: blankMed, durationMin: '', remindMin: '',
    mode: 'once', date: today, time: '', deadlineDate: '', deadlineTime: '', slots: [{ date: today, time: '' }], notify: true,
    freq: 'daily', weekdays: [], monthDay: '', everyDays: '', times: [''], startsOn: today, endsOn: '',
  };
}

/** Turns the server's field keys ("schedule.date", "medication.name") into the form's. */
const fieldKey = (k) => ({ 'schedule.date': 'date', 'schedule.slots': 'slots', 'deadline.date': 'deadline', assignedTo: 'assignees' }[k] ?? k.replace(/^schedule\./, '').replace(/^medication\./, 'med.').replace(/\.\d+.*$/, ''));

/**
 * New task(s), a bulk assignment (several people, one task each), or changes to a task (`task`) or a repeating
 * schedule (`schedule`). Files picked here are added to each task made (or to the schedule).
 */
export function TaskForm({ options, task, schedule, preset, bulk = false, onClose, onDone }) {
  const { api } = useClinic();
  const [f, setF] = useState(() => startState({ task, schedule, preset, options }));
  const [patient, setPatient] = useState(task?.patient ?? schedule?.patient ?? preset?.patient ?? null);
  const [files, setFiles] = useState([]);
  const [errors, setErrors] = useState({});
  const [warnings, setWarnings] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const editing = !!(task || schedule);
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); setErrors((e) => ({ ...e, [k]: undefined })); setWarnings(null); };
  const setMed = (k, v) => { setF((x) => ({ ...x, medication: { ...x.medication, [k]: v } })); setErrors((e) => ({ ...e, [`med.${k}`]: undefined })); };
  const category = options.categories.find((c) => c.id === f.categoryId) ?? (task?.category?.id === f.categoryId ? task.category : null);
  const medication = !!category?.medication;
  const people = options.assignees;
  const multi = bulk && !editing;

  const applyTemplate = (id) => {
    const t = options.templates.find((x) => x.id === id);
    if (!t) return;
    setF((x) => ({
      ...x, title: t.title, instructions: t.instructions, categoryId: t.categoryId ?? '', priority: t.priority, medication: t.medication ?? blankMed,
      durationMin: t.durationMin ?? '', remindMin: t.remindMin ?? '',
    }));
    setErrors({});
  };

  const body = (confirm) => {
    const common = {
      title: f.title, instructions: f.instructions, categoryId: f.categoryId || null, priority: f.priority, patientId: patient?.id ?? null,
      medication: medication ? f.medication : null, durationMin: f.durationMin ? Number(f.durationMin) : null, remindMin: f.remindMin === '' ? null : Number(f.remindMin),
      notify: f.notify, confirm,
    };
    const rule = {
      freq: f.freq, weekdays: f.weekdays, monthDay: f.monthDay ? Number(f.monthDay) : null, everyDays: f.everyDays ? Number(f.everyDays) : null,
      times: f.times.filter(Boolean), startsOn: f.startsOn, endsOn: f.endsOn || null,
    };
    const deadline = f.deadlineDate ? { date: f.deadlineDate, time: f.deadlineTime || null } : null;
    if (task) return { ...common, assignedTo: f.assignees[0], date: f.date || null, time: f.date ? f.time || null : null, deadline };
    if (schedule) return { ...common, assignedTo: f.assignees[0], schedule: rule };
    const sched = f.mode === 'once' ? { type: 'once', date: f.date || null, time: f.date ? f.time || null : null }
      : f.mode === 'custom' ? { type: 'custom', slots: f.slots.filter((s) => s.date).map((s) => ({ date: s.date, time: s.time || null })) }
        : { type: 'recurring', ...rule };
    return { ...common, assignees: f.assignees, schedule: sched, deadline: f.mode === 'recurring' ? null : deadline };
  };

  const upload = async (path) => {
    for (const file of files) {
      const fd = new FormData();
      fd.append('file', file);
      await api(path, { method: 'POST', form: fd });
    }
  };

  const submit = async (e, confirm = false) => {
    e?.preventDefault();
    setBusy(true);
    setFailure(null);
    try {
      let msg;
      if (task) {
        const r = await api(`/tasks/${task.id}`, { method: 'PUT', body: body(confirm) });
        msg = r.changed.length ? 'Task saved.' : 'Nothing changed.';
      } else if (schedule) {
        const r = await api(`/tasks/schedules/${schedule.id}`, { method: 'PUT', body: body(confirm) });
        msg = `Schedule saved. ${r.made ? `${plural(r.made, 'task')} made from the new rule.` : ''}`.trim();
      } else {
        const r = await api('/tasks', { method: 'POST', body: body(confirm) });
        if (files.length) {
          if (r.recurring) for (const id of r.schedules) await upload(`/tasks/schedules/${id}/files`);
          else for (const t of r.tasks) await upload(`/tasks/${t.id}/files`);
        }
        msg = r.recurring
          ? `Repeating task set up for ${r.to}${r.created ? `: ${plural(r.created, 'task')} in the next two weeks` : ''}.`
          : `${r.created === 1 ? 'Task' : plural(r.created, 'task')} assigned to ${r.to}.`;
      }
      await onDone(msg);
    } catch (err) {
      if (err.code === 'CONFLICTS') setWarnings(err.data?.warnings ?? []);
      else if (Object.keys(err.fields ?? {}).length) setErrors(Object.fromEntries(Object.entries(err.fields).map(([k, v]) => [fieldKey(k), v])));
      else setFailure(err);
    } finally {
      setBusy(false);
    }
  };

  const err = (k) => errors[k] && <span className="error">{errors[k]}</span>;
  const title = task ? 'Edit task' : schedule ? 'Edit repeating task' : multi ? 'Bulk assign' : 'Assign task';
  const count = multi ? f.assignees.length : 1;
  return (
    <Drawer
      title={title}
      onClose={onClose}
      footer={
        <>
          {!editing && (
            <label className="inline-check">
              <input type="checkbox" checked={f.notify} onChange={(e) => set('notify', e.target.checked)} /> Notify {count > 1 ? 'assignees' : 'assignee'}
            </label>
          )}
          <span className="drawer-foot-gap" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" form="task-form" className="btn primary" disabled={busy}>
            {busy ? 'Saving…' : editing ? 'Save' : count > 1 ? `Assign to ${count} people` : 'Assign task'}
          </button>
        </>
      }
    >
      <form id="task-form" className="task-form" onSubmit={submit} noValidate>
        {!editing && options.templates.length > 0 && (
          <div className="field">
            <label htmlFor="task-template">Start from a template <span className="muted">(optional)</span></label>
            <select id="task-template" className="input" defaultValue="" onChange={(e) => applyTemplate(e.target.value)}>
              <option value="">Choose…</option>
              {options.templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </div>
        )}

        {multi ? (
          <fieldset className="field">
            <legend>Assign to <span className="req" aria-hidden="true">*</span></legend>
            <div className="task-people">
              {people.map((a) => (
                <label key={a.id} className={`inline-check${medication && !a.clinical ? ' disabled' : ''}`}>
                  <input
                    type="checkbox"
                    disabled={medication && !a.clinical}
                    checked={f.assignees.includes(a.id)}
                    onChange={(e) => set('assignees', e.target.checked ? [...f.assignees, a.id] : f.assignees.filter((x) => x !== a.id))}
                  />
                  {a.me ? `Me (${a.name})` : a.name}<span className="muted small"> · {a.jobTitle || a.role}</span>
                </label>
              ))}
            </div>
            {err('assignees')}
          </fieldset>
        ) : (
          <div className="field">
            <label htmlFor="task-to">Assign to <span className="req" aria-hidden="true">*</span></label>
            <select id="task-to" className="input" value={f.assignees[0] ?? ''} onChange={(e) => set('assignees', e.target.value ? [e.target.value] : [])} aria-invalid={!!errors.assignees}>
              <option value="">Choose…</option>
              {people.map((a) => (
                <option key={a.id} value={a.id} disabled={medication && !a.clinical}>
                  {a.me ? `Me (${a.name})` : `${a.name} (${a.jobTitle || a.role})`}{a.invited ? ' · invite not accepted' : ''}{medication && !a.clinical ? ' · not clinical' : ''}
                </option>
              ))}
              {task && !people.some((a) => a.id === task.assignedTo.id) && <option value={task.assignedTo.id}>{task.assignedTo.name}</option>}
            </select>
            {err('assignees')}
          </div>
        )}

        {options.canPickPatient && <PatientPicker value={patient} onChange={(p) => { setPatient(p); setErrors((x) => ({ ...x, patientId: undefined })); }} error={errors.patientId} required={medication} />}

        <div className="field">
          <label htmlFor="task-title">Task title <span className="req" aria-hidden="true">*</span></label>
          <input id="task-title" className="input" maxLength={120} placeholder="e.g. Give Paracetamol 500 mg" value={f.title} onChange={(e) => set('title', e.target.value)} aria-invalid={!!errors.title} />
          {err('title')}
        </div>

        <div className="task-row2">
          <div className="field">
            <label htmlFor="task-category">Category</label>
            <select id="task-category" className="input" value={f.categoryId} onChange={(e) => set('categoryId', e.target.value)} aria-invalid={!!errors.categoryId}>
              <option value="">None</option>
              {options.categories.map((c) => <option key={c.id} value={c.id} disabled={c.medication && !options.canGiveMedication}>{c.name}{c.department ? ` (${c.department})` : ''}</option>)}
            </select>
            {err('categoryId')}
          </div>
          <div className="field">
            <label htmlFor="task-priority">Priority</label>
            <select id="task-priority" className={`input priority-${f.priority}`} value={f.priority} onChange={(e) => set('priority', e.target.value)}>
              {Object.entries(PRIORITY_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
        </div>

        {medication && (
          <fieldset className="task-med">
            <legend><Icon name="clipboard" size={15} /> Medication</legend>
            <p className="muted small">Give only as ordered. A missed or refused dose is recorded with its reason.</p>
            <div className="task-row2">
              <div className="field">
                <label htmlFor="med-name">Medicine <span className="req" aria-hidden="true">*</span></label>
                <input id="med-name" className="input" maxLength={80} placeholder="e.g. Paracetamol" value={f.medication.name} onChange={(e) => setMed('name', e.target.value)} aria-invalid={!!errors['med.name']} />
                {err('med.name')}
              </div>
              <div className="field">
                <label htmlFor="med-dose">Dose <span className="req" aria-hidden="true">*</span></label>
                <input id="med-dose" className="input" maxLength={40} placeholder="e.g. 500 mg" value={f.medication.dose} onChange={(e) => setMed('dose', e.target.value)} aria-invalid={!!errors['med.dose']} />
                {err('med.dose')}
              </div>
              <div className="field">
                <label htmlFor="med-route">Route <span className="req" aria-hidden="true">*</span></label>
                <select id="med-route" className="input" value={f.medication.route} onChange={(e) => setMed('route', e.target.value)} aria-invalid={!!errors['med.route']}>
                  <option value="">Choose…</option>
                  {options.routes.map((r) => <option key={r} value={r}>{r}</option>)}
                </select>
                {err('med.route')}
              </div>
              <div className="field">
                <label htmlFor="med-frequency">Frequency</label>
                <input id="med-frequency" className="input" maxLength={60} placeholder="e.g. Three times a day" value={f.medication.frequency} onChange={(e) => setMed('frequency', e.target.value)} />
              </div>
            </div>
          </fieldset>
        )}

        <div className="field">
          <label htmlFor="task-instructions">Instructions</label>
          <textarea id="task-instructions" className="input" rows={3} maxLength={2000} placeholder="How to do it, what to check or report back" value={f.instructions} onChange={(e) => set('instructions', e.target.value)} />
          {err('instructions')}
        </div>

        <fieldset className="field">
          <legend>Schedule</legend>
          {!editing && (
            <div className="task-modes" role="radiogroup" aria-label="Schedule">
              {[['once', 'One time'], ['recurring', 'Recurring'], ['custom', 'Custom']].map(([k, l]) => (
                <label key={k} className="inline-check"><input type="radio" name="task-mode" checked={f.mode === k} onChange={() => set('mode', k)} /> {l}</label>
              ))}
            </div>
          )}

          {(f.mode === 'once' || task) && (
            <div className="task-row2 mt-8">
              <div className="field">
                <label htmlFor="task-date">Date</label>
                <input id="task-date" type="date" className="input" min={task ? undefined : options.today} value={f.date} onChange={(e) => set('date', e.target.value)} aria-invalid={!!errors.date} />
                {err('date')}
              </div>
              <div className="field">
                <label htmlFor="task-time">Time</label>
                <input id="task-time" type="time" className="input" step={300} value={f.time} disabled={!f.date} onChange={(e) => set('time', e.target.value)} />
              </div>
            </div>
          )}

          {f.mode === 'custom' && !task && (
            <div className="task-slots mt-8">
              {f.slots.map((s, i) => (
                <div key={i} className="task-slot">
                  <input type="date" className="input" aria-label={`Date ${i + 1}`} min={options.today} value={s.date} onChange={(e) => set('slots', f.slots.map((x, j) => (j === i ? { ...x, date: e.target.value } : x)))} />
                  <input type="time" className="input" aria-label={`Time ${i + 1}`} step={300} value={s.time} onChange={(e) => set('slots', f.slots.map((x, j) => (j === i ? { ...x, time: e.target.value } : x)))} />
                  {f.slots.length > 1 && <button type="button" className="btn sm ghost icon-only" aria-label={`Remove date ${i + 1}`} onClick={() => set('slots', f.slots.filter((_, j) => j !== i))}><Icon name="close" size={16} /></button>}
                </div>
              ))}
              <button type="button" className="btn sm" onClick={() => set('slots', [...f.slots, { date: f.slots.at(-1)?.date || options.today, time: '' }])}>Add a date and time</button>
              {err('slots') || err('date')}
            </div>
          )}

          {(f.mode === 'recurring' || schedule) && (
            <div className="task-rule mt-8">
              <div className="task-row2">
                <div className="field">
                  <label htmlFor="rule-freq">Repeats</label>
                  <select id="rule-freq" className="input" value={f.freq} onChange={(e) => set('freq', e.target.value)}>
                    <option value="daily">Every day</option>
                    <option value="weekly">On days of the week</option>
                    <option value="monthly">Once a month</option>
                    <option value="interval">Every few days</option>
                  </select>
                </div>
                {f.freq === 'monthly' && (
                  <div className="field">
                    <label htmlFor="rule-day">On day</label>
                    <input id="rule-day" type="number" min={1} max={31} className="input" value={f.monthDay} onChange={(e) => set('monthDay', e.target.value)} aria-invalid={!!errors.monthDay} />
                    {err('monthDay')}
                  </div>
                )}
                {f.freq === 'interval' && (
                  <div className="field">
                    <label htmlFor="rule-every">Every (days)</label>
                    <input id="rule-every" type="number" min={2} max={365} className="input" value={f.everyDays} onChange={(e) => set('everyDays', e.target.value)} aria-invalid={!!errors.everyDays} />
                    {err('everyDays')}
                  </div>
                )}
              </div>
              {f.freq === 'weekly' && (
                <div className="field">
                  <span className="field-legend">On</span>
                  <div className="task-weekdays" role="group" aria-label="Days of the week">
                    {WEEKDAYS.map(([n, l]) => (
                      <button key={n} type="button" className={f.weekdays.includes(n) ? 'on' : ''} aria-pressed={f.weekdays.includes(n)} onClick={() => set('weekdays', f.weekdays.includes(n) ? f.weekdays.filter((x) => x !== n) : [...f.weekdays, n])}>{l}</button>
                    ))}
                  </div>
                  {err('weekdays')}
                </div>
              )}
              <div className="field">
                <span className="field-legend">At</span>
                <div className="task-times">
                  {f.times.map((t, i) => (
                    <span key={i} className="task-time">
                      <input type="time" className="input" step={300} aria-label={`Time ${i + 1}`} value={t} onChange={(e) => set('times', f.times.map((x, j) => (j === i ? e.target.value : x)))} />
                      {f.times.length > 1 && <button type="button" className="btn sm ghost icon-only" aria-label={`Remove time ${i + 1}`} onClick={() => set('times', f.times.filter((_, j) => j !== i))}><Icon name="close" size={16} /></button>}
                    </span>
                  ))}
                  {f.times.length < 12 && <button type="button" className="btn sm" onClick={() => set('times', [...f.times, ''])}>Add a time</button>}
                </div>
                <span className="hint">No time: due by the end of each day.</span>
                {err('times')}
              </div>
              <div className="task-row2">
                <div className="field">
                  <label htmlFor="rule-start">Starts</label>
                  <input id="rule-start" type="date" className="input" min={schedule ? undefined : options.today} value={f.startsOn} onChange={(e) => set('startsOn', e.target.value)} aria-invalid={!!errors.startsOn} />
                  {err('startsOn')}
                </div>
                <div className="field">
                  <label htmlFor="rule-end">Ends <span className="muted">(optional)</span></label>
                  <input id="rule-end" type="date" className="input" min={f.startsOn} value={f.endsOn} onChange={(e) => set('endsOn', e.target.value)} aria-invalid={!!errors.endsOn} />
                  {err('endsOn')}
                </div>
              </div>
            </div>
          )}
        </fieldset>

        {f.mode !== 'recurring' && !schedule && (
          <div className="task-row2">
            <div className="field">
              <label htmlFor="task-deadline">Deadline <span className="muted">(optional)</span></label>
              <input id="task-deadline" type="date" className="input" min={options.today} value={f.deadlineDate} onChange={(e) => set('deadlineDate', e.target.value)} aria-invalid={!!errors.deadline} />
              {err('deadline')}
            </div>
            <div className="field">
              <label htmlFor="task-deadline-time">By</label>
              <input id="task-deadline-time" type="time" className="input" step={300} value={f.deadlineTime} disabled={!f.deadlineDate} onChange={(e) => set('deadlineTime', e.target.value)} />
            </div>
          </div>
        )}

        <div className="task-row2">
          <div className="field">
            <label htmlFor="task-length">Takes</label>
            <select id="task-length" className="input" value={f.durationMin} onChange={(e) => set('durationMin', e.target.value)}>
              <option value="">Not set</option>
              {LENGTHS.map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="task-remind">Reminder</label>
            <select id="task-remind" className="input" value={f.remindMin} onChange={(e) => set('remindMin', e.target.value)}>
              <option value="">None</option>
              {options.reminders.map((m) => <option key={m} value={m}>{REMIND_LABEL[m]}</option>)}
            </select>
          </div>
        </div>

        {!editing && (
          <div className="field">
            <label htmlFor="task-files">Attachments <span className="muted">(optional: PDF, JPG, PNG or WebP)</span></label>
            <input id="task-files" type="file" multiple accept="application/pdf,image/jpeg,image/png,image/webp" className="input file-input" onChange={(e) => setFiles([...e.target.files].slice(0, 5))} />
            {files.length > 0 && <span className="hint">{files.map((x) => x.name).join(', ')}</span>}
          </div>
        )}

        {warnings && (
          <div className="alert warn" role="alert">
            <b>Check before you assign:</b>
            <ul>{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
            <button type="button" className="btn sm primary mt-8" disabled={busy} onClick={(e) => submit(e, true)}>{editing ? 'Save anyway' : 'Assign anyway'}</button>
          </div>
        )}
        {failure && <ErrorBox error={failure} />}
      </form>
    </Drawer>
  );
}

// ---------------------------------------------------------------- one task's panel
/**
 * A task: what, who, when, the patient and medication, files and history, and what the viewer may do with it.
 * `mode`: open straight on "done" or "not_done". `onEdit(task)` opens the form; `onChanged(message)` after a change.
 */
export function TaskPanel({ id, mode: startMode = null, onClose, onEdit, onChanged }) {
  const { api, to, slug } = useClinic();
  const { data, error, reload } = useClinicData(`/tasks/${id}`);
  const [mode, setMode] = useState(startMode); // done | not_done | cancel | null
  const [note, setNote] = useState('');
  const [later, setLater] = useState(false);
  const [file, setFile] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const act = async (fn, message) => {
    setBusy(true);
    setFailure(null);
    try {
      await fn();
      setMode(null);
      setNote('');
      setFile(null);
      setMsg(message);
      await reload();
      onChanged?.(message);
    } catch (err) {
      setFailure(err);
    } finally {
      setBusy(false);
    }
  };
  const status = (s, message) => act(async () => {
    await api(`/tasks/${id}/status`, { method: 'POST', body: { status: s, note } });
    if (file && s === 'done') {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('purpose', 'result');
      await api(`/tasks/${id}/files`, { method: 'POST', form: fd });
    }
  }, message);

  if (error) return <Drawer title="Task" onClose={onClose}><ErrorBox error={error} onRetry={reload} /></Drawer>;
  if (!data) return <Drawer title="Task" onClose={onClose}><Loading /></Drawer>;
  const { task: t, patient, schedule, files, history } = data;
  const fileUrl = (f) => `${BASE}/api/clinic/${slug}/tasks/${t.id}/files/${f.id}`;

  const footer = mode ? (
    <>
      <span className="drawer-foot-gap" />
      <button type="button" className="btn" onClick={() => { setMode(null); setFailure(null); }} disabled={busy}>Back</button>
      {mode === 'done' && <button type="button" className="btn primary" disabled={busy} onClick={() => status('done', 'Marked completed.')}>{busy ? 'Saving…' : 'Mark completed'}</button>}
      {mode === 'not_done' && <button type="button" className="btn danger-solid" disabled={busy} onClick={() => status('not_done', 'Recorded as couldn’t do.')}>{busy ? 'Saving…' : 'Record it'}</button>}
      {mode === 'cancel' && (
        <button type="button" className="btn danger-solid" disabled={busy} onClick={() => act(() => api(`/tasks/${id}/cancel`, { method: 'POST', body: { later } }), 'Task cancelled.')}>
          {busy ? 'Cancelling…' : 'Cancel task'}
        </button>
      )}
    </>
  ) : (
    <>
      {t.can.cancel && <button type="button" className="btn ghost danger-text" onClick={() => setMode('cancel')}>Cancel task</button>}
      {t.can.edit && <button type="button" className="btn" onClick={() => onEdit(t)}>Edit</button>}
      <span className="drawer-foot-gap" />
      {t.status === 'in_progress' && t.can.reopen && <button type="button" className="btn" disabled={busy} onClick={() => status('open', 'Back to pending.')}>Back to pending</button>}
      {['done', 'not_done'].includes(t.status) && t.can.reopen && <button type="button" className="btn" disabled={busy} onClick={() => status('open', 'Task reopened.')}>Reopen</button>}
      {t.can.notDone && <button type="button" className="btn" onClick={() => setMode('not_done')}>Couldn’t do</button>}
      {t.can.start && <button type="button" className="btn" disabled={busy} onClick={() => status('in_progress', 'Started.')}>Start</button>}
      {t.can.complete && <button type="button" className="btn primary" onClick={() => setMode('done')}>Mark completed</button>}
    </>
  );

  return (
    <Drawer title="Task" onClose={onClose} footer={footer}>
      <div className="task-panel">
        <div className="task-panel-head">
          <h3>{t.title}</h3>
          <div className="task-panel-tags">
            <StatusBadge task={t} />
            <PriorityTag priority={t.priority} />
            {t.category && <span className="badge muted">{t.category.name}</span>}
          </div>
        </div>
        {msg && <div className="alert success" role="status">{msg}</div>}

        {patient && (
          <section className="task-patient" aria-label="Patient">
            <Icon name="user" size={18} />
            <div>
              <b>{patient.canOpen ? <Link to={to(`patients/${patient.id}`)}>{patient.name}</Link> : patient.name}</b>
              <span className="muted small">{[patient.patientNo, patient.age != null ? `${patient.age} y` : null, patient.gender].filter(Boolean).join(' · ')}</span>
              {patient.alerts.length > 0 && <div className="chips mt-4">{patient.alerts.map((a) => <span key={a} className="badge error">{a}</span>)}</div>}
            </div>
          </section>
        )}

        {t.medication && (
          <dl className="kv left task-med-kv">
            <dt>Medicine</dt><dd><b>{t.medication.name}</b></dd>
            <dt>Dose</dt><dd>{t.medication.dose}</dd>
            <dt>Route</dt><dd>{t.medication.route}</dd>
            {t.medication.frequency && <><dt>Frequency</dt><dd>{t.medication.frequency}</dd></>}
          </dl>
        )}

        {t.instructions && <p className="task-instructions">{t.instructions}</p>}

        <dl className="kv left">
          <dt>Assigned to</dt><dd>{t.assignedTo.name}{t.assignedTo.jobTitle || t.assignedTo.role ? <span className="muted"> · {t.assignedTo.jobTitle || t.assignedTo.role}</span> : null}</dd>
          <dt>Given by</dt><dd>{t.createdBy.name}</dd>
          <dt>Due</dt><dd>{t.dueDate ? `${longDate(t.dueDate)}${t.dueTime ? `, ${t.dueTime}` : ' (by end of day)'}` : 'No due time'}</dd>
          {t.deadlineDate && <><dt>Deadline</dt><dd>{longDate(t.deadlineDate)}{t.deadlineTime ? `, ${t.deadlineTime}` : ''}</dd></>}
          {t.durationMin && <><dt>Takes</dt><dd>{t.durationMin} minutes</dd></>}
          {t.remindMin != null && <><dt>Reminder</dt><dd>{REMIND_LABEL[t.remindMin]}</dd></>}
          {schedule && <><dt>Repeats</dt><dd>{schedule.rule}{schedule.status !== 'active' ? ` (${schedule.status})` : ''}</dd></>}
          {t.note && <><dt>{t.status === 'not_done' ? 'Reason' : 'Note'}</dt><dd>“{t.note}”</dd></>}
        </dl>

        {mode === 'done' && (
          <div className="task-act">
            <label htmlFor="task-note">Completion note <span className="muted">(optional)</span></label>
            <textarea id="task-note" className="input" rows={3} maxLength={1000} placeholder={t.medication ? 'e.g. Given at 10:05 after breakfast; no reaction' : 'What was done, readings, anything to report'} value={note} onChange={(e) => setNote(e.target.value)} />
            <label htmlFor="task-proof" className="mt-8">Supporting file <span className="muted">(optional)</span></label>
            <input id="task-proof" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" className="input file-input" onChange={(e) => setFile(e.target.files[0] ?? null)} />
          </div>
        )}
        {mode === 'not_done' && (
          <div className="task-act">
            <label htmlFor="task-reason">Why couldn’t it be done? <span className="req" aria-hidden="true">*</span></label>
            <textarea id="task-reason" className="input" rows={3} maxLength={1000} placeholder={t.medication ? 'e.g. Patient refused; vomiting; medicine out of stock' : 'e.g. Patient not in the clinic'} value={note} onChange={(e) => setNote(e.target.value)} />
            {failure?.fields?.note && <span className="error">{failure.fields.note}</span>}
            <p className="muted small">{t.createdBy.name} is told{t.medication ? ', and it is kept as a missed dose' : ''}.</p>
          </div>
        )}
        {mode === 'cancel' && (
          <div className="task-act">
            <p>Cancel <b>{t.title}</b> for {t.assignedTo.name}? It leaves their list and they are told.</p>
            {t.laterOpen > 0 && (
              <label className="inline-check mt-8"><input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} /> Also cancel the {plural(t.laterOpen, 'later one')} given with it</label>
            )}
          </div>
        )}
        {failure && !Object.keys(failure.fields ?? {}).length && <ErrorBox error={failure} />}

        <section className="task-files" aria-labelledby="task-files-title">
          <div className="task-sec-head">
            <h4 id="task-files-title">Files</h4>
            {t.can.attach && <FileButton taskId={t.id} purpose={t.can.edit ? 'brief' : 'result'} onDone={() => act(async () => {}, 'File added.')} />}
          </div>
          {files.length ? (
            <ul>
              {files.map((f) => (
                <li key={f.id}>
                  <a href={fileUrl(f)} target="_blank" rel="noreferrer"><Icon name="file" size={15} /> {f.name}</a>
                  <span className="muted small">{f.purpose === 'result' ? 'Proof' : 'Given with it'} · {f.by ?? ''}</span>
                  {f.canRemove && <button type="button" className="linklike small" onClick={() => act(() => api(`/tasks/${t.id}/files/${f.id}`, { method: 'DELETE' }), 'File removed.')}>Remove</button>}
                </li>
              ))}
            </ul>
          ) : <p className="muted small">None.</p>}
        </section>

        <section className="task-history" aria-labelledby="task-history-title">
          <h4 id="task-history-title">History</h4>
          <ol>
            {history.map((h, i) => (
              <li key={i}><b>{h.what}</b> <span className="muted small">{stamp(h.at)} · {h.by}</span>{h.detail && <span className="small block">{h.detail}</span>}</li>
            ))}
          </ol>
        </section>
      </div>
    </Drawer>
  );
}

function FileButton({ taskId, purpose, onDone }) {
  const { api } = useClinic();
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <>
      <input ref={ref} type="file" hidden accept="application/pdf,image/jpeg,image/png,image/webp" onChange={async (e) => {
        const file = e.target.files[0];
        e.target.value = '';
        if (!file) return;
        setBusy(true);
        setError('');
        try {
          const fd = new FormData();
          fd.append('file', file);
          fd.append('purpose', purpose);
          await api(`/tasks/${taskId}/files`, { method: 'POST', form: fd });
          await onDone();
        } catch (err) {
          setError(err.fields?.file ?? err.message);
        } finally {
          setBusy(false);
        }
      }} />
      <button type="button" className="btn sm" disabled={busy} onClick={() => ref.current.click()}><Icon name="upload" size={14} /> {busy ? 'Adding…' : 'Add file'}</button>
      {error && <span className="error small">{error}</span>}
    </>
  );
}
