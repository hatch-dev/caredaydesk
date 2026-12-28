// Everything waiting for this person's decision: expenses and purchase orders here, refunds and leave on their pages.
import { useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { Empty, ListTable } from '../pageKit.jsx';
import { CardTitle } from '../visit/visitKit.jsx';
import { BillLink } from './Expenses.jsx';
import { Ask, PageHead, Said, plural, shortDay, useAct, useMoney, useWhen } from './opsKit.jsx';

const ASK = {
  reject: { label: 'Reason', button: 'Reject', danger: true, message: 'Rejected.' },
  clarify: { label: 'Your question', button: 'Ask', message: 'Your question is sent.' },
};

export default function Approvals() {
  const { api, to } = useClinic();
  const money = useMoney();
  const when = useWhen();
  const { data, error, reload } = useClinicData('/approvals');
  const act = useAct(reload);
  const [ask, setAsk] = useState(null); // { action, item, kind }
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const path = (kind, id) => (kind === 'expense' ? `/expenses/${id}/decide` : `/purchase-orders/${id}/act`);
  const approve = (kind, x) => act.run(`ok:${x.id}`, path(kind, x.id), { action: 'approve' }, { message: `${x.number} is approved.` });
  const send = async (note) => {
    await api(path(ask.kind, ask.item.id), { method: 'POST', body: { action: ask.action, note } });
    setAsk(null);
    await reload();
    act.setNotice(ASK[ask.action].message);
  };
  const buttons = (kind, x) => (x.canDecide ? (
    <span className="op-row-actions">
      {kind === 'expense' && <button type="button" className="btn sm" onClick={() => setAsk({ action: 'clarify', item: x, kind })} aria-label={`Ask about ${x.number}`}>Ask</button>}
      <button type="button" className="btn sm" onClick={() => setAsk({ action: 'reject', item: x, kind })} aria-label={`Reject ${x.number}`}>Reject</button>
      <button type="button" className="btn sm primary" disabled={!!act.busy} onClick={() => approve(kind, x)} aria-label={`Approve ${x.number}`}>{act.busy === `ok:${x.id}` ? '…' : 'Approve'}</button>
    </span>
  ) : <span className="muted small">Yours: someone else approves it</span>);
  const none = !data.expenses.length && !data.orders.length && !data.refunds && !data.leave;
  return (
    <div className="page desk-page pk-page op-page">
      <PageHead title="Approvals" sub="What waits for your decision." />
      <Said act={act} />
      {none && <section className="card pk-list"><Empty icon="check">Nothing waits for you.</Empty></section>}
      <div className="desk-col">
        {data.expenses.length > 0 && (
          <section className="card rec-card" aria-labelledby="ap-exp">
            <CardTitle id="ap-exp" icon="receipt" tone="amber" title="Expenses" sub={plural(data.expenses.length, 'expense')} />
            <ListTable className="compact">
              <thead><tr><th scope="col">Expense</th><th scope="col">Paid to</th><th scope="col">By</th><th scope="col" className="num">Amount</th><th scope="col"><span className="sr-only">Decide</span></th></tr></thead>
              <tbody>
                {data.expenses.map((e) => (
                  <tr key={e.id}><td><b>{e.number}</b><span className="muted small block">{e.category}</span></td><td>{e.vendor}{e.description && <span className="muted small block">{e.description}</span>}<BillLink e={e} /></td>
                    <td>{e.submittedBy}<span className="muted small block">{shortDay(e.spentOn)}</span></td><td className="num"><b>{money(e.amount)}</b></td><td className="num">{buttons('expense', e)}</td></tr>
                ))}
              </tbody>
            </ListTable>
          </section>
        )}
        {data.orders.length > 0 && (
          <section className="card rec-card" aria-labelledby="ap-po">
            <CardTitle id="ap-po" icon="stack" tone="blue" title="Purchase orders" sub={plural(data.orders.length, 'order')} />
            <ListTable className="compact">
              <thead><tr><th scope="col">Order</th><th scope="col">Supplier</th><th scope="col">By</th><th scope="col" className="num">Total</th><th scope="col"><span className="sr-only">Decide</span></th></tr></thead>
              <tbody>
                {data.orders.map((o) => (
                  <tr key={o.id}><td className="pk-doc"><Link to={to(`purchase-orders/${o.id}`)}>{o.number}</Link><span className="muted small block">{plural(o.lines, 'item')}</span></td><td>{o.supplier}</td>
                    <td>{o.createdBy}<span className="muted small block">{when(o.submittedAt)}</span></td><td className="num"><b>{money(o.total)}</b></td><td className="num">{buttons('order', o)}</td></tr>
                ))}
              </tbody>
            </ListTable>
          </section>
        )}
        {(data.refunds > 0 || data.leave > 0) && (
          <section className="card rec-card" aria-labelledby="ap-more">
            <CardTitle id="ap-more" icon="listChecks" tone="violet" title="On their own pages" />
            <ul className="rec-rows">
              {data.refunds > 0 && <li><span>{plural(data.refunds, 'refund')} to decide</span><Link className="btn sm" to={to('refund-approvals')}>Open refunds <Icon name="arrow" size={14} /></Link></li>}
              {data.leave > 0 && <li><span>{plural(data.leave, 'leave request')} to decide</span><Link className="btn sm" to={to('leave')}>Open leave <Icon name="arrow" size={14} /></Link></li>}
            </ul>
          </section>
        )}
      </div>
      {ask && <Ask {...ASK[ask.action]} title={`${ask.action === 'reject' ? 'Reject' : 'Ask about'} ${ask.item.number}?`} text="Whoever sent it sees what you write." field="note" onSend={send} onClose={() => setAsk(null)} />}
    </div>
  );
}
