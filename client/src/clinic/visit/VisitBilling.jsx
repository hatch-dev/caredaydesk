// Visit steps 5–7: the invoice drafted from what was done (V05), payment or part-payment (V06) and receipts (V07).
// Invoice state and payment state are separate: an issued invoice is never edited.
import { useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { CardTitle, Failure, FieldError, NotForRole, useVisitAction } from './visitKit.jsx';

const METHODS = [['cash', 'Cash'], ['card', 'Card (POS)'], ['upi', 'UPI'], ['bank', 'Bank transfer']];
const REF_LABEL = { cash: 'Reference (optional)', card: 'POS approval code', upi: 'UTR', bank: 'Transfer reference' };
const when = (iso) => new Date(iso).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });

function Totals({ inv, money, draft }) {
  return (
    <dl className="kv invoice-totals mt-12">
      <dt>Subtotal</dt><dd>{money(inv.subtotal)}</dd>
      {inv.discount > 0 && <><dt>Discount</dt><dd>− {money(inv.discount)}</dd></>}
      <dt>Tax{inv.pricesIncludeTax ? ' (included)' : ''}</dt><dd>{money(inv.tax)}</dd>
      <dt><strong>Total</strong></dt><dd><strong>{money(inv.total)}</strong></dd>
      {inv.credited > 0 && <><dt>Credit notes</dt><dd>− {money(inv.credited)}</dd></>}
      {inv.deposit > 0 && <><dt>Deposit paid</dt><dd>− {money(inv.deposit)}</dd></>}
      {!draft && inv.paid - inv.deposit > 0 && <><dt>Paid since</dt><dd>− {money(inv.paid - inv.deposit)}</dd></>}
      {inv.refunded > 0 && <><dt>Refunded</dt><dd>+ {money(inv.refunded)}</dd></>}
      <dt className="iv-due">{draft ? 'To collect' : 'Balance due'}</dt><dd className="iv-due">{money(inv.balance)}</dd>
    </dl>
  );
}

function Stateline({ inv }) {
  return (
    <>
      <span className={`badge ${inv.status === 'issued' ? 'info' : 'muted'}`}>{inv.statusLabel}</span>
      {inv.status === 'issued' && <span className={`badge ${inv.paymentState === 'paid' ? 'ok' : 'warn'}`}>{inv.paymentStateLabel}</span>}
    </>
  );
}

// ---------------------------------------------------------------- V05 invoice
/** Add an item to the draft: a service from the catalogue, or anything else (a product) with its own price. */
function AddLine({ data, act, onAdded }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ serviceId: '', name: '', price: '', qty: '1' });
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); act.clear(k); };
  if (!open) return <button type="button" className="btn tp-add-stage mt-12" onClick={() => setOpen(true)}>+ Add item</button>;
  const add = async (e) => {
    e.preventDefault();
    const r = await act.run('add', '/invoice/lines', { serviceId: f.serviceId || undefined, name: f.name, price: f.price, qty: Number(f.qty) });
    if (r) { setOpen(false); setF({ serviceId: '', name: '', price: '', qty: '1' }); await onAdded(); }
  };
  return (
    <form className="add-line mt-12" onSubmit={add} noValidate>
      <div className="field">
        <label htmlFor="line-service">Item</label>
        <select id="line-service" className="input" value={f.serviceId} onChange={(e) => {
          const c = data.catalog.find((x) => x.id === e.target.value);
          setF((x) => ({ ...x, serviceId: e.target.value, price: c ? String(c.price) : x.price }));
        }}>
          <option value="">Other item (e.g. a product)</option>
          {data.catalog.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
      </div>
      {!f.serviceId && (
        <div className="field">
          <label htmlFor="line-name">Name</label>
          <input id="line-name" className="input" maxLength={200} placeholder="e.g. Toothbrush kit" value={f.name} onChange={(e) => set('name', e.target.value)} />
          <FieldError error={act.errors.name} />
        </div>
      )}
      <div className="field">
        <label htmlFor="line-price">Price</label>
        <input id="line-price" className="input narrow" inputMode="decimal" placeholder="0" value={f.price} onChange={(e) => set('price', e.target.value)} />
        <FieldError error={act.errors.price} />
      </div>
      <div className="field">
        <label htmlFor="line-qty">Qty</label>
        <input id="line-qty" className="input tiny" inputMode="numeric" value={f.qty} onChange={(e) => set('qty', e.target.value)} />
        <FieldError error={act.errors.qty} />
      </div>
      <div className="row add-line-actions">
        <button className="btn sm primary" disabled={!!act.busy}>{act.busy === 'add' ? 'Adding…' : 'Add'}</button>
        <button type="button" className="btn sm" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </form>
  );
}

export function Invoice({ data, done, stepTo, money }) {
  const { appointment: a, invoice: inv, can, patient: p, visit } = data;
  // Changes not saved yet, by line, so they survive a line being added or removed.
  const [edits, setEdits] = useState({});
  const [taxId, setTaxId] = useState(inv?.billToTaxId ?? '');
  const [approval, setApproval] = useState({ by: '', code: '' });
  const act = useVisitAction(a.id, null);
  if (!can.billingView) return <NotForRole what="invoices" />;
  if (!visit.signedAt) return <p className="alert info">The invoice is drafted when the practitioner signs off the procedures (step 4).</p>;
  if (!inv) return <p className="alert info">Nothing was done to bill. <Link to={stepTo(8)}>Go to follow-up</Link></p>;
  const draft = inv.status === 'draft';
  const editable = draft && can.billing;
  const valueOf = (it, k) => edits[it.id]?.[k] ?? String(k === 'qty' ? it.qty : it.discountPct);
  const setLine = (it, i, k, v) => { setEdits((x) => ({ ...x, [it.id]: { ...x[it.id], [k]: v } })); act.clear(`items.${i}.${k}`); };
  // A discount above this person's limit needs a manager's approval with their 2-step code.
  const overLimit = editable && inv.items.some((it) => Number(valueOf(it, 'discountPct') || 0) > can.discountLimit && Number(valueOf(it, 'discountPct') || 0) !== Number(it.discountPct));
  const approvers = data.discountApprovers ?? [];
  const body = () => ({
    items: inv.items.map((it) => ({ id: it.id, qty: Number(valueOf(it, 'qty')), discountPct: Number(valueOf(it, 'discountPct') || 0) })),
    billToTaxId: taxId, ...(overLimit ? { approval } : {}),
  });
  const saved = async (msg, step) => { setEdits({}); setApproval({ by: '', code: '' }); await done(msg, step); };
  const save = async () => {
    const r = await act.run('save', '/invoice', body());
    if (r) await saved('Invoice updated.');
  };
  const issue = async () => {
    if (!(await act.run('issue', '/invoice', body()))) return;
    const r = await act.run('issue', '/invoice/issue');
    if (r) await saved(`Invoice ${r.number} issued.`, 6);
  };
  const remove = async (it) => {
    if (!window.confirm(`Remove “${it.name}” from the invoice?`)) return;
    const r = await act.run(`rm:${it.id}`, '/invoice/lines', { remove: it.id });
    if (r) await done('Item removed.');
  };

  const dirty = Object.keys(edits).length > 0 || taxId !== (inv.billToTaxId ?? '');
  const paid = inv.paymentState === 'paid';
  const cell = (label, node, cls = '') => <div className={`iv-cell ${cls}`}><span className="iv-lab">{label}</span>{node}</div>;

  return (
    <div className="two-col visit-cols iv">
      <section className="card rec-card invoice-card" aria-labelledby="inv-title">
        <CardTitle id="inv-title" icon="receipt" tone="blue" title={inv.number ? `Invoice ${inv.number}` : 'Invoice (draft)'}
          sub={`Bill to ${p.name}${inv.issuedAt ? ` · issued ${when(inv.issuedAt)}` : ''}`}>
          <span className="iv-badges"><Stateline inv={inv} /></span>
        </CardTitle>
        {editable && <p className="muted small iv-help">Check the items, change a quantity or discount if needed, then issue the invoice.</p>}
        <div className="iv-head" aria-hidden="true"><span>Item</span><span>Qty</span><span>Price</span><span>Discount</span><span>Amount</span>{editable && <span />}</div>
        <ol className="iv-items">
          {inv.items.map((it, i) => (
            <li key={it.id} className="iv-item">
              <div className="iv-name">
                <strong>{it.name}</strong>
                <span className="muted small">{it.taxName}{it.taxRate ? ` ${it.taxRate}%` : ''}{it.tax ? ` · tax ${money(it.tax)}` : ''}</span>
              </div>
              {cell('Qty', editable ? <><input className="input" inputMode="numeric" aria-label={`Quantity: ${it.name}`} value={valueOf(it, 'qty')} onChange={(e) => setLine(it, i, 'qty', e.target.value)} /><FieldError error={act.errors[`items.${i}.qty`]} /></> : <span>{it.qty}</span>)}
              {cell('Price', <span>{money(it.price)}</span>)}
              {cell('Discount', editable ? <><span className="iv-pct"><input className="input" inputMode="decimal" aria-label={`Discount: ${it.name}`} placeholder="0" value={valueOf(it, 'discountPct')} onChange={(e) => setLine(it, i, 'discountPct', e.target.value)} /><span>%</span></span><FieldError error={act.errors[`items.${i}.discountPct`]} /></> : <span>{it.discountPct}%</span>)}
              {cell('Amount', <strong>{money(it.amount)}</strong>, 'iv-amt')}
              {editable && (
                <div className="iv-rm">
                  <button type="button" className="btn sm ghost danger" aria-label={`Remove ${it.name}`} disabled={!!act.busy || inv.items.length < 2}
                    title={inv.items.length < 2 ? 'An invoice needs at least one item' : 'Remove this item'} onClick={() => remove(it)}><Icon name="close" size={16} /></button>
                </div>
              )}
            </li>
          ))}
        </ol>
        {editable && <AddLine data={data} act={act} onAdded={() => done('Item added.')} />}
        {editable && <p className="muted small mt-12 iv-limit"><Icon name="info" size={14} /> Your discount limit is {can.discountLimit}%. Totals update when you save.</p>}
        {overLimit && (
          <div className="approval-box mt-12" role="group" aria-labelledby="approve-title">
            <h3 id="approve-title">Manager approval</h3>
            <p className="muted small">A discount above {can.discountLimit}% needs a manager’s 2-step code.</p>
            {approvers.length ? (
              <div className="form-grid mt-8">
                <div className="field">
                  <label htmlFor="approve-by">Approved by</label>
                  <select id="approve-by" className="input" value={approval.by} onChange={(e) => { setApproval((x) => ({ ...x, by: e.target.value })); act.clear('approval.by'); }}>
                    <option value="">Choose…</option>
                    {approvers.map((u) => <option key={u.id} value={u.id}>{u.name} (up to {u.limit}%)</option>)}
                  </select>
                  <FieldError error={act.errors['approval.by']} />
                </div>
                <div className="field">
                  <label htmlFor="approve-code">Their 2-step code</label>
                  <input id="approve-code" className="input" inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6 digits" value={approval.code}
                    onChange={(e) => { setApproval((x) => ({ ...x, code: e.target.value.replace(/\D/g, '') })); act.clear('approval.code'); }} />
                  <FieldError error={act.errors['approval.code']} />
                </div>
              </div>
            ) : <p className="warn-text small mt-8">No one with 2-step sign-in can approve a discount this size.</p>}
          </div>
        )}
        {editable ? (
          <div className="field mt-16 iv-tax">
            <label htmlFor="gstin">Patient’s tax number for the invoice <span className="muted">(optional)</span></label>
            <input id="gstin" className="input" maxLength={20} placeholder="e.g. GSTIN 29ABCDE1234F1Z5" value={taxId} onChange={(e) => { setTaxId(e.target.value); act.clear('billToTaxId'); }} />
            <FieldError error={act.errors.billToTaxId} />
          </div>
        ) : inv.billToTaxId && <p className="small mt-12"><span className="muted">Patient’s tax number:</span> {inv.billToTaxId}</p>}
      </section>

      <section className="card rec-card iv-side" aria-labelledby="iv-sum-title">
        <CardTitle id="iv-sum-title" icon="card" tone="teal" title="Summary"
          sub={draft ? 'What the patient pays today' : paid ? 'Paid in full' : 'What is still owed'} />
        <Totals inv={inv} money={money} draft={draft} />
        <Failure failure={act.failure} />
        {editable ? (
          <>
            {dirty && <p className="iv-dirty small"><Icon name="alert" size={14} /> Unsaved changes. Save to update the totals.</p>}
            <button type="button" className="btn primary block pr-big" disabled={!!act.busy} onClick={issue}>
              {act.busy === 'issue' ? 'Issuing…' : 'Issue invoice and take payment'}{act.busy !== 'issue' && <Icon name="arrow" size={16} />}
            </button>
            <button type="button" className="btn block iv-save" disabled={!!act.busy} onClick={save}>{act.busy === 'save' ? 'Saving…' : 'Save'}</button>
            <p className="muted small mt-12">Issuing gives the invoice its number. After that it can’t be changed.</p>
          </>
        ) : draft ? (
          <p className="muted small mt-12">Waiting for reception to issue this invoice.</p>
        ) : (
          <Link className="btn primary block pr-big" to={stepTo(paid ? 7 : 6)}>{paid ? 'Receipt' : 'Take payment'} <Icon name="arrow" size={16} /></Link>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- V06 payment
export function Payment({ data, done, stepTo, money }) {
  const { appointment: a, invoice: inv, can } = data;
  const [rows, setRows] = useState(() => [{ method: 'cash', amount: inv ? String(inv.balance) : '', reference: '' }]);
  const act = useVisitAction(a.id, null);
  if (!can.billingView) return <NotForRole what="payments" />;
  if (!inv || inv.status === 'draft') return <p className="alert info">Issue the invoice first. <Link to={stepTo(5)}>Go to invoice</Link></p>;
  const sum = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const left = Math.round((inv.balance - sum) * 100) / 100;
  const setRow = (i, k, v) => { setRows((x) => x.map((r, j) => (j === i ? { ...r, [k]: v } : r))); act.clear(`payments.${i}.${k}`); act.clear('payments'); };
  const record = async () => {
    const r = await act.run('pay', '/payments', { payments: rows.map((x) => ({ ...x, amount: Number(x.amount) })) });
    if (r) await done(`Payment recorded. Receipt ${r.number}.`, 7);
  };
  const leave = async () => {
    const r = await act.run('leave', '/step', { step: 6 });
    if (r) await done(`${money(inv.balance)} stays on the patient’s account.`, 7);
  };

  return (
    <div className="two-col visit-cols">
      <section className="card desk-card" aria-labelledby="pay-title">
        <div className="card-title-row"><h2 id="pay-title">Payment</h2><Stateline inv={inv} /></div>
        <p>Invoice {inv.number} · total {money(inv.total)} · <strong>due {money(inv.balance)}</strong></p>
        {inv.balance > 0 && can.billing ? (
          <>
            <div className="table-wrap mt-8">
              <table className="table edit-table">
                <thead><tr><th scope="col">Method</th><th scope="col">Amount</th><th scope="col">Reference</th><th scope="col"><span className="sr-only">Remove</span></th></tr></thead>
                <tbody>
                  {rows.map((r, i) => (
                    // eslint-disable-next-line react/no-array-index-key
                    <tr key={i}>
                      <td>
                        <select className="input" aria-label={`Method ${i + 1}`} value={r.method} onChange={(e) => setRow(i, 'method', e.target.value)}>
                          {METHODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                        </select>
                      </td>
                      <td><input className="input narrow" inputMode="decimal" aria-label={`Amount ${i + 1}`} value={r.amount} onChange={(e) => setRow(i, 'amount', e.target.value)} /><FieldError error={act.errors[`payments.${i}.amount`]} /></td>
                      <td><input className="input" aria-label={`${REF_LABEL[r.method]} ${i + 1}`} placeholder={REF_LABEL[r.method]} maxLength={60} value={r.reference} onChange={(e) => setRow(i, 'reference', e.target.value)} /><FieldError error={act.errors[`payments.${i}.reference`]} /></td>
                      <td>{rows.length > 1 && <button type="button" className="btn sm" aria-label={`Remove payment ${i + 1}`} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>×</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {rows.length < 6 && <button type="button" className="btn sm mt-8" onClick={() => setRows((x) => [...x, { method: 'upi', amount: left > 0 ? String(left) : '', reference: '' }])}>+ Add another method</button>}
            <p className="mt-12">Taking {money(sum)}{left > 0 ? <> · <strong>{money(left)}</strong> stays on the patient’s account</> : ''}</p>
            <FieldError error={act.errors.payments} />
            <Failure failure={act.failure} />
            <div className="row-actions mt-12">
              <button type="button" className="btn primary" disabled={!!act.busy || sum <= 0} onClick={record}>{act.busy === 'pay' ? 'Recording…' : `Record ${money(sum)}`}</button>
              <button type="button" className="btn" disabled={!!act.busy} onClick={leave}>Pay later (leave on account)</button>
            </div>
          </>
        ) : inv.balance <= 0 ? <p className="alert success mt-8">Paid in full.</p> : <p className="muted mt-8">Your role can view payments only.</p>}
        {inv.balance <= 0 && <Link className="btn primary mt-12" to={stepTo(7)}>Receipt</Link>}
      </section>
      <section className="card desk-card" aria-labelledby="paid-title">
        <h2 id="paid-title">Received</h2>
        {inv.payments.length ? (
          <ul className="record-list mt-8">
            {inv.payments.map((x) => (
              <li key={x.id}>
                <span>{x.methodLabel}{x.reference ? ` · ${x.reference}` : ''}<span className="muted small"><br />{x.collectedBy} · {when(x.collectedAt)} · {x.stateLabel}</span></span>
                <strong>{money(x.amount)}</strong>
              </li>
            ))}
          </ul>
        ) : <p className="muted small mt-8">Nothing yet.</p>}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- V07 receipt
function ReceiptCard({ r, inv, data, money, act }) {
  const [sent, setSent] = useState(null);
  const send = async (channel) => {
    setSent(null);
    const res = await act.run(`${r.id}:${channel}`, `/receipts/${r.id}/send`, { channel });
    if (res) setSent(`Sent to ${res.to}.`);
  };
  return (
    <section className="card desk-card receipt-card" aria-label={`Receipt ${r.number}`}>
      <div className="card-title-row"><h2>Receipt {r.number}</h2><span className="muted small">{when(r.createdAt)}</span></div>
      <p className="muted small">{data.patient.name} · invoice {inv.number} · total {money(inv.total)}</p>
      <table className="table mt-8">
        <thead><tr><th scope="col">Method</th><th scope="col">Reference</th><th scope="col">Date</th><th scope="col">Amount</th></tr></thead>
        <tbody>
          {r.payments.map((x) => <tr key={x.id}><td>{x.methodLabel}</td><td>{x.reference || '—'}</td><td>{when(x.collectedAt)}</td><td>{money(x.amount)}</td></tr>)}
        </tbody>
      </table>
      <dl className="kv invoice-totals mt-12">
        <dt>Received now</dt><dd>{money(r.total)}</dd>
        <dt><strong>Balance due</strong></dt><dd><strong>{money(r.balance)}</strong></dd>
      </dl>
      {inv.footer && <p className="muted small mt-8">{inv.footer}</p>}
      {data.can.billing && (
        <div className="row-actions mt-12 no-print">
          <button type="button" className="btn sm" onClick={() => window.print()}>Print</button>
          <button type="button" className="btn sm" disabled={!!act.busy} onClick={() => send('whatsapp')}>Send by WhatsApp</button>
          <button type="button" className="btn sm" disabled={!!act.busy} onClick={() => send('sms')}>Send by SMS</button>
          <button type="button" className="btn sm" disabled={!!act.busy} onClick={() => send('email')}>Send by email</button>
          {r.sentBy.length > 0 && <span className="muted small">Sent by {r.sentBy.map((c) => ({ sms: 'SMS', whatsapp: 'WhatsApp' }[c] ?? c)).join(' and ')}</span>}
        </div>
      )}
      {sent && <p className="alert success mt-8" role="status">{sent}</p>}
    </section>
  );
}

export function Receipt({ data, done, stepTo, money }) {
  const { appointment: a, invoice: inv, can } = data;
  const act = useVisitAction(a.id, null);
  if (!can.billingView) return <NotForRole what="receipts" />;
  if (!inv || inv.status === 'draft') return <p className="alert info">Issue the invoice first. <Link to={stepTo(5)}>Go to invoice</Link></p>;
  const next = async () => {
    const r = await act.run('next', '/step', { step: 7 });
    if (r) await done(null, 8);
  };
  return (
    <div className="desk-col">
      {inv.receipts.length ? [...inv.receipts].reverse().map((r) => <ReceiptCard key={r.id} r={r} inv={inv} data={data} money={money} act={act} />)
        : <p className="alert info">No payment was taken at the desk, so there is no receipt. Balance due: {money(inv.balance)}.</p>}
      <Failure failure={act.failure} />
      {can.billing && <div className="no-print"><button type="button" className="btn primary" disabled={!!act.busy} onClick={next}>Next: follow-up</button></div>}
    </div>
  );
}
