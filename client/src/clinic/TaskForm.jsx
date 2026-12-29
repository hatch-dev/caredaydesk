// Giving a task: once or repeating, with or without a patient. Also changes a task (choosing someone else hands it over)
// and a repeating task (from its next one on). Used by the Tasks page and the patient's record.
import { useState } from 'react';
import { Checkbox, ErrorBox, Field, Loading, Modal } from '../components/ui.jsx';
import { useClinicData } from './session.jsx';
import { patientLine, usePatientSearch } from './desk/deskKit.jsx';
import { useAct } from './ops/opsKit.jsx';

const EVERY = [['', 'Doesn’t repeat'], ['day', 'Every day'], ['week', 'On chosen weekdays'], ['month', 'Every month']];
const DAYS = [['mon', 'Mon'], ['tue', 'Tue'], ['wed', 'Wed'], ['thu', 'Thu'], ['fri', 'Fri'], ['sat', 'Sat'], ['sun', 'Sun']];
const weekdayOf = (iso) => DAYS[(new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7][0];

/** Finds the patient a task is about; the picked one shows with a way to take it off. */
function PatientPick({ value, onChange, error }) {
  const [q, setQ] = useState('');
  const found = usePatientSearch(value ? '' : q);
  if (value) {
    return (
      <Field className="full" label="Patient (optional)" error={error}>
        <div className="tk-picked"><span><b>{value.name}</b> <span className="muted small">{value.patientNo}</span></span><button type="button" className="btn sm" onClick={() => { setQ(''); onChange(null); }}>Take off</button></div>
      </Field>
    );
  }
  return (
    <Field className="full" label="Patient (optional)" error={error} htmlFor="tk-patient">
      <input id="tk-patient" type="search" className="input" autoComplete="off" placeholder="Search by name, mobile or patient ID" value={q} onChange={(e) => setQ(e.target.value.replace(/^\s+/, ''))} />
      {q.trim().length > 1 && (
        <ul className="tk-found" aria-label="Matching patients">
          {found.patients.slice(0, 6).map((p) => <li key={p.id}><button type="button" onClick={() => onChange(p)}><b>{p.name}</b><span className="muted small">{patientLine(p)}</span></button></li>)}
          {!found.patients.length && <li className="muted small" role="status">{found.busy || found.q !== q.trim() ? 'Searching…' : 'No patients match.'}</li>}
        </ul>
      )}
    </Field>
  );
}

/** `task` or `rule`: the one being changed. `patient`: the new task is about them, and only those who may open the record are listed. */
export default function TaskForm({ task: one = null, rule = null, patient: about = null, onClose, onDone }) {
  const task = one ?? rule;
  const { data, error } = useClinicData(about ? `/tasks/form?patient=${about.id}` : '/tasks/form');
  const act = useAct();
  const again = task?.status === 'not_done' || !!task?.to.left;
  const [f, setF] = useState(() => (task
    ? { title: task.title, instructions: task.instructions, assignedTo: again ? '' : task.to.id, dueDate: task.dueDate ?? '', dueTime: task.dueTime ?? '', high: task.high, needsCheck: task.needsCheck, needsFile: task.needsFile, patient: task.patient }
    : { title: '', instructions: '', assignedTo: '', dueDate: '', dueTime: '', high: false, needsCheck: false, needsFile: false, patient: about }));
  // Empty weekdays and month day follow the day it starts, until they are chosen.
  const [r, setR] = useState({ every: rule?.every ?? '', weekdays: rule?.weekdays ?? [], monthDay: rule?.monthDay ?? '', until: rule?.until ?? '' });
  const setRule = (k, v) => { setR((x) => ({ ...x, [k]: v })); act.clear(k); };
  const set = (k, v, field = k) => { setF((x) => ({ ...x, [k]: v })); act.clear(field); };
  const people = data?.people ?? [];
  // The person who has it now stays in the list, even when this person may no longer give them tasks.
  const listed = task && !again && data && !people.some((p) => p.id === task.to.id) ? [{ id: task.to.id, name: task.to.name, role: '' }, ...people] : people;
  const chosen = people.find((p) => p.id === f.assignedTo);
  const dueDate = f.dueDate || (task ? '' : data?.today);
  const weekdays = r.weekdays.length || !dueDate || rule ? r.weekdays : [weekdayOf(dueDate)];
  const monthDay = r.monthDay || (dueDate ? Number(dueDate.slice(8)) : 1);
  // Only practitioners' days off are known. A warning: the task can still be given.
  const { data: day } = useClinicData(chosen?.practitioner && dueDate && !r.every ? `/tasks/off?${new URLSearchParams({ person: chosen.id, date: dueDate })}` : null);
  const off = chosen?.practitioner && !r.every && day?.person === chosen.id && day.date === dueDate ? day.off : null;
  const mayLink = data?.canLinkPatient && (chosen?.patients !== false || f.patient);
  const send = async () => {
    const { patient, ...rest } = f;
    const body = { ...rest, dueDate, ...(patient !== task?.patient ? { patientId: patient?.id ?? null } : {}),
      ...(r.every ? { repeat: { every: r.every, weekdays, monthDay, until: r.until || null } } : {}) };
    const done = await act.run('save', rule ? `/tasks/repeats/${rule.id}` : task ? `/tasks/${task.id}` : '/tasks', body, { method: task ? 'PUT' : 'POST' });
    if (done) onDone(rule ? 'Saved. It applies from the next one.' : done.repeats ? `Given to ${done.to}. ${done.repeats}.` : !task || done.again ? `Given to ${done.to}.` : done.changed ? 'The task is changed.' : 'Nothing changed.');
  };
  return (
    <Modal wide title={rule ? 'Change the repeating task' : !task ? 'Give a task' : again ? 'Give it again' : 'Change the task'} onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!data || !!act.busy} onClick={send}>{act.busy ? 'Saving…' : !task || again ? 'Give task' : 'Save'}</button>
      </>
    )}>
      <ErrorBox error={error} />
      {!data && !error && <Loading />}
      {data && !listed.length && about && <p className="muted">No one you can give tasks to may open this patient’s record.</p>}
      {data && !listed.length && !about && <p className="muted">There is no one you can give tasks to yet. For a practitioner, that is the nurses and assistants who work with them (Staff & roles).</p>}
      {data && listed.length > 0 && (
        <div className="form-grid">
          <Field className="full" label="What needs doing" error={act.errors.title} htmlFor="tk-title"><input id="tk-title" className="input" maxLength={160} placeholder="e.g. Prepare room 2 for the afternoon" value={f.title} onChange={(e) => set('title', e.target.value)} /></Field>
          <Field className="full" label="Who does it" error={act.errors.assignedTo} htmlFor="tk-who">
            <select id="tk-who" className="input" value={f.assignedTo} onChange={(e) => { set('assignedTo', e.target.value); act.clear('patientId'); }}>
              <option value="">Choose one person…</option>
              {listed.map((p) => <option key={p.id} value={p.id}>{p.name}{p.role ? ` · ${p.role}` : ''}</option>)}
            </select>
          </Field>
          {!rule && <Field label={r.every ? 'Starts on' : 'Due on'} error={act.errors.dueDate} htmlFor="tk-day"><input id="tk-day" type="date" className="input" min={task && task.dueDate < data.today ? task.dueDate : data.today} value={dueDate} onChange={(e) => set('dueDate', e.target.value)} /></Field>}
          <Field label="Time (optional)" error={act.errors.dueTime} htmlFor="tk-time"><input id="tk-time" type="time" className="input" value={f.dueTime} onChange={(e) => set('dueTime', e.target.value)} /></Field>
          {(!task || rule) && (
            <Field label="Repeat" error={act.errors.every} htmlFor="tk-every">
              <select id="tk-every" className="input" value={r.every} onChange={(e) => { setRule('every', e.target.value); for (const k of ['weekdays', 'monthDay', 'until', 'dueDate', 'dueTime']) act.clear(k); }}>
                {EVERY.slice(rule ? 1 : 0).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
              </select>
            </Field>
          )}
          {r.every && <Field label="Until (optional)" error={act.errors.until} htmlFor="tk-until"><input id="tk-until" type="date" className="input" min={dueDate || data.today} value={r.until} onChange={(e) => setRule('until', e.target.value)} /></Field>}
          {r.every === 'week' && (
            <Field className="full" label="Days" error={act.errors.weekdays}>
              <div className="chips" role="group" aria-label="Days">
                {DAYS.map(([k, l]) => (
                  <label key={k} className={`chip ${weekdays.includes(k) ? 'on' : ''}`}><input type="checkbox" checked={weekdays.includes(k)} onChange={() => setRule('weekdays', weekdays.includes(k) ? weekdays.filter((x) => x !== k) : [...weekdays, k])} />{l}</label>
                ))}
              </div>
            </Field>
          )}
          {r.every === 'month' && (
            <Field label="Day of the month" error={act.errors.monthDay} htmlFor="tk-month-day">
              <select id="tk-month-day" className="input" value={monthDay} onChange={(e) => setRule('monthDay', Number(e.target.value))}>
                {Array.from({ length: 31 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
              </select>
            </Field>
          )}
          {r.every && <p className="full muted small">{r.every === 'month' ? 'When the clinic is closed that day, it comes on the next open day.' : 'Days the clinic is closed are skipped.'}{rule ? ' Changes apply from the next one.' : ''}</p>}
          {off && <p className="full alert warn" role="status">{off} You can still give the task.</p>}
          <Field className="full" label="Details (optional)" error={act.errors.instructions} htmlFor="tk-how"><textarea id="tk-how" className="textarea" rows={3} maxLength={2000} value={f.instructions} onChange={(e) => set('instructions', e.target.value)} /></Field>
          {mayLink && <PatientPick value={f.patient} error={act.errors.patientId} onChange={(p) => set('patient', p, 'patientId')} />}
          {!mayLink && act.errors.patientId && <p className="full error">{act.errors.patientId}</p>}
          <div className="full tk-checks">
            <Checkbox checked={f.high} onChange={(v) => set('high', v)} title="High priority" />
            <Checkbox checked={f.needsCheck} onChange={(v) => set('needsCheck', v)} title="I want to check it when it’s done" />
            <Checkbox checked={f.needsFile} onChange={(v) => set('needsFile', v)} title="Ask for a photo or file as proof" />
          </div>
        </div>
      )}
      <ErrorBox error={act.failure} />
    </Modal>
  );
}
