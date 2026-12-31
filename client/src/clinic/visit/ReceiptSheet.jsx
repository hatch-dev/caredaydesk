// A payment receipt on paper, on the clinic's letterhead: who paid, how, for which invoice, and what is left to pay.
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { dateStyle: 'long' });
const time = (iso) => new Date(iso).toLocaleTimeString('en-GB', { timeStyle: 'short' });
const cents = (n) => Math.round(n * 100) / 100;

export default function ReceiptSheet({ r, inv, patient, head, money }) {
  const contact = [head.phone, head.email].filter(Boolean).join(' · ');
  const now = r.payments.filter((x) => x.receiptId === r.id);
  const earlier = r.payments.filter((x) => x.receiptId !== r.id);
  // What a credit note or a refund changed, so the figures always add up to the balance.
  const other = cents(inv.total - earlier.reduce((t, x) => t + x.amount, 0) - r.total - r.balance);
  const paidUp = r.balance <= 0;
  const reference = now.some((x) => x.reference);
  const items = inv.items.length > 3 ? `${inv.items.length} items` : inv.items.map((x) => x.name).join(', ');
  return (
    <div className="es rs">
      <header className="es-head">
        {head.logo && <img src={head.logo} alt="" />}
        <div className="es-clinic">
          <strong>{head.clinic}</strong>
          {head.address && <span>{head.address}</span>}
          {contact && <span>{contact}</span>}
          {inv.clinicTaxId && <span>{inv.clinicTaxId.label}: {inv.clinicTaxId.number}</span>}
        </div>
        <div className="es-doc">
          <h1>Payment receipt</h1>
          <span>{r.number}</span>
          <span>{day(r.createdAt)}, {time(r.createdAt)}</span>
          <b className={`rs-mark${paidUp ? '' : ' part'}`}>{paidUp ? 'Paid in full' : 'Part paid'}</b>
        </div>
      </header>
      <div className="es-who">
        <div><small>Received from</small><strong>{patient.name}</strong>{patient.patientNo && <span>{patient.patientNo}</span>}{inv.billToTaxId && <span>Tax ID: {inv.billToTaxId}</span>}</div>
        <div><small>For invoice</small><strong>{inv.number}</strong>{inv.issuedAt && <span>{day(inv.issuedAt)}</span>}{items && <span>{items}</span>}</div>
      </div>
      <table>
        <thead><tr><th>Payment method</th>{reference && <th>Reference</th>}<th className="num">Amount</th></tr></thead>
        <tbody>
          {now.map((x) => <tr key={x.id}><td>{x.methodLabel}</td>{reference && <td>{x.reference || '—'}</td>}<td className="num">{money(x.amount)}</td></tr>)}
        </tbody>
      </table>
      <div className="es-end">
        <p className="es-total"><span>Amount received</span><strong>{money(r.total)}</strong></p>
        <dl className="rs-sums">
          <div><dt>Invoice total</dt><dd>{money(inv.total)}</dd></div>
          {earlier.map((x) => <div key={x.id}><dt>{x.method === 'deposit' ? x.methodLabel : `Paid earlier, ${x.methodLabel}`}</dt><dd>− {money(x.amount)}</dd></div>)}
          {other !== 0 && <div><dt>{other > 0 ? 'Credit notes' : 'Refunded'}</dt><dd>{other > 0 ? '−' : '+'} {money(Math.abs(other))}</dd></div>}
          <div><dt>This receipt</dt><dd>− {money(r.total)}</dd></div>
          <div className="rs-due"><dt>Balance due</dt><dd>{money(Math.max(0, r.balance))}</dd></div>
        </dl>
        <footer className="ps-sign">
          <span className="ps-line" />
          {r.by && <strong>{r.by}</strong>}
          <span>For {head.clinic}</span>
        </footer>
        {inv.footer && <p className="rs-foot">{inv.footer}</p>}
      </div>
    </div>
  );
}
