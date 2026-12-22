// Tasks: what a lead gives their team ("Give Paracetamol 500 mg to Ravi Kumar at 14:00") and what was given to me.
// The person it is for marks it done, with a note if needed; the lead sees what is open, overdue and done. Roles with
// "Give tasks" also keep a team (My team). See server/src/services/tasks.js.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading, Modal } from '../components/ui.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { longDate, patientLine, usePatientSearch } from './desk/deskKit.jsx';

const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const dueText = (t, today) => {
  if (!t.dueDate) return 'No due time';
  const day = t.dueDate === today ? 'Today' : longDate(t.dueDate);
  return t.dueTime ? `${day}, ${t.dueTime}` : day;
};
const doneWhen = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** The person, what to do, the patient and when. `task`: changing an open one (one date and time); otherwise giving new ones. */
function TaskDialog({ page, task, memberId, patient: forPatient, onClose, onDone }) {
  const { api } = useClinic();
  const [f, setF] = useState(() => (task
    ? { assignedTo: task.assignedTo.id, title: task.title, instructions: task.instructions, date: task.dueDate ?? '', times: [task.dueTime ?? ''], days: '1' }
    : { assignedTo: memberId ?? (page.assignees.length === 1 ? page.assignees[0].id : ''), title: '', instructions: '', date: '', times: [''], days: '1' }));
  const [patient, setPatient] = useState(task?.patient ?? forPatient ?? null);
  const [q, setQ] = useState('');
  const found = usePatientSearch(patient ? '' : q);
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); setErrors((e) => ({ ...e, [k]: undefined })); };
  const setTime = (i, v) => set('times', f.times.map((t, j) => (j === i ? v : t)));
  const times = f.times.filter(Boolean);
  const count = f.date ? Math.max(1, times.length) * (Number(f.days) || 1) : 1;

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFailure(null);
    const body = { assignedTo: f.assignedTo, title: f.title, instructions: f.instructions, patientId: patient?.id ?? null, date: f.date || null };
    try {
      const r = task
        ? await api(`/tasks/${task.id}`, { method: 'PUT', body: { ...body, time: times[0] ?? null } })
        : await api('/tasks', { method: 'POST', body: { ...body, times, days: f.date ? Number(f.days) || 1 : 1 } });
      await onDone(task ? (r.changed.length ? 'Task changed.' : 'Nothing changed.') : `${r.created === 1 ? 'Task' : plural(r.created, 'task')} given to ${r.to}.`);
    } catch (err) {
      const fields = err.fields ?? {};
      setErrors(Object.fromEntries(Object.entries(fields).map(([k, v]) => [k.startsWith('times') ? 'times' : k, v])));
      if (!Object.keys(fields).length) setFailure(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title={task ? 'Change task' : 'Give a task'}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" form="task-form" className="btn primary" disabled={busy}>
            {busy ? 'Saving…' : task ? 'Save' : count > 1 ? `Give ${count} tasks` : 'Give task'}
          </button>
        </>
      }
    >
      <form id="task-form" className="task-form" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="task-to">Who does it</label>
          <select id="task-to" className="input" value={f.assignedTo} onChange={(e) => set('assignedTo', e.target.value)} aria-invalid={!!errors.assignedTo}>
            <option value="">Choose…</option>
            {page.assignees.map((a) => <option key={a.id} value={a.id}>{a.me ? `Me (${a.name})` : `${a.name}${a.role ? ` · ${a.role}` : ''}${a.invited ? ' (invite not accepted)' : ''}`}</option>)}
          </select>
          {errors.assignedTo && <span className="error">{errors.assignedTo}</span>}
        </div>
        <div className="field">
          <label htmlFor="task-title">What to do</label>
          <input id="task-title" className="input" maxLength={120} placeholder="e.g. Give Paracetamol 500 mg by mouth" value={f.title} onChange={(e) => set('title', e.target.value)} aria-invalid={!!errors.title} />
          {errors.title && <span className="error">{errors.title}</span>}
        </div>
        {page.canPickPatient && (
          <div className="field patient-picker">
            <label htmlFor="task-patient">Patient <span className="muted">(optional)</span></label>
            {patient ? (
              <div className="picked">
                <span>{patient.name}{patient.patientNo ? ` · ${patient.patientNo}` : ''}</span>
                <button type="button" className="linklike small" onClick={() => { setPatient(null); setQ(''); }}>Change</button>
              </div>
            ) : (
              <>
                <input id="task-patient" className="input" placeholder="Name, mobile or patient ID" autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)} aria-invalid={!!errors.patientId} />
                {q.trim().length >= 2 && !found.busy && found.q === q.trim() && (
                  <ul className="picker-results">
                    {found.patients.length === 0 && <li className="muted">No patients match.</li>}
                    {found.patients.slice(0, 8).map((p) => (
                      <li key={p.id}><button type="button" onClick={() => { setPatient(p); setErrors((x) => ({ ...x, patientId: undefined })); }}>{p.name} <span>{patientLine(p)}</span></button></li>
                    ))}
                  </ul>
                )}
              </>
            )}
            {errors.patientId && <span className="error">{errors.patientId}</span>}
          </div>
        )}
        <div className="field">
          <label htmlFor="task-instructions">Instructions <span className="muted">(optional)</span></label>
          <textarea id="task-instructions" className="input" rows={3} maxLength={2000} placeholder="Dose, how to give it, what to check or report back" value={f.instructions} onChange={(e) => set('instructions', e.target.value)} />
          {errors.instructions && <span className="error">{errors.instructions}</span>}
        </div>
        <div className="task-due">
          <div className="field">
            <label htmlFor="task-date">{task ? 'Due date' : 'Starts'} <span className="muted">(optional)</span></label>
            <input id="task-date" type="date" className="input" min={task ? undefined : page.today} value={f.date} onChange={(e) => set('date', e.target.value)} aria-invalid={!!errors.date} />
            {errors.date && <span className="error">{errors.date}</span>}
          </div>
          <div className="field">
            <span className="field-legend" id="task-times">{task ? 'Time' : 'At'}</span>
            <div className="task-times" role="group" aria-labelledby="task-times">
              {f.times.map((t, i) => (
                <span key={i} className="task-time">
                  <input type="time" className="input" step={300} aria-label={`Time ${i + 1}`} value={t} disabled={!f.date} onChange={(e) => setTime(i, e.target.value)} />
                  {f.times.length > 1 && <button type="button" className="btn sm ghost icon-only" aria-label={`Remove time ${i + 1}`} title="Remove" onClick={() => set('times', f.times.filter((_, j) => j !== i))}><Icon name="close" size={16} /></button>}
                </span>
              ))}
              {!task && f.date && f.times.length < 12 && <button type="button" className="btn sm" onClick={() => set('times', [...f.times, ''])}>Add a time</button>}
            </div>
            {errors.times && <span className="error">{errors.times}</span>}
          </div>
          {!task && f.date && (
            <div className="field task-days">
              <label htmlFor="task-days">For how many days</label>
              <input id="task-days" type="number" className="input" min={1} max={14} value={f.days} onChange={(e) => set('days', e.target.value)} aria-invalid={!!errors.days} />
              {errors.days && <span className="error">{errors.days}</span>}
            </div>
          )}
        </div>
        <p className="muted small">
          {!f.date ? 'No date: the task stays open until it’s done.'
            : !times.length ? 'Due by the end of the day.'
              : count > 1 ? `Makes ${count} tasks, one for each time${Number(f.days) > 1 ? ' and day' : ''}; each is marked done on its own.` : 'Due at that time.'}
        </p>
        {failure && <ErrorBox error={failure} />}
      </form>
    </Modal>
  );
}

function DoneDialog({ task, onClose, onDone }) {
  const { api } = useClinic();
  const [note, setNote] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api(`/tasks/${task.id}/done`, { method: 'POST', body: { note } });
      await onDone('Marked done.');
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Mark done"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Mark done'}</button>
        </>
      }
    >
      <p><b>{task.title}</b>{task.patient ? ` · ${task.patient.name}` : ''}</p>
      <div className="field mt-12">
        <label htmlFor="done-note">Note <span className="muted">(optional)</span></label>
        <textarea id="done-note" className="input" rows={2} maxLength={500} placeholder="e.g. Given at 14:05; BP 120/80" value={note} onChange={(e) => setNote(e.target.value)} />
        {error?.fields?.note && <span className="error">{error.fields.note}</span>}
      </div>
      {error && !error.fields && <ErrorBox error={error} />}
    </Modal>
  );
}

function CancelDialog({ task, onClose, onDone }) {
  const { api } = useClinic();
  const [later, setLater] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api(`/tasks/${task.id}/cancel`, { method: 'POST', body: { later } });
      await onDone(r.cancelled === 1 ? 'Task cancelled.' : `${plural(r.cancelled, 'task')} cancelled.`);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Cancel this task?"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Keep it</button>
          <button type="button" className="btn danger-solid" onClick={go} disabled={busy}>{busy ? 'Cancelling…' : 'Cancel task'}</button>
        </>
      }
    >
      <p><b>{task.title}</b> for {task.assignedTo.name}. It leaves their list.</p>
      {task.laterOpen > 0 && (
        <label className="inline-check mt-12">
          <input type="checkbox" checked={later} onChange={(e) => setLater(e.target.checked)} /> Also cancel the {plural(task.laterOpen, 'later one')} given with it
        </label>
      )}
      {error && <ErrorBox error={error} />}
    </Modal>
  );
}

function TeamDialog({ team, onClose, onDone }) {
  const { api } = useClinic();
  const fixed = team.members.filter((m) => m.viaAssists);
  const [ids, setIds] = useState(team.members.filter((m) => !m.viaAssists).map((m) => m.id));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const people = [...team.members.filter((m) => !m.viaAssists), ...team.candidates].sort((a, b) => a.name.localeCompare(b.name));
  const toggle = (id, on) => setIds((x) => (on ? [...x, id] : x.filter((y) => y !== id)));
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api('/tasks/team', { method: 'PUT', body: { members: ids } });
      await onDone(r.changed.length ? 'Team saved.' : 'Nothing changed.');
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Edit my team"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save team'}</button>
        </>
      }
    >
      <p className="muted small">Tick the people you give tasks to.{fixed.length ? ' Nurses who assist you are always on your team.' : ''}</p>
      <div className="team-pick mt-8">
        {fixed.map((m) => (
          <label key={m.id} className="inline-check disabled"><input type="checkbox" checked disabled /> {m.name} <span className="muted small">· assists you</span></label>
        ))}
        {people.map((m) => (
          <label key={m.id} className="inline-check">
            <input type="checkbox" checked={ids.includes(m.id)} onChange={(e) => toggle(m.id, e.target.checked)} /> {m.name}{m.role ? <span className="muted small"> · {m.role}</span> : null}
          </label>
        ))}
        {!people.length && !fixed.length && <p className="muted">There’s nobody else on the staff yet.</p>}
      </div>
      {error && <div className="alert error mt-12" role="alert">{error.fields?.members ?? error.message}</div>}
    </Modal>
  );
}

function MyTeam({ onGive, onShow }) {
  const { data, error, reload } = useClinicData('/tasks/team');
  const [editing, setEditing] = useState(false);
  const [message, setMessage] = useState('');
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <>
      <div className="task-team-head">
        <p className="muted">{data.members.length ? `${plural(data.members.length, 'person', 'people')} on your team.` : 'Nobody on your team yet. Add the people you give tasks to.'}</p>
        {message && <p className="ok-text" role="status">{message}</p>}
        {data.canEdit && <button type="button" className="btn sm" onClick={() => setEditing(true)}>Edit team</button>}
      </div>
      {data.members.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th scope="col">Name</th><th scope="col">Open tasks</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {data.members.map((m) => (
                <tr key={m.id}>
                  <td>{m.name}<span className="muted small block">{m.role}{m.viaAssists ? ' · assists you' : ''}{m.invited ? ' · invite not accepted' : ''}</span></td>
                  <td>
                    {m.open ? <button type="button" className="linklike" onClick={() => onShow(m)}>{m.open} open</button> : <span className="muted">None</span>}
                    {m.overdue > 0 && <span className="badge danger task-badge">{m.overdue} overdue</span>}
                  </td>
                  <td className="num"><button type="button" className="btn sm" onClick={() => onGive(m.id)} aria-label={`Give ${m.name} a task`}>Give a task</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <TeamDialog team={data} onClose={() => setEditing(false)} onDone={async (msg) => { setEditing(false); setMessage(msg); await reload(); }} />}
    </>
  );
}

export default function Tasks() {
  const [params, setParams] = useSearchParams();
  const view = params.get('view') ?? 'mine';
  const show = params.get('show') === 'done' ? 'done' : 'open';
  const member = params.get('member');
  const listPath = view === 'team' ? '/tasks?view=mine' : `/tasks?view=${view}&show=${show}${member ? `&member=${member}` : ''}`;
  const { data, error, reload } = useClinicData(listPath);
  const [dialog, setDialog] = useState(null);
  const [message, setMessage] = useState('');
  const go = (next) => { setMessage(''); setParams(Object.fromEntries(Object.entries({ view, show, member, ...next }).filter(([, v]) => v))); };
  const done = async (msg) => { setDialog(null); setMessage(msg); await reload(); };

  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const c = data.counts;
  const views = [
    ['mine', `For me (${c.mine})`],
    data.canGive && ['given', `Given by me (${c.given})`],
    data.canSeeAll && ['all', 'Everyone'],
    data.canGive && ['team', 'My team'],
  ].filter(Boolean);
  const memberName = member && data.assignees.find((a) => a.id === member)?.name;

  return (
    <div className="page desk-page">
      <div className="page-head">
        <div>
          <h1>Tasks</h1>
          <p className="sub">
            {c.mine ? `${plural(c.mine, 'open task')} for you` : 'Nothing open for you'}
            {c.mineOverdue ? ` · ${c.mineOverdue} overdue` : ''}
            {data.canGive && c.given ? ` · ${c.given} given by you still open${c.givenOverdue ? ` (${c.givenOverdue} overdue)` : ''}` : ''}
          </p>
        </div>
        {data.canGive && <div className="head-actions"><button type="button" className="btn primary" onClick={() => setDialog({ kind: 'give' })}>Give a task</button></div>}
      </div>
      {message && <div className="alert success mb-12" role="status">{message}</div>}
      <section className="card desk-card">
        <div className="list-tools">
          {views.length > 1 && (
            <div className="seg" role="group" aria-label="Whose tasks">
              {views.map(([k, l]) => <button key={k} type="button" className={view === k ? 'on' : ''} aria-pressed={view === k} onClick={() => go({ view: k, member: null, show: k === 'team' ? null : show })}>{l}</button>)}
            </div>
          )}
          {view !== 'team' && (
            <div className="seg" role="group" aria-label="Show">
              {[['open', 'Open'], ['done', 'Done']].map(([k, l]) => <button key={k} type="button" className={show === k ? 'on' : ''} aria-pressed={show === k} onClick={() => go({ show: k })}>{l}</button>)}
            </div>
          )}
          {member && view !== 'team' && (
            <span className="badge info">{memberName ?? 'One person'} <button type="button" className="linklike small" onClick={() => go({ member: null })} aria-label="Show everyone">×</button></span>
          )}
        </div>

        {view === 'team' ? (
          <MyTeam onGive={(id) => setDialog({ kind: 'give', memberId: id })} onShow={(m) => go({ view: 'given', show: 'open', member: m.id })} />
        ) : data.tasks.length === 0 ? (
          <p className="rooms-empty muted">{show === 'open' ? 'No open tasks here.' : 'Nothing done or cancelled in the last 30 days.'}</p>
        ) : (
          <TaskList page={data} onOpen={setDialog} onDone={done} />
        )}
      </section>

      <TaskDialogs page={data} dialog={dialog} onClose={() => setDialog(null)} onDone={done} />
    </div>
  );
}

/** The rows of a task list. `onOpen({ kind, task })` opens a dialog (see TaskDialogs); `hidePatient` on a patient's own record. */
export function TaskList({ page, onOpen, onDone, hidePatient = false }) {
  const { to } = useClinic();
  return (
    <ul className="task-list">
      {page.tasks.map((t) => (
        <li key={t.id} className={`task-row${t.overdue ? ' overdue' : ''}`}>
          <div className="task-when">
            <b>{dueText(t, page.today)}</b>
            {t.overdue && <span className="badge danger task-badge">Overdue</span>}
            {t.status === 'done' && <span className="badge ok task-badge">Done</span>}
            {t.status === 'cancelled' && <span className="badge muted task-badge">Cancelled</span>}
          </div>
          <div className="task-what">
            <p className="task-title">{t.title}</p>
            {t.patient && !hidePatient && (
              <p className="small">
                Patient: {page.canPickPatient ? <Link to={to(`patients/${t.patient.id}`)}>{t.patient.name}</Link> : t.patient.name}
                {t.patient.patientNo ? <span className="muted"> · {t.patient.patientNo}</span> : null}
              </p>
            )}
            {t.instructions && <p className="task-instructions small">{t.instructions}</p>}
            <p className="muted small">
              {t.assignedTo.me ? `From ${t.createdBy.me ? 'you' : t.createdBy.name}` : `For ${t.assignedTo.name}${t.createdBy.me ? '' : ` · from ${t.createdBy.name}`}`}
              {t.status === 'done' && ` · done ${doneWhen(t.doneAt)}${t.doneBy && t.doneBy.id !== t.assignedTo.id ? ` by ${t.doneBy.name}` : ''}`}
            </p>
            {t.note && <p className="task-note small">“{t.note}”</p>}
          </div>
          <div className="task-actions">
            {t.can.complete && <button type="button" className="btn sm primary" onClick={() => onOpen({ kind: 'done', task: t })} aria-label={`Mark done: ${t.title}`}>Mark done</button>}
            {t.can.edit && <button type="button" className="btn sm" onClick={() => onOpen({ kind: 'edit', task: t })} aria-label={`Change: ${t.title}`}>Change</button>}
            {t.can.edit && <button type="button" className="btn sm ghost danger-text" onClick={() => onOpen({ kind: 'cancel', task: t })} aria-label={`Cancel: ${t.title}`}>Cancel</button>}
            {t.can.reopen && <ReopenButton task={t} onDone={onDone} />}
          </div>
        </li>
      ))}
    </ul>
  );
}

/** The open dialog: give (optionally for one person or one patient), edit, done or cancel. */
export function TaskDialogs({ page, dialog, onClose, onDone }) {
  if (dialog?.kind === 'give') return <TaskDialog page={page} memberId={dialog.memberId} patient={dialog.patient} onClose={onClose} onDone={onDone} />;
  if (dialog?.kind === 'edit') return <TaskDialog page={page} task={dialog.task} onClose={onClose} onDone={onDone} />;
  if (dialog?.kind === 'done') return <DoneDialog task={dialog.task} onClose={onClose} onDone={onDone} />;
  if (dialog?.kind === 'cancel') return <CancelDialog task={dialog.task} onClose={onClose} onDone={onDone} />;
  return null;
}

function ReopenButton({ task, onDone }) {
  const { api } = useClinic();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  return (
    <>
      <button
        type="button"
        className="btn sm"
        disabled={busy}
        aria-label={`Reopen: ${task.title}`}
        onClick={async () => {
          setBusy(true);
          setError(null);
          try {
            await api(`/tasks/${task.id}/reopen`, { method: 'POST' });
            await onDone('Task reopened.');
          } catch (err) {
            setError(err);
            setBusy(false);
          }
        }}
      >
        {busy ? 'Reopening…' : 'Reopen'}
      </button>
      {error && <span className="error small">{error.message}</span>}
    </>
  );
}
