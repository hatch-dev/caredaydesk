// Task calendar: the tasks the person sees by day, week or month, filtered by team, person, status or text. A task
// opens in its panel, where it can be done, rescheduled or reassigned (Edit).
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { addDays, longDate } from '../desk/deskKit.jsx';
import { TaskForm, TaskPanel, initialsOf } from './taskKit.jsx';

const isoDow = (iso) => ((new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;
const weekStart = (iso) => addDays(iso, 1 - isoDow(iso));
const monthStart = (iso) => `${iso.slice(0, 8)}01`;
const monthEnd = (iso) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).toISOString().slice(0, 10);
const fmt = (iso, opts) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' });
const STATUS_CLASS = { open: 'pending', in_progress: 'progress', done: 'done', not_done: 'missed', cancelled: 'cancelled' };

function range(view, day) {
  if (view === 'day') return [day, day];
  if (view === 'week') return [weekStart(day), addDays(weekStart(day), 6)];
  return [weekStart(monthStart(day)), addDays(weekStart(monthEnd(day)), 6)];
}

function Chip({ t, onOpen, full = false }) {
  return (
    <button type="button" className={`cal-task ${STATUS_CLASS[t.status]}${t.overdue ? ' overdue' : ''}${t.priority === 'high' ? ' high' : ''}`} onClick={() => onOpen(t)} title={`${t.title} · ${t.assignedTo.name}${t.patient ? ` · ${t.patient.name}` : ''} · ${t.statusLabel}`}>
      <span className="cal-time">{t.dueTime ?? 'Day'}</span>
      <span className="cal-title">{t.title}</span>
      {full ? <span className="cal-who">{t.assignedTo.name}{t.patient ? ` · ${t.patient.name}` : ''}</span> : <span className="cal-initials" aria-hidden="true">{initialsOf(t.assignedTo.name)}</span>}
    </button>
  );
}

export default function TaskCalendar() {
  const { to } = useClinic();
  const [params, setParams] = useSearchParams();
  const opts = useClinicData('/tasks/options');
  const today = opts.data?.today;
  const view = ['day', 'week', 'month'].includes(params.get('view')) ? params.get('view') : 'week';
  const day = params.get('day') || today;
  const [from, until] = day ? range(view, day) : [null, null];
  const filter = new URLSearchParams();
  for (const k of ['team', 'member', 'status', 'q']) if (params.get(k)) filter.set(k, params.get(k));
  const { data, error, reload } = useClinicData(from ? `/tasks/calendar?from=${from}&to=${until}&${filter}` : null);
  const [panel, setPanel] = useState(null);
  const [message, setMessage] = useState('');
  const set = (next) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) { if (v) p.set(k, v); else p.delete(k); }
    setParams(p);
  };
  const step = (n) => set({ day: view === 'day' ? addDays(day, n) : view === 'week' ? addDays(day, 7 * n) : `${fmtMonth(day, n)}` });

  if (opts.error || error) return <div className="page"><ErrorBox error={opts.error ?? error} onRetry={() => { opts.reload(); reload(); }} /></div>;
  if (!opts.data || !data) return <Loading />;
  const o = opts.data;
  const byDay = new Map();
  for (const t of data.tasks) byDay.set(t.dueDate, [...(byDay.get(t.dueDate) ?? []), t]);
  const open = (t) => setPanel({ kind: 'task', id: t.id });
  const title = view === 'day' ? longDate(day) : view === 'week' ? `${fmt(from, { day: 'numeric', month: 'short' })} – ${fmt(until, { day: 'numeric', month: 'short', year: 'numeric' })}` : fmt(day, { month: 'long', year: 'numeric' });

  const days = [];
  for (let d = from; d <= until; d = addDays(d, 1)) days.push(d);
  return (
    <div className="page desk-page tasks-page">
      <div className="page-head">
        <div>
          <p className="breadcrumbs"><Link to={to('tasks')}>Tasks</Link></p>
          <h1>Task calendar</h1>
          <p className="sub">Scheduled tasks by date and time. Open one to complete, reschedule or reassign it.</p>
        </div>
        {o.canGive && <div className="head-actions"><button type="button" className="btn primary" onClick={() => setPanel({ kind: 'form' })}><Icon name="plus" size={16} /> Assign task</button></div>}
      </div>
      {message && <div className="alert success mb-12" role="status">{message}</div>}

      <section className="card desk-card">
        <div className="cal-bar">
          <div className="cal-nav">
            <button type="button" className="btn sm" onClick={() => step(-1)} aria-label="Earlier">‹</button>
            <button type="button" className="btn sm" onClick={() => set({ day: '' })}>Today</button>
            <button type="button" className="btn sm" onClick={() => step(1)} aria-label="Later">›</button>
            <h2>{title}</h2>
          </div>
          <div className="seg" role="group" aria-label="View">
            {[['day', 'Day'], ['week', 'Week'], ['month', 'Month']].map(([k, l]) => <button key={k} type="button" className={view === k ? 'on' : ''} aria-pressed={view === k} onClick={() => set({ view: k === 'week' ? '' : k })}>{l}</button>)}
          </div>
        </div>
        <div className="task-filters">
          {o.canSeeTeam && o.teams.length > 0 && (
            <select className="input" aria-label="Team" value={params.get('team') ?? ''} onChange={(e) => set({ team: e.target.value, member: '' })}>
              <option value="">All teams</option>
              {o.teams.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          )}
          {o.canSeeTeam && (
            <select className="input" aria-label="Member" value={params.get('member') ?? ''} onChange={(e) => set({ member: e.target.value })}>
              <option value="">All members</option>
              {o.assignees.filter((a) => !params.get('team') || a.teamIds.includes(params.get('team'))).map((a) => <option key={a.id} value={a.id}>{a.me ? `Me (${a.name})` : a.name}</option>)}
            </select>
          )}
          <select className="input" aria-label="Status" value={params.get('status') ?? ''} onChange={(e) => set({ status: e.target.value })}>
            <option value="">All but cancelled</option>
            <option value="active">Open</option>
            <option value="overdue">Overdue</option>
            <option value="done">Completed</option>
            <option value="not_done">Couldn’t do</option>
            <option value="cancelled">Cancelled</option>
          </select>
          <input type="search" className="input task-search" aria-label="Patient or task" placeholder="Patient or task" defaultValue={params.get('q') ?? ''} onKeyDown={(e) => e.key === 'Enter' && set({ q: e.currentTarget.value.trim() })} />
        </div>

        {view === 'day' && (
          <div className="cal-day">
            {(byDay.get(day) ?? []).length === 0 ? <p className="empty">Nothing scheduled.</p> : (byDay.get(day) ?? []).map((t) => <Chip key={t.id} t={t} onOpen={open} full />)}
          </div>
        )}
        {view !== 'day' && (
          <div className={`cal-grid ${view}`} role="grid" aria-label={title}>
            {days.slice(0, 7).map((d) => <div key={`h${d}`} className="cal-head" role="columnheader">{fmt(d, { weekday: 'short' })}</div>)}
            {days.map((d) => {
              const list = byDay.get(d) ?? [];
              const shown = view === 'month' ? list.slice(0, 3) : list;
              return (
                <div key={d} role="gridcell" className={`cal-cell${d === today ? ' today' : ''}${view === 'month' && d.slice(0, 7) !== day.slice(0, 7) ? ' outside' : ''}`}>
                  <button type="button" className="cal-date" onClick={() => set({ view: 'day', day: d })} aria-label={`Open ${longDate(d)}`}>{fmt(d, { day: 'numeric' })}</button>
                  {shown.map((t) => <Chip key={t.id} t={t} onOpen={open} />)}
                  {list.length > shown.length && <button type="button" className="linklike small" onClick={() => set({ view: 'day', day: d })}>+{list.length - shown.length} more</button>}
                </div>
              );
            })}
          </div>
        )}
        <p className="cal-legend muted small">
          <span className="cal-dot pending" /> Pending <span className="cal-dot progress" /> In progress <span className="cal-dot done" /> Completed <span className="cal-dot missed" /> Couldn’t do <span className="cal-dot overdue" /> Overdue
        </p>
      </section>

      {panel?.kind === 'form' && <TaskForm options={o} task={panel.task} onClose={() => setPanel(null)} onDone={async (m) => { setPanel(null); setMessage(m); await reload(); }} />}
      {panel?.kind === 'task' && <TaskPanel id={panel.id} onClose={() => setPanel(null)} onEdit={(task) => setPanel({ kind: 'form', task })} onChanged={async (m) => { setMessage(m); await reload(); }} />}
    </div>
  );
}

/** The first day of the month `n` months from `iso`'s. */
function fmtMonth(iso, n) {
  const y = Number(iso.slice(0, 4));
  const m = Number(iso.slice(5, 7)) - 1 + n;
  return new Date(Date.UTC(y, m, 1)).toISOString().slice(0, 10);
}
