// Invoices: every invoice, newest first, with what is still owed; a search by number or patient. An invoice opens at
// its visit's invoice step (one raised from the patient record opens on its own page); "Refund" starts a credit note request (B03).
import { useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { formatMoney } from '../desk/deskKit.jsx';
import { Empty, ListTable, Person, SearchBox, Seg, Toolbar } from '../pageKit.jsx';

const SHOW = [['', 'All'], ['owing', 'Owing'], ['draft', 'Draft'], ['paid', 'Paid'], ['refunded', 'Refunded']];
const EMPTY = { '': 'No invoices yet. An invoice is made at a visit’s invoice step.', owing: 'Nothing is owed right now.', draft: 'No draft invoices.', paid: 'No paid invoices yet.', refunded: 'No refunded invoices.' };
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const TONE = { paid: 'ok', partially_paid: 'warn', unpaid: 'warn', refunded: 'muted', part_refunded: 'muted' };

/** The row's look: owing (amber), draft (grey), paid (green), refunded (muted), cancelled. */
const kindOf = (i) => (i.status === 'draft' ? 'draft' : i.status !== 'issued' ? 'cancelled'
  : ['refunded', 'part_refunded'].includes(i.paymentState) ? 'refunded' : i.due > 0 ? 'owing' : 'paid');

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
  const open = (i, visitStep) => (i.appointmentId ? to(`visits/${i.appointmentId}/${visitStep}`) : to(`invoices/${i.id}`));
  return (
    <div className="page desk-page pk-page inl-page">
      <div className="page-head">
        <div>
          <h1>Invoices</h1>
          <p className="sub">{data.owing.count ? `${data.owing.count} unpaid · ${money(data.owing.due)} owed` : 'Nothing owed.'}</p>
        </div>
      </div>
      <Toolbar>
        <SearchBox label="Search invoices" placeholder="Invoice number, patient or patient ID" value={q} onChange={setQ} />
        <Seg label="Show" value={show} onChange={setShow} options={SHOW.map(([k, l]) => [k, l, data.counts?.[k]])} />
      </Toolbar>
      <section className="card pk-list">
        {data.invoices.length === 0 ? <Empty icon="receipt">{term ? `No invoices match “${term}”.` : EMPTY[show] ?? 'No invoices here.'}</Empty> : (
          <ListTable className="inl-table">
              <thead><tr><th scope="col">Invoice</th><th scope="col">Patient</th><th scope="col" className="num">Total</th><th scope="col" className="num">Due</th><th scope="col">State</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {data.invoices.map((i) => {
                  const kind = kindOf(i);
                  const paid = Math.max(0, i.paid - i.refunded);
                  return (
                    <tr key={i.id} className={`inl-row is-${kind}`}>
                      <td className="pk-doc">
                        {i.number || i.appointmentId ? <Link to={open(i, 5)}>{i.number ?? 'Draft'}</Link> : 'Draft'}
                        <span className="muted small block nowrap">{day(i.date)} · {i.appointmentId ? 'Visit' : 'Patient record'}</span>
                      </td>
                      <td><Person name={i.patient.name} to={to(`patients/${i.patient.id}`)} sub={i.patient.patientNo} /></td>
                      <td className="num nowrap">
                        <b>{money(i.total)}</b>
                        {i.status === 'issued' && paid > 0 && paid < i.total && <span className="muted small block">{money(paid)} paid</span>}
                      </td>
                      <td className="num nowrap">
                        {i.status !== 'issued' ? <span className="muted">—</span>
                          : i.due > 0 ? <span className="inl-due">{money(i.due)}</span>
                            : <span className="inl-clear"><Icon name="check" size={14} /> {money(0)}</span>}
                      </td>
                      <td>
                        {i.status === 'issued' ? <span className={`badge ${TONE[i.paymentState] ?? 'muted'}`}>{i.paymentStateLabel}</span> : <span className="badge muted">{i.statusLabel}</span>}
                        {kind === 'draft' && <span className="muted small block">Not issued yet</span>}
                        {i.paymentState === 'unpaid' && i.status === 'issued' && <span className="muted small block">Nothing paid yet</span>}
                        {i.refunded > 0 && <span className="muted small block">{money(i.refunded)} refunded</span>}
                      </td>
                      <td className="num">
                        <span className="inl-acts">
                          {kind === 'owing' && <Link className="btn primary inl-btn" to={open(i, 6)} aria-label={`Take payment: ${i.number}`}>Take payment <Icon name="arrow" size={14} /></Link>}
                          {kind === 'draft' && i.appointmentId && <Link className="btn inl-btn" to={open(i, 5)} aria-label={`Finish invoice: ${i.patient.name}`}>Finish invoice <Icon name="arrow" size={14} /></Link>}
                          {['paid', 'refunded'].includes(kind) && <Link className="btn inl-btn" to={open(i, i.appointmentId ? 7 : 5)} aria-label={`View ${i.number}`}>View</Link>}
                          {data.canRefund && i.status === 'issued' && i.paid > i.refunded && <Link className="btn inl-btn" to={to(`refund-approvals?invoice=${i.id}`)} aria-label={`Refund or credit ${i.number}`}>Refund</Link>}
                        </span>
                      </td>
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
