// One medicine: its batches with their expiry, adding stock, correcting a count, and every movement with what was left.
import { useState } from 'react';
import { useLocation, useParams } from 'react-router';
import { ErrorBox, Field, Loading, Modal } from '../../components/ui.jsx';
import { useClinicData } from '../session.jsx';
import { Empty, ListTable, Tiles } from '../pageKit.jsx';
import { CardTitle } from '../visit/visitKit.jsx';
import { MedicineForm } from './Stock.jsx';
import { PageHead, Said, shortDay, useAct, useMoney, useWhen } from './opsKit.jsx';

function AddStock({ m, suppliers, today, onClose, onDone }) {
  const [f, setF] = useState({ batchNo: '', expiresOn: '', qty: '', cost: '', supplierId: '', reason: '' });
  const act = useAct();
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); act.clear(k); };
  const save = async () => { if (await act.run('add', `/stock/${m.id}/batches`, f)) onDone('Added to stock.'); };
  const input = (k, label, props = {}, extra = {}) => <Field label={label} error={act.errors[k]} htmlFor={`b-${k}`} {...extra}><input id={`b-${k}`} className="input" value={f[k]} onChange={(e) => set(k, e.target.value)} {...props} /></Field>;
  return (
    <Modal wide title={`Add stock of ${m.name}`} onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={!!act.busy} onClick={save}>{act.busy ? 'Saving…' : 'Add stock'}</button></>}>
      <p className="muted small">For stock you have already. Deliveries are received on their purchase order.</p>
      <div className="form-grid mt-12">
        {input('batchNo', 'Batch number', { maxLength: 40 })}
        {input('expiresOn', 'Expires (optional)', { type: 'date', min: today })}
        {input('qty', `How many (${m.unit})`, { inputMode: 'decimal' })}
        {input('cost', 'Cost for one (optional)', { inputMode: 'decimal' })}
        <Field label="Supplier (optional)" error={act.errors.supplierId} htmlFor="b-sup"><select id="b-sup" className="input" value={f.supplierId} onChange={(e) => set('supplierId', e.target.value)}><option value="">Not recorded</option>{suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
        {input('reason', 'Note (optional)', { maxLength: 200, placeholder: 'e.g. Opening stock' })}
      </div>
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

function Count({ b, m, reasons, onClose, onDone }) {
  const [f, setF] = useState({ counted: '', reason: b.expired ? 'Expired' : '' });
  const act = useAct();
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); act.clear(k); };
  const save = async () => { if (await act.run('adjust', `/stock/batches/${b.id}/adjust`, f)) onDone('The count is corrected.'); };
  return (
    <Modal title={`Correct batch ${b.batchNo}`} onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={!!act.busy} onClick={save}>{act.busy ? 'Saving…' : 'Save count'}</button></>}>
      <p className="muted">Recorded now: {b.qty} {m.unit}.</p>
      <Field label="Really there now" error={act.errors.counted} htmlFor="ct" className="mt-12"><input id="ct" className="input" inputMode="decimal" value={f.counted} onChange={(e) => set('counted', e.target.value)} /></Field>
      <Field label="Why" error={act.errors.reason} htmlFor="ct-why" className="mt-12"><select id="ct-why" className="input" value={f.reason} onChange={(e) => set('reason', e.target.value)}><option value="">Choose…</option>{reasons.map((r) => <option key={r}>{r}</option>)}</select></Field>
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

export default function Medicine() {
  const { medicineId } = useParams();
  const location = useLocation();
  const money = useMoney();
  const when = useWhen();
  const { data, error, reload } = useClinicData(`/stock/${medicineId}`);
  const act = useAct(reload);
  const [open, setOpen] = useState(location.state?.added ? 'add' : null); // 'edit' | 'add' | a batch
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const { medicine: m, batches, moves } = data;
  const done = async (message) => { setOpen(null); await reload(); act.setNotice(message); };
  return (
    <div className="page desk-page pk-page op-page">
      <PageHead title={m.name} back={['Stock', 'stock']} sub={[m.genericName, m.form, m.price != null && `${money(m.price)} each`].filter(Boolean).join(' · ')}>
        <button type="button" className="btn" onClick={() => setOpen('edit')}>Edit</button>
        <button type="button" className="btn primary" onClick={() => setOpen('add')}>Add stock</button>
      </PageHead>
      <Said act={act} />
      <Tiles className="four" items={[
        { label: 'In stock', value: m.onHand, sub: m.unit, icon: 'stack', tone: 'blue' },
        { label: 'Reorder at', value: m.reorderLevel || '—', sub: m.low ? 'Time to order' : m.reorderLevel ? 'Enough for now' : 'Not set', icon: 'bell', tone: m.low ? 'amber' : 'teal' },
        { label: 'Expiring soon', value: m.expiringSoon, sub: 'within 60 days', icon: 'clock', tone: 'amber' },
        { label: 'Expired', value: m.expired, sub: m.expired ? 'Take it off the shelf' : 'None', icon: 'alert', tone: m.expired ? 'red' : 'teal' },
      ]} />
      <section className="card rec-card" aria-labelledby="bat-title">
        <CardTitle id="bat-title" icon="layers" tone="blue" title="Batches" />
        {batches.length === 0 ? <Empty icon="stack">No stock yet.</Empty> : (
          <ListTable className="compact">
            <thead><tr><th scope="col">Batch</th><th scope="col">Expires</th><th scope="col" className="num">Left</th><th scope="col" className="num">Cost</th><th scope="col">Supplier</th><th scope="col"><span className="sr-only">Correct</span></th></tr></thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.id}>
                  <td><b>{b.batchNo}</b></td>
                  <td>{shortDay(b.expiresOn) || '—'} {b.qty > 0 && b.expired && <span className="badge danger">Expired</span>}{b.qty > 0 && b.expiresSoon && <span className="badge warn">Soon</span>}</td>
                  <td className="num">{b.qty}</td>
                  <td className="num">{Number(b.cost) ? money(b.cost) : '—'}</td>
                  <td>{b.supplier ?? '—'}</td>
                  <td className="num"><button type="button" className="btn sm" onClick={() => setOpen(b)} aria-label={`Correct the count of batch ${b.batchNo}`}>Correct</button></td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        )}
      </section>
      {moves.length > 0 && (
        <section className="card rec-card mt-16" aria-labelledby="mov-title">
          <CardTitle id="mov-title" icon="log" tone="violet" title="Movements" sub={moves.length === 100 ? 'The last 100' : null} />
          <ListTable className="compact">
            <thead><tr><th scope="col">When</th><th scope="col">What</th><th scope="col">Batch</th><th scope="col" className="num">Change</th><th scope="col" className="num">Left in batch</th><th scope="col">By</th></tr></thead>
            <tbody>
              {moves.map((v) => (
                <tr key={v.id}>
                  <td className="nowrap">{when(v.at)}</td>
                  <td>{v.label}{(v.ref || v.reason) && <span className="muted small block">{[v.ref, v.reason].filter(Boolean).join(' · ')}</span>}</td>
                  <td>{v.batchNo}</td>
                  <td className="num">{v.qty > 0 ? `+${v.qty}` : v.qty}</td>
                  <td className="num">{v.balance}</td>
                  <td>{v.by}</td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        </section>
      )}
      {open === 'edit' && <MedicineForm medicine={m} forms={data.forms} taxRates={data.taxRates} onClose={() => setOpen(null)} onDone={() => done('Saved.')} />}
      {open === 'add' && <AddStock m={m} suppliers={data.suppliers} today={data.today} onClose={() => setOpen(null)} onDone={done} />}
      {open?.id && <Count b={open} m={m} reasons={data.adjustReasons} onClose={() => setOpen(null)} onDone={done} />}
    </div>
  );
}
