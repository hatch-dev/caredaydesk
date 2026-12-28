// Invoices: every invoice, newest first, with what is still owed; a search by number or patient. An invoice opens at
// its visit's invoice step (one raised from the patient record opens on its own page); "Refund" starts a credit note request (B03);
// "Send reminder" asks the patient to pay what is due. Filters by date, practitioner and payment; 50 to a page; the same rows as CSV.
import { useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { formatMoney } from '../desk/deskKit.jsx';
import { Pager } from '../desk/PatientsList.jsx';
import { csvCell } from '../../format.js';
import { Empty, ListTable, Person, SearchBox, Seg, Toolbar } from '../pageKit.jsx';
import RemindButton, { remindedOn } from './RemindButton.jsx';
import '../../styles/billing-reports.css';

const SHOW = [['', 'All'], ['owing', 'Owing'], ['draft', 'Draft'], ['paid', 'Paid'], ['refunded', 'Refunded']];
const EMPTY = { '': 'No invoices yet. An invoice is made at a visit’s invoice step.', owing: 'Nothing is owed right now.', draft: 'No draft invoices.', paid: 'No paid invoices yet.', refunded: 'No refunded invoices.' };
const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const NO_FILTERS = { from: '', to: '', practitioner: '', payment: '' };
const PAYMENTS = [['unpaid', 'Nothing paid yet'], ['partially_paid', 'Partly paid'], ['paid', 'Paid'], ['part_refunded', 'Partly refunded'], ['refunded', 'Refunded']];
const CSV = [['Invoice', 'number'], ['State', 'state'], ['Payment', 'payment'], ['Date', 'date'], ['Patient', 'patient'], ['Patient ID', 'patientNo'], ['Practitioner', 'practitioner'], ['Tax', 'tax'],
  ['Total', 'total'], ['Paid', 'paid'], ['Refunded', 'refunded'], ['Credit notes', 'credited'], ['Due', 'due'], ['Last reminder', 'reminded']];

function download(name, rows) {
  const text = [CSV.map(([h]) => h), ...rows.map((r) => CSV.map(([, k]) => r[k]))].map((l) => l.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}
const TONE = { paid: 'ok', partially_paid: 'warn', unpaid: 'warn', refunded: 'muted', part_refunded: 'muted' };

/** The row's look: owing (amber), draft (grey), paid (green), refunded (muted), cancelled. */
const kindOf = (i) => (i.status === 'draft' ? 'draft' : i.status !== 'issued' ? 'cancelled'
  : ['refunded', 'part_refunded'].includes(i.paymentState) ? 'refunded' : i.due > 0 ? 'owing' : 'paid');

export default function Invoices() {
  const { to, api } = useClinic();
  const meta = useClinicMeta();
  const [q, setQ] = useState('');
  const [show, setShow] = useState('');
  const [f, setF] = useState(NO_FILTERS);
  const [showFilters, setShowFilters] = useState(false);
  const [page, setPage] = useState(1);
  const [notice, setNotice] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const term = q.trim().length >= 2 ? q.trim() : '';
  const { data, error, reload } = useClinicData(`/invoices?${new URLSearchParams({ page, show, q: term, ...f })}`);
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const used = Object.values(f).filter(Boolean).length;
  // Any filter starts again at the first page.
  const change = (fn) => { fn(); setPage(1); setNotice(null); setFailure(null); };
  // An end before the start moves the other date with it.
  const setDate = (k, v) => change(() => setF((x) => {
    const n = { ...x, [k]: v };
    if (n.from && n.to && n.from > n.to) n[k === 'from' ? 'to' : 'from'] = v;
    return n;
  }));
  const pick = (k) => (e) => { const { value } = e.target; change(() => setF((x) => ({ ...x, [k]: value }))); };
  const exportCsv = async () => {
    setBusy(true); setNotice(null); setFailure(null);
    try {
      const r = await api('/invoices/export', { method: 'POST', body: { show, q: term, ...f } });
      download(`invoices${f.from ? `-from-${f.from}` : ''}${f.to ? `-to-${f.to}` : ''}.csv`, r.rows);
      setNotice(r.more ? `Downloaded the newest ${r.limit.toLocaleString('en-IN')} invoices. Choose dates to get the rest.` : `${r.rows.length} invoice${r.rows.length === 1 ? '' : 's'} downloaded.`);
    } catch (err) {
      setFailure(err);
    }
    setBusy(false);
  };
  const t = data.total;
  const open = (i, visitStep) => (i.appointmentId ? to(`visits/${i.appointmentId}/${visitStep}`) : to(`invoices/${i.id}`));
  return (
    <div className="page desk-page pk-page inl-page">
      <div className="page-head">
        <div>
          <h1>Invoices</h1>
          <p className="sub">{data.owing.count ? `${data.owing.count} unpaid · ${money(data.owing.due)} owed` : 'Nothing owed.'}</p>
        </div>
        {data.canExport && (
          <div className="head-actions no-print">
            <button type="button" className="btn" disabled={busy || !t.count} onClick={exportCsv}><Icon name="download" size={15} /> {busy ? 'Preparing…' : 'Download CSV'}</button>
          </div>
        )}
      </div>
      <Toolbar>
        <SearchBox label="Search invoices" placeholder="Invoice number, patient or patient ID" value={q} onChange={(v) => change(() => setQ(v))} />
        <Seg label="Show" value={show} onChange={(v) => change(() => setShow(v))} options={SHOW.map(([k, l]) => [k, l, data.counts?.[k]])} />
        <button type="button" className="btn inv-filter-btn" aria-expanded={showFilters} aria-controls="inv-filters" onClick={() => setShowFilters((x) => !x)}><Icon name="sliders" size={15} /> Filters{used > 0 && <span className="seg-count">{used}</span>}</button>
      </Toolbar>
      {showFilters && (
        <div id="inv-filters" className="pk-toolbar pk-filters inv-filters no-print">
          <div className="field"><label htmlFor="inv-from">From</label><input id="inv-from" type="date" className="input" value={f.from} onChange={(e) => setDate('from', e.target.value)} /></div>
          <div className="field"><label htmlFor="inv-to">To</label><input id="inv-to" type="date" className="input" value={f.to} onChange={(e) => setDate('to', e.target.value)} /></div>
          {data.practitioners.length > 1 && (
            <div className="field"><label htmlFor="inv-pract">Practitioner</label>
              <select id="inv-pract" className="input" value={f.practitioner} onChange={pick('practitioner')}>
                <option value="">All</option>
                {data.practitioners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
          )}
          <div className="field"><label htmlFor="inv-pay">Payment</label>
            <select id="inv-pay" className="input" value={f.payment} onChange={pick('payment')}>
              <option value="">Any</option>
              {PAYMENTS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </div>
        </div>
      )}
      {notice && <div className="alert success mb-16" role="status">{notice}</div>}
      {failure && <div className="mb-16"><ErrorBox error={failure} /></div>}
      {(t.count > 0 || used > 0) && (
        <p className="inv-sum">
          <span><b>{t.count}</b> invoice{t.count === 1 ? '' : 's'}</span>
          <span><b>{money(t.total)}</b> billed</span>
          <span><b className={t.due > 0 ? 'due' : undefined}>{money(t.due)}</b> due</span>
          {used > 0 && <button type="button" className="linklike small no-print" onClick={() => change(() => setF(NO_FILTERS))}>Clear filters</button>}
        </p>
      )}
      <section className="card pk-list">
        {data.invoices.length === 0 ? <Empty icon="receipt">{term ? `No invoices match “${term}”.` : used ? 'No invoices match these filters.' : EMPTY[show] ?? 'No invoices here.'}</Empty> : (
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
                          : i.due > 0 ? <><span className="inl-due">{money(i.due)}</span>{i.remindedAt && <span className="inv-reminded block">Reminded {remindedOn(i.remindedAt, meta.timezone)}</span>}</>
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
                          {data.canRemind && kind === 'owing' && (
                            <RemindButton invoiceId={i.id} number={i.number} remindedAt={i.remindedAt} className="btn inl-btn"
                              onSent={async (m) => { setFailure(null); setNotice(m); await reload(); }} onError={(err) => { setNotice(null); setFailure(err); }} />
                          )}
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
        {data.pages > 1 && <Pager page={data.page} pages={data.pages} total={t.count} pageSize={data.size} onPage={(n) => { setPage(n); window.scrollTo({ top: 0 }); }} />}
      </section>
    </div>
  );
}
