// The platform's audit log: what CareDayDesk's admins did (sign-ins, clinics, plans, invites, support access), newest
// first. The filters are in the address, so a filtered list can be reloaded or opened from a clinic's page.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api.js';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { Empty, ListTable } from '../clinic/pageKit.jsx';
import { addDaysIso, fmtDateTime, todayIso } from '../format.js';
import '../styles/platform.css';

const PERIODS = [['today', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['365d', 'Last 12 months'], ['custom', 'Choose dates']];
const KEYS = ['type', 'clinic', 'admin', 'period', 'from', 'to'];
const NO_OPTIONS = { types: [], clinics: [], admins: [] };

export default function AuditLog() {
  const [params, setParams] = useSearchParams();
  const f = Object.fromEntries(KEYS.map((k) => [k, params.get(k) ?? '']));
  const period = PERIODS.some(([k]) => k === f.period) ? f.period : '30d';
  const badRange = period === 'custom' && (!f.from || !f.to || f.from > f.to);
  const qs = new URLSearchParams({ ...f, period, tz: Intl.DateTimeFormat().resolvedOptions().timeZone ?? '' }).toString();
  const [options, setOptions] = useState(NO_OPTIONS);
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [moreError, setMoreError] = useState(null);
  const [busy, setBusy] = useState(false);
  // The filters whose answer is wanted: a slower, older answer is dropped.
  const wanted = useRef('');

  const load = useCallback(() => {
    wanted.current = qs;
    setData(null);
    setError(null);
    setMoreError(null);
    setBusy(false);
    if (badRange) return;
    api(`/audit-log?${qs}`).then(
      (r) => {
        if (wanted.current !== qs) return;
        setOptions(r.options);
        setData({ rows: r.rows, more: r.more });
      },
      (err) => wanted.current === qs && setError(err),
    );
  }, [qs, badRange]);
  useEffect(load, [load]);

  const set = (k) => (e) => {
    const next = { ...f, [k]: e.target.value };
    // Own dates start as the last 30 days, to change.
    if (k === 'period' && next.period === 'custom' && !next.from) Object.assign(next, { from: addDaysIso(todayIso(), -29), to: todayIso() });
    if (next.period !== 'custom') Object.assign(next, { from: '', to: '' });
    setParams(Object.fromEntries(Object.entries(next).filter(([, v]) => v)), { replace: true });
  };

  const loadMore = async () => {
    setBusy(true);
    setMoreError(null);
    try {
      const r = await api(`/audit-log?${qs}&before=${data.rows.at(-1).id}`);
      if (wanted.current === qs) setData((d) => ({ rows: [...d.rows, ...r.rows], more: r.more }));
    } catch (err) {
      if (wanted.current === qs) setMoreError(err);
    }
    if (wanted.current === qs) setBusy(false);
  };

  const filtered = f.type || f.clinic || f.admin || period !== '30d';
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Audit log</h1>
          <p className="sub">What CareDayDesk admins did, and when. Clinics’ own work and patients are not shown here.</p>
        </div>
      </div>
      <div className="card flush">
        <div className="list-toolbar pa-filters">
          <select className="select" aria-label="Type" value={f.type} onChange={set('type')}>
            <option value="">All types</option>
            {options.types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
          <select className="select" aria-label="Clinic" value={f.clinic} onChange={set('clinic')}>
            <option value="">All clinics</option>
            {options.clinics.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
          <select className="select" aria-label="Admin" value={f.admin} onChange={set('admin')}>
            <option value="">All admins</option>
            {options.admins.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <select className="select" aria-label="Period" value={period} onChange={set('period')}>
            {PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          {period === 'custom' && (
            <>
              <input className="input" type="date" aria-label="From" value={f.from} max={f.to || todayIso()} onChange={set('from')} />
              <input className="input" type="date" aria-label="To" value={f.to} min={f.from || undefined} max={todayIso()} onChange={set('to')} />
            </>
          )}
        </div>
        {badRange ? <Empty icon="calendar">Choose a From date and a To date, with From first.</Empty>
          : error ? <div className="pa-pad"><ErrorBox error={error} onRetry={load} /></div>
            : !data ? <Loading />
              : !data.rows.length ? (
                <>
                  <Empty icon="log">Nothing recorded for these filters.</Empty>
                  {filtered && <div className="pa-center"><button type="button" className="btn sm" onClick={() => setParams({}, { replace: true })}>Clear filters</button></div>}
                </>
              ) : (
                <ListTable className="compact pa-log">
                  <thead><tr><th scope="col">What</th><th scope="col">When</th><th scope="col">Who</th><th scope="col">Clinic</th><th scope="col">Details</th></tr></thead>
                  <tbody>
                    {data.rows.map((r) => (
                      <tr key={r.id}>
                        <td className="strong">{r.label}</td>
                        <td className="nowrap">{fmtDateTime(r.at)}</td>
                        <td>{r.who}{r.type === 'sign_in' && r.ip && <span className="muted small block">IP address {r.ip}</span>}</td>
                        <td>{r.clinicId ? <Link to={`/clinics/${r.clinicId}`}>{r.clinic}</Link> : r.clinic || null}</td>
                        <td className="muted">{r.details || null}</td>
                      </tr>
                    ))}
                  </tbody>
                </ListTable>
              )}
        {moreError && <div className="pa-pad"><ErrorBox error={moreError} /></div>}
        {data?.more && <div className="pa-center"><button type="button" className="btn" disabled={busy} onClick={loadMore}>{busy ? 'Loading…' : 'Load older entries'}</button></div>}
      </div>
    </div>
  );
}
