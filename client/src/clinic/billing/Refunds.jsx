// B03 Credit notes and refunds: staff request a refund (or a credit kept as an advance) against a payment of an issued
// invoice; a manager approves with their own 2-step code or rejects with a reason. An approved offline refund is paid
// out at the desk with a reference. Nothing is deleted.
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { formatMoney } from '../desk/deskKit.jsx';
import Icon from '../../components/Icon.jsx';
import { CardHead, Empty } from '../pageKit.jsx';

const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const TONE = { pending: 'warn', rejected: 'danger', approved: 'info', refunded: 'ok', credited: 'ok', applied: 'ok' };
const Err = ({ e }) => (e ? <span className="error">{e}</span> : null);
const KINDS = [['refund', 'Refund to patient', 'Money goes back to the patient', 'refund'], ['credit', 'Credit kept as advance', 'Kept to use at their next visit', 'receipt']];
const METHOD_ICON = { gateway: 'globe', cash: 'cash', bank: 'building' };
const EDGE = { approved: 'todo', refunded: 'ok', credited: 'ok', applied: 'ok', rejected: 'bad' };
const stepsOf = (withCode) => [['Request', 'Staff choose the payment and why'], ['Approve', withCode ? 'A manager confirms with their 2-step code' : 'A manager checks it and approves'], ['Pay out', 'Cash or bank refunds get a reference']];

function NewRequest({ page, onDone, money }) {
  const { api } = useClinic();
  const [params] = useSearchParams();
  const [q, setQ] = useState('');
  const [found, setFound] = useState([]);
  const [invoice, setInvoice] = useState(null);
  const [payments, setPayments] = useState([]);
  const [about, setAbout] = useState([]); // what it can be for: asked when the invoice has a lab test
  const [f, setF] = useState({ kind: 'refund', paymentId: '', amount: '', about: '', reason: '', note: '', method: 'cash' });
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const pick = async (id) => {
    setFailure(null);
    try {
      const r = await api(`/invoices/${id}/payments`);
      setInvoice(r.invoice);
      setPayments(r.payments);
      setAbout(r.about);
      const first = r.payments.find((p) => p.refundable > 0);
      setF((x) => ({ ...x, about: '', paymentId: first?.id ?? '', amount: first ? String(first.refundable) : '', method: first?.gateway ? 'gateway' : 'cash' }));
      setFound([]);
      setQ('');
    } catch (err) {
      setFailure(err);
    }
  };
  // From the Invoices list ("Refund"): that invoice is already chosen.
  useEffect(() => {
    const id = params.get('invoice');
    if (id) pick(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const text = q.trim();
    if (text.length < 2) { setFound([]); return undefined; }
    const t = setTimeout(() => api(`/invoices?issued=1&q=${encodeURIComponent(text)}`).then((r) => setFound(r.invoices.slice(0, 8)), () => setFound([])), 200);
    return () => clearTimeout(t);
  }, [q, api]);
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); setErrors((e) => ({ ...e, [k]: undefined })); };
  const pay = payments.find((p) => p.id === f.paymentId);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setFailure(null);
    try {
      const r = await api('/credit-notes', { method: 'POST', body: { ...f, invoiceId: invoice?.id ?? '', amount: Number(f.amount), method: f.kind === 'refund' ? f.method : null } });
      setInvoice(null);
      setPayments([]);
      setAbout([]);
      setF({ kind: 'refund', paymentId: '', amount: '', about: '', reason: '', note: '', method: 'cash' });
      await onDone(`${r.number} sent for approval.`);
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!Object.keys(err.fields ?? {}).length) setFailure(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="card desk-card" onSubmit={submit} noValidate aria-labelledby="new-title">
      <CardHead id="new-title" icon="plus" tone="blue" title="New request" />
      <div className="field mt-8">
        <label htmlFor="cn-invoice">Invoice</label>
        {invoice ? (
          <div className="picked rf-picked">
            <span className="rf-picked-ic" aria-hidden="true"><Icon name="receipt" size={16} /></span>
            <span className="rf-picked-text">{invoice.number} · {invoice.patient.name}<small>Total {money(invoice.total)}</small></span>
            <button type="button" className="btn sm" onClick={() => { setInvoice(null); setPayments([]); setAbout([]); }}>Change</button>
          </div>
        ) : (
          <>
            <div className="rf-search"><Icon name="search" size={16} />
              <input id="cn-invoice" className="input" placeholder="Search by invoice number or patient" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
            </div>
            {found.length > 0 && (
              <ul className="picker-results">
                {found.map((i) => <li key={i.id}><button type="button" onClick={() => pick(i.id)}><b>{i.number}</b> {i.patient.name} <span>{money(i.total)}</span></button></li>)}
              </ul>
            )}
            {q.trim().length < 2 && <span className="muted small">Or press Refund on an invoice in the Invoices list.</span>}
          </>
        )}
        <Err e={errors.invoiceId} />
      </div>
      <fieldset className="plain-fieldset field">
        <legend className="field-legend">Type</legend>
        <div className="rf-tiles">
          {KINDS.map(([k, l, sub, ic]) => (
            <label key={k} className={`rf-tile${f.kind === k ? ' on' : ''}`}>
              <input type="radio" name="cn-kind" checked={f.kind === k} onChange={() => set('kind', k)} />
              <span className="rf-tile-ic" aria-hidden="true"><Icon name={ic} size={17} /></span>
              <span className="rf-tile-text"><b>{l}</b><small aria-hidden="true">{sub}</small></span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="two-col even">
        <div className="field">
          <label htmlFor="cn-payment">Payment</label>
          <select id="cn-payment" className="input" value={f.paymentId} disabled={!invoice}
            onChange={(e) => { const p = payments.find((x) => x.id === e.target.value); set('paymentId', e.target.value); if (p) { set('amount', String(p.refundable)); set('method', p.gateway ? 'gateway' : 'cash'); if (p.creditOnly) set('kind', 'credit'); } }}>
            <option value="">Choose…</option>
            {payments.map((p) => <option key={p.id} value={p.id} disabled={p.refundable <= 0}>{p.label}{p.refundable < p.amount ? ` (${p.refundable} left)` : ''}</option>)}
          </select>
          {pay ? <span className="muted small">{pay.creditOnly ? `Up to ${money(pay.refundable)} can be taken off the bill` : `${money(pay.refundable)} can still be refunded`}</span> : !invoice && <span className="muted small">Choose an invoice first</span>}
          <Err e={errors.paymentId} />
        </div>
        <div className="field">
          <label htmlFor="cn-amount">Amount</label>
          <div className="input-prefix"><span aria-hidden="true">{money(0).replace(/[\d.,\s]/g, '') || '₹'}</span>
            <input id="cn-amount" inputMode="decimal" placeholder="0" value={f.amount} onChange={(e) => set('amount', e.target.value)} />
          </div>
          <Err e={errors.amount} />
        </div>
      </div>
      {about.length > 0 && (
        <div className="field">
          <label htmlFor="cn-about">What is it for?</label>
          <select id="cn-about" className="input" value={f.about}
            onChange={(e) => { const o = about.find((x) => x.key === e.target.value); set('about', e.target.value); if (o && pay) set('amount', String(Math.min(o.most, pay.refundable))); }}>
            <option value="">Choose…</option>
            {about.map((o) => <option key={o.key} value={o.key} disabled={o.most <= 0}>{o.label}</option>)}
          </select>
          <Err e={errors.about} />
          <span className="muted small">What the lab is due goes down only if it is for a lab test or everything.</span>
        </div>
      )}
      <div className="two-col even">
        <div className="field">
          <label htmlFor="cn-reason">Reason</label>
          <select id="cn-reason" className="input" value={f.reason} onChange={(e) => set('reason', e.target.value)}>
            <option value="">Choose…</option>
            {page.reasons.map((r) => <option key={r}>{r}</option>)}
          </select>
          <Err e={errors.reason} />
        </div>
        <div className="field">
          <label htmlFor="cn-note">Note {f.reason !== 'Other' && <span className="muted">(optional)</span>}</label>
          <textarea id="cn-note" className="textarea" rows={2} maxLength={300} placeholder="e.g. Charged twice for the X-ray" value={f.note} onChange={(e) => set('note', e.target.value)} />
          <Err e={errors.note} />
        </div>
      </div>
      {f.kind === 'refund' && (
        <fieldset className="plain-fieldset field">
          <legend className="field-legend">Refund method</legend>
          <div className="rf-tiles three">
            {page.methods.map((m) => (
              <label key={m.key} className={`rf-tile${f.method === m.key ? ' on' : ''}${m.key === 'gateway' && !pay?.gateway ? ' off' : ''}`}>
                <input type="radio" name="cn-method" checked={f.method === m.key} disabled={m.key === 'gateway' && !pay?.gateway} onChange={() => set('method', m.key)} />
                <span className="rf-tile-ic" aria-hidden="true"><Icon name={METHOD_ICON[m.key] ?? 'card'} size={17} /></span>
                <span className="rf-tile-text"><b>{m.label}</b></span>
              </label>
            ))}
          </div>
          <span className="muted small">Offline refunds need a reference (receipt number, UTR) when they are paid out.</span>
          <Err e={errors.method} />
        </fieldset>
      )}
      {failure && <ErrorBox error={failure} />}
      <button type="submit" className="btn primary pr-big mt-8" disabled={busy}>{busy ? 'Sending…' : 'Submit for approval'} <Icon name="arrow" size={16} /></button>
    </form>
  );
}

/** Approve (2-step code), reject (reason) or pay out (reference) one request. */
function Decide({ c, mode, onClose, onDone, money }) {
  const { api, user } = useClinic();
  const asks = mode !== 'approve' || user.asksForCode;
  const [value, setValue] = useState('');
  const [error, setError] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const cfg = {
    approve: { title: `Approve ${c.number}`, label: 'Your 2-step code', field: 'code', button: `Approve ${money(c.amount)}`, path: 'decide', body: { action: 'approve', code: value } },
    reject: { title: `Reject ${c.number}`, label: 'Why it is rejected', field: 'reason', button: 'Reject', path: 'decide', body: { action: 'reject', reason: value } },
    payout: { title: `Pay out ${c.number}`, label: 'Reference number', field: 'reference', button: `Paid out ${money(c.amount)}`, path: 'pay-out', body: { reference: value } },
  }[mode];
  const go = async () => {
    setBusy(true);
    setError(null);
    setFailure(null);
    try {
      await api(`/credit-notes/${c.id}/${cfg.path}`, { method: 'POST', body: cfg.body });
      await onDone(mode === 'approve' ? `${c.number} approved.` : mode === 'reject' ? `${c.number} rejected.` : `${c.number} paid out.`);
    } catch (err) {
      if (err.fields?.[cfg.field]) setError(err.fields[cfg.field]);
      else setFailure(err);
      setBusy(false);
    }
  };
  return (
    <Modal title={cfg.title} onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
        <button type="button" className={`btn ${mode === 'reject' ? 'danger-solid' : 'primary'}`} disabled={busy} onClick={go}>{busy ? '…' : cfg.button}</button>
      </>
    )}>
      <dl className="rf-sum">
        <div><dt>Amount</dt><dd><b>{money(c.amount)}</b></dd></div>
        <div><dt>Patient</dt><dd>{c.patient}</dd></div>
        <div><dt>Invoice</dt><dd>{c.invoice?.number ?? 'Deposit'}</dd></div>
        <div><dt>Type</dt><dd>{c.kindLabel}{c.kind === 'refund' && c.methodLabel ? ` · ${c.methodLabel}` : ''}</dd></div>
        <div><dt>Reason</dt><dd>{c.reason}{c.note ? ` · ${c.note}` : ''}</dd></div>
      </dl>
      {asks && <div className={`field mt-12${error ? ' invalid' : ''}`}>
        <label htmlFor="decide-value">{cfg.label}</label>
        <input id="decide-value" className="input" autoFocus inputMode={mode === 'approve' ? 'numeric' : 'text'} autoComplete={mode === 'approve' ? 'one-time-code' : 'off'}
          maxLength={mode === 'approve' ? 6 : 300} placeholder={{ approve: '6-digit code from your app', reject: 'e.g. Outside the refund policy', payout: 'e.g. RF-0012 or the UTR' }[mode]} value={value} onChange={(e) => setValue(e.target.value)} />
        {error && <span className="error">{error}</span>}
      </div>}
      {failure && <ErrorBox error={failure} />}
    </Modal>
  );
}

export default function Refunds() {
  const { user } = useClinic();
  const meta = useClinicMeta();
  const { data, error, reload } = useClinicData('/refunds');
  const [notice, setNotice] = useState(null);
  const [deciding, setDeciding] = useState(null); // { c, mode }
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const done = async (message) => {
    setDeciding(null);
    setNotice(message);
    await reload();
  };
  return (
    <div className="page desk-page pk-page rf-page">
      <div className="page-head">
        <div>
          <h1>Credit notes and refunds</h1>
          <p className="sub">Staff request, a manager approves. Nothing is deleted: each step is a new entry.</p>
        </div>
        {data.pending.length > 0 && <span className="badge warn">{data.pending.length} waiting for approval</span>}
      </div>
      <ol className="rf-steps" aria-label="How a refund works">
        {stepsOf(user.asksForCode).map(([t, sub], n) => <li key={t}><span className="rf-step-no">{n + 1}</span><span><b>{t}</b><small>{sub}</small></span></li>)}
      </ol>
      {notice && <div className="alert success mb-16" role="status">{notice}</div>}
      <div className={data.canRequest ? 'two-col even refunds-cols' : ''}>
        {data.canRequest && <NewRequest page={data} onDone={done} money={money} />}
        <section className="card desk-card" aria-labelledby="queue-title">
          <CardHead id="queue-title" icon="shieldCheck" tone="amber" title="Approval queue">
            {data.pending.length > 0 && <span className="seg-count">{data.pending.length}</span>}
          </CardHead>
          {user.asksForCode && data.canApprove && data.pending.length > 0 && <p className="muted small pk-hint">Approving asks for your 2-step code.</p>}
          {data.pending.length ? (
            <ul className="rf-queue">
              {data.pending.map((c) => (
                <li key={c.id} className="rf-req">
                  <div className="rf-req-top">
                    <div>
                      <b>{c.number}</b> <span className="badge warn">Waiting</span>
                      <span className="muted small block">{c.patient} · {c.invoice?.number ?? 'Deposit'}</span>
                    </div>
                    <strong className="rf-amt">{money(c.amount)}</strong>
                  </div>
                  <dl className="rf-req-facts">
                    <div><dt>Type</dt><dd>{c.kind === 'refund' ? `Refund · ${c.methodLabel ?? ''}` : c.kindLabel}</dd></div>
                    {c.about && <div><dt>For</dt><dd>{c.about}</dd></div>}
                    <div><dt>Reason</dt><dd>{c.reason}{c.note && <span className="muted small block">{c.note}</span>}</dd></div>
                    <div><dt>Asked by</dt><dd>{c.requestedBy}<span className="muted small block">{when(c.requestedAt)}</span></dd></div>
                  </dl>
                  {data.canApprove ? (
                    <div className="rf-req-acts">
                      <button type="button" className="btn primary" aria-label={`Approve ${c.number}`} onClick={() => setDeciding({ c, mode: 'approve' })}><Icon name="check" size={15} /> Approve</button>
                      <button type="button" className="btn" aria-label={`Reject ${c.number}`} onClick={() => setDeciding({ c, mode: 'reject' })}>Reject</button>
                    </div>
                  ) : <p className="muted small rf-wait">Waiting for a manager to approve.</p>}
                </li>
              ))}
            </ul>
          ) : <Empty icon="check">Nothing is waiting.</Empty>}
          <div className="mt-24"><CardHead icon="refund" tone="teal" title="Recently processed" level={3} /></div>
          {data.recent.length ? (
            <ul className="rf-done">
              {data.recent.map((c) => (
                <li key={c.id} className={`rf-done-row is-${EDGE[c.status] ?? 'info'}`}>
                  <div className="rf-done-main">
                    <b>{c.number}</b>
                    <span className="muted small block">{c.patient ? `${c.patient} · ` : ''}{c.invoice?.number ?? 'Deposit'} · {c.status === 'rejected' ? 'Rejected' : c.decidedBy}{c.decidedAt ? `, ${when(c.decidedAt)}` : ''}</span>
                    {c.status === 'rejected' && c.rejectReason && <span className="rf-why">Reason: {c.rejectReason}</span>}
                    {c.paidOut && <span className="muted small block">{c.paidOut}</span>}
                  </div>
                  <div className="rf-done-side">
                    <strong>{money(c.amount)}</strong>
                    <span className={`badge ${TONE[c.status] ?? 'muted'}`}>{c.statusLabel}</span>
                    {!c.paidOut && c.status === 'approved' && data.canRequest && (
                      <button type="button" className="btn sm primary" aria-label={`Pay out ${c.number}`} onClick={() => setDeciding({ c, mode: 'payout' })}>Pay out <Icon name="arrow" size={13} /></button>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          ) : <Empty icon="refund">None yet.</Empty>}
        </section>
      </div>
      {deciding && <Decide c={deciding.c} mode={deciding.mode} money={money} onClose={() => setDeciding(null)} onDone={done} />}
    </div>
  );
}
