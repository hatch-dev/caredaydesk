// The clinic's test list: what practitioners can order, what is measured with its normal range, and the price. Orders
// already made keep the test as it was.
import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Field, Loading, Modal } from '../../components/ui.jsx';
import { taxLabel } from '../../format.js';
import { useClinicData } from '../session.jsx';
import { Empty, ListTable, SearchBox, Toolbar } from '../pageKit.jsx';
import { FieldError } from '../visit/visitKit.jsx';
import { PageHead, Said, plural, useAct, useMoney } from './opsKit.jsx';

const EMPTY = { name: '', category: 'lab', sampleType: 'Blood', preparation: '', price: '', labAmount: '', taxRateId: '', components: [], isActive: true };
const ROW = { name: '', unit: '', low: '', high: '', criticalLow: '', criticalHigh: '', normal: '' };
const SAMPLES = ['Blood', 'Urine', 'Stool', 'Sputum', 'Throat swab', 'Tissue'];
const text = (v) => (v == null ? '' : String(v));

function TestForm({ test, taxRates, setsLabAmount, onClose, onDone }) {
  const [f, setF] = useState(() => (test
    ? { ...test, price: text(test.price), labAmount: text(test.labAmount), taxRateId: test.taxRateId ?? '', components: test.components.map((c) => ({ ...ROW, ...Object.fromEntries(Object.entries(c).map(([k, v]) => [k, text(v)])) })) }
    : EMPTY));
  const act = useAct();
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); act.clear(k); };
  const setRow = (i, k, v) => { setF((x) => ({ ...x, components: x.components.map((r, j) => (j === i ? { ...r, [k]: v } : r)) })); act.clear(`components.${i}.${k}`); };
  const save = async () => {
    const r = await act.run('save', test ? `/lab/tests/${test.id}` : '/lab/tests', f, { method: test ? 'PUT' : 'POST' });
    if (r) onDone(`${f.name} is ${test ? 'saved' : 'added'}.`);
  };
  const cell = (i, r, k, label, ph = '') => (
    <div className={`field${act.errors[`components.${i}.${k}`] ? ' invalid' : ''}`}>
      <label htmlFor={`c-${i}-${k}`}>{label}</label>
      <input id={`c-${i}-${k}`} className="input" placeholder={ph} value={r[k]} onChange={(e) => setRow(i, k, e.target.value)} />
      <FieldError error={act.errors[`components.${i}.${k}`]} />
    </div>
  );
  return (
    <Modal wide title={test ? `Edit ${test.name}` : 'Add a test'} onClose={onClose} actions={(
      <><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={!!act.busy} onClick={save}>{act.busy ? 'Saving…' : 'Save test'}</button></>
    )}>
      <div className="form-grid">
        <Field label="Name" error={act.errors.name} htmlFor="t-name"><input id="t-name" className="input" maxLength={120} placeholder="e.g. Complete blood count" value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
        <Field label="Kind" htmlFor="t-cat">
          <select id="t-cat" className="input" value={f.category} onChange={(e) => set('category', e.target.value)}><option value="lab">Lab test</option><option value="imaging">Imaging (X-ray, scan)</option></select>
        </Field>
        {f.category === 'lab' && (
          <Field label="Sample" error={act.errors.sampleType} htmlFor="t-sample">
            <input id="t-sample" className="input" list="t-samples" maxLength={60} value={f.sampleType} onChange={(e) => set('sampleType', e.target.value)} />
            <datalist id="t-samples">{SAMPLES.map((s) => <option key={s} value={s} />)}</datalist>
          </Field>
        )}
        <Field label="Preparation (optional)" error={act.errors.preparation} htmlFor="t-prep"><input id="t-prep" className="input" maxLength={300} placeholder="e.g. Fast for 8 hours" value={f.preparation} onChange={(e) => set('preparation', e.target.value)} /></Field>
        <Field label="Price (optional)" hint="Left empty, nothing is charged." error={act.errors.price} htmlFor="t-price"><input id="t-price" className="input" inputMode="decimal" value={f.price} onChange={(e) => set('price', e.target.value)} /></Field>
        {setsLabAmount && (
          <Field label="Due to the lab (optional)" hint="Left empty, the lab gets the full charge, less tax." error={act.errors.labAmount} htmlFor="t-lab"><input id="t-lab" className="input" inputMode="decimal" value={f.labAmount} onChange={(e) => set('labAmount', e.target.value)} /></Field>
        )}
        {taxRates.length > 0 && (
          <Field label="Tax" error={act.errors.taxRateId} htmlFor="t-tax">
            <select id="t-tax" className="input" value={f.taxRateId} onChange={(e) => set('taxRateId', e.target.value)}><option value="">No tax</option>{taxRates.map((t) => <option key={t.id} value={t.id}>{taxLabel(t.name, t.rate)}</option>)}</select>
          </Field>
        )}
      </div>
      <h3 className="mt-16">What is measured</h3>
      <p className="muted small">For a scan or a written finding, leave this empty.</p>
      {f.components.map((r, i) => (
        // eslint-disable-next-line react/no-array-index-key
        <fieldset key={i} className="op-comp">
          <legend className="sr-only">Measured {i + 1}</legend>
          {cell(i, r, 'name', 'Name', 'e.g. Haemoglobin')}{cell(i, r, 'unit', 'Unit', 'g/dL')}{cell(i, r, 'low', 'Normal from')}{cell(i, r, 'high', 'Normal to')}
          {cell(i, r, 'criticalLow', 'Critical below')}{cell(i, r, 'criticalHigh', 'Critical above')}{cell(i, r, 'normal', 'Or normal answer', 'e.g. Negative')}
          <button type="button" className="btn sm ghost danger" onClick={() => set('components', f.components.filter((_, j) => j !== i))}>Remove</button>
        </fieldset>
      ))}
      <button type="button" className="btn sm mt-8" onClick={() => set('components', [...f.components, { ...ROW }])}>+ Add a measurement</button>
      {test && <label className="check mt-16"><input type="checkbox" checked={f.isActive} onChange={(e) => set('isActive', e.target.checked)} /><span className="title">Can be ordered</span></label>}
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

export default function LabTests() {
  const { data, error, reload } = useClinicData('/lab/tests');
  const act = useAct();
  const money = useMoney();
  const [edit, setEdit] = useState(null); // a test, or 'new'
  const [q, setQ] = useState('');
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const rows = data.tests.filter((t) => t.name.toLowerCase().includes(q.trim().toLowerCase()));
  const add = data.canEdit && <button type="button" className="btn primary" onClick={() => setEdit('new')}><Icon name="plus" size={15} /> Add test</button>;
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Test list" sub="The tests practitioners can order.">{add}</PageHead>
      <Said act={act} />
      {data.tests.length > 5 && <Toolbar><SearchBox label="Search tests" placeholder="Test name" value={q} onChange={setQ} /></Toolbar>}
      <section className="card pk-list" aria-label="Tests">
        {rows.length === 0 ? <Empty icon="activity">{data.tests.length ? 'No tests match.' : 'No tests yet. Add the ones your clinic does, so practitioners can order them.'}</Empty> : (
          <ListTable>
            <thead><tr><th scope="col">Test</th><th scope="col">Sample</th><th scope="col">Measures</th><th scope="col" className="num">Price</th>{data.seesLabAmount && <th scope="col" className="num">Due to the lab</th>}<th scope="col"><span className="sr-only">Edit</span></th></tr></thead>
            <tbody>
              {rows.map((t) => (
                <tr key={t.id}>
                  <td><b>{t.name}</b>{!t.isActive && <> <span className="badge muted">Not offered</span></>}{t.preparation && <span className="muted small block">{t.preparation}</span>}</td>
                  <td>{t.category === 'imaging' ? 'Imaging' : t.sampleType}</td>
                  <td>{t.components.length ? plural(t.components.length, 'value') : 'Written finding'}</td>
                  <td className="num">{t.price == null ? '—' : money(t.price)}</td>
                  {data.seesLabAmount && <td className="num">{t.price == null ? '—' : t.labAmount == null ? 'Full charge' : money(t.labAmount)}</td>}
                  <td className="num">{data.canEdit && <button type="button" className="btn sm" onClick={() => setEdit(t)} aria-label={`Edit ${t.name}`}>Edit</button>}</td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        )}
      </section>
      {edit && <TestForm test={edit === 'new' ? null : edit} taxRates={data.taxRates} setsLabAmount={data.canSetLabAmount} onClose={() => setEdit(null)} onDone={async (m) => { setEdit(null); await reload(); act.setNotice(m); }} />}
    </div>
  );
}
