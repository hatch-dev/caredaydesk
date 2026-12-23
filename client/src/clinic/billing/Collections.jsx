// B04 Daily collections: the day's money by method (cash, UPI, card, bank, online), each payment with its
// reconciliation state, marking matched payments reconciled or flagging a mismatch, a CSV export, and closing the day
// with the drawer count. A closed day's payments are locked.
import { useState } from 'react';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { formatMoney, longDate } from '../desk/deskKit.jsx';
import Icon from '../../components/Icon.jsx';
import { CardHead, Empty, ListTable, Seg, Toolbar } from '../pageKit.jsx';

const CARDS = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card (POS)'], ['bank', 'Bank transfer'], ['online', 'Online (gateway)']];
const LOOK = { cash: ['receipt', 'teal'], upi: ['phone', 'violet'], card: ['card', 'blue'], bank: ['building', 'amber'], online: ['globe', 'blue'] };
const TONE = { recorded_offline: 'muted', reconciled: 'ok', gateway_verified: 'ok', mismatch: 'danger', pending: 'warn', refund: 'info' };

function csvOf(rows) {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const head = ['Time', 'Patient', 'Invoice', 'Method', 'Reference', 'Collected by', 'Amount', 'Reconciliation'];
  return [head, ...rows.map((r) => [r.time, r.patient, r.what, r.methodLabel, r.reference, r.by, r.amount, r.stateLabel])].map((l) => l.map(cell).join(',')).join('\r\n');
}

/** Flag a mismatch (note) or close the day (cash counted). */
function Ask({ title, label, button, field, initial = '', onClose, onSubmit, children }) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    setError(null);
    setFailure(null);
    try {
      await onSubmit(value);
    } catch (err) {
      if (err.fields?.[field]) setError(err.fields[field]);
      else setFailure(err);
      setBusy(false);
    }
  };
  return (
    <Modal title={title} onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={busy} onClick={go}>{busy ? '…' : button}</button></>}>
      {children}
      <div className={`field mt-12${error ? ' invalid' : ''}`}>
        <label htmlFor="ask-value">{label}</label>
        <input id="ask-value" className="input" autoFocus value={value} onChange={(e) => setValue(e.target.value)} inputMode={field === 'cashCounted' ? 'decimal' : 'text'} />
        {error && <span className="error">{error}</span>}
      </div>
      {failure && <ErrorBox error={failure} />}
    </Modal>
  );
}

export default function Collections() {
  const { api } = useClinic();
  const meta = useClinicMeta();
  const [date, setDate] = useState('');
  const [staff, setStaff] = useState('');
  const [show, setShow] = useState('all');
  const [picked, setPicked] = useState([]);
  const [asking, setAsking] = useState(null); // { kind: 'mismatch', row } | { kind: 'close' }
  const [notice, setNotice] = useState(null);
  const [failure, setFailure] = useState(null);
  const { data, error, reload } = useClinicData(`/collections?date=${date}&staff=${staff}`);
  const money = (n) => formatMoney(n, meta.currency?.code || 'INR');
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const locked = !!data.closed;
  const can = data.canReconcile && !locked;
  const rows = data.rows.filter((r) => show === 'all' || (show === 'open' ? r.state === 'recorded_offline' : r.state === 'mismatch'));
  const desk = data.rows.filter((r) => r.reconcilable);
  const matched = (m) => desk.filter((r) => r.method === m && r.state === 'reconciled').length;
  const ofMethod = (m) => desk.filter((r) => r.method === m).length;
  const matchLine = (m) => (ofMethod(m) ? `${matched(m)} of ${ofMethod(m)} matched` : 'None');
  const sub = {
    cash: data.closed ? `Drawer counted ${money(data.closed.cashCounted)}${data.closed.cashOver ? ` · ${money(Math.abs(data.closed.cashOver))} ${data.closed.cashOver < 0 ? 'short' : 'over'}` : ' · matches'}${staff ? ` (whole day: ${money(data.closed.cashExpected)} expected)` : ''}` : matchLine('cash'),
    upi: matchLine('upi'),
    card: matchLine('card'),
    bank: matchLine('bank'),
    online: `Gateway-verified${data.counts.pendingOnline ? ` · ${data.counts.pendingOnline} pending, not counted` : ''}`,
  };
  const after = async (message) => {
    setAsking(null);
    setPicked([]);
    setNotice(message);
    await reload();
  };
  const reconcileSelected = async () => {
    setFailure(null);
    try {
      const r = await api('/collections/reconcile', { method: 'POST', body: { ids: picked } });
      await after(`${r.count} payment${r.count === 1 ? '' : 's'} marked reconciled.`);
    } catch (err) {
      setFailure(err);
    }
  };
  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob([csvOf(data.rows)], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `collections-${data.date}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };
  const toggle = (id) => setPicked((x) => (x.includes(id) ? x.filter((y) => y !== id) : [...x, id]));
  const pickable = rows.filter((r) => r.reconcilable && r.state !== 'reconciled');

  return (
    <div className="page desk-page pk-page">
      <div className="page-head">
        <div>
          <h1>Daily collections</h1>
          <p className="sub">Match what was recorded with the cash drawer, POS slips, bank and gateway.</p>
        </div>
        <div className="head-actions no-print">
          <button type="button" className="btn" onClick={exportCsv} disabled={!data.rows.length}><Icon name="download" size={15} /> Export CSV</button>
          <button type="button" className="btn" onClick={() => window.print()} disabled={!data.rows.length}><Icon name="file" size={15} /> Export PDF</button>
          {can && <button type="button" className="btn primary" onClick={() => setAsking({ kind: 'close' })}><Icon name="lock" size={15} /> Close the day</button>}
        </div>
      </div>
      <Toolbar>
        <label className="pk-inline-field"><Icon name="calendar" size={16} />
          <input type="date" className="input" aria-label="Day" max={data.today} value={date || data.date} onChange={(e) => { setDate(e.target.value); setPicked([]); }} />
        </label>
        <label className="pk-inline-field"><Icon name="user" size={16} />
          <select className="input" aria-label="Collected by" value={staff} onChange={(e) => setStaff(e.target.value)}>
            <option value="">All staff</option>
            {data.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </label>
      </Toolbar>
      <p className="print-only"><strong>Daily collections · {longDate(data.date)}</strong>{staff ? ` · ${data.staff.find((s) => s.id === staff)?.name ?? ''}` : ''}</p>
      {locked && <p className="alert info mb-16">{longDate(data.date)} was closed by {data.closed.by} on {new Date(data.closed.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}. Its payments are locked.</p>}
      {notice && <div className="alert success mb-16" role="status">{notice}</div>}
      {failure && <div className="mb-16"><ErrorBox error={failure} /></div>}
      <div className="pk-tiles five">
        {CARDS.map(([k, l]) => (
          <section key={k} className="pk-tile" aria-label={l}>
            <span className="pk-tile-top">
              <span className="pk-tile-label">{l}</span>
              <span className={`side-ic ${LOOK[k][1]}`} aria-hidden="true"><Icon name={LOOK[k][0]} size={15} /></span>
            </span>
            <strong className="pk-tile-value">{money(data.totals[k])}</strong>
            <span className="pk-tile-sub">{sub[k]}</span>
          </section>
        ))}
      </div>
      <section className="card desk-card mt-16" aria-labelledby="pay-title">
        <CardHead id="pay-title" icon="card" title="Payments">
          {can && <button type="button" className="btn sm" disabled={!picked.length} onClick={reconcileSelected}><Icon name="check" size={14} /> Mark selected reconciled</button>}
        </CardHead>
        <div className="mb-16">
          <Seg label="Show" value={show} onChange={setShow}
            options={[['all', 'All', data.counts.all], ['open', 'Unreconciled', data.counts.unreconciled], ['mismatch', 'Mismatch', data.counts.mismatch]]} />
        </div>
        {rows.length === 0 ? <Empty icon="card">No payments.</Empty> : (
          <ListTable>
              <thead><tr>
                {can && <th scope="col"><input type="checkbox" aria-label="Select all" checked={pickable.length > 0 && pickable.every((r) => picked.includes(r.id))}
                  onChange={(e) => setPicked(e.target.checked ? pickable.map((r) => r.id) : [])} /></th>}
                <th scope="col">Time</th><th scope="col">Patient · invoice</th><th scope="col">Method</th><th scope="col">Reference</th><th scope="col">Collected by</th>
                <th scope="col" className="num">Amount</th><th scope="col">Reconciliation</th>{can && <th scope="col"><span className="sr-only">Flag</span></th>}
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.kind}-${r.id}`} className={r.counted ? '' : 'muted'}>
                    {can && <td>{r.reconcilable && r.state !== 'reconciled' && <input type="checkbox" aria-label={`Select ${r.methodLabel} ${r.amount} ${r.patient}`} checked={picked.includes(r.id)} onChange={() => toggle(r.id)} />}</td>}
                    <td>{r.time}</td>
                    <td>{r.patient} · {r.what}</td>
                    <td>{r.methodLabel}</td>
                    <td>{r.reference || '—'}</td>
                    <td>{r.by}</td>
                    <td className="num">{money(r.amount)}</td>
                    <td><span className={`badge ${TONE[r.state] ?? 'muted'}`}>{r.stateLabel}</span></td>
                    {can && <td>{r.reconcilable && <button type="button" className="btn sm" aria-label={`Flag mismatch: ${r.methodLabel} ${r.amount} ${r.patient}`} onClick={() => setAsking({ kind: 'mismatch', row: r })}>Flag</button>}</td>}
                  </tr>
                ))}
              </tbody>
            </ListTable>
        )}
        <p className="muted small mt-8">Closing the day locks its payments and notes who closed it. Corrections are new entries.</p>
      </section>
      {asking?.kind === 'mismatch' && (
        <Ask title="Flag a mismatch" label="What doesn’t match" button="Flag mismatch" field="note" onClose={() => setAsking(null)}
          onSubmit={async (note) => { await api('/collections/mismatch', { method: 'POST', body: { id: asking.row.id, note } }); await after('Flagged as a mismatch.'); }}>
          <p className="muted small">{asking.row.methodLabel} · {asking.row.reference || 'no reference'} · {money(asking.row.amount)} · {asking.row.patient}</p>
        </Ask>
      )}
      {asking?.kind === 'close' && (
        <Ask title={`Close ${longDate(data.date)}`} label="Cash counted in the drawer" button="Close the day" field="cashCounted" onClose={() => setAsking(null)}
          onSubmit={async (v) => {
            const r = await api('/collections/close', { method: 'POST', body: { date: data.date, cashCounted: v === '' ? '' : Number(v) } });
            await after(`Day closed.${r.cashOver ? ` Cash ${r.cashOver < 0 ? 'short' : 'over'} by ${money(Math.abs(r.cashOver))}.` : ''}`);
          }}>
          <p className="muted small">Expected cash: {money(data.totals.cash)}. After closing, this day’s payments can’t be changed.</p>
        </Ask>
      )}
    </div>
  );
}
