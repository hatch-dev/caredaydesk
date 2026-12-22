// Task reports for a period: completion by person, department and category, what is overdue now, tasks that
// couldn't be done (missed doses and other exceptions, with the reason), and who did what.
import { Link, useSearchParams } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { addDays } from '../desk/deskKit.jsx';
import { stamp } from './taskKit.jsx';

const pct = (r) => (r == null ? '—' : `${r}%`);

function Table({ title, cols, rows, empty = 'Nothing in this period.' }) {
  return (
    <section className="card desk-card" aria-label={title}>
      <h2>{title}</h2>
      {rows.length === 0 ? <p className="muted">{empty}</p> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr>{cols.map(([l]) => <th key={l} scope="col">{l}</th>)}</tr></thead>
            <tbody>{rows.map((r, i) => <tr key={r.id ?? `${r.name}${i}`}>{cols.map(([l, f]) => <td key={l}>{f(r)}</td>)}</tr>)}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export default function TaskReports() {
  const { to } = useClinic();
  const [params, setParams] = useSearchParams();
  const q = new URLSearchParams();
  if (params.get('from')) q.set('from', params.get('from'));
  if (params.get('to')) q.set('to', params.get('to'));
  const { data, error, reload } = useClinicData(`/tasks/reports?${q}`);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const t = data.total;
  const preset = (days) => setParams({ from: addDays(data.to, -(days - 1)), to: data.to });
  const rate = [['Completion', (r) => pct(r.rate)]];
  return (
    <div className="page desk-page tasks-page">
      <div className="page-head">
        <div>
          <p className="breadcrumbs"><Link to={to('tasks')}>Tasks</Link></p>
          <h1>Task reports</h1>
          <p className="sub">Tasks due from {data.from} to {data.to}, for the people you cover.</p>
        </div>
        <div className="head-actions report-period">
          <button type="button" className="btn sm" onClick={() => preset(7)}>7 days</button>
          <button type="button" className="btn sm" onClick={() => preset(30)}>30 days</button>
          <button type="button" className="btn sm" onClick={() => preset(90)}>90 days</button>
          <input type="date" className="input" aria-label="From" value={data.from} max={data.to} onChange={(e) => e.target.value && setParams({ from: e.target.value, to: data.to })} />
          <input type="date" className="input" aria-label="To" value={data.to} min={data.from} onChange={(e) => e.target.value && setParams({ from: data.from, to: e.target.value })} />
        </div>
      </div>

      <div className="task-tiles" role="list" aria-label="Totals">
        {[['Tasks', t.tasks], ['Completed', t.done], ['Completion rate', pct(t.rate)], ['On time', t.onTime], ['Couldn’t do', t.notDone], ['Overdue now', t.overdue]].map(([l, v]) => (
          <div key={l} className="task-tile" role="listitem"><span><b>{v}</b><small>{l}</small></span></div>
        ))}
      </div>

      <div className="report-stack">
        <Table
          title="By person"
          rows={data.byPerson}
          cols={[['Person', (r) => <b>{r.name}</b>], ['Department', (r) => r.department ?? '—'], ['Tasks', (r) => r.tasks], ['Completed', (r) => r.done], ['On time', (r) => r.onTime], ['Couldn’t do', (r) => r.notDone], ['Open', (r) => r.open], ['Overdue', (r) => r.overdue], ...rate]}
        />
        <Table
          title="By department"
          rows={data.byDepartment}
          cols={[['Department', (r) => <b>{r.name}</b>], ['People', (r) => r.people], ['Tasks', (r) => r.tasks], ['Completed', (r) => r.done], ['Couldn’t do', (r) => r.notDone], ['Open', (r) => r.open], ['Overdue', (r) => r.overdue], ...rate]}
        />
        <Table
          title="By category"
          rows={data.byCategory}
          cols={[['Category', (r) => <b>{r.name}</b>], ['Tasks', (r) => r.tasks], ['Completed', (r) => r.done], ['Couldn’t do', (r) => r.notDone], ...rate]}
        />
        <Table
          title="Overdue now"
          rows={data.overdue}
          empty="Nothing overdue."
          cols={[['Task', (r) => <Link to={to(`tasks?task=${r.id}`)}>{r.title}</Link>], ['Patient', (r) => r.patient ?? '—'], ['Assigned to', (r) => r.assignee], ['Due', (r) => r.due], ['Priority', (r) => r.priority]]}
        />
        <Table
          title="Couldn’t do (missed doses and other exceptions)"
          rows={data.exceptions}
          empty="None in this period."
          cols={[
            ['Task', (r) => <Link to={to(`tasks?task=${r.id}`)}>{r.title}</Link>],
            ['Medicine', (r) => (r.medication ? `${r.medication.name} ${r.medication.dose} · ${r.medication.route}` : '—')],
            ['Patient', (r) => r.patient ?? '—'], ['Assigned to', (r) => r.assignee], ['Due', (r) => r.due ?? '—'], ['Reason', (r) => r.reason], ['Recorded', (r) => `${stamp(r.at)}${r.by ? ` by ${r.by}` : ''}`],
          ]}
        />
        <Table
          title="Activity"
          rows={data.activity}
          cols={[['When', (r) => stamp(r.at)], ['Who', (r) => r.by], ['What', (r) => r.what], ['Task', (r) => r.title], ['Details', (r) => r.detail]]}
        />
      </div>
    </div>
  );
}
