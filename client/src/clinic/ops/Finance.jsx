// The finance summary: money collected against refunds and approved expenses in a period, by month, method and category.
// It follows cash, so it isn't the clinic's profit, and says so.
import { useState } from 'react';
import { Link } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { Empty, ListTable, Tiles, Toolbar } from '../pageKit.jsx';
import { CardTitle } from '../visit/visitKit.jsx';
import { PageHead, plural, rangeOf, useMoney } from './opsKit.jsx';

const monthName = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

function Shares({ rows, money, empty }) {
  const max = Math.max(...rows.map((r) => r.amount), 0);
  if (!max) return <p className="muted">{empty}</p>;
  return <ul className="op-shares">{rows.filter((r) => r.amount > 0).map((r) => <li key={r.name ?? r.key}><span>{r.name ?? r.label}</span><b>{money(r.amount)}</b><i aria-hidden="true"><i style={{ width: `${(r.amount / max) * 100}%` }} /></i></li>)}</ul>;
}

export default function Finance() {
  const { to } = useClinic();
  const money = useMoney();
  const [range, setRange] = useState({ from: '', to: '' });
  const { data, error, reload } = useClinicData(`/finance/summary?${new URLSearchParams(range)}`);
  if (!data) return error ? <div className="page"><ErrorBox error={error} onRetry={reload} /></div> : <Loading />;
  const d = data;
  return (
    <div className="page desk-page pk-page op-page">
      <PageHead title="Finance summary" sub="Money that came in, less refunds and approved expenses. It follows payments, so it isn’t your profit." />
      <Toolbar>
        <span className="pk-range op-range">
          <input type="date" className="input" aria-label="From" max={d.range.today} value={range.from || d.range.from} onChange={(e) => setRange(rangeOf(e.target.value, range.to || d.range.to, 'from'))} /> to
          <input type="date" className="input" aria-label="To" max={d.range.today} value={range.to || d.range.to} onChange={(e) => setRange(rangeOf(range.from || d.range.from, e.target.value, 'to'))} />
        </span>
      </Toolbar>
      {error && <div className="mb-16"><ErrorBox error={error} /></div>}
      <Tiles className="four" items={[
        { label: 'Collected', value: money(d.collected), sub: d.refunds ? `${money(d.refunds)} refunded` : 'no refunds', icon: 'cash', tone: 'teal' },
        { label: 'Expenses', value: money(d.expenses), sub: d.waiting.count ? `${d.waiting.count} more waiting: ${money(d.waiting.total)}` : 'approved', icon: 'receipt', tone: 'amber' },
        { label: 'Left over', value: money(d.result), sub: 'collected less refunds and expenses', icon: 'chart', tone: d.result < 0 ? 'red' : 'blue' },
        { label: 'Still owed by patients', value: money(d.receivables), sub: plural(d.openInvoices, 'open invoice'), icon: 'clock', tone: 'violet' },
      ]} />
      <div className="two-col even">
        <section className="card rec-card" aria-labelledby="fi-cat">
          <CardTitle id="fi-cat" icon="receipt" tone="amber" title="Expenses by category"><Link className="btn sm" to={to('expenses')}>Expenses</Link></CardTitle>
          <Shares rows={d.categories} money={money} empty="No approved expenses in this period." />
        </section>
        <section className="card rec-card" aria-labelledby="fi-met">
          <CardTitle id="fi-met" icon="card" tone="teal" title="Collected by method"><Link className="btn sm" to={to('collections')}>Collections</Link></CardTitle>
          <Shares rows={d.methods} money={money} empty="Nothing collected in this period." />
        </section>
      </div>
      <section className="card rec-card mt-16" aria-labelledby="fi-mon">
        <CardTitle id="fi-mon" icon="calendar" tone="blue" title="By month" />
        {d.months.length === 0 ? <Empty>Nothing in this period.</Empty> : (
          <ListTable className="compact">
            <thead><tr><th scope="col">Month</th><th scope="col" className="num">Collected</th><th scope="col" className="num">Refunds</th><th scope="col" className="num">Expenses</th><th scope="col" className="num">Left over</th></tr></thead>
            <tbody>{d.months.map((m) => <tr key={m.month}><td>{monthName(m.month)}</td><td className="num">{money(m.collected)}</td><td className="num">{money(m.refunds)}</td><td className="num">{money(m.expenses)}</td><td className="num"><b>{money(m.result)}</b></td></tr>)}</tbody>
          </ListTable>
        )}
      </section>
    </div>
  );
}
