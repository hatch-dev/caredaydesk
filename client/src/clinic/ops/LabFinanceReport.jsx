// The lab's own financial report on the clinic's letterhead: the period's totals, each kind of test, then every test.
import { shortDay } from './opsKit.jsx';
import '../../styles/lab-finance.css';

export default function LabFinanceReport({ data, money }) {
  const { letterhead: head, range, totals: t } = data;
  const contact = [head.phone, head.email].filter(Boolean).join(' · ');
  const period = range.from ? `${shortDay(range.from)} to ${shortDay(range.to)}` : `All dates up to ${shortDay(range.today)}`;
  return (
    <div className="es lf">
      <header className="es-head">
        {head.logo && <img src={head.logo} alt="" />}
        <div className="es-clinic"><strong>{head.clinic}</strong>{head.address && <span>{head.address}</span>}{contact && <span>{contact}</span>}</div>
        <div className="es-doc"><h1>Lab financial report</h1><span>{period}</span><span>Printed on {shortDay(range.today)}</span></div>
      </header>
      <dl className="lf-sums">
        {[['Total revenue', t.amount], ['Paid by patients', t.paid], ['Unpaid', t.unpaid], ['Due to the lab', t.payable], ['Earned by the lab', t.earned], ['Pending for the lab', t.pending]].map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{money(v)}</dd></div>)}
      </dl>
      <h2>Totals by test</h2>
      <table>
        <thead><tr><th>Test</th><th className="num">Tests</th><th className="num">Charged</th><th className="num">Paid</th><th className="num">Unpaid</th><th className="num">Due to the lab</th><th className="num">Earned</th><th className="num">Pending</th></tr></thead>
        <tbody>
          {data.tests.map((r) => <tr key={r.test}><td>{r.test}</td><td className="num">{r.count}</td><td className="num">{money(r.amount)}</td><td className="num">{money(r.paid)}</td><td className="num">{money(r.unpaid)}</td><td className="num">{money(r.payable)}</td><td className="num">{money(r.earned)}</td><td className="num">{money(r.pending)}</td></tr>)}
          <tr className="lf-total"><td>Total</td><td className="num">{t.count}</td><td className="num">{money(t.amount)}</td><td className="num">{money(t.paid)}</td><td className="num">{money(t.unpaid)}</td><td className="num">{money(t.payable)}</td><td className="num">{money(t.earned)}</td><td className="num">{money(t.pending)}</td></tr>
        </tbody>
      </table>
      <h2>Every test</h2>
      <table>
        <thead><tr><th>Date</th><th>Order</th><th>Test</th><th>Patient</th><th>Invoice</th><th>Status</th><th className="num">Charge</th><th className="num">Paid</th><th className="num">Unpaid</th><th className="num">Due to the lab</th><th className="num">Pending</th></tr></thead>
        <tbody>
          {data.rows.map((r) => (
            <tr key={r.id}>
              <td className="lf-day">{shortDay(r.date)}</td><td className="lf-day">{r.orderNo}</td><td>{r.test}</td><td>{r.patient}<span>{r.patientNo}</span></td><td>{r.invoiceNo ?? '—'}</td>
              <td>{r.stateLabel}{r.paidOn && <span>{shortDay(r.paidOn)}, {r.paidBy}</span>}</td>
              <td className="num">{money(r.amount)}</td><td className="num">{money(r.paid)}</td><td className="num">{money(r.unpaid)}</td><td className="num">{money(r.payable)}</td><td className="num">{money(r.pending)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="es-end">
        <p className="es-note">A part payment is shared across everything on its invoice. The lab’s amount leaves out tax, and is earned as the patient pays.{t.notBilled > 0 && ` Unpaid includes ${money(t.notBilled)} not billed yet.`}</p>
        <div className="es-sign"><span>Checked by the lab</span><span>Checked by accounts</span></div>
      </div>
    </div>
  );
}
