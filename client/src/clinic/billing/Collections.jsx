// B04 Daily collections: the day's money by method (cash, UPI, card, bank, online), each payment with its
// reconciliation state, marking matched payments reconciled or flagging a mismatch, a CSV export, and closing the day
// with the drawer count. A closed day's payments are locked.
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { formatMoney, longDate } from '../desk/deskKit.jsx';
import Icon from '../../components/Icon.jsx';
import { csvCell } from '../../format.js';
import { CardHead, Empty, ListTable, Seg, Toolbar } from '../pageKit.jsx';
import '../../styles/billing-reports.css';

const CARDS = [['cash', 'Cash'], ['upi', 'UPI'], ['card', 'Card (POS)'], ['bank', 'Bank transfer'], ['online', 'Online (gateway)']];
const LOOK = { cash: ['cash', 'teal'], upi: ['upi', 'violet'], card: ['card', 'blue'], bank: ['building', 'amber'], online: ['globe', 'blue'] };
const METHOD_ICON = { cash: 'cash', upi: 'upi', card: 'card', bank: 'building', online: 'globe', refund: 'refund' };
const EMPTY = { all: 'No payments on this day.', open: 'Everything is reconciled.', mismatch: 'No mismatches.' };
/** The row's look: matched (green), to check (amber), mismatch (red), not counted yet (grey). */
const EDGE = { reconciled: 'ok', gateway_verified: 'ok', recorded_offline: 'todo', mismatch: 'bad', pending: 'wait' };
const TONE = { recorded_offline: 'muted', reconciled: 'ok', gateway_verified: 'ok', mismatch: 'danger', pending: 'warn', refund: 'info' };

function csvOf(rows) {
  const head = ['Time', 'Patient', 'Invoice', 'Method', 'Reference', 'Collected by', 'Amount', 'Reconciliation'];
  return [head, ...rows.map((r) => [r.time, r.patient, r.what, r.methodLabel, r.reference, r.by, r.amount, r.stateLabel])].map((l) => l.map(csvCell).join(',')).join('\r\n');
}

/** "3 earlier days aren't closed", each a link to the day; the oldest five, as they are closed first. */
function Unclosed({ days, shown, onOpen }) {
  if (!days?.length) return null;
  const short = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const list = days.slice(0, 5);
  return (
    <div className="alert warn mb-16 col-unclosed no-print" role="note">
      <span>{days.length === 1 ? '1 earlier day isn’t closed:' : `${days.length} earlier days aren’t closed:`}</span>
      {list.map((d) => (
        <button key={d.date} type="button" className="linklike" aria-current={d.date === shown ? 'date' : undefined} onClick={() => onOpen(d.date)}>{short(d.date)}</button>
      ))}
      {days.length > list.length && <span>and {days.length - list.length} more</span>}
    </div>
  );
}

/** Flag a mismatch (note) or close the day (cash counted). */
function Ask({ title, label, button, field, initial = '', placeholder, onClose, onSubmit, children }) {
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
        <input id="ask-value" className="input" autoFocus value={value} onChange={(e) => setValue(e.target.value)} inputMode={field === 'cashCounted' ? 'decimal' : 'text'} placeholder={placeholder} />
        {error && <span className="error">{error}</span>}
      </div>
      {failure && <ErrorBox error={failure} />}
    </Modal>
  );
}

export default function Collections() {
  const { api } = useClinic();
  const meta = useClinicMeta();
  const [params] = useSearchParams();
  // The day can come in the address (the end-of-day email links to it).
  const [date, setDate] = useState(() => (/^\d{4}-\d{2}-\d{2}$/.test(params.get('date') ?? '') ? params.get('date') : ''));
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
  const toCheck = desk.filter((r) => r.state === 'recorded_offline').length;
  const collected = CARDS.reduce((n, [k]) => n + (data.totals[k] || 0), 0);
  const refunds = data.rows.filter((r) => r.kind === 'refund').reduce((n, r) => n + Math.abs(r.amount), 0);

  return (
    <div className="page desk-page pk-page col-page">
      <div className="page-head">
        <div>
          <h1>Daily collections</h1>
          <p className="sub">Match what was recorded with the cash drawer, POS slips, bank and gateway.</p>
        </div>
        <div className="head-actions no-print">
          <button type="button" className="btn" onClick={exportCsv} disabled={!data.rows.length}><Icon name="download" size={15} /> Export CSV</button>
          <button type="button" className="btn" onClick={() => window.print()} disabled={!data.rows.length}><Icon name="file" size={15} /> Export PDF</button>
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
      {notice && <div className="alert success mb-16" role="status">{notice}</div>}
      {failure && <div className="mb-16"><ErrorBox error={failure} /></div>}
      <Unclosed days={data.unclosed} shown={data.date} onOpen={(d) => { setDate(d); setStaff(''); setPicked([]); setNotice(null); setFailure(null); }} />
      <section className={`card col-day${locked ? ' is-closed' : toCheck ? ' is-todo' : ' is-ready'}`} aria-label="The day">
        <div className="col-day-total">
          <span className="col-day-label">Collected · {longDate(data.date)}{staff ? ` · ${data.staff.find((x) => x.id === staff)?.name ?? ''}` : ''}</span>
          <strong>{money(collected)}</strong>
          <span className="muted small">{data.counts.all} payment{data.counts.all === 1 ? '' : 's'}{refunds ? ` · ${money(refunds)} refunded` : ''}</span>
        </div>
        <div className="col-day-state">
          <span className={`col-day-ic${locked ? ' muted' : toCheck ? ' warn' : ' ok'}`} aria-hidden="true"><Icon name={locked ? 'lock' : toCheck ? 'alert' : 'check'} size={18} /></span>
          <div>
            <strong>{locked ? 'Day closed' : toCheck ? `${toCheck} payment${toCheck === 1 ? '' : 's'} to check` : desk.length ? 'Everything matches' : 'Nothing to check'}</strong>
            <span className="muted small block">{locked ? `${longDate(data.date)} was closed by ${data.closed.by} on ${new Date(data.closed.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}. Its payments are locked.`
              : toCheck ? 'Tick the ones that match the drawer, POS slips or bank, then mark them reconciled. Flag any that don’t.'
                : 'Count the cash drawer and close the day.'}</span>
            {desk.length > 0 && (
              <span className="col-day-bar" aria-hidden="true"><span style={{ width: `${Math.round(((desk.length - toCheck) / desk.length) * 100)}%` }} /></span>
            )}
          </div>
          {can && <button type="button" className={`btn${toCheck ? '' : ' primary'} col-close`} onClick={() => setAsking({ kind: 'close' })}><Icon name="lock" size={15} /> Close the day</button>}
          {locked && data.canReconcile && data.date === data.today && <button type="button" className="btn col-close" onClick={() => setAsking({ kind: 'reopen' })}>Reopen the day</button>}
        </div>
      </section>
      <div className="pk-tiles five col-tiles">
        {CARDS.map(([k, l]) => (
          <section key={k} className={`pk-tile${data.totals[k] ? '' : ' is-zero'}`} aria-label={l}>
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
          <Seg label="Show" value={show} onChange={setShow}
            options={[['all', 'All', data.counts.all], ['open', 'Unreconciled', data.counts.unreconciled], ['mismatch', 'Mismatch', data.counts.mismatch]]} />
        </CardHead>
        {can && pickable.length > 0 && (
          <div className={`col-bulk${picked.length ? ' on' : ''}`}>
            <span>{picked.length ? `${picked.length} selected · ${money(rows.filter((r) => picked.includes(r.id)).reduce((n, r) => n + r.amount, 0))}` : 'Tick the payments that match, then mark them reconciled.'}</span>
            <button type="button" className="btn primary sm" disabled={!picked.length} onClick={reconcileSelected}><Icon name="check" size={14} /> Mark selected reconciled</button>
          </div>
        )}
        {rows.length === 0 ? <Empty icon="card">{EMPTY[show] ?? 'No payments.'}</Empty> : (
          <ListTable className="col-table">
              <thead><tr>
                {can && <th scope="col"><input type="checkbox" aria-label="Select all" checked={pickable.length > 0 && pickable.every((r) => picked.includes(r.id))}
                  onChange={(e) => setPicked(e.target.checked ? pickable.map((r) => r.id) : [])} /></th>}
                <th scope="col">Time</th><th scope="col">Patient · invoice</th><th scope="col">Method</th><th scope="col">Collected by</th>
                <th scope="col" className="num">Amount</th><th scope="col">Reconciliation</th>{can && <th scope="col"><span className="sr-only">Flag</span></th>}
              </tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.kind}-${r.id}`} className={`col-row is-${EDGE[r.state] ?? 'info'}${r.counted ? '' : ' muted'}${picked.includes(r.id) ? ' is-picked' : ''}`}>
                    {can && <td className="col-pick">{r.reconcilable && r.state !== 'reconciled' && <input type="checkbox" aria-label={`Select ${r.methodLabel} ${r.amount} ${r.patient}`} checked={picked.includes(r.id)} onChange={() => toggle(r.id)} />}</td>}
                    <td className="nowrap muted col-time">{r.time}</td>
                    <td className="col-pat"><b>{r.patient}</b><span className="muted small block">{r.what}</span></td>
                    <td className="col-meth">
                      <span className="col-method"><span className={`col-mic ${LOOK[r.method]?.[1] ?? 'blue'}`} aria-hidden="true"><Icon name={METHOD_ICON[r.method] ?? 'card'} size={14} /></span>{r.methodLabel}</span>
                      {r.reference && <span className="col-ref">{r.reference}</span>}
                    </td>
                    <td className="col-by">{r.by || '—'}</td>
                    <td className="num nowrap col-amt"><b>{money(r.amount)}</b></td>
                    <td className="col-state">
                      <span className={`badge ${TONE[r.state] ?? 'muted'}`}>{r.stateLabel.split(' · ')[0]}</span>
                      {r.stateLabel.includes(' · ') && <span className="col-note">{r.stateLabel.split(' · ').slice(1).join(' · ')}</span>}
                    </td>
                    {can && <td className="num col-act">{r.reconcilable && <button type="button" className="btn sm col-flag" aria-label={`Flag mismatch: ${r.methodLabel} ${r.amount} ${r.patient}`} onClick={() => setAsking({ kind: 'mismatch', row: r })}><Icon name="alert" size={13} /> Flag</button>}</td>}
                  </tr>
                ))}
              </tbody>
            </ListTable>
        )}
        <p className="muted small mt-12">Closing the day locks its payments and notes who closed it. Corrections are new entries.</p>
      </section>
      {asking?.kind === 'mismatch' && (
        <Ask title="Flag a mismatch" label="What doesn’t match" placeholder="e.g. Bank statement shows ₹90" button="Flag mismatch" field="note" onClose={() => setAsking(null)}
          onSubmit={async (note) => { await api('/collections/mismatch', { method: 'POST', body: { id: asking.row.id, note } }); await after('Flagged as a mismatch.'); }}>
          <p className="muted small">{asking.row.methodLabel} · {asking.row.reference || 'no reference'} · {money(asking.row.amount)} · {asking.row.patient}</p>
        </Ask>
      )}
      {asking?.kind === 'reopen' && (
        <Ask title="Reopen today?" label="Why" placeholder="e.g. A payment came in after closing" button="Reopen the day" field="reason" onClose={() => setAsking(null)}
          onSubmit={async (reason) => { await api('/collections/reopen', { method: 'POST', body: { reason } }); await after('Today is open again. Close it once more when you’re done.'); }}>
          <p className="muted small">Payments and refunds can be recorded again. The audit log keeps who reopened it and why.</p>
        </Ask>
      )}
      {asking?.kind === 'close' && (
        <Ask title={`Close ${longDate(data.date)}`} label="Cash counted in the drawer" placeholder={`e.g. ${data.cashExpected}`} button="Close the day" field="cashCounted" onClose={() => setAsking(null)}
          onSubmit={async (v) => {
            const r = await api('/collections/close', { method: 'POST', body: { date: data.date, cashCounted: v === '' ? '' : Number(v) } });
            await after(`Day closed.${r.cashOver ? ` Cash ${r.cashOver < 0 ? 'short' : 'over'} by ${money(Math.abs(r.cashOver))}.` : ''}`);
          }}>
          <p className="muted small">Expected cash: {money(data.cashExpected)}. After closing, this day’s payments can’t be changed.</p>
        </Ask>
      )}
    </div>
  );
}
