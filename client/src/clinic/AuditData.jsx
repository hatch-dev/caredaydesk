// A05 Audit & data: the audit trail (who did what, to which record, what changed; read-only, exportable), the
// security and retention settings, and patients' requests to close their portal account.
import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import { ErrorBox, Loading, Modal } from '../components/ui.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { useClinicMeta } from './ClinicLayout.jsx';
import { whenIn } from './desk/deskKit.jsx';
import { Empty, ListTable } from './pageKit.jsx';
import { csvCell } from '../format.js';

const PERIODS = [['today', 'Today'], ['7d', 'Last 7 days'], ['30d', 'Last 30 days'], ['90d', 'Last 90 days'], ['365d', 'Last 12 months']];

function download(name, rows, tz) {
  const head = ['When', 'Who', 'Area', 'Action', 'Record', 'Change', 'IP'];
  const text = [head, ...rows.map((r) => [whenIn(tz, r.at), r.who, r.areaLabel, r.label, r.record, r.change, r.ip])].map((l) => l.map(csvCell).join(',')).join('\r\n');
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

function Trail() {
  const { api } = useClinic();
  const meta = useClinicMeta();
  const [params] = useSearchParams();
  // From a staff profile: their activity, over the last 30 days.
  const [f, setF] = useState(() => (params.get('who') ? { who: params.get('who'), area: '', period: '30d', from: '', to: '' } : { who: '', area: '', period: '7d', from: '', to: '' }));
  const [older, setOlder] = useState([]);
  const [more, setMore] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const qs = new URLSearchParams(f).toString();
  const { data, error, reload } = useClinicData(`/audit?${qs}`);
  const set = (k) => (e) => {
    const value = e.target.value;
    setF((x) => {
      const next = { ...x, [k]: value };
      // A custom range starts as the last 30 days, to change.
      if (k === 'period' && value === 'custom' && !x.from) {
        const today = new Date().toISOString().slice(0, 10);
        Object.assign(next, { from: new Date(Date.now() - 29 * 86_400_000).toISOString().slice(0, 10), to: today });
      }
      return next;
    });
    setOlder([]);
    setMore(null);
  };
  const rows = data ? [...data.rows, ...older] : [];
  const hasMore = more ?? data?.more;
  const loadMore = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const r = await api(`/audit?${qs}&before=${rows.at(-1).id}`);
      setOlder((o) => [...o, ...r.rows]);
      setMore(r.more);
    } catch (err) {
      setFailure(err);
    }
    setBusy(false);
  };
  const exportLog = async () => {
    setBusy(true);
    setFailure(null);
    try {
      const r = await api('/audit/export', { method: 'POST', body: f });
      download(`audit-log-${r.from}-to-${r.to}.csv`, r.rows, meta.timezone);
      await reload();
    } catch (err) {
      setFailure(err);
    }
    setBusy(false);
  };

  return (
    <section className="card" aria-labelledby="trail-title">
      <div className="card-title-row trail-head">
        <h2 id="trail-title">Audit trail</h2>
        <div className="list-tools">
          <select className="input" aria-label="Who" value={f.who} onChange={set('who')}>
            <option value="">All users</option>
            {data?.options.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            <option value="system">System and CareDayDesk</option>
          </select>
          <select className="input" aria-label="Area" value={f.area} onChange={set('area')}>
            <option value="">All areas</option>
            {data?.options.areas.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
          </select>
          <select className="input" aria-label="Period" value={f.period} onChange={set('period')}>
            {PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            <option value="custom">Custom range</option>
          </select>
          {f.period === 'custom' && (
            <>
              <input className="input" type="date" aria-label="From" value={f.from} max={f.to || undefined} onChange={set('from')} />
              <input className="input" type="date" aria-label="To" value={f.to} min={f.from || undefined} onChange={set('to')} />
            </>
          )}
          <button type="button" className="btn" disabled={busy || !rows.length} onClick={exportLog}>Export audit log</button>
        </div>
      </div>
      {failure && <div className="mb-16"><ErrorBox error={failure} /></div>}
      {error ? <ErrorBox error={error} onRetry={reload} /> : !data ? <Loading inline /> : rows.length === 0 ? (
        <Empty icon="log">Nothing recorded for these filters.</Empty>
      ) : (
        <ListTable className="compact audit-table">
          <thead><tr><th scope="col">When</th><th scope="col">Who</th><th scope="col">Action</th><th scope="col">Record</th><th scope="col">Change</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td className="nowrap">{whenIn(meta.timezone, r.at)}</td>
                <td>{r.who}</td>
                <td>{r.label}<span className="muted small block">{r.areaLabel}</span></td>
                <td>{r.record || '—'}</td>
                <td>{r.change || '—'}</td>
              </tr>
            ))}
          </tbody>
        </ListTable>
      )}
      {hasMore && <div className="mt-12"><button type="button" className="btn" disabled={busy} onClick={loadMore}>{busy ? 'Loading…' : 'Load more'}</button></div>}
      <p className="muted small mt-12">Audit entries can’t be edited or deleted by anyone in the clinic.</p>
    </section>
  );
}

function Handle({ request, onClose, onDone }) {
  const { api } = useClinic();
  const [note, setNote] = useState('');
  const [error, setError] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    setError(null);
    setFailure(null);
    try {
      await api(`/audit/requests/${request.id}/handle`, { method: 'POST', body: { note } });
      await onDone();
    } catch (err) {
      if (err.fields?.note) setError(err.fields.note);
      else setFailure(err);
      setBusy(false);
    }
  };
  return (
    <Modal title="Handle the request" onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={busy} onClick={go}>{busy ? '…' : 'Mark handled'}</button></>}>
      <p>{request.patients} asked to close their portal account.</p>
      <div className={`field mt-12${error ? ' invalid' : ''}`}>
        <label htmlFor="handle-note">What was done</label>
        <textarea id="handle-note" className="textarea" rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Portal closed; clinical and financial records kept for the retention period." />
        {error && <span className="error">{error}</span>}
      </div>
      {failure && <ErrorBox error={failure} />}
    </Modal>
  );
}

function Settings({ data, reload }) {
  const { api, to, user } = useClinic();
  const meta = useClinicMeta();
  const initial = { idleMinutes: data.security.idleMinutes, clinicalYears: data.retention.clinicalYears, financialYears: data.retention.financialYears };
  const [form, setForm] = useState(initial);
  const [notice, setNotice] = useState(null);
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [handling, setHandling] = useState(null);
  const can = data.canManage;
  const dirty = JSON.stringify(form) !== JSON.stringify(initial);
  const set = (k) => (e) => setForm((x) => ({ ...x, [k]: Number(e.target.value) }));
  const save = async () => {
    setBusy(true);
    setFailure(null);
    setNotice(null);
    try {
      await api('/audit/data', { method: 'PUT', body: form });
      setNotice('Settings saved.');
      await reload();
    } catch (err) {
      setFailure(err);
    }
    setBusy(false);
  };
  const required = data.security.twoStep.filter((r) => r.required).map((r) => r.role);
  const optional = data.security.twoStep.filter((r) => !r.required).map((r) => r.role);
  const open = data.requests.filter((r) => !r.handled);
  const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: meta.timezone || undefined });

  return (
    <>
      {notice && <div className="alert success mt-16" role="status">{notice}</div>}
      {failure && <div className="mt-16"><ErrorBox error={failure} /></div>}
      <div className="data-cards mt-16">
        <section className="card" aria-labelledby="sec-title">
          <h2 id="sec-title">Security</h2>
          {user.asksForCode && <>
            <p className="small mt-8"><strong>2-step sign-in required:</strong> {required.join(', ') || 'no roles'}.</p>
            {optional.length > 0 && <p className="small"><strong>Optional:</strong> {optional.join(', ')}.</p>}
            <p className="small"><Link to={to('staff/roles')}>Change in Staff &amp; roles</Link></p>
          </>}
          <div className="field mt-12">
            <label htmlFor="idle">Sign out after inactivity</label>
            <select id="idle" className="input" value={form.idleMinutes} disabled={!can} onChange={set('idleMinutes')}>
              {data.security.idleOptions.map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? 's' : ''}`}</option>)}
            </select>
          </div>
          <p className="small"><strong>Backups:</strong> {backupLine(data.security.backups, day)}</p>
          <p className="muted small">Active sessions now: {data.security.activeSessions}. <Link to={to('staff')}>Sign someone out in Staff &amp; roles</Link></p>
        </section>

        <section className="card" aria-labelledby="ret-title">
          <h2 id="ret-title">Retention</h2>
          <div className="field mt-8">
            <label htmlFor="ret-clinical">Keep clinical records for</label>
            <select id="ret-clinical" className="input" value={form.clinicalYears} disabled={!can} onChange={set('clinicalYears')}>
              {data.retention.clinicalOptions.map((y) => <option key={y} value={y}>{y} years</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="ret-financial">Keep financial records for</label>
            <select id="ret-financial" className="input" value={form.financialYears} disabled={!can} onChange={set('financialYears')}>
              {data.retention.financialOptions.map((y) => <option key={y} value={y}>{y} years</option>)}
            </select>
          </div>
          <p className="muted small">Your clinic’s policy, from your legal adviser. Nothing is deleted automatically.</p>
          <p className="small"><Link to={to('setup/forms')}>Consent versions in Forms &amp; consent</Link></p>
        </section>

        <section className="card" aria-labelledby="req-title">
          <h2 id="req-title">Patient data requests{open.length ? ` (${open.length})` : ''}</h2>
          <p className="muted small">Patients download their own data in the portal. Requests to close an account arrive here; answer within {data.answerDays} days.</p>
          {data.requests.length === 0 ? <p className="muted small mt-8">No requests.</p> : (
            <ul className="record-list mt-8">
              {data.requests.map((r) => (
                <li key={r.id}>
                  <span>
                    {r.patients} · close account
                    <span className="muted small block">
                      Asked {day(r.requestedAt)}
                      {r.handled ? ` · handled ${day(r.handled.at)} by ${r.handled.by}: ${r.handled.note}` : ` · answer by ${day(r.answerBy)}`}
                    </span>
                  </span>
                  {!r.handled && <button type="button" className="btn sm" onClick={() => setHandling(r)}>Handle</button>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
      {can && (
        <div className="row-actions mt-16">
          <button type="button" className="btn primary" disabled={!dirty || busy} onClick={save}>{busy ? 'Saving…' : 'Save settings'}</button>
        </div>
      )}
      {handling && (
        <Handle
          request={handling}
          onClose={() => setHandling(null)}
          onDone={async () => { setHandling(null); setNotice('Request marked handled.'); await reload(); }}
        />
      )}
    </>
  );
}

const SUPPORT = { requested: 'waiting for your answer', approved: 'allowed', denied: 'declined', revoked: 'ended', expired: 'time over' };
/** PA-23: CareDayDesk support asks to look at the setup; the owner allows it for a while, or not. `requests`: the ones to show here. */
function Support({ requests, canDecide, onDone }) {
  const { api } = useClinic();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const act = async (r, action, done) => {
    setBusy(true);
    setFailure(null);
    try {
      await api(`/support-access/${r.id}`, { method: 'POST', body: { action } });
      await onDone(done);
    } catch (err) {
      setFailure(err);
    }
    setBusy(false);
  };
  const at = (iso) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  return (
    <section className="card" aria-label="Support access">
      <h2>Support access</h2>
      <p className="muted small">CareDayDesk support can look at your setup and staff pages only when the owner allows it. They can’t change anything or see patients.</p>
      {failure && <div className="mt-8"><ErrorBox error={failure} /></div>}
      <div className="mt-12"><ul className="record-list">
        {requests.map((r) => (
          <li key={r.id}>
            <span>{r.reason}<span className="muted small block">Asked {at(r.createdAt)} · for {r.hours} hour{r.hours === 1 ? '' : 's'} · {r.status === 'requested' && !canDecide ? 'waiting for the owner’s answer' : SUPPORT[r.status]}{r.status === 'approved' ? ` until ${at(r.expiresAt)}` : ''}</span></span>
            {canDecide && r.status === 'requested' && (
              <span className="row-actions">
                <button type="button" className="btn sm" disabled={busy} onClick={() => act(r, 'decline', 'Support access declined.')}>Decline</button>
                <button type="button" className="btn sm primary" disabled={busy} onClick={() => act(r, 'allow', 'Support access allowed.')}>Allow</button>
              </span>
            )}
            {canDecide && r.status === 'approved' && <button type="button" className="btn sm" disabled={busy} onClick={() => act(r, 'end', 'Support access ended.')}>End now</button>}
          </li>
        ))}
      </ul></div>
    </section>
  );
}

/** AD-16: the platform's nightly backup, as the clinic sees it. */
function backupLine(b, day) {
  if (!b?.configured) return 'not reported on this server.';
  if (!b.lastAt) return 'no backup has finished yet.';
  const last = `last on ${day(b.lastAt)}`;
  if (!b.lastOk) return `the last one, on ${day(b.lastAt)}, failed.`;
  return `daily, ${last}${b.restoreTestAt ? `; restore checked ${day(b.restoreTestAt)}` : ''}.`;
}

export default function AuditData() {
  const { data, error, reload } = useClinicData('/audit/data');
  const { hash, key } = useLocation();
  const [answered, setAnswered] = useState(null);
  const requests = data?.support.requests ?? [];
  // A request to answer, or access that is open now, comes first; the earlier ones are at the end.
  const live = requests.filter((r) => ['requested', 'approved'].includes(r.status));
  const past = requests.filter((r) => !live.includes(r));
  const onAnswer = async (m) => {
    setAnswered(m);
    window.dispatchEvent(new Event('clinic-alerts')); // it is no longer to do
    await reload();
  };
  // From the alert about a request, also when this page is open already.
  const opened = useRef(key);
  useEffect(() => {
    if (hash !== '#support' || opened.current === key) return;
    opened.current = key;
    setAnswered(null);
    reload();
    window.scrollTo({ top: 0 });
  }, [hash, key]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="page desk-page">
      <div className="page-head">
        <div>
          <h1>Audit &amp; data</h1>
          <p className="sub">Who changed what, plus security, retention and patients’ data requests.</p>
        </div>
      </div>
      {answered && <div className="alert success mb-16" role="status">{answered}</div>}
      {live.length > 0 && <div className="mb-16"><Support requests={live} canDecide={data.support.canDecide} onDone={onAnswer} /></div>}
      <Trail />
      {error ? <div className="mt-16"><ErrorBox error={error} onRetry={reload} /></div> : !data ? <Loading /> : <Settings data={data} reload={reload} />}
      {past.length > 0 && <div className="mt-16"><Support requests={past} canDecide={data.support.canDecide} onDone={onAnswer} /></div>}
    </div>
  );
}
