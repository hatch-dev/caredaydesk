// B03 Credit notes and refunds: staff request a refund (or a credit kept as an advance) against a payment of an issued
// invoice; a manager approves with their own 2-step code or rejects with a reason. An approved offline refund is paid
// out at the desk with a reference. Nothing is deleted.
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { formatMoney } from '../desk/deskKit.jsx';
import { CardHead, Empty, ListTable } from '../pageKit.jsx';

const when = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const TONE = { pending: 'warn', rejected: 'danger', approved: 'info', refunded: 'ok', credited: 'ok' };
const Err = ({ e }) => (e ? <span className="error">{e}</span> : null);

function NewRequest({ page, onDone, money }) {
  const { api } = useClinic();
  const [params] = useSearchParams();
  const [q, setQ] = useState('');
  const [found, setFound] = useState([]);
  const [invoice, setInvoice] = useState(null);
  const [payments, setPayments] = useState([]);
  const [f, setF] = useState({ kind: 'refund', paymentId: '', amount: '', reason: '', note: '', method: 'cash' });
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const pick = async (id) => {
    setFailure(null);
    try {
      const r = await api(`/invoices/${id}/payments`);
      setInvoice(r.invoice);
      setPayments(r.payments);
      const first = r.payments.find((p) => p.refundable > 0);
      setF((x) => ({ ...x, paymentId: first?.id ?? '', amount: first ? String(first.refundable) : '', method: first?.gateway ? 'gateway' : 'cash' }));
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
      setF({ kind: 'refund', paymentId: '', amount: '', reason: '', note: '', method: 'cash' });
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
          <div className="picked"><span>{invoice.number} · {invoice.patient.name} · {money(invoice.total)}</span>
            <button type="button" className="linklike small" onClick={() => { setInvoice(null); setPayments([]); }}>Change</button></div>
        ) : (
          <>
            <input id="cn-invoice" className="input" placeholder="Invoice number or patient" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />
            {found.length > 0 && (
              <ul className="picker-results">
                {found.map((i) => <li key={i.id}><button type="button" onClick={() => pick(i.id)}>{i.number} · {i.patient.name} · {money(i.total)}</button></li>)}
              </ul>
            )}
          </>
        )}
        <Err e={errors.invoiceId} />
      </div>
      <div className="two-col even">
        <div className="field">
          <label htmlFor="cn-kind">Type</label>
          <select id="cn-kind" className="input" value={f.kind} onChange={(e) => set('kind', e.target.value)}>
            <option value="refund">Refund to patient</option>
            <option value="credit">Credit kept as advance</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="cn-payment">Payment</label>
          <select id="cn-payment" className="input" value={f.paymentId} disabled={!invoice}
            onChange={(e) => { const p = payments.find((x) => x.id === e.target.value); set('paymentId', e.target.value); if (p) { set('amount', String(p.refundable)); set('method', p.gateway ? 'gateway' : 'cash'); } }}>
            <option value="">Choose…</option>
            {payments.map((p) => <option key={p.id} value={p.id} disabled={p.refundable <= 0}>{p.label}{p.refundable < p.amount ? ` (${p.refundable} left)` : ''}</option>)}
          </select>
          <Err e={errors.paymentId} />
        </div>
      </div>
      <div className="two-col even">
        <div className="field">
          <label htmlFor="cn-amount">Amount</label>
          <input id="cn-amount" className="input" inputMode="decimal" value={f.amount} onChange={(e) => set('amount', e.target.value)} />
          <Err e={errors.amount} />
        </div>
        <div className="field">
          <label htmlFor="cn-reason">Reason</label>
          <select id="cn-reason" className="input" value={f.reason} onChange={(e) => set('reason', e.target.value)}>
            <option value="">Choose…</option>
            {page.reasons.map((r) => <option key={r}>{r}</option>)}
          </select>
          <Err e={errors.reason} />
        </div>
      </div>
      <div className="field">
        <label htmlFor="cn-note">Note {f.reason !== 'Other' && <span className="muted">(optional)</span>}</label>
        <textarea id="cn-note" className="textarea" rows={2} maxLength={300} value={f.note} onChange={(e) => set('note', e.target.value)} />
        <Err e={errors.note} />
      </div>
      {f.kind === 'refund' && (
        <fieldset className="plain-fieldset field">
          <legend className="field-legend">Refund method</legend>
          <div className="inline-checks">
            {page.methods.map((m) => (
              <label key={m.key}><input type="radio" name="cn-method" checked={f.method === m.key} disabled={m.key === 'gateway' && !pay?.gateway} onChange={() => set('method', m.key)} /> {m.label}</label>
            ))}
          </div>
          <span className="muted small">Offline refunds need a reference (receipt number, UTR) when they are paid out.</span>
          <Err e={errors.method} />
        </fieldset>
      )}
      {failure && <ErrorBox error={failure} />}
      <button type="submit" className="btn primary mt-8" disabled={busy}>{busy ? 'Sending…' : 'Submit for approval'}</button>
    </form>
  );
}

/** Approve (2-step code), reject (reason) or pay out (reference) one request. */
function Decide({ c, mode, onClose, onDone, money }) {
  const { api } = useClinic();
  const [value, setValue] = useState('');
  const [error, setError] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const cfg = {
    approve: { title: `Approve ${c.number}`, label: 'Your 2-step code', field: 'code', button: `Approve ${money(c.amount)}`, path: 'decide', body: { action: 'approve', code: value } },
    reject: { title: `Reject ${c.number}`, label: 'Why it is rejected', field: 'reason', button: 'Reject', path: 'decide', body: { action: 'reject', reason: value } },
    payout: { title: `Pay out ${c.number}`, label: 'Receipt number or UTR', field: 'reference', button: `Paid out ${money(c.amount)}`, path: 'pay-out', body: { reference: value } },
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
      <p className="muted small">{c.kindLabel} · {(c.invoice?.number ?? 'Deposit')} · {c.patient} · {money(c.amount)} · {c.reason}</p>
      <div className={`field mt-12${error ? ' invalid' : ''}`}>
        <label htmlFor="decide-value">{cfg.label}</label>
        <input id="decide-value" className="input" autoFocus inputMode={mode === 'approve' ? 'numeric' : 'text'} autoComplete={mode === 'approve' ? 'one-time-code' : 'off'}
          maxLength={mode === 'approve' ? 6 : 300} value={value} onChange={(e) => setValue(e.target.value)} />
        {error && <span className="error">{error}</span>}
      </div>
      {failure && <ErrorBox error={failure} />}
    </Modal>
  );
}

export default function Refunds() {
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
    <div className="page desk-page pk-page">
      <div className="page-head">
        <div>
          <h1>Credit notes and refunds</h1>
          <p className="sub">Staff request, a manager approves. Nothing is deleted: each step is a new entry.</p>
        </div>
        {data.pending.length > 0 && <span className="badge warn">{data.pending.length} waiting for approval</span>}
      </div>
      {notice && <div className="alert success mb-16" role="status">{notice}</div>}
      <div className={data.canRequest ? 'two-col even refunds-cols' : ''}>
        {data.canRequest && <NewRequest page={data} onDone={done} money={money} />}
        <section className="card desk-card" aria-labelledby="queue-title">
          <CardHead id="queue-title" icon="shieldCheck" tone="amber" title="Approval queue">
            {data.pending.length > 0 && <span className="seg-count">{data.pending.length}</span>}
          </CardHead>
          {data.canApprove && <p className="muted small pk-hint">Approving asks for your 2-step code.</p>}
          {data.pending.length ? (
            <ListTable>
                <thead><tr><th scope="col">Requested</th><th scope="col">Invoice</th><th scope="col">Reason</th><th scope="col" className="num">Amount</th>{data.canApprove && <th scope="col">Decision</th>}</tr></thead>
                <tbody>
                  {data.pending.map((c) => (
                    <tr key={c.id}>
                      <td>{c.requestedBy}<div className="muted small">{when(c.requestedAt)}</div></td>
                      <td>{(c.invoice?.number ?? 'Deposit')}<div className="muted small">{c.patient} · {c.kind === 'refund' ? c.methodLabel.toLowerCase() : 'credit only'}</div></td>
                      <td>{c.reason}{c.note && <div className="muted small">{c.note}</div>}</td>
                      <td className="num">{money(c.amount)}</td>
                      {data.canApprove && (
                        <td><div className="row-actions">
                          <button type="button" className="btn sm primary" aria-label={`Approve ${c.number}`} onClick={() => setDeciding({ c, mode: 'approve' })}>Approve</button>
                          <button type="button" className="btn sm" aria-label={`Reject ${c.number}`} onClick={() => setDeciding({ c, mode: 'reject' })}>Reject</button>
                        </div></td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </ListTable>
          ) : <Empty icon="check">Nothing is waiting.</Empty>}
          <div className="mt-24"><CardHead icon="refund" tone="teal" title="Recently processed" level={3} /></div>
          {data.recent.length ? (
            <ListTable>
                <thead><tr><th scope="col">Credit note</th><th scope="col">Decided</th><th scope="col">Paid out</th><th scope="col">Status</th></tr></thead>
                <tbody>
                  {data.recent.map((c) => (
                    <tr key={c.id}>
                      <td>{c.number}<div className="muted small">{(c.invoice?.number ?? 'Deposit')} · {money(c.amount)}</div></td>
                      <td>{c.status === 'rejected' ? 'Rejected' : c.decidedBy}<div className="muted small">{c.decidedAt && when(c.decidedAt)}</div></td>
                      <td>{c.status === 'rejected' ? `Reason: ${c.rejectReason}` : c.paidOut ?? (c.status === 'approved' && data.canRequest
                        ? <button type="button" className="btn sm" aria-label={`Pay out ${c.number}`} onClick={() => setDeciding({ c, mode: 'payout' })}>Pay out</button> : '—')}</td>
                      <td><span className={`badge ${TONE[c.status] ?? 'muted'}`}>{c.statusLabel}</span></td>
                    </tr>
                  ))}
                </tbody>
              </ListTable>
          ) : <Empty icon="refund">None yet.</Empty>}
        </section>
      </div>
      {deciding && <Decide c={deciding.c} mode={deciding.mode} money={money} onClose={() => setDeciding(null)} onDone={done} />}
    </div>
  );
}
