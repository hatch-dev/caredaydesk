// A new invoice outside a visit, from the patient record: items from the clinic's services, then issue it.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { formatMoney } from '../desk/deskKit.jsx';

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
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  const byId = new Map(data.services.map((s) => [s.id, s]));
  const set = (i, k, v) => {
    setRows((x) => x.map((r, j) => (j !== i ? r : k === 'serviceId' ? { ...r, serviceId: v, price: byId.get(v)?.price != null ? String(byId.get(v).price) : '' } : { ...r, [k]: v })));
    setErrors((e) => ({ ...e, [`items.${i}.${k}`]: undefined, items: undefined }));
  };
  const total = rows.reduce((s, r) => s + (Number(r.price) || 0) * (Number(r.qty) || 0) * (1 - (Number(r.discountPct) || 0) / 100), 0);
  const issue = async () => {
    setBusy(true); setFailure(null); setErrors({});
    try {
      const r = await api(`/patients/${id}/invoices`, {
        method: 'POST',
        body: { items: rows.map((r) => ({ serviceId: r.serviceId, qty: Number(r.qty), price: r.price === '' ? null : Number(r.price), discountPct: Number(r.discountPct || 0) })), billToTaxId: taxId },
      });
      navigate(to(`invoices/${r.id}`), { state: { notice: `Invoice ${r.number} issued.` } });
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) setFailure(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="page desk-page">
      <div className="page-head">
        <div>
          <h1>New invoice</h1>
          <p className="sub">For <Link to={to(`patients/${id}`)}>{data.patient.name}</Link>{data.patient.patientNo ? ` · ${data.patient.patientNo}` : ''}</p>
        </div>
      </div>
      <section className="card desk-card">
        <div className="table-wrap">
          <table className="table edit-table">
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
                  <td>{rows.length > 1 && <button type="button" className="btn sm" aria-label={`Remove item ${i + 1}`} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>×</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length < 30 && <button type="button" className="btn sm mt-8" onClick={() => setRows((x) => [...x, blank()])}>+ Add item</button>}
        <FieldError error={errors.items} />
        <p className="muted small mt-8">Your discount limit is {data.discountLimit}%. About {money(total)} before tax.</p>
        <div className="field mt-12">
          <label htmlFor="gstin">Patient’s tax number <span className="muted">(optional, e.g. GSTIN)</span></label>
          <input id="gstin" className="input" maxLength={20} value={taxId} onChange={(e) => setTaxId(e.target.value)} />
          <FieldError error={errors.billToTaxId} />
        </div>
        {failure && <div className="mt-12"><ErrorBox error={failure} /></div>}
        <div className="row-actions mt-12">
          <button type="button" className="btn primary" disabled={busy} onClick={issue}>{busy ? 'Issuing…' : 'Issue invoice'}</button>
          <Link className="btn" to={to(`patients/${id}`)}>Cancel</Link>
        </div>
        <p className="muted small mt-8">Issuing gives the invoice its number; after that it can’t be changed.</p>
      </section>
    </div>
  );
}
