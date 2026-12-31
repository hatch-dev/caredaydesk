// Visit steps 5–7: the invoice drafted from what was done (V05), payment or part-payment (V06) and receipts (V07).
// Invoice state and payment state are separate: an issued invoice is never edited.
import { useState } from 'react';
import { Link } from 'react-router';
import { useClinic } from '../session.jsx';
import Icon from '../../components/Icon.jsx';
import { taxLabel } from '../../format.js';
import { ApprovalBox, CardTitle, Failure, FieldError, NotForRole, payMethods, useVisitAction } from './visitKit.jsx';
import PayLinkButton from '../billing/PayLinkButton.jsx';
import PrintSheet from '../../components/PrintSheet.jsx';
import ReceiptSheet from './ReceiptSheet.jsx';

/** The next way to pay when a bill is split: UPI first, as the most used after cash. */
const nextMethod = (methods, rows) => {
  const free = methods.map(([k]) => k).filter((k) => !rows.some((r) => r.method === k));
  return free.includes('upi') ? 'upi' : free[0] ?? 'cash';
};
const REF_LABEL = { cash: 'Reference (optional)', card: 'POS approval code', upi: 'UTR', bank: 'Transfer reference' };
const METHOD_ICON = { cash: 'cash', card: 'card', upi: 'upi', bank: 'building' };
const REF_HINT = { cash: 'e.g. Cash memo 112 (optional)', card: 'e.g. 004512 from the POS slip', upi: 'e.g. 412345678901', bank: 'e.g. NEFT ref N3456789' };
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
  const EMPTY = { serviceId: '', name: '', price: '', qty: '1', taxRateId: data.defaultTaxRateId ?? '' };
  const [f, setF] = useState(EMPTY);
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); act.clear(k); };
  if (!open) return <button type="button" className="btn tp-add-stage mt-12" onClick={() => setOpen(true)}>+ Add item</button>;
  const add = async (e) => {
    e.preventDefault();
    const r = await act.run('add', '/invoice/lines', { serviceId: f.serviceId || undefined, name: f.name, price: f.price, qty: Number(f.qty), taxRateId: f.serviceId ? undefined : f.taxRateId || undefined });
    if (r) { setOpen(false); setF(EMPTY); await onAdded(); }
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
      {!f.serviceId && (data.taxRates ?? []).length > 1 && (
        <div className="field">
          <label htmlFor="line-tax">Tax</label>
          <select id="line-tax" className="input" value={f.taxRateId} onChange={(e) => set('taxRateId', e.target.value)}>
            {data.taxRates.map((t) => <option key={t.id} value={t.id}>{taxLabel(t.name, t.rate)}</option>)}
          </select>
          <FieldError error={act.errors.taxRateId} />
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

/** Lab tests and medicines of this patient that aren't on an invoice yet. */
function Charges({ data, act, money, onAdded }) {
  const list = data.charges ?? [];
  const [off, setOff] = useState([]);
  if (!list.length) return null;
  const picked = list.filter((c) => !off.includes(c.id));
  const add = async () => { if (await act.run('charges', '/invoice/lines', { charges: picked.map((c) => c.id) })) await onAdded(); };
  return (
    <div className="op-short" role="group" aria-label="Not billed yet">
      <p><b>Not billed yet</b></p>
      {list.map((c) => (
        <div key={c.id} className="op-charge">
          <label className="check"><input type="checkbox" checked={!off.includes(c.id)} onChange={() => setOff((x) => (x.includes(c.id) ? x.filter((y) => y !== c.id) : [...x, c.id]))} /><span className="title">{c.name}</span></label>
          <span>{money(c.amount)}</span>
        </div>
      ))}
      <button type="button" className="btn sm mt-8" disabled={!!act.busy || !picked.length} onClick={add}>{act.busy === 'charges' ? 'Adding…' : 'Add to this invoice'}</button>
    </div>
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
                <span className="muted small">{taxLabel(it.taxName, it.taxRate)}{it.tax ? ` · tax ${money(it.tax)}` : ''}</span>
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
        {editable && <Charges data={data} act={act} money={money} onAdded={() => done('Added to the invoice.')} />}
        {editable && <AddLine data={data} act={act} onAdded={() => done('Item added.')} />}
        {editable && <p className="muted small mt-12 iv-limit"><Icon name="info" size={14} /> Your discount limit is {can.discountLimit}%. Totals update when you save.</p>}
        {overLimit && (
          <ApprovalBox limit={can.discountLimit} approvers={data.discountApprovers} value={approval} errors={act.errors}
            onChange={(v, k) => { setApproval(v); act.clear(k); }} />
        )}
        {editable ? (
          <div className="field mt-16 iv-tax">
            <label htmlFor="gstin">Patient’s tax number for the invoice <span className="muted">(optional)</span></label>
            <input id="gstin" className="input" maxLength={20} placeholder="e.g. GSTIN 29ABCDE1234F1Z5" value={taxId} onChange={(e) => { setTaxId(e.target.value); act.clear('billToTaxId'); }} />
            <FieldError error={act.errors.billToTaxId} />
          </div>
        ) : inv.billToTaxId && <p className="small mt-12"><span className="muted">Patient’s tax number:</span> {inv.billToTaxId}</p>}
        {inv.clinicTaxId && <p className="small mt-12"><span className="muted">Clinic {inv.clinicTaxId.label}:</span> {inv.clinicTaxId.number}</p>}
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
  const METHODS = payMethods(data.payMethods);
  const [rows, setRows] = useState(() => [{ method: METHODS[0]?.[0] ?? 'cash', amount: inv ? String(inv.balance) : '', reference: '' }]);
  const act = useVisitAction(a.id, null);
  if (!can.billingView) return <NotForRole what="payments" />;
  if (!inv || inv.status === 'draft') return <p className="alert info">Issue the invoice first. <Link to={stepTo(5)}>Go to invoice</Link></p>;
  const sum = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const left = Math.round((inv.balance - sum) * 100) / 100;
  const setRow = (i, k, v) => { setRows((x) => x.map((r, j) => (j === i ? { ...r, [k]: v } : r))); act.clear(`payments.${i}.${k}`); if (k === 'method') act.clear(`payments.${i}.reference`); act.clear('payments'); };
  const record = async () => {
    const r = await act.run('pay', '/payments', { payments: rows.map((x) => ({ ...x, amount: Number(x.amount) })) });
    if (r) await done(`Payment recorded. Receipt ${r.number}.`, 7);
  };
  const leave = async () => {
    const r = await act.run('leave', '/step', { step: 6 });
    if (r) await done(`${money(inv.balance)} stays on the patient’s account.`, 7);
  };

  const cur = money(0).replace(/[\d.,\s]/g, '') || '₹';
  const taking = inv.balance > 0 && can.billing;
  const tooMuch = left < 0;

  return (
    <div className="two-col visit-cols pa">
      <section className="card rec-card" aria-labelledby="pay-title">
        <CardTitle id="pay-title" icon="card" tone="teal" title="Payment"
          sub={`Invoice ${inv.number} · total ${money(inv.total)}`}>
          <span className="iv-badges"><Stateline inv={inv} /></span>
        </CardTitle>
        {taking ? (
          <>
            <p className="muted small pa-help">Choose how the patient pays. To split it, for example part cash and part UPI, add another method.</p>
            <ol className="pa-list">
              {rows.map((r, i) => (
                // eslint-disable-next-line react/no-array-index-key
                <li key={i} className="pa-item">
                  <div className="pa-item-head">
                    <span className="pa-no">{i + 1}</span>
                    <strong>{rows.length > 1 ? `Payment ${i + 1}` : 'How the patient pays'}</strong>
                    {rows.length > 1 && <button type="button" className="btn sm ghost danger pa-rm" aria-label={`Remove payment ${i + 1}`} title="Remove this payment" onClick={() => { setRows((x) => x.filter((_, j) => j !== i)); act.setErrors({}); }}><Icon name="close" size={16} /></button>}
                  </div>
                  <div className="pa-methods" role="radiogroup" aria-label={`Method ${i + 1}`}>
                    {METHODS.map(([k, l]) => (
                      <button key={k} type="button" role="radio" aria-checked={r.method === k} className={`pa-method${r.method === k ? ' on' : ''}`} onClick={() => setRow(i, 'method', k)}>
                        <Icon name={METHOD_ICON[k]} size={20} /><span>{l}</span>
                      </button>
                    ))}
                  </div>
                  <div className="pa-fields">
                    <div>
                      <label className="tp-label" htmlFor={`pay-amt-${i}`}>Amount</label>
                      <div className="tp-money"><span>{cur}</span><input id={`pay-amt-${i}`} className="input" inputMode="decimal" aria-label={`Amount ${i + 1}`} aria-invalid={!!act.errors[`payments.${i}.amount`]} placeholder="0" value={r.amount} onChange={(e) => setRow(i, 'amount', e.target.value)} /></div>
                      <FieldError error={act.errors[`payments.${i}.amount`]} />
                    </div>
                    <div>
                      <label className="tp-label" htmlFor={`pay-ref-${i}`}>{REF_LABEL[r.method]}</label>
                      <input id={`pay-ref-${i}`} className="input" aria-label={`${REF_LABEL[r.method]} ${i + 1}`} aria-invalid={!!act.errors[`payments.${i}.reference`]} placeholder={REF_HINT[r.method]} maxLength={60} value={r.reference} onChange={(e) => setRow(i, 'reference', e.target.value)} />
                      <FieldError error={act.errors[`payments.${i}.reference`]} />
                    </div>
                  </div>
                </li>
              ))}
            </ol>
            {rows.length < 6 && <button type="button" className="btn tp-add-stage mt-12" onClick={() => setRows((x) => [...x, { method: nextMethod(METHODS, x), amount: left > 0 ? String(left) : '', reference: '' }])}>+ Add another method</button>}
            <FieldError error={act.errors.payments} />
          </>
        ) : inv.balance <= 0 ? (
          <div className="pa-paid"><span className="ci-state done" aria-hidden="true"><Icon name="check" size={16} /></span><div><strong>Paid in full</strong><span className="muted small">Nothing more to collect on this invoice.</span></div></div>
        ) : <p className="muted mt-8">Your role can view payments only.</p>}
      </section>

      <div className="pa-side">
        <section className="card rec-card" aria-labelledby="pay-sum-title">
          <CardTitle id="pay-sum-title" icon="receipt" tone="blue" title="Summary" sub={taking ? 'Check the amounts, then record' : inv.balance <= 0 ? 'Paid in full' : 'What is still owed'} />
          <dl className="kv pa-sum">
            <dt>Due</dt><dd>{money(inv.balance)}</dd>
            {taking && <><dt>Taking now</dt><dd>{money(sum)}</dd></>}
          </dl>
          {taking && (tooMuch
            ? <p className="pa-left warn"><Icon name="alert" size={16} /> {money(-left)} more than is due. Lower an amount.</p>
            : left > 0
              ? <p className="pa-left warn"><Icon name="info" size={16} /> <span><strong>{money(left)}</strong> stays on the patient’s account</span></p>
              : <p className="pa-left ok"><Icon name="check" size={16} /> Pays the invoice in full</p>)}
          <Failure failure={act.failure} />
          {taking ? (
            <>
              <button type="button" className="btn primary block pr-big" disabled={!!act.busy || sum <= 0} onClick={record}>
                {act.busy === 'pay' ? 'Recording…' : `Record ${money(sum)}`}{act.busy !== 'pay' && <Icon name="arrow" size={16} />}
              </button>
              {data.payLink && <PayLinkButton className="btn block iv-save" invoiceId={inv.id} link={data.payLink.last} />}
              <button type="button" className="btn block iv-save" disabled={!!act.busy} onClick={leave}>Pay later (leave on account)</button>
              <p className="muted small mt-12">A receipt is made as soon as the payment is recorded.</p>
            </>
          ) : inv.balance <= 0 && <Link className="btn primary block pr-big" to={stepTo(7)}>Receipt <Icon name="arrow" size={16} /></Link>}
        </section>
        <section className="card rec-card" aria-labelledby="paid-title">
          <CardTitle id="paid-title" icon="calendarCheck" tone="teal" title="Received"
            sub={inv.payments.length ? `${inv.payments.length} payment${inv.payments.length === 1 ? '' : 's'}` : 'Nothing yet'} />
          {inv.payments.length > 0 && (
            <ul className="pa-received">
              {inv.payments.map((x) => (
                <li key={x.id}>
                  <span className="pa-r-ic" aria-hidden="true"><Icon name={METHOD_ICON[x.method] ?? 'card'} size={16} /></span>
                  <span className="pa-r-text"><strong>{x.methodLabel}{x.reference ? <span className="muted"> · {x.reference}</span> : ''}</strong><span className="muted small">{x.collectedBy} · {when(x.collectedAt)} · {x.stateLabel}</span></span>
                  <strong>{money(x.amount)}</strong>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- V07 receipt
const SEND = [['whatsapp', 'WhatsApp', 'message'], ['sms', 'SMS', 'phone'], ['email', 'Email', 'mail']];
const SENT_NAME = { sms: 'SMS', whatsapp: 'WhatsApp', email: 'email' };

function ReceiptCard({ r, inv, data, money, act, clinic }) {
  const [sent, setSent] = useState(null);
  const [printing, setPrinting] = useState(false);
  const send = async (channel) => {
    setSent(null);
    const res = await act.run(`${r.id}:${channel}`, `/receipts/${r.id}/send`, { channel });
    if (res) setSent(`Sent to ${res.to}.`);
  };
  const paidUp = r.balance <= 0;
  return (
    <section className="card rc-slip receipt-card" aria-label={`Receipt ${r.number}`}>
      <div className="rc-top">
        <span className="rc-clinic">
          <span className="rc-mark" aria-hidden="true">{clinic?.logoUrl ? <img src={clinic.logoUrl} alt="" /> : <Icon name="receipt" size={20} />}</span>
          <span><b>{clinic?.name ?? 'Receipt'}</b><small>Payment receipt</small></span>
        </span>
        <span className={`rc-stamp${paidUp ? '' : ' part'}`}><Icon name={paidUp ? 'check' : 'clock'} size={14} />{paidUp ? 'PAID' : 'PART PAID'}</span>
      </div>
      <div className="rc-amount">
        <h2 className="rc-no">Receipt {r.number}</h2>
        <p className="rc-total"><small>Received now</small><b>{money(r.total)}</b></p>
        <p className="muted small">{when(r.createdAt)}{r.by ? ` · by ${r.by}` : ''}</p>
      </div>
      <dl className="rc-rows">
        <div><dt>Patient</dt><dd>{data.patient.name}</dd></div>
        <div><dt>Invoice</dt><dd>{inv.number} · total {money(inv.total)}</dd></div>
        {r.payments.map((x) => (
          <div key={x.id}>
            <dt>{x.method === 'deposit' ? x.methodLabel : `Paid by ${x.methodLabel}`}<span className="muted small">{when(x.collectedAt)}</span></dt>
            <dd>{money(x.amount)}{x.reference ? <span className="muted small">{x.reference}</span> : null}</dd>
          </div>
        ))}
        <div className={paidUp ? 'ok' : 'due'}><dt>Balance due</dt><dd>{paidUp ? `${money(0)} · Paid in full` : money(r.balance)}</dd></div>
      </dl>
      {inv.footer && <p className="muted small rc-foot">{inv.footer}</p>}
      {data.can.billing && (
        <div className="rc-send no-print">
          <p className="rc-send-title"><strong>Give the patient their receipt</strong>{r.sentBy.length > 0 && <span className="muted small">Already sent by {r.sentBy.map((c) => SENT_NAME[c] ?? c).join(' and ')}</span>}</p>
          <div className="rc-send-row">
            <button type="button" className="rc-send-btn" disabled={printing} onClick={() => setPrinting(true)}><Icon name="file" size={18} /><span>Print</span></button>
            {SEND.map(([k, l, ic]) => (
              <button key={k} type="button" className={`rc-send-btn${r.sentBy.includes(k) ? ' sent' : ''}`} disabled={!!act.busy} onClick={() => send(k)} aria-label={`Send by ${k === 'email' ? 'email' : l}`}>
                <Icon name={act.busy === `${r.id}:${k}` ? 'clock' : ic} size={18} /><span>{l}</span>{r.sentBy.includes(k) && <Icon name="check" size={14} />}
              </button>
            ))}
          </div>
          {sent && <p className="alert success mt-8" role="status">{sent}</p>}
        </div>
      )}
      {printing && <PrintSheet onDone={() => setPrinting(false)}><ReceiptSheet r={r} inv={inv} patient={data.patient} head={data.letterhead} money={money} /></PrintSheet>}
    </section>
  );
}

export function Receipt({ data, done, stepTo, money }) {
  const { appointment: a, invoice: inv, can } = data;
  const { info } = useClinic();
  const act = useVisitAction(a.id, null);
  if (!can.billingView) return <NotForRole what="receipts" />;
  if (!inv || inv.status === 'draft') return <p className="alert info">Issue the invoice first. <Link to={stepTo(5)}>Go to invoice</Link></p>;
  const next = async () => {
    const r = await act.run('next', '/step', { step: 7 });
    if (r) await done(null, 8);
  };
  const paidUp = inv.balance <= 0;
  return (
    <div className="two-col visit-cols rc">
      <div className="rc-main">
        {inv.receipts.length ? [...inv.receipts].reverse().map((r) => <ReceiptCard key={r.id} r={r} inv={inv} data={data} money={money} act={act} clinic={info?.clinic} />)
          : (
            <section className="card rec-card">
              <CardTitle id="rc-none" icon="receipt" tone="blue" title="No receipt yet" sub="No payment was taken at the desk, so there is nothing to give the patient." />
              <Link className="btn" to={stepTo(6)}>Take a payment</Link>
            </section>
          )}
      </div>
      <section className="card rec-card rc-side no-print" aria-labelledby="rc-next-title">
        <CardTitle id="rc-next-title" icon="calendarCheck" tone="teal" title="Next" sub="Set a follow-up or close the visit" />
        <div className={`pa-left ${paidUp ? 'ok' : 'warn'}`}>
          <Icon name={paidUp ? 'check' : 'info'} size={16} />
          {paidUp ? 'Invoice paid in full' : <span><strong>{money(inv.balance)}</strong> stays on the patient’s account</span>}
        </div>
        <Failure failure={act.failure} />
        {can.billing && (
          <button type="button" className="btn primary block pr-big" disabled={!!act.busy} onClick={next}>
            {act.busy === 'next' ? 'Moving on…' : 'Next: follow-up'}{act.busy !== 'next' && <Icon name="arrow" size={16} />}
          </button>
        )}
        {!paidUp && can.billing && <Link className="btn block iv-save" to={stepTo(6)}>Take another payment</Link>}
      </section>
    </div>
  );
}
