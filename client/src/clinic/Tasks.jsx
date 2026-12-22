// Tasks: assign, manage and track tasks for the team. Tiles with the counts; tabs for an overview of the team's
// workload, my tasks, the team's tasks, tasks by patient, repeating tasks and completed ones; filters; a table with
// bulk actions; "Assign task" in a side panel; each task opens in its own panel. Everyone sees and updates the tasks
// given to them; roles with "Give and track tasks" also see their team's. See server/src/services/tasks.js.
import { useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading, Modal } from '../components/ui.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { Person, PriorityTag, StatusBadge, TaskForm, TaskPanel, dueText, plural, stamp, taskSub } from './tasks/taskKit.jsx';

const LIST_TABS = ['mine', 'team', 'patient', 'completed'];
const FILTER_KEYS = ['department', 'team', 'member', 'priority', 'status', 'date', 'q'];
const OPEN_STATUSES = [['', 'All open'], ['open', 'Pending'], ['in_progress', 'In progress'], ['overdue', 'Overdue'], ['any', 'Any status']];
const CLOSED_STATUSES = [['', 'All closed'], ['done', 'Completed'], ['not_done', 'Couldn’t do'], ['cancelled', 'Cancelled']];

function Tiles({ stats }) {
  const tiles = [
    ['Total', stats.total, 'clipboard', 'primary', 'Open, and closed in the last 7 days'],
    ['Pending', stats.pending, 'clock', 'warn'],
    ['In progress', stats.inProgress, 'activity', 'primary'],
    ['Completed', stats.completed, 'check', 'success', 'Last 7 days'],
    ['Overdue', stats.overdue, 'alert', 'danger'],
    ['Due today', stats.dueToday, 'calendar', 'violet'],
  ];
  return (
    <div className="task-tiles" role="list" aria-label="Task counts">
      {tiles.map(([label, value, icon, tone, hint]) => (
        <div key={label} className="task-tile" role="listitem" title={hint}>
          <span className={`stat-icon ${tone}`}><Icon name={icon} size={19} /></span>
          <span><b>{value}</b><small>{label}</small></span>
        </div>
      ))}
    </div>
  );
}

/** The ⋯ menu on a row. */
function RowMenu({ task, onOpen }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    const key = (e) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', key); };
  }, [open]);
  const items = [
    ['view', 'View details', true],
    ['start', 'Start', task.can.start],
    ['done', 'Mark completed', task.can.complete],
    ['not_done', 'Couldn’t do', task.can.notDone],
    ['edit', 'Edit or reassign', task.can.edit],
    ['cancel', 'Cancel task', task.can.cancel],
  ].filter((x) => x[2]);
  return (
    <div className="row-menu" ref={ref}>
      <button type="button" className="btn sm ghost icon-only" aria-label={`Actions: ${task.title}`} aria-expanded={open} onClick={() => setOpen(!open)}>
        <span aria-hidden="true">⋯</span>
      </button>
      {open && (
        <ul className="row-menu-list" role="menu">
          {items.map(([k, l]) => (
            <li key={k} role="none"><button type="button" role="menuitem" className={k === 'cancel' ? 'danger-text' : ''} onClick={() => { setOpen(false); onOpen(task, k); }}>{l}</button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The task table. `onOpen(task, mode)`: view, start, done, not_done, edit or cancel. `selected`/`onSelect` for bulk
 * actions; `closed` shows how each ended; `groupByPatient` puts a heading above each patient's tasks.
 */
export function TaskTable({ tasks, today, onOpen, selected = null, onSelect = null, hidePatient = false, closed = false, groupByPatient = false }) {
  const selectable = !!onSelect;
  const allIds = tasks.map((t) => t.id);
  const all = selectable && allIds.length > 0 && allIds.every((id) => selected.has(id));
  const cols = 5 + (selectable ? 1 : 0) - (hidePatient ? 1 : 0);
  let lastPatient = null;
  return (
    <div className="table-wrap">
      <table className="table task-table task-list">
        <thead>
          <tr>
            {selectable && <th scope="col" className="check-col"><input type="checkbox" aria-label="Select all" checked={all} onChange={(e) => onSelect(e.target.checked ? allIds : [], e.target.checked)} /></th>}
            <th scope="col">Task</th>
            {!hidePatient && <th scope="col">Patient</th>}
            <th scope="col">Assigned to</th>
            <th scope="col">{closed ? 'Closed' : 'Schedule / due'}</th>
            <th scope="col">Status</th>
            <th scope="col"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => {
            const head = groupByPatient && t.patient?.id !== lastPatient;
            lastPatient = t.patient?.id ?? null;
            return [
              head && (
                <tr key={`p-${t.patient?.id}`} className="task-group"><th colSpan={cols + 1} scope="colgroup">{t.patient ? `${t.patient.patientNo ? `${t.patient.patientNo} – ` : ''}${t.patient.name}` : 'No patient'}</th></tr>
              ),
              <tr key={t.id} className={t.overdue ? 'overdue' : ''}>
                {selectable && <td className="check-col"><input type="checkbox" aria-label={`Select ${t.title}`} checked={selected.has(t.id)} onChange={(e) => onSelect([t.id], e.target.checked)} /></td>}
                <td>
                  <button type="button" className="task-name" onClick={() => onOpen(t, 'view')}>{t.title}</button>
                  <span className="task-sub">{taskSub(t)}</span>
                  <span className="task-meta">{t.category && <span>{t.category.name}</span>}{t.priority !== 'medium' && <PriorityTag priority={t.priority} />}{t.schedule && <span><Icon name="refund" size={12} /> Repeats</span>}{t.files > 0 && <span><Icon name="file" size={12} /> {t.files}</span>}</span>
                </td>
                {!hidePatient && <td>{t.patient ? <span className="task-person"><Icon name="user" size={16} /><span><b>{t.patient.patientNo}</b><small>{t.patient.name}</small></span></span> : <span className="muted">—</span>}</td>}
                <td><Person name={t.assignedTo.me ? `${t.assignedTo.name} (me)` : t.assignedTo.name} sub={t.assignedTo.jobTitle || t.assignedTo.role} /></td>
                <td className="task-due-cell">
                  {closed
                    ? <span>{t.doneAt ? stamp(t.doneAt) : '—'}<small>{t.doneBy ? `by ${t.doneBy.name}` : ''}</small></span>
                    : <span><Icon name="calendar" size={14} /> {dueText(t, today)}{t.deadlineDate && <small>Deadline {t.deadlineDate === today ? 'today' : t.deadlineDate}{t.deadlineTime ? `, ${t.deadlineTime}` : ''}</small>}</span>}
                </td>
                <td><StatusBadge task={t} />{closed && t.note && <small className="task-note-cell">“{t.note}”</small>}</td>
                <td className="num task-menu-cell"><RowMenu task={t} onOpen={onOpen} /></td>
              </tr>,
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

function BulkBar({ ids, options, onDone, onClear }) {
  const { api } = useClinic();
  const [to, setTo] = useState('');
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async (action) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api('/tasks/bulk', { method: 'POST', body: { ids, action, assignedTo: to || null } });
      const verb = { reassign: 'reassigned', cancel: 'cancelled', start: 'started', done: 'marked completed' }[action];
      await onDone(`${plural(r.changed, 'task')} ${verb}.${r.skipped.length ? ` Skipped ${r.skipped.length}: ${r.skipped.map((s) => `${s.title} (${s.reason})`).join('; ')}.` : ''}`);
      setConfirm(false);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="bulk-bar" role="region" aria-label="Selected tasks">
      <b>{plural(ids.length, 'task')} selected</b>
      <button type="button" className="btn sm" disabled={busy} onClick={() => run('start')}>Start</button>
      <button type="button" className="btn sm" disabled={busy} onClick={() => run('done')}>Mark completed</button>
      {options.canGive && (
        <span className="bulk-reassign">
          <select className="input" aria-label="Reassign to" value={to} onChange={(e) => setTo(e.target.value)}>
            <option value="">Reassign to…</option>
            {options.assignees.map((a) => <option key={a.id} value={a.id}>{a.me ? `Me (${a.name})` : a.name}</option>)}
          </select>
          <button type="button" className="btn sm" disabled={busy || !to} onClick={() => run('reassign')}>Reassign</button>
        </span>
      )}
      {options.canGive && <button type="button" className="btn sm ghost danger-text" disabled={busy} onClick={() => setConfirm(true)}>Cancel tasks</button>}
      <button type="button" className="linklike small" onClick={onClear}>Clear</button>
      {error && <span className="error small">{error.fields?.assignedTo ?? error.message}</span>}
      {confirm && (
        <Modal title={`Cancel ${plural(ids.length, 'task')}?`} onClose={() => setConfirm(false)} actions={
          <>
            <button type="button" className="btn" onClick={() => setConfirm(false)} disabled={busy}>Keep them</button>
            <button type="button" className="btn danger-solid" onClick={() => run('cancel')} disabled={busy}>{busy ? 'Cancelling…' : 'Cancel tasks'}</button>
          </>
        }>
          <p>They leave each person’s list and each person is told. Tasks you can’t change are skipped.</p>
        </Modal>
      )}
    </div>
  );
}

function Filters({ tab, params, set, options }) {
  const v = (k) => params.get(k) ?? '';
  const statuses = tab === 'completed' ? CLOSED_STATUSES : OPEN_STATUSES;
  const teams = options.teams.filter((t) => !v('department') || t.departmentId === v('department'));
  const people = options.assignees.filter((a) => (!v('department') || a.departmentId === v('department')) && (!v('team') || a.teamIds.includes(v('team'))));
  const team = tab !== 'mine' && options.canSeeTeam;
  return (
    <div className="task-filters">
      {team && options.departments.length > 0 && (
        <select className="input" aria-label="Department" value={v('department')} onChange={(e) => set({ department: e.target.value, team: '', member: '' })}>
          <option value="">All departments</option>
          {options.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      )}
      {team && teams.length > 0 && (
        <select className="input" aria-label="Team" value={v('team')} onChange={(e) => set({ team: e.target.value, member: '' })}>
          <option value="">All teams</option>
          {teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      )}
      {team && (
        <select className="input" aria-label="Member" value={v('member')} onChange={(e) => set({ member: e.target.value })}>
          <option value="">All members</option>
          {people.map((a) => <option key={a.id} value={a.id}>{a.me ? `Me (${a.name})` : a.name}</option>)}
        </select>
      )}
      <select className="input" aria-label="Priority" value={v('priority')} onChange={(e) => set({ priority: e.target.value })}>
        <option value="">All priorities</option>
        <option value="high">High</option>
        <option value="medium">Medium</option>
        <option value="low">Low</option>
      </select>
      <select className="input" aria-label="Status" value={v('status')} onChange={(e) => set({ status: e.target.value })}>
        {statuses.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
      </select>
      <span className="task-date-filter">
        <input type="date" className="input" aria-label="Due on" value={v('date')} onChange={(e) => set({ date: e.target.value })} />
        {v('date') ? <button type="button" className="linklike small" onClick={() => set({ date: '' })}>Any date</button>
          : <button type="button" className="linklike small" onClick={() => set({ date: options.today })}>Today</button>}
      </span>
      <input type="search" className="input task-search" aria-label="Search tasks" placeholder="Search task or patient" defaultValue={v('q')} onKeyDown={(e) => e.key === 'Enter' && set({ q: e.currentTarget.value.trim() })} onBlur={(e) => e.currentTarget.value.trim() !== v('q') && set({ q: e.currentTarget.value.trim() })} />
    </div>
  );
}

function Overview({ options, onAssign, onBulk, onMember }) {
  const { to } = useClinic();
  const { data, error, reload } = useClinicData('/tasks/overview');
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const actions = [
    ['Create task', 'plus', () => onAssign()],
    ['Bulk assign', 'users', () => onBulk()],
    ['Task calendar', 'calendar', 'tasks/calendar'],
    ['Task reports', 'chart', 'tasks/reports'],
    ['Task templates', 'layers', 'tasks/templates'],
    ['Manage team', 'badge', 'teams'],
  ];
  return (
    <div className="task-overview">
      <section aria-label="Quick actions" className="quick-actions">
        {actions.map(([l, icon, go]) => (typeof go === 'string'
          ? <Link key={l} to={to(go)} className="quick-action"><Icon name={icon} size={18} /> {l}</Link>
          : <button key={l} type="button" className="quick-action" onClick={go} disabled={!options.canGive}><Icon name={icon} size={18} /> {l}</button>))}
      </section>

      <section className="card desk-card" aria-labelledby="workload-title">
        <div className="task-sec-head">
          <h2 id="workload-title">Workload today</h2>
          <span className="muted small">Busy: {data.busyAt}+ open tasks, or 3+ overdue</span>
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th scope="col">Person</th><th scope="col">Pending</th><th scope="col">In progress</th><th scope="col">Overdue</th><th scope="col">Due today</th><th scope="col">Done today</th><th scope="col">Availability</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {data.workload.map((w) => (
                <tr key={w.id} className={w.busy ? 'busy' : ''}>
                  <td>
                    <Person name={w.me ? `${w.name} (me)` : w.name} sub={[w.jobTitle || w.role, w.department, w.teams.join(', ')].filter(Boolean).join(' · ')} />
                    {w.busy && <span className="badge warn task-busy">Busy</span>}
                  </td>
                  <td>{w.pending ? <button type="button" className="linklike" onClick={() => onMember(w.id)}>{w.pending}</button> : 0}</td>
                  <td>{w.inProgress}</td>
                  <td>{w.overdue ? <span className="badge error">{w.overdue}</span> : 0}</td>
                  <td>{w.dueToday}</td>
                  <td>{w.doneToday}</td>
                  <td><span className={`avail ${w.availability.state}`}>{w.availability.label}</span></td>
                  <td className="num">{options.canGive && w.availability.state !== 'leave' && <button type="button" className="btn sm" onClick={() => onAssign(w.id)} aria-label={`Assign ${w.name} a task`}>Assign</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="teams-title">
        <div className="task-sec-head">
          <h2 id="teams-title">Teams</h2>
          <Link to={to('teams')} className="card-link">Manage teams <Icon name="chevron" size={14} /></Link>
        </div>
        {data.departments.length === 0 ? <p className="muted">No teams yet. Set them up under Teams & departments.</p> : data.departments.map((d) => (
          <div key={d.name} className="task-dept">
            <h3>{d.name}</h3>
            <div className="task-team-cards">
              {d.teams.map((t) => (
                <div key={t.id} className="card task-team-card">
                  <b>{t.name}</b>
                  <span className="muted small">Lead: {t.lead} · {plural(t.members, 'member')}</span>
                  <span className="small">{plural(t.active, 'active task')}{t.overdue ? <span className="badge error task-badge">{t.overdue} overdue</span> : null}</span>
                  <Link to={to(`tasks?tab=team&team=${t.id}`)} className="small">See tasks</Link>
                </div>
              ))}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}

function Recurring({ options, onEdit, reloadKey }) {
  const { api } = useClinic();
  const { data, error, reload } = useClinicData(`/tasks/schedules?k=${reloadKey}`);
  const [ending, setEnding] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failure, setFailure] = useState(null);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const setStatus = async (s, status) => {
    setBusy(true);
    setFailure(null);
    try {
      const r = await api(`/tasks/schedules/${s.id}/status`, { method: 'POST', body: { status } });
      setMessage(status === 'active' ? `Resumed: ${plural(r.made, 'task')} made.` : `${status === 'paused' ? 'Paused' : 'Ended'}: ${plural(r.cancelled, 'pending task')} cancelled.`);
      setEnding(null);
      await reload();
    } catch (err) {
      setFailure(err);
    } finally {
      setBusy(false);
    }
  };
  if (!data.schedules.length) return <p className="empty">No repeating tasks. Choose “Recurring” when you assign a task.</p>;
  return (
    <>
      {message && <div className="alert success mb-12" role="status">{message}</div>}
      {failure && <ErrorBox error={failure} />}
      <div className="table-wrap">
        <table className="table task-table">
          <thead><tr><th scope="col">Task</th><th scope="col">Patient</th><th scope="col">Assigned to</th><th scope="col">Repeats</th><th scope="col">Next</th><th scope="col">Done / missed</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
          <tbody>
            {data.schedules.map((s) => (
              <tr key={s.id}>
                <td><b>{s.title}</b><span className="task-sub">{s.medication ? `${s.medication.name} ${s.medication.dose} · ${s.medication.route}` : s.category?.name ?? ''}</span></td>
                <td>{s.patient ? `${s.patient.patientNo ?? ''} ${s.patient.name}` : <span className="muted">—</span>}</td>
                <td><Person name={s.assignedTo.name} /></td>
                <td className="small">{s.rule}</td>
                <td className="small">{s.nextDue ?? '—'}</td>
                <td>{s.done} / {s.missed ? <span className="badge error">{s.missed}</span> : 0}</td>
                <td><span className={`badge ${s.status === 'active' ? 'ok' : s.status === 'paused' ? 'warn' : 'muted'}`}>{s.status === 'active' ? 'Active' : s.status === 'paused' ? 'Paused' : 'Ended'}</span></td>
                <td className="num task-row-actions">
                  {s.can.edit && <button type="button" className="btn sm" onClick={() => onEdit(s)}>Edit</button>}
                  {s.can.pause && <button type="button" className="btn sm" disabled={busy} onClick={() => setStatus(s, 'paused')}>Pause</button>}
                  {s.can.resume && <button type="button" className="btn sm" disabled={busy} onClick={() => setStatus(s, 'active')}>Resume</button>}
                  {s.can.end && <button type="button" className="btn sm ghost danger-text" onClick={() => setEnding(s)}>End</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {ending && (
        <Modal title="End this repeating task?" onClose={() => setEnding(null)} actions={
          <>
            <button type="button" className="btn" onClick={() => setEnding(null)} disabled={busy}>Keep it</button>
            <button type="button" className="btn danger-solid" onClick={() => setStatus(ending, 'ended')} disabled={busy}>{busy ? 'Ending…' : 'End it'}</button>
          </>
        }>
          <p><b>{ending.title}</b> for {ending.assignedTo.name}. Its pending tasks still to come are cancelled; done and missed ones stay in the history.</p>
        </Modal>
      )}
      {!options.canGive && <p className="muted small mt-12">Repeating tasks given to you. Who set them up can change them.</p>}
    </>
  );
}

export default function Tasks() {
  const { user, to } = useClinic();
  const [params, setParams] = useSearchParams();
  const leads = !!user.tracksTeam;
  const asked = params.get('tab');
  const tab = asked ?? (leads ? 'team' : 'mine');
  const openTask = params.get('task');
  const query = new URLSearchParams();
  const listTab = LIST_TABS.includes(tab) ? tab : leads ? 'team' : 'mine';
  query.set('tab', listTab);
  if (LIST_TABS.includes(tab)) for (const k of FILTER_KEYS) if (params.get(k)) query.set(k, params.get(k));
  const { data, error, reload } = useClinicData(`/tasks?${query}`);
  const [panel, setPanel] = useState(null); // { kind: 'form'|'task', ... }
  const [message, setMessage] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => setSelected(new Set()), [tab, params.toString()]); // eslint-disable-line react-hooks/exhaustive-deps
  // Someone who may give tasks but has no one under them yet lands on their own tasks.
  const noTeam = !asked && tab === 'team' && data && !data.canSeeTeam;
  useEffect(() => { if (noTeam) setParams({ tab: 'mine' }, { replace: true }); }, [noTeam]); // eslint-disable-line react-hooks/exhaustive-deps
  const go = (next) => {
    setMessage('');
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) { if (v) p.set(k, v); else p.delete(k); }
    setParams(p);
  };
  const setTab = (k) => {
    setMessage('');
    setParams(k === (leads ? 'team' : 'mine') ? {} : { tab: k });
  };
  const changed = async (msg) => {
    setPanel(null);
    setMessage(msg);
    setReloadKey((n) => n + 1);
    await reload();
  };
  const closeTask = () => { if (openTask) go({ task: '' }); setPanel(null); };

  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data || noTeam) return <Loading />;
  const tabs = [
    data.canSeeTeam && ['overview', 'Overview'],
    ['mine', 'My tasks'],
    data.canSeeTeam && ['team', 'Team tasks'],
    ['patient', 'By patient'],
    ['recurring', 'Recurring'],
    ['completed', 'Completed'],
  ].filter(Boolean);
  const onOpen = (task, mode) => {
    if (mode === 'edit') setPanel({ kind: 'form', task });
    else setPanel({ kind: 'task', id: task.id, mode: mode === 'view' || mode === 'start' ? null : mode, start: mode === 'start' });
  };
  const select = (ids, on) => setSelected((s) => {
    const n = new Set(s);
    ids.forEach((id) => (on ? n.add(id) : n.delete(id)));
    return n;
  });
  const taskPanel = panel?.kind === 'task' ? panel : openTask ? { id: openTask, mode: null } : null;

  return (
    <div className="page desk-page tasks-page">
      <div className="page-head">
        <div>
          <h1>Tasks</h1>
          <p className="sub">{data.canSeeTeam ? 'Assign, manage and track tasks for your team' : 'Your tasks: start them, complete them, or say why you couldn’t'}</p>
        </div>
        {data.canGive && (
          <div className="head-actions">
            <Link to={to('tasks/calendar')} className="btn"><Icon name="calendar" size={16} /> Calendar</Link>
            <button type="button" className="btn primary" onClick={() => setPanel({ kind: 'form' })}><Icon name="plus" size={16} /> Assign task</button>
          </div>
        )}
      </div>
      {message && <div className="alert success mb-12" role="status">{message}</div>}

      <Tiles stats={data.stats} />

      <section className="card desk-card task-card">
        <div className="tabs task-tabs" role="tablist" aria-label="Tasks">
          {tabs.map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>

        {tab === 'overview' && (
          <Overview
            options={data}
            onAssign={(id) => setPanel({ kind: 'form', preset: id ? { assignees: [id] } : null })}
            onBulk={() => setPanel({ kind: 'form', bulk: true })}
            onMember={(id) => setParams({ tab: 'team', member: id })}
          />
        )}
        {tab === 'recurring' && <Recurring options={data} reloadKey={reloadKey} onEdit={(s) => setPanel({ kind: 'form', schedule: s })} />}
        {LIST_TABS.includes(tab) && (
          <>
            <Filters tab={tab} params={params} set={go} options={data} />
            {selected.size > 0 && <BulkBar ids={[...selected]} options={data} onDone={async (m) => { setSelected(new Set()); await changed(m); }} onClear={() => setSelected(new Set())} />}
            {data.tasks.length === 0 ? (
              <p className="empty">{tab === 'completed' ? 'Nothing completed or closed in the last 30 days.' : tab === 'mine' ? 'Nothing open for you. Well done.' : 'No open tasks match.'}</p>
            ) : (
              <TaskTable
                tasks={data.tasks}
                today={data.today}
                onOpen={onOpen}
                selected={selected}
                onSelect={tab === 'completed' ? null : select}
                closed={tab === 'completed'}
                groupByPatient={tab === 'patient'}
              />
            )}
            {data.tasks.length >= 300 && <p className="muted small mt-8">Showing the first 300. Narrow the filters to see the rest.</p>}
          </>
        )}
      </section>

      {panel?.kind === 'form' && (
        <TaskForm options={data} task={panel.task} schedule={panel.schedule} preset={panel.preset} bulk={panel.bulk} onClose={() => setPanel(null)} onDone={changed} />
      )}
      {taskPanel && (
        <StartingPanel
          key={taskPanel.id}
          id={taskPanel.id}
          mode={taskPanel.mode}
          start={taskPanel.start}
          onClose={closeTask}
          onEdit={(task) => setPanel({ kind: 'form', task })}
          onChanged={async (m) => { setMessage(m); await reload(); }}
        />
      )}
    </div>
  );
}

/** The task's panel; "Start" from the row menu starts it as the panel opens. */
function StartingPanel({ id, mode, start, onClose, onEdit, onChanged }) {
  const { api } = useClinic();
  const [ready, setReady] = useState(!start);
  const [error, setError] = useState(null);
  useEffect(() => {
    if (!start) return;
    api(`/tasks/${id}/status`, { method: 'POST', body: { status: 'in_progress' } })
      .then(() => onChanged('Started.'), setError)
      .finally(() => setReady(true));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!ready) return null;
  return (
    <>
      {error && <div className="alert error" role="alert">{error.message}</div>}
      <TaskPanel id={id} mode={mode} onClose={onClose} onEdit={onEdit} onChanged={onChanged} />
    </>
  );
}
