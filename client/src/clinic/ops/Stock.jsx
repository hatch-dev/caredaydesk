// Medicines and what is on the shelf. Low, expiring and expired stock each have their own filter.
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Field, Loading, Modal } from '../../components/ui.jsx';
import { taxLabel } from '../../format.js';
import { useClinic, useClinicData } from '../session.jsx';
import { Empty, ListTable, SearchBox, Seg, Toolbar } from '../pageKit.jsx';
import { PageHead, shortDay, useAct, useFilter, useMoney } from './opsKit.jsx';
import { useSearch } from './LabOrders.jsx';

const EMPTY = { name: '', genericName: '', form: 'Tablet', unit: 'tablet', price: '', taxRateId: '', reorderLevel: '', isActive: true };

export function MedicineForm({ medicine, forms, taxRates, onClose, onDone }) {
  const [f, setF] = useState(() => (medicine ? { ...medicine, price: medicine.price ?? '', taxRateId: medicine.taxRateId ?? '' } : EMPTY));
  const act = useAct();
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); act.clear(k); };
  const save = async () => {
    const r = await act.run('save', medicine ? `/stock/${medicine.id}` : '/stock', f, { method: medicine ? 'PUT' : 'POST' });
    if (r) onDone(r.id);
  };
  return (
    <Modal wide title={medicine ? `Edit ${medicine.name}` : 'Add a medicine'} onClose={onClose} actions={(
      <><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={!!act.busy} onClick={save}>{act.busy ? 'Saving…' : 'Save medicine'}</button></>
    )}>
      <div className="form-grid">
        <Field label="Name and strength" error={act.errors.name} htmlFor="m-name"><input id="m-name" className="input" maxLength={120} placeholder="e.g. Amoxicillin 500 mg" value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="Generic name (optional)" error={act.errors.genericName} htmlFor="m-gen"><input id="m-gen" className="input" maxLength={120} value={f.genericName} onChange={(e) => set('genericName', e.target.value)} /></Field>
        <Field label="Form" error={act.errors.form} htmlFor="m-form"><select id="m-form" className="input" value={f.form} onChange={(e) => set('form', e.target.value)}>{!forms.includes(f.form) && <option value={f.form}>{f.form || 'Choose…'}</option>}{forms.map((x) => <option key={x}>{x}</option>)}</select></Field>
        <Field label="Counted in" error={act.errors.unit} htmlFor="m-unit"><input id="m-unit" className="input" maxLength={20} placeholder="e.g. tablet, bottle" value={f.unit} onChange={(e) => set('unit', e.target.value)} /></Field>
        <Field label="Price for one (optional)" hint="Left empty, nothing is charged." error={act.errors.price} htmlFor="m-price"><input id="m-price" className="input" inputMode="decimal" value={f.price} onChange={(e) => set('price', e.target.value)} /></Field>
        {taxRates.length > 0 && <Field label="Tax" error={act.errors.taxRateId} htmlFor="m-tax"><select id="m-tax" className="input" value={f.taxRateId} onChange={(e) => set('taxRateId', e.target.value)}><option value="">No tax</option>{taxRates.map((t) => <option key={t.id} value={t.id}>{taxLabel(t.name, t.rate)}</option>)}</select></Field>}
        <Field label="Reorder at (optional)" hint="Marked low at this number or fewer." error={act.errors.reorderLevel} htmlFor="m-reorder"><input id="m-reorder" className="input" inputMode="decimal" value={f.reorderLevel} onChange={(e) => set('reorderLevel', e.target.value)} /></Field>
      </div>
      {medicine && <label className="check mt-16"><input type="checkbox" checked={f.isActive} onChange={(e) => set('isActive', e.target.checked)} /><span className="title">In use</span></label>}
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

export function StockBadges({ m }) {
  return (
    <span className="op-badges">
      {m.low && <span className="badge warn">Low</span>}
      {m.expired > 0 && <span className="badge danger">{m.expired} expired</span>}
      {m.expiringSoon > 0 && <span className="badge warn">{m.expiringSoon} expiring soon</span>}
      {!m.isActive && <span className="badge muted">Not in use</span>}
    </span>
  );
}

export default function Stock() {
  const { to } = useClinic();
  const navigate = useNavigate();
  const money = useMoney();
  const [show, setShow] = useFilter('show', 'all');
  const { text, setText, q } = useSearch();
  const { data, error, reload } = useClinicData(`/stock?show=${show}&q=${encodeURIComponent(q)}`);
  const [adding, setAdding] = useState(false);
  const c = data?.counts;
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Stock" sub={Number(data?.value) ? `Medicines and consumables. On the shelf: ${money(data.value)} at cost.` : 'Medicines and consumables.'}>
        {data && <button type="button" className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" size={15} /> Add medicine</button>}
      </PageHead>
      <Toolbar>
        <Seg label="Show" options={[['all', 'All', c?.all], ['low', 'Low', c?.low], ['expiring', 'Expiring soon', c?.expiring], ['expired', 'Expired', c?.expired], ...(c?.inactive ? [['inactive', 'Not in use', c.inactive]] : [])]} value={show} onChange={setShow} />
        <SearchBox label="Search medicines" placeholder="Name or generic name" value={text} onChange={setText} />
      </Toolbar>
      <ErrorBox error={error} onRetry={reload} />
      {!data && !error && <Loading />}
      {data && (
        <section className="card pk-list" aria-label="Medicines">
          {data.medicines.length === 0 ? <Empty icon="stack">{q ? 'No medicines match.' : show === 'all' ? 'No medicines yet. Add the first one, then the stock you have.' : 'None. Nothing to do here.'}</Empty> : (
            <ListTable>
              <thead><tr><th scope="col">Medicine</th><th scope="col" className="num">In stock</th><th scope="col">Next to expire</th><th scope="col" className="num">Price</th><th scope="col">To note</th></tr></thead>
              <tbody>
                {data.medicines.map((m) => (
                  <tr key={m.id}>
                    <td className="pk-doc"><Link to={to(`stock/${m.id}`)}>{m.name}</Link><span className="muted small block">{[m.genericName, m.form].filter(Boolean).join(' · ')}</span></td>
                    <td className="num"><b>{m.onHand}</b> <span className="muted small">{m.unit}</span></td>
                    <td>{shortDay(m.nextExpiry) || '—'}</td>
                    <td className="num">{m.price == null ? '—' : money(m.price)}</td>
                    <td><StockBadges m={m} /></td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
          )}
        </section>
      )}
      {adding && <MedicineForm forms={data.forms} taxRates={data.taxRates} onClose={() => setAdding(false)} onDone={(id) => navigate(to(`stock/${id}`), { state: { added: true } })} />}
    </div>
  );
}
