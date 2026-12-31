// One invoice: its lines and totals, payment or part-payment at the desk, and its receipts to print.
import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { formatMoney } from '../desk/deskKit.jsx';
import { taxLabel } from '../../format.js';
import { ListTable } from '../pageKit.jsx';
import { payMethods } from '../visit/visitKit.jsx';
import PayLinkButton from './PayLinkButton.jsx';
import RemindButton, { remindedOn } from './RemindButton.jsx';

const REF_LABEL = { cash: 'Reference (optional)', card: 'POS approval code', upi: 'UTR', bank: 'Transfer reference' };
const when = (iso) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
const FieldError = ({ error }) => (error ? <span className="error">{error}</span> : null);

export default function InvoiceView() {
  const { invoiceId } = useParams();
  const { api, to } = useClinic();
  const meta = useClinicMeta();
  const location = useLocation();
  const navigate = useNavigate();
  const [notice, setNotice] = useState(location.state?.notice ?? null);
  useEffect(() => {
    if (location.state?.notice) navigate('.', { replace: true, state: null });
  }, [location.state, navigate]);
  const { data, error, reload } = useClinicData(`/invoices/${invoiceId}`);
  const [pay, setPay] = useState(null);
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const { invoice: inv, patient: p } = data;
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  const METHODS = payMethods(data.payMethods);
  const row = pay ?? { method: METHODS[0]?.[0] ?? 'cash', amount: String(inv.balance), reference: '' };
  const set = (k, v) => { setPay({ ...row, [k]: v }); setErrors({}); };
  const record = async () => {
    setBusy(true); setFailure(null); setErrors({});
    try {
      const r = await api(`/invoices/${invoiceId}/payments`, { method: 'POST', body: { payments: [{ ...row, amount: Number(row.amount) }] } });
      setNotice(`Payment recorded. Receipt ${r.number}.`);
      setPay(null);
      await reload();
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) setFailure(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page desk-page">
      {notice && <div className="alert success mb-16 no-print" role="status">{notice}</div>}
      <section className="card desk-card invoice-card">
        <div className="card-title-row">
          <h1>Invoice {inv.number}</h1>
          <span className={`badge ${inv.status === 'issued' ? 'info' : 'muted'}`}>{inv.statusLabel}</span>
          {inv.status === 'issued' && <span className={`badge ${inv.paymentState === 'paid' ? 'ok' : 'warn'}`}>{inv.paymentStateLabel}</span>}
        </div>
        <p className="muted small">Bill to <Link to={to(`patients/${p.id}`)}>{p.name}</Link>{inv.billToTaxId ? ` · ${inv.billToTaxId}` : ''}{inv.issuedAt ? ` · issued ${when(inv.issuedAt)}` : ''}
          {data.appointmentId && <> · <Link to={to(`visits/${data.appointmentId}/5`)}>Visit</Link></>}</p>
        {inv.clinicTaxId && <p className="muted small">Clinic {inv.clinicTaxId.label}: {inv.clinicTaxId.number}</p>}
        <div className="mt-8">
          <ListTable className="compact">
            <thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col">Price</th><th scope="col">Discount</th><th scope="col">Tax</th><th scope="col">Amount</th></tr></thead>
            <tbody>
              {inv.items.map((it) => (
                <tr key={it.id}><td>{it.name}</td><td>{it.qty}</td><td>{money(it.price)}</td><td>{it.discountPct ? `${it.discountPct}%` : '—'}</td><td>{taxLabel(it.taxName, it.taxRate)}</td><td>{money(it.amount)}</td></tr>
              ))}
            </tbody>
          </ListTable>
        </div>
        <dl className="kv invoice-totals mt-12">
          <dt>Subtotal</dt><dd>{money(inv.subtotal)}</dd>
          {inv.discount > 0 && <><dt>Discount</dt><dd>− {money(inv.discount)}</dd></>}
          <dt>Tax{inv.pricesIncludeTax ? ' (included)' : ''}</dt><dd>{money(inv.tax)}</dd>
          <dt><strong>Total</strong></dt><dd><strong>{money(inv.total)}</strong></dd>
          {inv.credited > 0 && <><dt>Credit notes</dt><dd>− {money(inv.credited)}</dd></>}
          {inv.paid > 0 && <><dt>Paid</dt><dd>− {money(inv.paid)}</dd></>}
          {inv.refunded > 0 && <><dt>Refunded</dt><dd>+ {money(inv.refunded)}</dd></>}
          <dt><strong>Balance due</strong></dt><dd><strong>{money(inv.balance)}</strong></dd>
        </dl>
        {inv.footer && <p className="muted small mt-8">{inv.footer}</p>}
        <div className="row-actions mt-12 no-print"><button type="button" className="btn sm" onClick={() => window.print()}>Print</button></div>
      </section>

      {data.canPay && inv.status === 'issued' && inv.balance > 0 && (
        <section className="card desk-card mt-16 no-print" aria-labelledby="pay-title">
          <h2 id="pay-title">Take payment</h2>
          <div className="row-actions mt-8">
            <select className="input" aria-label="Method" value={row.method} onChange={(e) => set('method', e.target.value)}>
              {METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
            <input className="input narrow" inputMode="decimal" aria-label="Amount" aria-invalid={!!errors['payments.0.amount']} value={row.amount} onChange={(e) => set('amount', e.target.value)} />
            <input className="input" aria-label={REF_LABEL[row.method]} aria-invalid={!!errors['payments.0.reference']} placeholder={REF_LABEL[row.method]} maxLength={60} value={row.reference} onChange={(e) => set('reference', e.target.value)} />
          </div>
          <FieldError error={errors['payments.0.amount'] ?? errors['payments.0.reference'] ?? errors.payments} />
          {failure && <div className="mt-12"><ErrorBox error={failure} /></div>}
          <div className="row-actions mt-12">
            <button type="button" className="btn primary" disabled={busy || !(Number(row.amount) > 0)} onClick={record}>{busy ? 'Recording…' : `Record ${money(Number(row.amount) || 0)}`}</button>
            {data.canRemind && (
              <RemindButton invoiceId={invoiceId} number={inv.number} remindedAt={data.remindedAt}
                onSent={async (m) => { setFailure(null); setNotice(m); await reload(); }} onError={(err) => { setNotice(null); setFailure(err); }} />
            )}
            {data.canSendLink && <PayLinkButton invoiceId={invoiceId} link={data.payLink} onSent={reload} />}
          </div>
          {data.remindedAt && <p className="muted small mt-8">Reminded {remindedOn(data.remindedAt, meta.timezone)}{data.remindedVia ? ` by ${data.remindedVia}` : ''}.</p>}
        </section>
      )}

      {inv.receipts.length > 0 && (
        <section className="card desk-card mt-16" aria-labelledby="rcpt-title">
          <h2 id="rcpt-title">Receipts</h2>
          <ul className="record-list mt-8">
            {[...inv.receipts].reverse().map((r) => (
              <li key={r.id}><span>{r.number}<span className="muted small"><br />{when(r.createdAt)} · {r.by}</span></span><strong>{money(r.total)}</strong></li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
