// Lab finance: every charged test with what the patient has paid and still owes, and what the lab is due for it, over a
// period. The same figures print as the lab's own financial report, or download as CSV.
import { useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import PrintSheet from '../../components/PrintSheet.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { csvCell } from '../../format.js';
import { useClinic, useClinicData } from '../session.jsx';
import { CardHead, Empty, ListTable, SearchBox, Seg, Tiles, Toolbar } from '../pageKit.jsx';
import LabFinanceReport from './LabFinanceReport.jsx';
import LabPayouts from './LabPayouts.jsx';
import { PageHead, plural, rangeOf, shortDay, useMoney } from './opsKit.jsx';
import '../../styles/lab-finance.css';

const PERIODS = [['month', 'This month'], ['last', 'Last month'], ['year', 'This year'], ['all', 'All dates'], ['dates', 'Choose dates']];
const TONE = { paid: 'ok', part: 'warn', unpaid: 'danger', to_bill: 'info', refunded: 'muted', cancelled: 'muted' };
const SHOW = {
  all: () => true, paid: (r) => r.state === 'paid', owing: (r) => r.state === 'unpaid' || r.state === 'part', to_bill: (r) => r.state === 'to_bill',
  back: (r) => r.state === 'refunded' || r.state === 'cancelled',
};
const PAGE = 50;
const CSV = [['Date', 'date'], ['Lab order', 'orderNo'], ['Test', 'test'], ['Patient', 'patient'], ['Patient ID', 'patientNo'], ['Invoice', 'invoiceNo'], ['Status', 'stateLabel'], ['Test charge', 'amount'],
  ['Paid', 'paid'], ['Unpaid', 'unpaid'], ['Refunded', 'refunded'], ['Last paid on', 'paidOn'], ['Paid by', 'paidBy'], ['Due to the lab', 'payable'], ['Earned by the lab', 'earned'], ['Pending for the lab', 'pending']];

function download(d) {
  const total = { date: 'Total', ...d.totals };
  const text = [CSV.map(([h]) => h), ...[...d.rows, total].map((r) => CSV.map(([, k]) => r[k] ?? ''))].map((l) => l.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([`\uFEFF${text}`], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = `lab-finance-${d.range.from ? `${d.range.from}-to-${d.range.to}` : `up-to-${d.range.today}`}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export default function LabFinance() {
  const { to, api } = useClinic();
  const money = useMoney();
  const [f, setF] = useState({ period: 'month', from: '', to: '' });
  const [show, setShow] = useState('all');
  const [q, setQ] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [printing, setPrinting] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const { data, error, reload } = useClinicData(`/lab/finance?${new URLSearchParams(f)}`);
  if (!data) return error ? <div className="page"><ErrorBox error={error} onRetry={reload} /></div> : <Loading />;
  const { totals: t, range } = data;

  const change = (next) => { setF(next); setShown(PAGE); setFailure(null); };
  const setPeriod = (period) => change(period === 'dates' ? { period, from: range.from ?? `${range.today.slice(0, 4)}-01-01`, to: range.to ?? range.today } : { period, from: '', to: '' });
  const setDate = (k, v) => { if (v) change({ period: 'dates', ...rangeOf(k === 'from' ? v : f.from, k === 'to' ? v : f.to, k) }); };
  // Printing and downloading take the whole period, fresh, and are noted in the audit log.
  const take = async (then) => {
    setBusy(true);
    setFailure(null);
    try {
      then(await api('/lab/finance/export', { method: 'POST', body: f }));
    } catch (err) {
      setFailure(err);
    } finally {
      setBusy(false);
    }
  };

  const count = (k) => data.rows.filter(SHOW[k]).length;
  const options = [['all', 'All', t.count], ['paid', 'Paid', count('paid')], ['owing', 'Unpaid', count('owing')], ['to_bill', 'Not billed', count('to_bill')]];
  if (count('back') || show === 'back') options.push(['back', 'Refunded', count('back')]);
  const term = q.trim().toLowerCase();
  const rows = data.rows.filter((r) => SHOW[show](r) && (!term || [r.test, r.patient, r.patientNo, r.orderNo, r.invoiceNo].some((x) => x?.toLowerCase().includes(term))));

  return (
    <div className="page desk-page pk-page op-page lf-page">
      <PageHead title="Lab finance" sub="What patients paid and owe for each test, and what the lab is due.">
        <button type="button" className="btn" disabled={busy || !t.count} onClick={() => take(download)}><Icon name="download" size={15} /> Download CSV</button>
        <button type="button" className="btn primary" disabled={busy || (!t.count && !data.payouts.length)} onClick={() => take(setPrinting)}>Print report</button>
      </PageHead>
      {failure && <div className="mb-16"><ErrorBox error={failure} /></div>}
      <Toolbar>
        <select className="input lf-period" aria-label="Period" value={f.period} onChange={(e) => setPeriod(e.target.value)}>{PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
        {f.period === 'dates' ? (
          <span className="pk-range op-range">
            <input type="date" className="input" aria-label="From" max={range.today} value={f.from} onChange={(e) => setDate('from', e.target.value)} /> to
            <input type="date" className="input" aria-label="To" max={range.today} value={f.to} onChange={(e) => setDate('to', e.target.value)} />
          </span>
        ) : <span className="muted small">{range.from ? `${shortDay(range.from)} to ${shortDay(range.to)}` : 'Every test charged so far'}</span>}
      </Toolbar>

      <Tiles className="five" items={[
        { label: 'Total revenue', value: money(t.amount), sub: `${plural(t.count, 'test')} charged`, icon: 'chart', tone: 'blue' },
        { label: 'Paid', value: money(t.paid), sub: 'received from patients', icon: 'check', tone: 'teal' },
        { label: 'Unpaid', value: money(t.unpaid), sub: t.notBilled ? `${money(t.notBilled)} of it not billed yet` : 'owed by patients', icon: 'clock', tone: t.unpaid ? 'red' : 'amber' },
        { label: 'Lab earnings', value: money(t.earned), sub: `of ${money(t.payable)} due to the lab`, icon: 'cash', tone: 'teal' },
        { label: 'Lab pending', value: money(t.pending), sub: t.pending ? 'until patients pay' : 'nothing pending', icon: 'clock', tone: 'amber' },
      ]} />

      <LabPayouts data={data} reload={reload} />

      <section className="card pk-list" aria-labelledby="lf-rows">
        <div className="lf-bar">
          <h2 id="lf-rows">Tests</h2>
          <Seg label="Status" options={options} value={show} onChange={(k) => { setShow(k); setShown(PAGE); }} />
          <SearchBox label="Search tests" placeholder="Test, patient or number" value={q} onChange={(v) => { setQ(v); setShown(PAGE); }} />
        </div>
        {rows.length === 0 ? <Empty icon="receipt">{t.count ? 'No tests match.' : 'No tests were charged in this period. A test is charged when the lab accepts its order.'}</Empty> : (
          <ListTable>
            <thead><tr>
              <th scope="col">Test</th><th scope="col">Order</th><th scope="col">Status</th><th scope="col" className="num">Charge</th><th scope="col" className="num">Paid</th><th scope="col" className="num">Unpaid</th><th scope="col" className="num">Due to the lab</th>
            </tr></thead>
            <tbody>
              {rows.slice(0, shown).map((r) => (
                <tr key={r.id}>
                  <td><b>{r.test}</b><span className="muted small block">{r.patient} · {r.patientNo}</span></td>
                  <td className="lf-day">{data.opensOrders ? <Link to={to(`lab/orders/${r.orderId}`)}>{r.orderNo}</Link> : r.orderNo}<span className="muted small block">{shortDay(r.date)}</span></td>
                  <td>
                    <span className={`badge ${TONE[r.state]}`}>{r.stateLabel}</span>
                    {(r.invoiceNo || r.paidOn) && <span className="muted small block">{[r.invoiceNo, r.paidOn && `${shortDay(r.paidOn)}, ${r.paidBy}`].filter(Boolean).join(' · ')}</span>}
                  </td>
                  <td className="num">{money(r.amount)}{r.refunded > 0 && <span className="muted small block">{money(r.refunded)} refunded</span>}</td>
                  <td className="num">{money(r.paid)}</td>
                  <td className="num">{r.unpaid > 0 ? <b className="lf-owed">{money(r.unpaid)}</b> : money(0)}</td>
                  <td className="num"><b>{money(r.payable)}</b>{r.payable > 0 && <span className="muted small block">{r.pending <= 0 ? 'earned' : r.earned > 0 ? `${money(r.pending)} pending` : 'pending'}</span>}</td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        )}
        {rows.length > shown && <div className="lf-more"><button type="button" className="btn sm" onClick={() => setShown((n) => n + PAGE)}>Show more ({rows.length - shown} left)</button></div>}
      </section>

      {data.tests.length > 0 && (
        <section className="card rec-card mt-16" aria-labelledby="lf-by">
          <CardHead id="lf-by" icon="activity" tone="teal" title="Totals by test" />
          <ListTable className="compact">
            <thead><tr>
              <th scope="col">Test</th><th scope="col" className="num">Tests</th><th scope="col" className="num">Charged</th><th scope="col" className="num">Paid</th><th scope="col" className="num">Unpaid</th><th scope="col" className="num">Due to the lab</th><th scope="col" className="num">Earned</th><th scope="col" className="num">Pending</th>
            </tr></thead>
            <tbody>
              {[...data.tests, { test: 'Total', total: true, ...t }].map((r) => (
                <tr key={r.total ? 'total' : `t-${r.test}`} className={r.total ? 'lf-total' : undefined}>
                  <td><b>{r.test}</b></td><td className="num">{r.count}</td><td className="num">{money(r.amount)}</td><td className="num">{money(r.paid)}</td><td className="num">{money(r.unpaid)}</td>
                  <td className="num">{money(r.payable)}</td><td className="num">{money(r.earned)}</td><td className="num">{money(r.pending)}</td>
                </tr>
              ))}
            </tbody>
          </ListTable>
          <p className="muted small mt-12">A part payment is shared across everything on its invoice; a refund lowers a test only if it was for that test or for everything. The lab’s amount leaves out tax, and is earned as the patient pays.</p>
        </section>
      )}
      {printing && <PrintSheet onDone={() => setPrinting(null)}><LabFinanceReport data={printing} money={money} /></PrintSheet>}
    </div>
  );
}
