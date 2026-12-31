// What the clinic has paid to the lab, inside Lab finance: the balance up to today, the payments of the period, and,
// for whoever handles the clinic's expenses, recording one or removing one entered by mistake.
import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Field, Modal } from '../../components/ui.jsx';
import { useClinic } from '../session.jsx';
import { CardHead, ListTable } from '../pageKit.jsx';
import { Ask, Said, shortDay, useAct, useMoney } from './opsKit.jsx';

function PayoutForm({ data, onClose, onDone }) {
  const money = useMoney();
  const { balance: b, range } = data;
  const [f, setF] = useState({ amount: b.owed > 0 ? String(b.owed) : '', paidOn: range.today, method: '', reference: '', note: '' });
  const act = useAct();
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); act.clear(k); if (k === 'method') act.clear('reference'); };
  const save = async (e) => {
    e.preventDefault();
    const r = await act.run('save', '/lab/finance/payouts', f);
    if (r) onDone(`${r.number} is recorded: ${money(Number(f.amount))} paid to the lab.${r.expense ? ` It is in Expenses as ${r.expense.number}${r.expense.status === 'submitted' ? ', waiting for approval' : ''}.` : ''}`);
  };
  const box = (k) => ({ id: `lp-${k}`, className: 'input', value: f[k], 'aria-invalid': !!act.errors[k] || undefined, onChange: (e) => set(k, e.target.value) });
  return (
    <Modal wide title="Record a payment to the lab" onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="submit" form="payout-form" className="btn primary" disabled={!!act.busy}>{act.busy ? 'Saving…' : 'Save payment'}</button></>}>
      <form id="payout-form" onSubmit={save} noValidate>
        <div className="form-grid">
          <Field label="Amount *" hint={b.owed > 0 ? `${money(b.owed)} is earned and not paid yet.` : `Nothing earned is waiting. ${money(b.most)} is still due once patients pay.`} error={act.errors.amount} htmlFor="lp-amount"><input {...box('amount')} inputMode="decimal" autoComplete="off" placeholder="e.g. 5000" /></Field>
          <Field label="Paid on *" error={act.errors.paidOn} htmlFor="lp-paidOn"><input {...box('paidOn')} type="date" max={range.today} /></Field>
          <Field label="Paid by *" error={act.errors.method} htmlFor="lp-method"><select {...box('method')}><option value="">Choose…</option>{data.payoutMethods.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}</select></Field>
          <Field label={f.method === 'cash' ? 'Reference number (optional)' : 'Reference number *'} error={act.errors.reference} htmlFor="lp-reference"><input {...box('reference')} maxLength={60} autoComplete="off" placeholder="e.g. UTR or cheque number" /></Field>
          <Field className="full" label="Note (optional)" error={act.errors.note} htmlFor="lp-note"><input {...box('note')} maxLength={300} autoComplete="off" placeholder="e.g. December, first half" /></Field>
        </div>
        <ErrorBox error={act.failure} />
      </form>
    </Modal>
  );
}

export default function LabPayouts({ data, reload }) {
  const { api } = useClinic();
  const money = useMoney();
  const act = useAct();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState(null);
  const { balance: b, payouts } = data;
  const done = async (message) => { setAdding(false); setRemoving(null); await reload(); act.setNotice(message); };
  return (
    <section className="card rec-card lp" aria-labelledby="lp-h">
      <CardHead id="lp-h" icon="cash" tone="teal" title="Payments to the lab">
        {data.canPay && <button type="button" className="btn sm" disabled={b.most <= 0} onClick={() => setAdding(true)}><Icon name="plus" size={14} /> Record payment</button>}
      </CardHead>
      <Said act={act} />
      <dl className="lp-sums">
        <div><dt>Earned to date</dt><dd>{money(b.earned)}</dd></div>
        <div><dt>Paid to the lab to date</dt><dd>{money(b.paid)}</dd></div>
        <div className={b.owed > 0 ? 'owed' : undefined}><dt>{b.owed < 0 ? 'Paid ahead' : 'Still to be paid to the lab'}</dt><dd>{money(Math.abs(b.owed))}</dd></div>
      </dl>
      {payouts.length === 0 ? <p className="muted small lp-none">No payments to the lab in this period.</p> : (
        <ListTable className="compact">
          <thead><tr><th scope="col">Payment</th><th scope="col">Date</th><th scope="col">Paid by</th><th scope="col">Recorded by</th><th scope="col" className="num">Amount</th>{data.canPay && <th scope="col"><span className="sr-only">Remove</span></th>}</tr></thead>
          <tbody>
            {payouts.map((p) => (
              <tr key={p.id} className={p.removed ? 'lp-off' : undefined}>
                <td><b>{p.number}</b>{p.removed && <> <span className="badge muted">Removed</span></>}{(p.removed ? p.removeReason : p.note) && <span className="muted small block">{p.removed ? p.removeReason : p.note}</span>}</td>
                <td className="lf-day">{shortDay(p.paidOn)}</td>
                <td>{p.methodLabel}{p.reference && <span className="muted small block">{p.reference}</span>}</td>
                <td>{p.by ?? '—'}{p.removed && p.removedBy && <span className="muted small block">Removed by {p.removedBy}</span>}</td>
                <td className="num"><b className="lp-amt">{money(p.amount)}</b>{p.expense && !p.removed && <span className="muted small block">{p.expense.number} · {p.expense.statusLabel}</span>}</td>
                {data.canPay && <td className="num">{!p.removed && <button type="button" className="btn sm" aria-label={`Remove ${p.number}`} onClick={() => setRemoving(p)}>Remove</button>}</td>}
              </tr>
            ))}
          </tbody>
        </ListTable>
      )}
      {adding && <PayoutForm data={data} onClose={() => setAdding(false)} onDone={done} />}
      {removing && (
        <Ask title={`Remove ${removing.number}?`} text={`${money(removing.amount)} goes back to what the lab is still to be paid. The entry stays in the list, crossed out.${removing.expense ? ` ${removing.expense.number} stops counting in Expenses.` : ''}`} label="Reason" placeholder="e.g. Entered twice" button="Remove payment" danger onClose={() => setRemoving(null)}
          onSend={async (reason) => { await api(`/lab/finance/payouts/${removing.id}/remove`, { method: 'POST', body: { reason } }); await done(`${removing.number} is removed.`); }} />
      )}
    </section>
  );
}
