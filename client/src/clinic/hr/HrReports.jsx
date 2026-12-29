// HR reports: employees, attendance, leave and payroll for a period, by person or by department, as CSV or PDF.
import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { csvCell } from '../../format.js';
import { useClinic, useClinicData } from '../session.jsx';
import { HR_KEYS, useClinicMeta } from '../ClinicLayout.jsx';
import { Empty, ListTable, Seg, Toolbar } from '../pageKit.jsx';
import { fmtMinutes } from '../WeekEditor.jsx';
import { PageHead, rangeOf, shortDay, useFilter, useMoney } from '../ops/opsKit.jsx';
import { HrGate, saveCsv } from './hrKit.jsx';

export default function HrReports() {
  return <HrGate need={HR_KEYS}><Report /></HrGate>;
}
function Report() {
  const { api } = useClinic();
  const meta = useClinicMeta();
  const money = useMoney();
  const [kind, setKind] = useFilter('kind', '');
  const [department, setDepartment] = useFilter('department', '');
  const [by, setBy] = useFilter('by', 'person');
  const [range, setRange] = useState({ from: '', to: '' });
  const query = new URLSearchParams({ kind, department, ...range });
  const { data: r, error, reload } = useClinicData(`/hr/reports?${query}`);
  const [failure, setFailure] = useState(null);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!r) return <Loading />;
  const show = (c, v) => (v == null || v === '' ? '' : c.type === 'day' ? shortDay(v) : c.type === 'minutes' ? (v ? fmtMinutes(v) : '') : c.type === 'money' ? money(v) : v);
  const plain = (c, v) => (c.type === 'minutes' ? Math.round((v / 60) * 100) / 100 : v ?? '');
  const label = r.kinds.find((k) => k.key === r.kind).label;
  const people = by === 'person';
  const cols = people ? r.cols : r.sums;
  const numeric = (c) => ['number', 'minutes', 'money'].includes(c.type);
  const period = r.period ? `${shortDay(r.from)} to ${shortDay(r.to)}` : shortDay(r.today);
  const take = async (as) => {
    setFailure(null);
    try {
      // Written in the audit log before it leaves the app.
      await api(`/hr/reports/export?${new URLSearchParams({ kind: r.kind, department, from: r.from, to: r.to, as })}`);
      if (as === 'pdf') { window.print(); return; }
      const head = [...(people ? ['Name', 'Designation', 'Department'] : ['Department', 'People']), ...cols.map((c) => (c.type === 'minutes' ? `${c.label} (hours)` : c.label))];
      const rows = people ? r.rows.map((x) => [x.name, x.job, x.department, ...cols.map((c) => plain(c, x[c.key]))]) : r.groups.map((g) => [g.name, g.people, ...cols.map((c) => plain(c, g[c.key]))]);
      const total = people ? ['Total', '', '', ...cols.map((c) => (numeric(c) ? plain(c, r.totals[c.key]) : ''))] : ['Total', r.totals.people, ...cols.map((c) => plain(c, r.totals[c.key]))];
      saveCsv(`hr-${r.kind}-${r.from}-to-${r.to}.csv`, [head, ...rows, total].map((l) => l.map(csvCell).join(',')).join('\r\n'));
    } catch (err) { setFailure(err); }
  };
  return (
    <div className="page desk-page pk-page reports-page hr-report">
      <PageHead title="HR reports">
        <button type="button" className="btn" disabled={!r.rows.length} onClick={() => take('csv')}><Icon name="download" size={15} /> Export CSV</button>
        <button type="button" className="btn" disabled={!r.rows.length} onClick={() => take('pdf')}><Icon name="file" size={15} /> Export PDF</button>
      </PageHead>
      <p className="print-only"><strong>{meta.clinicName ? `${meta.clinicName} · ` : ''}{label}</strong> · {period}</p>
      {failure && <div className="mb-16"><ErrorBox error={failure} /></div>}
      <div className="mb-16 no-print"><Seg label="Report" options={r.kinds.map((k) => [k.key, k.label])} value={r.kind} onChange={setKind} /></div>
      <Toolbar>
        <Seg label="Rows" options={[['person', 'By person'], ['department', 'By department']]} value={by} onChange={setBy} />
        <select className="input op-sel" aria-label="Department" value={department} onChange={(e) => setDepartment(e.target.value)}><option value="">All departments</option>{r.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}<option value="none">No department</option></select>
        {r.period && (
          <span className="pk-range">
            <input type="date" className="input" aria-label="From" value={r.from} onChange={(e) => e.target.value && setRange(rangeOf(e.target.value, r.to, 'from'))} /> to
            <input type="date" className="input" aria-label="To" value={r.to} onChange={(e) => e.target.value && setRange(rangeOf(r.from, e.target.value, 'to'))} />
          </span>
        )}
      </Toolbar>
      <section className="card pk-list" aria-label={label}>
        {r.rows.length === 0 ? <Empty icon="chart">Nothing in this period.</Empty> : (
          <ListTable className="at-table">
            <thead><tr><th>{people ? 'Name' : 'Department'}</th>{people ? <th>Department</th> : <th className="num">People</th>}{cols.map((c) => <th key={c.key} className={numeric(c) ? 'num' : ''}>{c.label}</th>)}</tr></thead>
            <tbody>
              {people ? r.rows.map((x) => <tr key={x.id}><td><b>{x.name}</b><span className="muted small block">{x.job}</span></td><td>{x.department}</td>{cols.map((c) => <td key={c.key} className={numeric(c) ? 'num' : ''}>{show(c, x[c.key])}</td>)}</tr>)
                : r.groups.map((g) => <tr key={g.name}><td><b>{g.name}</b></td><td className="num">{g.people}</td>{cols.map((c) => <td key={c.key} className="num">{show(c, g[c.key])}</td>)}</tr>)}
              {(r.sums.length > 0 || !people) && <tr className="hr-total"><td><b>Total</b></td>{people ? <td>{r.rows.length} people</td> : <td className="num">{r.totals.people}</td>}{cols.map((c) => <td key={c.key} className={numeric(c) ? 'num' : ''}>{numeric(c) ? <b>{show(c, r.totals[c.key])}</b> : ''}</td>)}</tr>}
            </tbody>
          </ListTable>
        )}
      </section>
    </div>
  );
}
