// Task reports for a period: completion by person, department and category, what is overdue now, tasks that
// couldn't be done (missed doses and other exceptions, with the reason), and who did what.
import { Link, useSearchParams } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { addDays } from '../desk/deskKit.jsx';
import { CardHead, Empty, ListTable, Person, Tiles, Toolbar } from '../pageKit.jsx';
import { stamp } from './taskKit.jsx';

const dayOf = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const pct = (r) => (r == null ? '—' : `${r}%`);

/** A completion rate as a short bar with its figure. */
const Rate = ({ r }) => (r == null ? '—' : (
  <span className="pk-rate"><span className="plan-bar" aria-hidden="true"><span style={{ width: `${r}%` }} /></span>{r}%</span>
));

/** `figures`: rows are mostly numbers, shown side by side on phones. */
function Table({ title, icon, tone, cols, rows, figures, empty = 'Nothing in this period.' }) {
  return (
    <section className="card desk-card" aria-label={title}>
      <CardHead icon={icon} tone={tone} title={title}>{rows.length > 0 && <span className="seg-count">{rows.length}</span>}</CardHead>
      {rows.length === 0 ? <Empty icon={icon}>{empty}</Empty> : (
        <ListTable className={figures ? 'compact figures' : 'compact'}>
            <thead><tr>{cols.map(([l]) => <th key={l} scope="col">{l}</th>)}</tr></thead>
            <tbody>{rows.map((r, i) => <tr key={r.id ?? `${r.name}${i}`}>{cols.map(([l, f]) => <td key={l}>{f(r)}</td>)}</tr>)}</tbody>
          </ListTable>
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
  const span = Math.round((Date.parse(data.to) - Date.parse(data.from)) / 86400000) + 1;
  const rate = [['Completion', (r) => <Rate r={r.rate} />]];
  return (
    <div className="page desk-page tasks-page pk-page">
      <div className="page-head">
        <div>
          <h1>Task reports</h1>
          <p className="sub">Tasks due from {dayOf(data.from)} to {dayOf(data.to)}, for the people you cover.</p>
        </div>
      </div>
      <Toolbar>
        <div className="seg pk-seg" role="group" aria-label="Period">
          {[7, 30, 90].map((d) => (
            <button key={d} type="button" className={span === d ? 'on' : ''} aria-pressed={span === d} onClick={() => preset(d)}>{d} days</button>
          ))}
        </div>
        <div className="pk-range">
          <input type="date" className="input" aria-label="From" value={data.from} max={data.to} onChange={(e) => e.target.value && setParams({ from: e.target.value, to: data.to })} />
          <span className="muted">to</span>
          <input type="date" className="input" aria-label="To" value={data.to} min={data.from} onChange={(e) => e.target.value && setParams({ from: data.from, to: e.target.value })} />
        </div>
      </Toolbar>

      <Tiles className="six" items={[
        { label: 'Tasks', value: t.tasks, icon: 'listChecks', tone: 'blue' },
        { label: 'Completed', value: t.done, icon: 'check', tone: 'teal' },
        { label: 'Completion rate', value: pct(t.rate), icon: 'chart', tone: 'violet' },
        { label: 'On time', value: t.onTime, icon: 'clock', tone: 'teal' },
        { label: 'Couldn’t do', value: t.notDone, icon: 'alert', tone: 'amber' },
        { label: 'Overdue now', value: t.overdue, icon: 'bell', tone: 'red' },
      ]} />

      <div className="report-stack">
        <Table
          title="By person" icon="user" tone="blue" figures
          rows={data.byPerson}
          cols={[['Person', (r) => <Person name={r.name} />], ['Department', (r) => r.department ?? '—'], ['Tasks', (r) => r.tasks], ['Completed', (r) => r.done], ['On time', (r) => r.onTime], ['Couldn’t do', (r) => r.notDone], ['Open', (r) => r.open], ['Overdue', (r) => r.overdue], ...rate]}
        />
        <Table
          title="By department" icon="building" tone="violet" figures
          rows={data.byDepartment}
          cols={[['Department', (r) => <b>{r.name}</b>], ['People', (r) => r.people], ['Tasks', (r) => r.tasks], ['Completed', (r) => r.done], ['Couldn’t do', (r) => r.notDone], ['Open', (r) => r.open], ['Overdue', (r) => r.overdue], ...rate]}
        />
        <Table
          title="By category" icon="layers" tone="teal" figures
          rows={data.byCategory}
          cols={[['Category', (r) => <b>{r.name}</b>], ['Tasks', (r) => r.tasks], ['Completed', (r) => r.done], ['Couldn’t do', (r) => r.notDone], ...rate]}
        />
        <Table
          title="Overdue now" icon="bell" tone="red"
          rows={data.overdue}
          empty="Nothing overdue."
          cols={[['Task', (r) => <Link to={to(`tasks?task=${r.id}`)}>{r.title}</Link>], ['Patient', (r) => r.patient ?? '—'], ['Assigned to', (r) => r.assignee], ['Due', (r) => r.due], ['Priority', (r) => r.priority]]}
        />
        <Table
          title="Couldn’t do (missed doses and other exceptions)" icon="alert" tone="amber"
          rows={data.exceptions}
          empty="None in this period."
          cols={[
            ['Task', (r) => <Link to={to(`tasks?task=${r.id}`)}>{r.title}</Link>],
            ['Medicine', (r) => (r.medication ? `${r.medication.name} ${r.medication.dose} · ${r.medication.route}` : '—')],
            ['Patient', (r) => r.patient ?? '—'], ['Assigned to', (r) => r.assignee], ['Due', (r) => r.due ?? '—'], ['Reason', (r) => r.reason], ['Recorded', (r) => `${stamp(r.at)}${r.by ? ` by ${r.by}` : ''}`],
          ]}
        />
        <Table
          title="Activity" icon="activity" tone="blue"
          rows={data.activity}
          cols={[['When', (r) => <span className="nowrap muted">{stamp(r.at)}</span>], ['Who', (r) => r.by], ['What', (r) => r.what], ['Task', (r) => r.title], ['Details', (r) => r.detail]]}
        />
      </div>
    </div>
  );
}
