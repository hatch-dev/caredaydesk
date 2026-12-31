// Who the clinic buys medicines and supplies from.
import { useRef, useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import PhoneInput, { countryOfNumber, fullNumber, localNumber } from '../../components/PhoneInput.jsx';
import { ErrorBox, Field, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { Empty, ListTable } from '../pageKit.jsx';
import { PageHead, Said, useAct } from './opsKit.jsx';

const EMPTY = { name: '', contact: '', phone: '', email: '', taxId: '', address: '', isActive: true };

/** Everything but the tax number is needed; what is missing or wrong shows under its own box. */
function SupplierForm({ supplier, onClose, onDone }) {
  const meta = useClinicMeta();
  const [country, setCountry] = useState(() => countryOfNumber(supplier?.phone, meta.worldCountries, meta.country));
  const dial = meta.worldCountries.find((c) => c.code === country);
  const [f, setF] = useState(() => (supplier ? { ...supplier, phone: localNumber(supplier.phone, dial) } : EMPTY));
  const act = useAct();
  const form = useRef(null);
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); act.clear(k); };
  const save = async (e) => {
    e.preventDefault();
    const body = { ...f, phone: fullNumber(f.phone, dial), phoneCountry: country };
    if (await act.run('save', supplier ? `/suppliers/${supplier.id}` : '/suppliers', body, { method: supplier ? 'PUT' : 'POST' })) onDone(`${f.name.trim()} is saved.`);
    else setTimeout(() => form.current?.querySelector('.field.invalid > input, .field.invalid input[type=tel]')?.focus(), 50);
  };
  const box = (k, label, max, eg, more = {}) => (
    <Field label={label} error={act.errors[k]} htmlFor={`s-${k}`}>
      <input id={`s-${k}`} className="input" autoComplete="off" maxLength={max} placeholder={`e.g. ${eg}`} aria-required={label.endsWith('*') || undefined} aria-invalid={!!act.errors[k] || undefined} value={f[k]} onChange={(e) => set(k, e.target.value)} {...more} />
    </Field>
  );
  return (
    <Modal wide title={supplier ? `Edit ${supplier.name}` : 'Add a supplier'} onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="submit" form="supplier-form" className="btn primary" disabled={!!act.busy}>{act.busy ? 'Saving…' : 'Save supplier'}</button></>}>
      <form id="supplier-form" ref={form} onSubmit={save} noValidate>
        <div className="form-grid">
          {box('name', 'Name *', 120, 'City Medical Supplies')}
          {box('contact', 'Contact person *', 80, 'Ravi Kumar')}
          <Field label="Phone *" error={act.errors.phone} htmlFor="s-phone">
            <PhoneInput id="s-phone" countries={meta.worldCountries} country={country} onCountryChange={(c) => { setCountry(c || meta.country); act.clear('phone'); }} value={f.phone} onChange={(v) => set('phone', v)} invalid={!!act.errors.phone} />
          </Field>
          {box('email', 'Email *', 120, 'orders@supplier.com', { type: 'email' })}
          {box('address', 'Address *', 300, '12 MG Road, Bengaluru')}
          {box('taxId', 'Tax number (optional)', 30, 'GSTIN 29ABCDE1234F1Z5')}
        </div>
        {supplier && <label className="check mt-16"><input type="checkbox" checked={f.isActive} onChange={(e) => setF((x) => ({ ...x, isActive: e.target.checked }))} /><span className="title">Still ordering from them</span></label>}
        <ErrorBox error={act.failure} />
      </form>
    </Modal>
  );
}

export default function Suppliers() {
  const { to } = useClinic();
  const { data, error, reload } = useClinicData('/suppliers');
  const act = useAct();
  const [edit, setEdit] = useState(null);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Suppliers" sub="Who you order medicines and supplies from."><button type="button" className="btn primary" onClick={() => setEdit('new')}><Icon name="plus" size={15} /> Add supplier</button></PageHead>
      <Said act={act} />
      <section className="card pk-list" aria-label="Suppliers">
        {data.suppliers.length === 0 ? <Empty icon="building">No suppliers yet. A purchase order needs one.</Empty> : (
          <ListTable>
            <thead><tr><th scope="col">Supplier</th><th scope="col">Phone</th><th scope="col">Email</th><th scope="col">Open orders</th><th scope="col"><span className="sr-only">Edit</span></th></tr></thead>
            <tbody>
              {data.suppliers.map((s) => (
                <tr key={s.id}>
                  <td><b>{s.name}</b>{!s.isActive && <> <span className="badge muted">Not used</span></>}{s.contact && <span className="muted small block">{s.contact}</span>}</td>
                  <td>{s.phone ? <a href={`tel:${s.phone.replace(/\s/g, '')}`}>{s.phone}</a> : '—'}</td>
                  <td>{s.email ? <a href={`mailto:${s.email}`}>{s.email}</a> : '—'}</td>
                  <td>{s.openOrders ? <Link to={to('purchase-orders')}>{s.openOrders}</Link> : '—'}</td>
                  <td className="num"><button type="button" className="btn sm" onClick={() => setEdit(s)} aria-label={`Edit ${s.name}`}>Edit</button></td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        )}
      </section>
      {edit && <SupplierForm supplier={edit === 'new' ? null : edit} onClose={() => setEdit(null)} onDone={async (m) => { setEdit(null); await reload(); act.setNotice(m); }} />}
    </div>
  );
}
