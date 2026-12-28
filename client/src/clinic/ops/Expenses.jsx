// Clinic expenses with their bill and approval. Someone who only submits sees their own.
import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Field, Loading, Modal } from '../../components/ui.jsx';
import { useClinicData } from '../session.jsx';
import { Empty, ListTable, SearchBox, Seg, Tiles, Toolbar } from '../pageKit.jsx';
import { PageHead, Said, rangeOf, shortDay, useAct, useFileUrl, useMoney } from './opsKit.jsx';
import { useSearch } from './LabOrders.jsx';

const TONE = { submitted: 'warn', clarify: 'info', approved: 'ok', rejected: 'danger' };

function ExpenseForm({ expense, options, onClose, onDone }) {
  const [f, setF] = useState(() => (expense ? { ...expense, amount: String(expense.amount), tax: expense.tax ? String(expense.tax) : '' } : { category: '', vendor: '', description: '', amount: '', tax: '', spentOn: options.range.today, method: '' }));
  const [file, setFile] = useState(null);
  const [savedId, setSavedId] = useState(expense?.id ?? null); // set once saved: a file that fails doesn't make a second expense
  const act = useAct();
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); act.clear(k); };
  const save = async () => {
    const r = await act.run('save', savedId ? `/expenses/${savedId}` : '/expenses', f, { method: savedId ? 'PUT' : 'POST' });
    if (!r) return;
    setSavedId(r.id);
    if (file) {
      const form = new FormData();
      form.append('file', file);
      if (!(await act.run('file', `/expenses/${r.id}/file`, null, { form }))) return;
    }
    onDone(`${r.number} is sent for approval.`);
  };
  return (
    <Modal wide title={expense ? `Edit ${expense.number}` : 'Add an expense'} onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={!!act.busy} onClick={save}>{act.busy ? 'Saving…' : 'Send for approval'}</button></>}>
      {expense?.status === 'clarify' && <p className="alert info">{expense.decidedBy} asks: {expense.decisionNote}</p>}
      <div className="form-grid">
        <Field label="Category" error={act.errors.category} htmlFor="x-cat"><select id="x-cat" className="input" value={f.category} onChange={(e) => set('category', e.target.value)}><option value="">Choose…</option>{options.categories.map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field label="Paid to" error={act.errors.vendor} htmlFor="x-ven"><input id="x-ven" className="input" maxLength={120} value={f.vendor} onChange={(e) => set('vendor', e.target.value)} /></Field>
        <Field label="Amount, with tax" error={act.errors.amount} htmlFor="x-amt"><input id="x-amt" className="input" inputMode="decimal" value={f.amount} onChange={(e) => set('amount', e.target.value)} /></Field>
        <Field label="Tax in it (optional)" error={act.errors.tax} htmlFor="x-tax"><input id="x-tax" className="input" inputMode="decimal" value={f.tax} onChange={(e) => set('tax', e.target.value)} /></Field>
        <Field label="Date" error={act.errors.spentOn} htmlFor="x-day"><input id="x-day" type="date" className="input" max={options.range.today} value={f.spentOn} onChange={(e) => set('spentOn', e.target.value)} /></Field>
        <Field label="Paid by (optional)" error={act.errors.method} htmlFor="x-met"><select id="x-met" className="input" value={f.method} onChange={(e) => set('method', e.target.value)}><option value="">Not recorded</option>{options.methods.map((c) => <option key={c}>{c}</option>)}</select></Field>
        <Field className="full" label="What for (optional)" error={act.errors.description} htmlFor="x-desc"><textarea id="x-desc" className="textarea" rows={2} maxLength={500} value={f.description} onChange={(e) => set('description', e.target.value)} /></Field>
        <Field className="full" label="Bill or receipt (optional)" hint={expense?.file && !file ? `Attached: ${expense.file.name}. A new file replaces it.` : 'PDF or photo'} error={act.errors.file} htmlFor="x-file"><input id="x-file" type="file" className="input" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => { setFile(e.target.files?.[0] ?? null); act.clear('file'); }} /></Field>
      </div>
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

export function BillLink({ e }) {
  const url = useFileUrl();
  return e.file ? <a className="small" href={url(`/expenses/${e.id}/file`)} target="_blank" rel="noopener">See the bill<span className="sr-only"> of {e.number}</span></a> : null;
}

export default function Expenses() {
  const money = useMoney();
  const [status, setStatus] = useState('all');
  const [category, setCategory] = useState('');
  const [range, setRange] = useState({ from: '', to: '' });
  const { text, setText, q } = useSearch();
  const { data, error, reload } = useClinicData(`/expenses?${new URLSearchParams({ status, category, q, ...range })}`);
  const act = useAct();
  const [edit, setEdit] = useState(null);
  if (!data) return error ? <div className="page"><ErrorBox error={error} onRetry={reload} /></div> : <Loading />;
  const c = data.counts;
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Expenses" sub={data.own ? 'What you spent for the clinic, and whether it is approved.' : 'What the clinic spends, with the bill. Only approved expenses count in the finance summary.'}>
        {data.canAdd && <button type="button" className="btn primary" onClick={() => setEdit('new')}><Icon name="plus" size={15} /> Add expense</button>}
      </PageHead>
      <Said act={act} />
      <Tiles items={[
        { label: 'Approved', value: money(data.totals.approved), sub: `${shortDay(data.range.from)} – ${shortDay(data.range.to)}`, icon: 'check', tone: 'teal' },
        { label: 'Waiting', value: money(data.totals.waiting), sub: 'not approved yet', icon: 'clock', tone: 'amber' },
      ]} />
      <Toolbar>
        <Seg label="Status" options={[['all', 'All', c.all], ['submitted', 'Waiting', c.submitted], ['clarify', 'Questions', c.clarify], ['approved', 'Approved', c.approved], ['rejected', 'Rejected', c.rejected]]} value={status} onChange={setStatus} />
        <select className="input op-sel" aria-label="Category" value={category} onChange={(e) => setCategory(e.target.value)}><option value="">All categories</option>{data.categories.map((x) => <option key={x}>{x}</option>)}</select>
        <span className="pk-range">
          <input type="date" className="input" aria-label="From" max={data.range.today} value={range.from || data.range.from} onChange={(e) => setRange((r) => rangeOf(e.target.value, r.to || data.range.to, 'from'))} /> to
          <input type="date" className="input" aria-label="To" max={data.range.today} value={range.to || data.range.to} onChange={(e) => setRange((r) => rangeOf(r.from || data.range.from, e.target.value, 'to'))} />
        </span>
        <SearchBox label="Search expenses" placeholder="Paid to, what for or number" value={text} onChange={setText} />
      </Toolbar>
      {error && <div className="mb-16"><ErrorBox error={error} /></div>}
      <section className="card pk-list" aria-label="Expenses">
        {data.expenses.length === 0 ? <Empty icon="receipt">No expenses in this period.</Empty> : (
          <ListTable>
            <thead><tr><th scope="col">Expense</th><th scope="col">Paid to</th><th scope="col">Date</th><th scope="col" className="num">Amount</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Edit</span></th></tr></thead>
            <tbody>
              {data.expenses.map((e) => (
                <tr key={e.id}>
                  <td><b>{e.number}</b><span className="muted small block">{e.category}</span></td>
                  <td>{e.vendor}{e.description && <span className="muted small block">{e.description}</span>}<BillLink e={e} /></td>
                  <td><span className="nowrap">{shortDay(e.spentOn)}</span>{!data.own && <span className="muted small block">{e.submittedBy}</span>}</td>
                  <td className="num"><b>{money(e.amount)}</b>{e.method && <span className="muted small block">{e.method}</span>}</td>
                  <td><span className={`badge ${TONE[e.status]}`}>{e.statusLabel}</span>{e.decisionNote && <span className="muted small block">{e.decisionNote}</span>}</td>
                  <td className="num">{e.canEdit && <button type="button" className="btn sm" onClick={() => setEdit(e)} aria-label={`${e.status === 'clarify' ? 'Answer' : 'Edit'} ${e.number}`}>{e.status === 'clarify' ? 'Answer' : 'Edit'}</button>}</td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        )}
      </section>
      {edit && <ExpenseForm expense={edit === 'new' ? null : edit} options={data} onClose={() => { setEdit(null); reload(); }} onDone={async (m) => { setEdit(null); await reload(); act.setNotice(m); }} />}
    </div>
  );
}
