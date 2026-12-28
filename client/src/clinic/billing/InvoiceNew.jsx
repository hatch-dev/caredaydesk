// A new invoice outside a visit, from the patient record: items from the clinic's services, then issue it.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { formatMoney } from '../desk/deskKit.jsx';
import { CardHead, ListTable } from '../pageKit.jsx';
import { ApprovalBox } from '../visit/visitKit.jsx';

const FieldError = ({ error }) => (error ? <span className="error">{error}</span> : null);
const blank = () => ({ serviceId: '', qty: '1', price: '', discountPct: '0' });

export default function InvoiceNew() {
  const { id } = useParams();
  const { api, to } = useClinic();
  const meta = useClinicMeta();
  const navigate = useNavigate();
  const { data, error, reload } = useClinicData(`/patients/${id}/new-invoice`);
  const [rows, setRows] = useState([blank()]);
  const [taxId, setTaxId] = useState('');
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [approval, setApproval] = useState({ by: '', code: '' });
  const [skipped, setSkipped] = useState([]); // charges left for later
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  const byId = new Map(data.services.map((s) => [s.id, s]));
  const set = (i, k, v) => {
    setRows((x) => x.map((r, j) => (j !== i ? r : k === 'serviceId' ? { ...r, serviceId: v, price: byId.get(v)?.price != null ? String(byId.get(v).price) : '' } : { ...r, [k]: v })));
    setErrors((e) => ({ ...e, [`items.${i}.${k}`]: undefined, items: undefined }));
  };
  const charges = (data.charges ?? []).filter((c) => !skipped.includes(c.id));
  // With a lab test or medicine to bill, the empty first row isn't an item.
  const sent = rows.map((r, i) => ({ r, i })).filter(({ r }) => r.serviceId || !charges.length);
  const total = charges.reduce((s, c) => s + c.amount, 0) + rows.reduce((s, r) => s + (Number(r.price) || 0) * (Number(r.qty) || 0) * (1 - (Number(r.discountPct) || 0) / 100), 0);
  // Charging less than the list price counts as a discount.
  const offOf = (r) => { const list = byId.get(r.serviceId)?.price; const pct = Number(r.discountPct) || 0; return list > 0 && r.price !== '' ? Math.max(pct, 100 - (Number(r.price) * (100 - pct)) / list) : pct; };
  const overLimit = rows.some((r) => offOf(r) > data.discountLimit + 0.005);
  const issue = async () => {
    setBusy(true); setFailure(null); setErrors({});
    try {
      const r = await api(`/patients/${id}/invoices`, {
        method: 'POST',
        body: { items: sent.map(({ r }) => ({ serviceId: r.serviceId, qty: Number(r.qty), price: r.price === '' ? null : Number(r.price), discountPct: Number(r.discountPct || 0) })), charges: charges.map((c) => c.id), billToTaxId: taxId, ...(overLimit ? { approval } : {}) },
      });
      navigate(to(`invoices/${r.id}`), { state: { notice: `Invoice ${r.number} issued.` } });
    } catch (err) {
      // Errors come back by the rows sent; put them on the rows shown.
      setErrors(Object.fromEntries(Object.entries(err.fields ?? {}).map(([k, v]) => [k.replace(/^items\.(\d+)\./, (_, n) => `items.${sent[n]?.i ?? n}.`), v])));
      if (!Object.keys(err.fields ?? {}).length) setFailure(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page desk-page pk-page inv-new">
      <div className="page-head">
        <div>
          <h1>New invoice</h1>
          <p className="sub">For <Link to={to(`patients/${id}`)}>{data.patient.name}</Link>{data.patient.patientNo ? ` · ${data.patient.patientNo}` : ''}</p>
        </div>
      </div>
      <section className="card desk-card" aria-labelledby="items-title">
        <CardHead id="items-title" icon="receipt" title="Items" />
        {data.charges?.length > 0 && (
          <div className="op-short mb-16" role="group" aria-label="Not billed yet">
            <p><b>Lab tests and medicines not billed yet</b></p>
            {data.charges.map((c) => (
              <div key={c.id} className="op-charge">
                <label className="check"><input type="checkbox" checked={!skipped.includes(c.id)} onChange={() => setSkipped((x) => (x.includes(c.id) ? x.filter((y) => y !== c.id) : [...x, c.id]))} /><span className="title">{c.name}</span></label>
                <span>{money(c.amount)}</span>
              </div>
            ))}
          </div>
        )}
        <ListTable className="edit-table">
          <thead><tr><th scope="col">Item</th><th scope="col">Qty</th><th scope="col">Price</th><th scope="col">Discount %</th><th scope="col"><span className="sr-only">Remove</span></th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              // eslint-disable-next-line react/no-array-index-key
              <tr key={i}>
                <td>
                  <select className="input" aria-label={`Item ${i + 1}`} value={r.serviceId} onChange={(e) => set(i, 'serviceId', e.target.value)}>
                    <option value="">Choose…</option>
                    {data.services.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </select>
                  <FieldError error={errors[`items.${i}.serviceId`]} />
                </td>
                <td><input className="input tiny" inputMode="numeric" aria-label={`Quantity ${i + 1}`} value={r.qty} onChange={(e) => set(i, 'qty', e.target.value)} /><FieldError error={errors[`items.${i}.qty`]} /></td>
                <td><input className="input narrow" inputMode="decimal" aria-label={`Price ${i + 1}`} value={r.price} onChange={(e) => set(i, 'price', e.target.value)} /><FieldError error={errors[`items.${i}.price`]} /></td>
                <td><input className="input tiny" inputMode="decimal" aria-label={`Discount ${i + 1}`} value={r.discountPct} onChange={(e) => set(i, 'discountPct', e.target.value)} /><FieldError error={errors[`items.${i}.discountPct`]} /></td>
                <td>{rows.length > 1 && <button type="button" className="btn sm" aria-label={`Remove item ${i + 1}`} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}><Icon name="close" size={14} /> Remove</button>}</td>
              </tr>
            ))}
          </tbody>
        </ListTable>
        {rows.length < 30 && <button type="button" className="btn sm mt-12" onClick={() => setRows((x) => [...x, blank()])}>+ Add item</button>}
        <FieldError error={errors.items} />
        <div className="inv-new-total">
          <span className="muted small">Total before tax. Your discount limit is {data.discountLimit}%.</span>
          <b>{money(total)}</b>
        </div>
        {overLimit && <ApprovalBox limit={data.discountLimit} approvers={data.approvers} value={approval} errors={errors} onChange={(v, k) => { setApproval(v); setErrors((e) => ({ ...e, [k]: undefined })); }} />}
        <div className="field mt-16 inv-new-tax">
          <label htmlFor="gstin">Patient’s tax number <span className="opt">Optional</span></label>
          <input id="gstin" className="input" maxLength={20} placeholder="e.g. GSTIN" value={taxId} onChange={(e) => setTaxId(e.target.value)} />
          <FieldError error={errors.billToTaxId} />
        </div>
      </section>
      {failure && <div className="mt-16"><ErrorBox error={failure} /></div>}
      <div className="card staff-bar mt-16">
        <p>Issuing gives the invoice its number; after that it can’t be changed.</p>
        <Link className="btn" to={to(`patients/${id}`)}>Cancel</Link>
        <button type="button" className="btn primary" disabled={busy} onClick={issue}>{busy ? 'Issuing…' : 'Issue invoice'}</button>
      </div>
    </div>
  );
}
