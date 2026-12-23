// Invoices: every invoice, newest first, with what is still owed; a search by number or patient. An invoice opens at
// its visit's invoice step (one raised from the patient record opens on its own page); "Refund" starts a credit note request (B03).
import { useState } from 'react';
import { Link } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { formatMoney } from '../desk/deskKit.jsx';
import { Empty, ListTable, Person, SearchBox, Seg, Toolbar } from '../pageKit.jsx';

const SHOW = [['', 'All'], ['owing', 'Owing'], ['draft', 'Draft'], ['paid', 'Paid'], ['refunded', 'Refunded']];
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const TONE = { paid: 'ok', partially_paid: 'warn', unpaid: 'warn', refunded: 'muted', part_refunded: 'muted' };

export default function Invoices() {
  const { to } = useClinic();
  const meta = useClinicMeta();
  const [q, setQ] = useState('');
  const [show, setShow] = useState('');
  const term = q.trim().length >= 2 ? q.trim() : '';
  const { data, error, reload } = useClinicData(`/invoices?show=${show}&q=${encodeURIComponent(term)}`);
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  return (
    <div className="page desk-page pk-page">
      <div className="page-head">
        <div>
          <h1>Invoices</h1>
          <p className="sub">{data.owing.count ? `${data.owing.count} unpaid · ${money(data.owing.due)} owed` : 'Nothing owed.'}</p>
        </div>
      </div>
      <Toolbar>
        <SearchBox label="Search invoices" placeholder="Invoice number or patient" value={q} onChange={setQ} />
        <Seg label="Show" value={show} onChange={setShow} options={SHOW} />
      </Toolbar>
      <section className="card pk-list">
        {data.invoices.length === 0 ? <Empty icon="receipt">No invoices{term || show ? ' match' : ' yet'}.</Empty> : (
          <ListTable>
              <thead><tr><th scope="col">Invoice</th><th scope="col">Date</th><th scope="col">Patient</th><th scope="col" className="num">Total</th><th scope="col" className="num">Due</th><th scope="col">State</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {data.invoices.map((i) => {
                  const owes = i.status === 'issued' && i.due > 0;
                  return (
                    <tr key={i.id}>
                      <td className="pk-doc">{i.appointmentId ? <Link to={to(`visits/${i.appointmentId}/5`)}>{i.number ?? 'Draft'}</Link> : i.number ? <Link to={to(`invoices/${i.id}`)}>{i.number}</Link> : 'Draft'}</td>
                      <td className="nowrap muted">{day(i.date)}</td>
                      <td><Person name={i.patient.name} to={to(`patients/${i.patient.id}`)} /></td>
                      <td className="num"><b>{money(i.total)}</b></td>
                      <td className={`num${owes ? ' pk-owed' : ''}`}>{i.status === 'issued' ? money(i.due) : '—'}</td>
                      <td>{i.status === 'issued' ? <span className={`badge ${TONE[i.paymentState] ?? 'muted'}`}>{i.paymentStateLabel}</span> : <span className="badge muted">{i.statusLabel}</span>}</td>
                      <td className="num">{data.canRefund && i.status === 'issued' && i.paid > i.refunded && <Link className="btn sm" to={to(`refund-approvals?invoice=${i.id}`)} aria-label={`Refund or credit ${i.number}`}>Refund</Link>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </ListTable>
        )}
      </section>
    </div>
  );
}
