// Who the clinic buys medicines and supplies from.
import { useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Field, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { Empty, ListTable } from '../pageKit.jsx';
import { PageHead, Said, useAct } from './opsKit.jsx';

const EMPTY = { name: '', contact: '', phone: '', email: '', taxId: '', address: '', isActive: true };
const FIELDS = [
  ['name', 'Name', 120, 'City Medical Supplies'], ['contact', 'Contact person (optional)', 80, 'Ravi Kumar'],
  ['phone', 'Phone (optional)', 30, '98450 12345'], ['email', 'Email (optional)', 120, 'orders@supplier.com'],
  ['taxId', 'Tax number (optional)', 30, 'GSTIN 29ABCDE1234F1Z5'], ['address', 'Address (optional)', 300, '12 MG Road, Bengaluru'],
];

function SupplierForm({ supplier, onClose, onDone }) {
  const [f, setF] = useState(supplier ?? EMPTY);
  const act = useAct();
  const save = async () => { if (await act.run('save', supplier ? `/suppliers/${supplier.id}` : '/suppliers', f, { method: supplier ? 'PUT' : 'POST' })) onDone(`${f.name} is saved.`); };
  return (
    <Modal wide title={supplier ? `Edit ${supplier.name}` : 'Add a supplier'} onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={!!act.busy} onClick={save}>{act.busy ? 'Saving…' : 'Save supplier'}</button></>}>
      <div className="form-grid">
        {FIELDS.map(([k, l, max, eg]) => (
          <Field key={k} label={l} error={act.errors[k]} htmlFor={`s-${k}`}><input id={`s-${k}`} className="input" maxLength={max} placeholder={`e.g. ${eg}`} value={f[k]} onChange={(e) => { setF((x) => ({ ...x, [k]: e.target.value })); act.clear(k); }} /></Field>
        ))}
      </div>
      {supplier && <label className="check mt-16"><input type="checkbox" checked={f.isActive} onChange={(e) => setF((x) => ({ ...x, isActive: e.target.checked }))} /><span className="title">Still ordering from them</span></label>}
      <ErrorBox error={act.failure} />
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
