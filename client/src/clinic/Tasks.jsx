// Tasks given to staff, one person each: mine, those I gave, and (for whoever may give tasks to anyone) all of them.
// A task opens in a dialog with its next step and its history; ?task=<id> opens one from a notification.
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { Checkbox, ErrorBox, Field, Loading, Modal } from '../components/ui.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { Empty, SearchBox, Seg, Toolbar } from './pageKit.jsx';
import { patientLine, usePatientSearch } from './desk/deskKit.jsx';
import { Ask, Facts, PageHead, Said, shortDay, useAct, useFilter, useWhen } from './ops/opsKit.jsx';
import { onNotesChanged } from './notesSignal.js';

const TONE = { open: 'muted', in_progress: 'info', to_check: 'warn', done: 'ok', not_done: 'danger', cancelled: 'muted' };
const TAB = { mine: 'My tasks', given: 'Given by me', all: 'All tasks' };
const NOTHING = {
  open: { mine: 'You have no open tasks.', given: 'None of the tasks you gave are open.', all: 'No open tasks.' },
  overdue: 'Nothing is overdue.', closed: 'No closed tasks yet.',
};
const dueText = (t) => `${shortDay(t.dueDate)}${t.dueTime ? `, ${t.dueTime}` : ''}`;

function Badges({ t }) {
  return (
    <>
      <span className={`badge ${TONE[t.status]}`}>{t.statusLabel}</span>
      {t.overdue && <span className="badge danger">Overdue</span>}
      {t.high && <span className="badge warn">High priority</span>}
    </>
  );
}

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

/** Gives a new task, or changes `task` (choosing someone else hands it over). */
function TaskForm({ task = null, onClose, onDone }) {
  const { data, error } = useClinicData('/tasks/form');
  const act = useAct();
  const again = task?.status === 'not_done' || !!task?.to.left;
  const [f, setF] = useState(() => (task
    ? { title: task.title, instructions: task.instructions, assignedTo: again ? '' : task.to.id, dueDate: task.dueDate, dueTime: task.dueTime ?? '', high: task.high, needsCheck: task.needsCheck, patient: task.patient }
    : { title: '', instructions: '', assignedTo: '', dueDate: '', dueTime: '', high: false, needsCheck: false, patient: null }));
  const set = (k, v, field = k) => { setF((x) => ({ ...x, [k]: v })); act.clear(field); };
  const people = data?.people ?? [];
  // The person who has it now stays in the list, even when this person may no longer give them tasks.
  const listed = task && !again && data && !people.some((p) => p.id === task.to.id) ? [{ id: task.to.id, name: task.to.name, role: '' }, ...people] : people;
  const chosen = people.find((p) => p.id === f.assignedTo);
  const dueDate = f.dueDate || (task ? '' : data?.today);
  // Only practitioners' days off are known. A warning: the task can still be given.
  const { data: day } = useClinicData(chosen?.practitioner && dueDate ? `/tasks/off?${new URLSearchParams({ person: chosen.id, date: dueDate })}` : null);
  const off = chosen?.practitioner && day?.person === chosen.id && day.date === dueDate ? day.off : null;
  const mayLink = data?.canLinkPatient && (chosen?.patients !== false || f.patient);
  const send = async () => {
    const { patient, ...rest } = f;
    const body = { ...rest, dueDate, ...(patient !== task?.patient ? { patientId: patient?.id ?? null } : {}) };
    const r = await act.run('save', task ? `/tasks/${task.id}` : '/tasks', body, { method: task ? 'PUT' : 'POST' });
    if (r) onDone(!task || r.again ? `Given to ${r.to}.` : r.changed ? 'The task is changed.' : 'Nothing changed.');
  };
  return (
    <Modal wide title={!task ? 'Give a task' : again ? 'Give it again' : 'Change the task'} onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className="btn primary" disabled={!data || !!act.busy} onClick={send}>{act.busy ? 'Saving…' : !task || again ? 'Give task' : 'Save'}</button>
      </>
    )}>
      <ErrorBox error={error} />
      {!data && !error && <Loading />}
      {data && !listed.length && <p className="muted">There is no one you can give tasks to yet. For a practitioner, that is the nurses and assistants who work with them (Staff & roles).</p>}
      {data && listed.length > 0 && (
        <div className="form-grid">
          <Field className="full" label="What needs doing" error={act.errors.title} htmlFor="tk-title"><input id="tk-title" className="input" maxLength={160} placeholder="e.g. Prepare room 2 for the afternoon" value={f.title} onChange={(e) => set('title', e.target.value)} /></Field>
          <Field className="full" label="Who does it" error={act.errors.assignedTo} htmlFor="tk-who">
            <select id="tk-who" className="input" value={f.assignedTo} onChange={(e) => { set('assignedTo', e.target.value); act.clear('patientId'); }}>
              <option value="">Choose one person…</option>
              {listed.map((p) => <option key={p.id} value={p.id}>{p.name}{p.role ? ` · ${p.role}` : ''}</option>)}
            </select>
          </Field>
          <Field label="Due on" error={act.errors.dueDate} htmlFor="tk-day"><input id="tk-day" type="date" className="input" min={task && task.dueDate < data.today ? task.dueDate : data.today} value={dueDate} onChange={(e) => set('dueDate', e.target.value)} /></Field>
          <Field label="Time (optional)" error={act.errors.dueTime} htmlFor="tk-time"><input id="tk-time" type="time" className="input" value={f.dueTime} onChange={(e) => set('dueTime', e.target.value)} /></Field>
          {off && <p className="full alert warn" role="status">{off} You can still give the task.</p>}
          <Field className="full" label="Details (optional)" error={act.errors.instructions} htmlFor="tk-how"><textarea id="tk-how" className="textarea" rows={3} maxLength={2000} value={f.instructions} onChange={(e) => set('instructions', e.target.value)} /></Field>
          {mayLink && <PatientPick value={f.patient} error={act.errors.patientId} onChange={(p) => set('patient', p, 'patientId')} />}
          {!mayLink && act.errors.patientId && <p className="full error">{act.errors.patientId}</p>}
          <div className="full tk-checks">
            <Checkbox checked={f.high} onChange={(v) => set('high', v)} title="High priority" />
            <Checkbox checked={f.needsCheck} onChange={(v) => set('needsCheck', v)} title="I want to check it when it’s done" />
          </div>
        </div>
      )}
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

const ASK = {
  done: { title: 'Mark as done?', label: 'Note', optional: true, button: 'Done', message: (t) => (t.needsCheck ? `Done. ${t.by.name} will check it.` : 'Done.') },
  cant: { title: 'You can’t do this task?', text: 'It goes back to the person who gave it.', label: 'Why', options: ['Not enough time', 'Something is missing', 'Not my job'], button: 'Tell them', message: (t) => `${t.by.name} is told.` },
  'send-back': { title: 'Send the task back?', text: 'The person starts on it again.', label: 'What still needs doing', button: 'Send back', message: (t) => `Sent back to ${t.to.name}.` },
  cancel: { title: 'Cancel this task?', label: 'Reason', optional: true, button: 'Cancel task', danger: true, message: () => 'The task is cancelled.' },
};

/** One task: what it is, its next step, and everything that happened to it. */
function TaskView({ id, onClose, onEdit, onDone, onSeen }) {
  const { api, to } = useClinic();
  const when = useWhen();
  const { data, error, reload } = useClinicData(`/tasks/${id}`);
  const [ask, setAsk] = useState(null);
  const act = useAct();
  const t = data?.task;
  useEffect(() => { if (t?.id && t.to.me) onSeen(); }, [t?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <Modal title="Task" onClose={onClose} actions={<button type="button" className="btn" onClick={onClose}>Close</button>}><ErrorBox error={error} /></Modal>;
  if (!t) return <Modal title="Task" onClose={onClose}><Loading /></Modal>;
  if (ask) {
    const { message, ...a } = ASK[ask];
    return <Ask {...a} field="note" onClose={() => setAsk(null)} onSend={async (note) => { await api(`/tasks/${t.id}/act`, { method: 'POST', body: { action: ask, note } }); onDone(message(t)); }} />;
  }
  const step = async (action, message) => { if (await act.run(action, `/tasks/${t.id}/act`, { action })) { if (message) onDone(message); else { await reload(); onSeen(); } } };
  const { can } = t;
  return (
    <Modal wide title={t.title} onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Close</button>
        {can.cancel && <button type="button" className="btn ghost danger" onClick={() => setAsk('cancel')}>Cancel task</button>}
        {can.edit && <button type="button" className={`btn${t.status === 'not_done' ? ' primary' : ''}`} onClick={() => onEdit(t)}>{t.status === 'not_done' || t.to.left ? 'Give it again' : 'Change'}</button>}
        {can.cant && <button type="button" className="btn" onClick={() => setAsk('cant')}>Can’t do it</button>}
        {can.start && <button type="button" className="btn" disabled={!!act.busy} onClick={() => step('start')}>Start</button>}
        {can.finish && <button type="button" className="btn primary" onClick={() => setAsk('done')}>Done</button>}
        {can.sendBack && <button type="button" className="btn" onClick={() => setAsk('send-back')}>Send back</button>}
        {can.check && <button type="button" className="btn primary" disabled={!!act.busy} onClick={() => step('accept', 'Accepted.')}>Accept</button>}
      </>
    )}>
      <div className="op-badges"><Badges t={t} /></div>
      {t.sentBack && <p className="alert warn mt-12"><span><b>Sent back:</b> {t.sentBack}</span></p>}
      {t.status === 'not_done' && <p className="alert error mt-12"><span><b>Couldn’t do it:</b> {t.note}</span></p>}
      {t.instructions && <p className="op-comment">{t.instructions}</p>}
      <div className="mt-12">
        <Facts rows={[
          ['Due', dueText(t)], ['For', t.to.me ? 'You' : t.to.left ? [t.to.name, 'No longer works here'] : t.to.name], ['Given by', [t.by.me ? 'You' : t.by.name, when(t.givenAt)]],
          ['Patient', t.patient && [<Link key="p" to={to(`patients/${t.patient.id}`)}>{t.patient.name}</Link>, t.patient.patientNo]],
          ['Seen', !t.to.me && (t.seenAt ? when(t.seenAt) : 'Not yet')], ['Note', t.status !== 'not_done' && t.note], ['Check', t.needsCheck && !t.checkedAt && 'Checked when it’s done'],
        ]} />
      </div>
      <h3 className="tk-h3">History</h3>
      <ol className="tk-history" aria-label="History">
        {data.history.map((h) => <li key={h.id}><b>{h.label}</b>{h.text && `${h.label === 'Given' ? '' : ':'} ${h.text}`}<span className="muted small block">{h.who} · {when(h.at)}</span></li>)}
      </ol>
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

export default function Tasks() {
  const [tab, setTab] = useFilter('tab', 'mine');
  const [show, setShow] = useFilter('show', 'open');
  const [person, setPerson] = useFilter('person', '');
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [form, setForm] = useState(null); // {} for a new one, { task } to change one
  const act = useAct();
  useEffect(() => { const t = setTimeout(() => setSearch(q.trim()), 250); return () => clearTimeout(t); }, [q]);
  const { data, error, reload } = useClinicData(`/tasks?${new URLSearchParams({ tab, show, person, q: search })}`);
  useEffect(() => onNotesChanged(() => reload({ background: true })), [reload]);
  const open = params.get('task');
  const setOpen = (id) => setParams((p) => { const n = new URLSearchParams(p); if (id) n.set('task', id); else n.delete('task'); return n; }, { replace: true });
  const changeTab = (k) => setParams((p) => { const n = new URLSearchParams(p); if (k === 'mine') n.delete('tab'); else n.set('tab', k); n.delete('person'); return n; }, { replace: true });
  const done = async (m) => { setForm(null); setOpen(null); await reload(); act.setNotice(m); };
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const nothing = search || person ? 'No tasks match.' : NOTHING[show]?.[data.tab] ?? NOTHING[show];
  return (
    <div className="page desk-page pk-page op-page">
      <PageHead title="Tasks" sub="One person is responsible for each task.">
        {data.canGive && <button type="button" className="btn primary" onClick={() => { act.setNotice(null); setForm({}); }}>+ Give a task</button>}
      </PageHead>
      <Said act={act} />
      <Toolbar>
        {data.tabs.length > 1 && <Seg label="Whose tasks" options={data.tabs.map((x) => [x.key, TAB[x.key], x.count])} value={data.tab} onChange={changeTab} />}
        <Seg label="Show" options={[['open', 'Open'], ['overdue', 'Overdue', data.counts.overdue], ['closed', 'Closed']]} value={data.show} onChange={setShow} />
        {data.people.length > 1 && (
          <select className="input tk-person" aria-label="Person" value={person} onChange={(e) => setPerson(e.target.value)}>
            <option value="">Everyone</option>
            {data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        )}
        {data.tab !== 'mine' && <SearchBox label="Search tasks" placeholder="Search tasks" value={q} onChange={setQ} />}
      </Toolbar>
      {!data.tasks.length ? <section className="card pk-list"><Empty icon="listChecks">{nothing}</Empty></section> : (
        <section className="card rec-card" aria-label={TAB[data.tab]}>
          <ul className="rec-rows tk-rows">
            {data.tasks.map((t) => (
              <li key={t.id}>
                <div className="op-ref">
                  <button type="button" className="tk-title" onClick={() => { act.setNotice(null); setOpen(t.id); }}>{t.title}</button>
                  <span className="muted small">{[`Due ${dueText(t)}`, data.tab === 'mine' ? `from ${t.by.name}` : `for ${t.to.me ? 'you' : t.to.name}`, data.tab === 'all' && !t.by.me && `from ${t.by.name}`, t.patient?.name].filter(Boolean).join(' · ')}</span>
                  {t.status === 'not_done' && <span className="small"><b>Why:</b> {t.note}</span>}
                  {t.sentBack && <span className="small"><b>Sent back:</b> {t.sentBack}</span>}
                </div>
                <span className="op-badges"><Badges t={t} />{data.tab !== 'mine' && t.status === 'open' && !t.to.me && <span className="muted small">{t.seenAt ? 'Seen' : 'Not seen yet'}</span>}</span>
              </li>
            ))}
          </ul>
          {data.more && <p className="muted small mt-12">Only the first 200 are shown. Search or filter to find others.</p>}
        </section>
      )}
      {open && !form && <TaskView key={open} id={open} onClose={() => setOpen(null)} onEdit={(task) => setForm({ task })} onDone={done} onSeen={() => reload({ background: true })} />}
      {form && <TaskForm task={form.task} onClose={() => setForm(null)} onDone={done} />}
    </div>
  );
}
