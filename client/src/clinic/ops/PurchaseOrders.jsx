// Purchase orders: the list, writing one (what is low is suggested), and one order with its approval and deliveries.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Field, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { Empty, ListTable, Seg, Toolbar } from '../pageKit.jsx';
import { CardTitle, FieldError } from '../visit/visitKit.jsx';
import { Ask, Facts, PageHead, Said, plural, shortDay, useAct, useFilter, useMoney, useWhen } from './opsKit.jsx';

const TONE = { draft: 'muted', submitted: 'warn', approved: 'info', part_received: 'info', received: 'ok', rejected: 'danger', cancelled: 'muted' };
const PoStatus = ({ o }) => <span className={`badge ${TONE[o.status]}`}>{o.statusLabel}</span>;

export default function PurchaseOrders() {
  const { to } = useClinic();
  const when = useWhen();
  const money = useMoney();
  const [tab, setTab] = useFilter('tab', 'open');
  const { data, error, reload } = useClinicData(`/purchase-orders?tab=${tab}`);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const c = data.counts;
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Purchase orders" sub="Order from a supplier, get it approved, then receive the delivery into stock.">
        {data.canCreate && <Link className="btn primary" to={to('purchase-orders/new')}><Icon name="plus" size={15} /> New order</Link>}
      </PageHead>
      <Toolbar><Seg label="Show" options={[['open', 'Open', c.open], ['submitted', 'To approve', c.submitted], ['incoming', 'To receive', c.incoming], ['done', 'Done', c.done]]} value={tab} onChange={setTab} /></Toolbar>
      <section className="card pk-list" aria-label="Purchase orders">
        {data.orders.length === 0 ? <Empty icon="receipt">No orders here.</Empty> : (
          <ListTable>
            <thead><tr><th scope="col">Order</th><th scope="col">Supplier</th><th scope="col">Items</th><th scope="col" className="num">Total</th><th scope="col">Made</th><th scope="col">Status</th></tr></thead>
            <tbody>
              {data.orders.map((o) => (
                <tr key={o.id}>
                  <td className="pk-doc"><Link to={to(`purchase-orders/${o.id}`)}>{o.number}</Link></td>
                  <td>{o.supplier}</td>
                  <td>{plural(o.lines, 'item')}</td>
                  <td className="num">{money(o.total)}</td>
                  <td><span className="nowrap">{when(o.createdAt)}</span><span className="muted small block">{o.createdBy}</span></td>
                  <td><PoStatus o={o} />{o.expectedOn && ['approved', 'part_received'].includes(o.status) && <span className="muted small block">Expected {shortDay(o.expectedOn)}</span>}</td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        )}
      </section>
    </div>
  );
}

// ---------------------------------------------------------------- writing one
function Editor({ form, order, items }) {
  const { to } = useClinic();
  const navigate = useNavigate();
  const money = useMoney();
  const act = useAct();
  const [f, setF] = useState({ supplierId: order?.supplierId ?? (form.suppliers.length === 1 ? form.suppliers[0].id : ''), expectedOn: order?.expectedOn ?? '', note: order?.note ?? '' });
  const [rows, setRows] = useState(items?.length ? items.map((i) => ({ medicineId: i.medicineId, qty: String(i.qty), cost: String(i.cost) })) : [{ medicineId: '', qty: '', cost: '' }]);
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); act.clear(k); };
  const byId = new Map(form.medicines.map((m) => [m.id, m]));
  const setRow = (i, k, v) => {
    setRows((x) => x.map((r, j) => (j !== i ? r : { ...r, [k]: v, ...(k === 'medicineId' && !r.cost && byId.get(v)?.cost != null ? { cost: String(byId.get(v).cost) } : {}) })));
    act.clear(`items.${i}.${k}`);
    act.clear('items');
  };
  const low = form.medicines.filter((m) => m.low && !rows.some((r) => r.medicineId === m.id));
  // Up to twice the level it is reordered at.
  const addLow = () => setRows((x) => [...x.filter((r) => r.medicineId), ...low.map((m) => ({ medicineId: m.id, qty: String(Math.max(1, Math.ceil(m.reorderLevel * 2 - m.onHand))), cost: m.cost == null ? '' : String(m.cost) }))]);
  const total = rows.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.cost) || 0), 0);
  const save = async (submit) => {
    const r = await act.run(submit ? 'submit' : 'save', order ? `/purchase-orders/${order.id}` : '/purchase-orders', { ...f, items: rows, submit }, { method: order ? 'PUT' : 'POST' });
    if (r) navigate(to(`purchase-orders/${r.id}`));
  };
  const blocked = !form.suppliers.length ? ['a supplier', 'suppliers'] : !form.medicines.length ? ['a medicine', 'stock'] : null;
  return (
    <div className="page desk-page pk-page op-page">
      <PageHead title={order ? `Edit ${order.number}` : 'New purchase order'} back={['Purchase orders', 'purchase-orders']} />
      {blocked ? <p className="alert info">Add {blocked[0]} first. <Link to={to(blocked[1])}>Open {blocked[1]}</Link></p> : (
        <>
          <Said act={act} />
          <section className="card rec-card">
            <div className="form-grid three">
              <Field label="Supplier" error={act.errors.supplierId} htmlFor="po-sup"><select id="po-sup" className="input" value={f.supplierId} onChange={(e) => set('supplierId', e.target.value)}><option value="">Choose…</option>{form.suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
              <Field label="Expected on (optional)" error={act.errors.expectedOn} htmlFor="po-exp"><input id="po-exp" type="date" className="input" min={form.today} value={f.expectedOn} onChange={(e) => set('expectedOn', e.target.value)} /></Field>
              <Field label="Note (optional)" error={act.errors.note} htmlFor="po-note"><input id="po-note" className="input" maxLength={500} value={f.note} onChange={(e) => set('note', e.target.value)} /></Field>
            </div>
          </section>
          <section className="card rec-card mt-16" aria-labelledby="po-items">
            <CardTitle id="po-items" icon="stack" tone="teal" title="Items">{low.length > 0 && <button type="button" className="btn sm" onClick={addLow}>Add what is low ({low.length})</button>}</CardTitle>
            <ListTable className="edit-table">
              <thead><tr><th scope="col">Medicine</th><th scope="col">Quantity</th><th scope="col">Cost for one</th><th scope="col" className="num">Amount</th><th scope="col"><span className="sr-only">Remove</span></th></tr></thead>
              <tbody>
                {rows.map((r, i) => (
                  // eslint-disable-next-line react/no-array-index-key
                  <tr key={i}>
                    <td>
                      <select className="input" aria-label={`Medicine ${i + 1}`} value={r.medicineId} onChange={(e) => setRow(i, 'medicineId', e.target.value)}><option value="">Choose…</option>{form.medicines.map((m) => <option key={m.id} value={m.id}>{m.name} ({m.onHand} in stock)</option>)}</select>
                      <FieldError error={act.errors[`items.${i}.medicineId`]} />
                    </td>
                    <td><input className="input narrow" inputMode="decimal" aria-label={`Quantity ${i + 1}`} value={r.qty} onChange={(e) => setRow(i, 'qty', e.target.value)} /><FieldError error={act.errors[`items.${i}.qty`]} /></td>
                    <td><input className="input narrow" inputMode="decimal" aria-label={`Cost ${i + 1}`} value={r.cost} onChange={(e) => setRow(i, 'cost', e.target.value)} /><FieldError error={act.errors[`items.${i}.cost`]} /></td>
                    <td className="num">{money((Number(r.qty) || 0) * (Number(r.cost) || 0))}</td>
                    <td>{rows.length > 1 && <button type="button" className="btn sm" aria-label={`Remove item ${i + 1}`} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>Remove</button>}</td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
            <button type="button" className="btn sm mt-12" onClick={() => setRows((x) => [...x, { medicineId: '', qty: '', cost: '' }])}>+ Add item</button>
            <FieldError error={act.errors.items} />
            <div className="inv-new-total"><span className="muted small">Total</span><b>{money(total)}</b></div>
          </section>
          <div className="op-actions mt-16">
            <button type="button" className="btn" disabled={!!act.busy} onClick={() => save(false)}>{act.busy === 'save' ? 'Saving…' : 'Save draft'}</button>
            <button type="button" className="btn primary" disabled={!!act.busy} onClick={() => save(true)}>{act.busy === 'submit' ? 'Sending…' : 'Send for approval'}</button>
          </div>
        </>
      )}
    </div>
  );
}

export function PurchaseOrderEdit() {
  const { poId } = useParams();
  const form = useClinicData('/purchase-orders/form');
  const po = useClinicData(poId ? `/purchase-orders/${poId}` : null);
  const error = form.error ?? po.error;
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!form.data || (poId && !po.data)) return <Loading />;
  if (poId && !po.data.can.edit) return <div className="page"><p className="alert info">Only a draft can be changed.</p></div>;
  return <Editor form={form.data} order={po.data?.order} items={po.data?.items} />;
}

// ---------------------------------------------------------------- one order
/** What arrived, by batch. A line can arrive in two batches: "Another batch" adds a row for it. */
function Receive({ order, items, today, act }) {
  const row = (i, qty) => ({ id: i.id, name: i.name, left: i.left, unit: i.unit, batchNo: '', expiresOn: '', qty, damaged: '' });
  const [rows, setRows] = useState(() => items.filter((i) => i.left > 0).map((i) => row(i, String(i.left))));
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const set = (n, k, v) => { setRows((x) => x.map((r, j) => (j === n ? { ...r, [k]: v } : r))); act.clear(`items.${n}.${k}`); };
  const cell = (n, r, k, label, props) => (
    <div className={`field${act.errors[`items.${n}.${k}`] ? ' invalid' : ''}`}><label htmlFor={`rc-${n}-${k}`}>{label}</label>
      <input id={`rc-${n}-${k}`} className="input" value={r[k]} onChange={(e) => set(n, k, e.target.value)} {...props} /><FieldError error={act.errors[`items.${n}.${k}`]} /></div>
  );
  const submit = (e) => {
    e.preventDefault();
    act.run('receive', `/purchase-orders/${order.id}/receive`, { reference, note, items: rows }, { message: (r) => (r.complete ? 'Received in full. The stock is updated.' : 'Received. The rest is still to come.') });
  };
  return (
    <section className="card rec-card" aria-labelledby="rc-title">
      <CardTitle id="rc-title" icon="download" tone="teal" title="Receive a delivery" sub="Set 0 for what didn’t come." />
      <form onSubmit={submit} noValidate>
        {rows.map((r, n) => (
          // eslint-disable-next-line react/no-array-index-key
          <fieldset key={n} className="op-comp op-receive">
            <legend>{r.name} <span className="muted small">({r.left} {r.unit} to come)</span></legend>
            {cell(n, r, 'qty', 'Arrived', { inputMode: 'decimal' })}{cell(n, r, 'batchNo', 'Batch number', { maxLength: 40 })}{cell(n, r, 'expiresOn', 'Expires', { type: 'date', min: today })}{cell(n, r, 'damaged', 'Damaged', { inputMode: 'decimal', placeholder: '0' })}
            <button type="button" className="btn sm ghost" onClick={() => setRows((x) => [...x.slice(0, n + 1), { ...r, batchNo: '', expiresOn: '', qty: '', damaged: '' }, ...x.slice(n + 1)])}>Another batch</button>
          </fieldset>
        ))}
        <div className="form-grid mt-12">
          <Field label="Delivery or bill number (optional)" error={act.errors.reference} htmlFor="rc-ref"><input id="rc-ref" className="input" maxLength={60} value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
          <Field label="Note (optional)" error={act.errors.note} htmlFor="rc-note"><input id="rc-note" className="input" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </div>
        <FieldError error={act.errors.items} />
        <div className="op-actions"><button className="btn primary" disabled={!!act.busy}>{act.busy === 'receive' ? 'Saving…' : 'Receive into stock'}</button></div>
      </form>
    </section>
  );
}

const ASK = {
  reject: { title: 'Reject this order?', text: 'Whoever made it is told why.', label: 'Reason', button: 'Reject', danger: true, message: 'Rejected.' },
  cancel: { title: 'Cancel this order?', label: 'Reason', button: 'Cancel order', danger: true, message: 'Cancelled.' },
  finish: { title: 'Close without the rest?', text: 'Nothing more is expected on this order.', label: 'What isn’t coming', button: 'Close order', message: 'Closed.' },
};

export function PurchaseOrder() {
  const { poId } = useParams();
  const { api, to, info } = useClinic();
  const when = useWhen();
  const money = useMoney();
  const { data, error, reload } = useClinicData(`/purchase-orders/${poId}`);
  const act = useAct(reload);
  const [ask, setAsk] = useState(null);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const { order: o, items, receipts, can } = data;
  const step = (action, message) => act.run(action, `/purchase-orders/${o.id}/act`, { action }, { message });
  const send = async (note) => {
    await api(`/purchase-orders/${o.id}/act`, { method: 'POST', body: { action: ask, note } });
    setAsk(null);
    await reload();
    act.setNotice(ASK[ask].message);
  };
  return (
    <div className="page desk-page pk-page op-page">
      <PageHead title={o.number} back={['Purchase orders', 'purchase-orders']} sub={<>{o.supplier} · {money(o.total)}</>}>
        <button type="button" className="btn" onClick={() => window.print()}><Icon name="file" size={15} /> Print</button>
        {can.edit && <Link className="btn" to={to(`purchase-orders/${o.id}/edit`)}>Edit</Link>}
        {can.submit && <button type="button" className="btn primary" disabled={!!act.busy} onClick={() => step('submit', 'Sent for approval.')}>Send for approval</button>}
        {can.decide && <><button type="button" className="btn" disabled={!!act.busy} onClick={() => setAsk('reject')}>Reject</button><button type="button" className="btn primary" disabled={!!act.busy} onClick={() => step('approve', 'Approved. It can be ordered now.')}>Approve</button></>}
      </PageHead>
      <p className="print-only"><strong>{info.clinic.name}</strong><br />Purchase order {o.number} · {when(o.createdAt)}</p>
      <Said act={act} />
      <div className="two-col visit-cols">
        <div className="desk-col">
          <section className="card rec-card" aria-labelledby="it-title">
            <CardTitle id="it-title" icon="stack" tone="blue" title="Items" />
            <ListTable className="compact">
              <thead><tr><th scope="col">Medicine</th><th scope="col" className="num">Ordered</th><th scope="col" className="num">Received</th><th scope="col" className="num">Cost</th><th scope="col" className="num">Amount</th></tr></thead>
              <tbody>{items.map((i) => <tr key={i.id}><td>{i.name}</td><td className="num">{i.qty} {i.unit}</td><td className="num">{i.received}</td><td className="num">{money(i.cost)}</td><td className="num">{money(i.amount)}</td></tr>)}</tbody>
            </ListTable>
          </section>
          {can.receive && <div className="no-print"><Receive key={receipts.length} order={o} items={items} today={data.today} act={act} /></div>}
          {receipts.length > 0 && (
            <section className="card rec-card no-print" aria-labelledby="dl-title">
              <CardTitle id="dl-title" icon="log" tone="violet" title="Deliveries" />
              <ul className="rec-rows">
                {receipts.map((g) => (
                  <li key={g.id}><span><b>{when(g.at)}</b> <span className="muted small">{[g.by, g.reference, g.note].filter(Boolean).join(' · ')}</span>
                    {g.lines.map((l, n) => <span key={n} className="small block">{l.medicine}: {l.qty}{l.batchNo ? ` (batch ${l.batchNo}${l.expiresOn ? `, expires ${shortDay(l.expiresOn)}` : ''})` : ''}{l.damaged ? `, ${l.damaged} damaged` : ''}</span>)}</span></li>
                ))}
              </ul>
            </section>
          )}
        </div>
        <section className="card rec-card no-print" aria-labelledby="po-title">
          <CardTitle id="po-title" icon="clipboard" tone="blue" title="Order"><PoStatus o={o} /></CardTitle>
          <Facts rows={[
            ['Supplier', o.supplier], ['Phone', o.supplierPhone], ['Email', o.supplierEmail], ['Expected', shortDay(o.expectedOn)], ['Made by', `${o.createdBy ?? ''}, ${when(o.createdAt)}`],
            [o.status === 'rejected' ? 'Rejected by' : 'Approved by', o.decidedAt && `${o.decidedBy ?? ''}, ${when(o.decidedAt)}`], ['Note', o.note], ['Remark', o.decisionNote],
          ]} />
          {o.status === 'submitted' && !can.decide && <p className="muted small mt-12">Waiting for someone who approves spending.</p>}
          {can.finish && <button type="button" className="btn block mt-12" onClick={() => setAsk('finish')}>Close without the rest</button>}
          {can.cancel && <button type="button" className="btn block ghost danger mt-8" onClick={() => setAsk('cancel')}>Cancel order</button>}
        </section>
      </div>
      {ask && <Ask {...ASK[ask]} field="note" onSend={send} onClose={() => setAsk(null)} />}
    </div>
  );
}
