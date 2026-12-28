// Leave: apply for leave and follow my requests and allowance; approve or turn down the requests waiting for me
// (with who else is off and the patients booked then); see who is off in the next 30 days; and, for roles with Clinic
// setup, the leave types and who approves each role. See server/src/services/leave.js.
import { useState } from 'react';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Field, Loading, Modal } from '../components/ui.jsx';
import { useClinic, useClinicData } from './session.jsx';
import OutsideList from './OutsideList.jsx';
import { CardHead, Empty, ListTable } from './pageKit.jsx';

const fmtDay = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const fmtRange = (a, b) => (a === b ? fmtDay(a) : `${fmtDay(a)} – ${fmtDay(b)}`);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const STATUS = { pending: ['warn', 'Waiting'], approved: ['ok', 'Approved'], rejected: ['danger', 'Turned down'], cancelled: ['muted', 'Cancelled'] };

function useCall() {
  const { api } = useClinic();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async (path, body) => {
    setBusy(true);
    setError(null);
    try {
      return await api(path, { method: 'POST', body });
    } catch (err) {
      setError(err);
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, setError };
}

function ApplyDialog({ page, onClose, onDone }) {
  const call = useCall();
  const [f, setF] = useState({ type: page.types[0]?.key ?? '', startDate: '', endDate: '', note: '' });
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); call.setError(null); };
  const errors = call.error?.fields ?? {};
  // Allowances are per year: the days left shown are for the year the leave starts in.
  const startYear = f.startDate ? Number(f.startDate.slice(0, 4)) : null;
  const shown = !startYear || startYear === page.balances[0]?.year ? page.balances : startYear === page.balancesNext?.[0]?.year ? page.balancesNext : null;
  const submit = async (e) => {
    e.preventDefault();
    const r = await call.run('/leave', f);
    if (r) onDone(r.message);
  };
  return (
    <Modal title="Apply for leave" onClose={onClose}>
      <form onSubmit={submit} noValidate className="grid">
        <Field label="Type" htmlFor="leave-type" error={errors.type}>
          <select id="leave-type" className="input" value={f.type} onChange={(e) => set('type', e.target.value)}>
            {page.types.map((t) => {
              const b = shown?.find((x) => x.key === t.key);
              const left = b ? b.left : t.days;
              return <option key={t.key} value={t.key}>{t.name}{left != null ? ` · ${plural(left, 'day')} left` : ''}</option>;
            })}
          </select>
        </Field>
        <div className="form-grid">
          <Field label="From *" htmlFor="apply-from" error={errors.startDate}>
            <input id="apply-from" type="date" className="input" min={page.today} value={f.startDate} onChange={(e) => { set('startDate', e.target.value); if (!f.endDate || f.endDate < e.target.value) setF((x) => ({ ...x, startDate: e.target.value, endDate: e.target.value })); }} />
          </Field>
          <Field label="To *" htmlFor="apply-to" error={errors.endDate}>
            <input id="apply-to" type="date" className="input" min={f.startDate || page.today} value={f.endDate} onChange={(e) => set('endDate', e.target.value)} />
          </Field>
        </div>
        <Field label="Note (optional)" htmlFor="apply-note" error={errors.note} hint="For your approvers, e.g. Family wedding in Mysuru.">
          <input id="apply-note" className="input" maxLength={300} value={f.note} onChange={(e) => set('note', e.target.value)} />
        </Field>
        <p className="muted small">{page.ownerNoApproval ? 'As the owner, your leave is added straight away.' : 'Only the days you work count. It goes to your approvers; you’ll get an email when it’s decided.'}</p>
        {call.error && !Object.keys(errors).length && <ErrorBox error={call.error} />}
        <div className="actions">
          <button type="button" className="btn" onClick={onClose} disabled={call.busy}>Cancel</button>
          <button type="submit" className="btn primary" disabled={call.busy}>{call.busy ? 'Sending…' : page.ownerNoApproval ? 'Add leave' : 'Send request'}</button>
        </div>
      </form>
    </Modal>
  );
}

function DecideDialog({ request, decision, onClose, onDone }) {
  const call = useCall();
  const [note, setNote] = useState('');
  const approve = decision === 'approve';
  const go = async () => {
    const r = await call.run(`/leave/${request.id}/${decision}`, { note });
    if (r) onDone(r.message, r.outside);
  };
  return (
    <Modal
      title={approve ? 'Approve leave' : 'Turn down leave'}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={call.busy}>Cancel</button>
          <button type="button" className={`btn ${approve ? 'primary' : 'danger-solid'}`} onClick={go} disabled={call.busy}>{call.busy ? 'Saving…' : approve ? 'Approve' : 'Turn down'}</button>
        </>
      }
    >
      <p><b>{request.person.name}</b> · {request.type?.name ?? 'Leave'} · {fmtRange(request.startDate, request.endDate)} ({plural(request.days ?? 0, 'working day')})</p>
      <Field label={approve ? 'Note (optional)' : 'Why *'} htmlFor="decide-note" error={call.error?.fields?.note}>
        <input id="decide-note" className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} placeholder={approve ? 'e.g. Dr. Rahul covers your patients' : 'e.g. Two others are off that week'} />
      </Field>
      {call.error && !call.error.fields && <ErrorBox error={call.error} />}
    </Modal>
  );
}

/** A request waiting for my decision, with what to check first. */
function ToApprove({ r, year, onDecide }) {
  const c = r.checks;
  return (
    <li className="leave-req">
      <div className="leave-req-main">
        <p><b>{r.person.name}</b> · {r.type?.name ?? 'Leave'}</p>
        <p>{fmtRange(r.startDate, r.endDate)} · {plural(r.days ?? 0, 'working day')}</p>
        {r.note && <p className="muted small">“{r.note}”</p>}
        {r.approvals.filter((a) => a.decision === 'approved').map((a) => <p key={a.at} className="muted small">Approved by {a.name}{a.note ? `: ${a.note}` : ''}</p>)}
        <ul className="leave-checks">
          <li className={c.alsoOff.length ? 'warn' : ''}>
            {c.alsoOff.length
              ? <>Also off: {c.alsoOff.map((o) => `${o.name} (${fmtRange(o.startDate, o.endDate)}${o.status === 'pending' ? ', waiting' : ''})`).join('; ')}</>
              : 'Nobody else is off on these days'}
          </li>
          {r.person.practitioner && (
            <li className={c.booked.count ? 'warn' : ''}>
              {c.booked.count
                ? <>{plural(c.booked.count, 'patient')} booked with them: {c.booked.first.map((b) => `${b.when} ${b.patient}`).join(', ')}{c.booked.count > c.booked.first.length ? ', …' : ''}. They’ll be listed to move once approved.</>
                : 'No patients booked with them on these days'}
            </li>
          )}
          {c.balance && c.balance.allowance != null && (
            <li className={c.balance.left < 0 ? 'warn' : ''}>{c.balance.name}{c.balance.year !== year ? ` ${c.balance.year}` : ''}: {c.balance.taken} taken, {c.balance.waiting} waiting (this one included), {plural(Math.max(c.balance.left, 0), 'day')} left of {c.balance.allowance}</li>
          )}
        </ul>
      </div>
      <div className="leave-req-actions">
        <button type="button" className="btn sm primary" onClick={() => onDecide(r, 'approve')} aria-label={`Approve ${r.person.name}'s leave`}>Approve</button>
        <button type="button" className="btn sm" onClick={() => onDecide(r, 'reject')} aria-label={`Turn down ${r.person.name}'s leave`}>Turn down</button>
      </div>
    </li>
  );
}

function SettingsDialog({ settings, onClose, onDone }) {
  const { api } = useClinic();
  const [types, setTypes] = useState(settings.types.map((t) => ({ ...t, days: t.days == null ? '' : String(t.days) })));
  const [levels, setLevels] = useState(Object.fromEntries(settings.roles.map((r) => [r.key, r.levels])));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const fields = error?.fields ?? {};
  const setType = (i, patch) => setTypes(types.map((t, j) => (j === i ? { ...t, ...patch } : t)));
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api('/leave/settings', { method: 'PUT', body: { types: types.map((t) => ({ key: t.key, name: t.name, days: t.days === '' ? null : Number(t.days) })), levels } });
      onDone(r.changed.length ? 'Leave settings saved.' : 'Nothing changed.');
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal
      title="Leave settings"
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </>
      }
    >
      <h3 className="leave-set-h">Types of leave</h3>
      <p className="muted small">Days a year each person gets. Leave it empty for no limit.</p>
      <div className="leave-types">
        {types.map((t, i) => (
          <div key={t.key ?? `new-${i}`} className="leave-type-row">
            <input className="input" aria-label={`Type ${i + 1} name`} value={t.name} maxLength={40} onChange={(e) => setType(i, { name: e.target.value })} />
            <input className="input" type="number" min={0} max={365} aria-label={`${t.name || `Type ${i + 1}`} days a year`} placeholder="No limit" value={t.days} onChange={(e) => setType(i, { days: e.target.value })} />
            <span className="muted small">days</span>
            {types.length > 1 && <button type="button" className="btn sm ghost icon-only" aria-label={`Remove ${t.name || `type ${i + 1}`}`} onClick={() => setTypes(types.filter((_, j) => j !== i))}><Icon name="close" size={16} /></button>}
            {(fields[`types.${i}.name`] || fields[`types.${i}.days`]) && <span className="error">{fields[`types.${i}.name`] ?? fields[`types.${i}.days`]}</span>}
          </div>
        ))}
        {types.length < 10 && <button type="button" className="linklike week-add" onClick={() => setTypes([...types, { name: '', days: '' }])}><Icon name="plus" size={14} /> Add a type</button>}
      </div>
      <h3 className="leave-set-h mt-16">Who approves</h3>
      <div className="leave-levels">
        {settings.roles.filter((r) => r.assists).map((r) => (
          <label key={r.key} className="leave-level-row">
            <span>{r.name}</span>
            <select className="input" value={levels[r.key]} onChange={(e) => setLevels({ ...levels, [r.key]: Number(e.target.value) })} aria-label={`Who approves ${r.name}`}>
              <option value={1}>A manager</option>
              <option value={2}>The practitioner they assist, then a manager</option>
            </select>
          </label>
        ))}
      </div>
      <p className="muted small mt-8">Everyone else’s leave goes to a manager: anyone whose role has Clinic setup, staff and roles.</p>
      {error && !Object.keys(fields).length && <ErrorBox error={error} />}
    </Modal>
  );
}

export default function Leave() {
  const { api } = useClinic();
  const { data, error, reload } = useClinicData('/leave');
  const [dialog, setDialog] = useState(null);
  const [message, setMessage] = useState('');
  const [outside, setOutside] = useState([]);
  const [cancelError, setCancelError] = useState(null);
  const done = async (msg, list = []) => { setDialog(null); setMessage(msg); setOutside(list ?? []); await reload(); };
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const cancel = async (r) => {
    setCancelError(null);
    try {
      const res = await api(`/leave/${r.id}/cancel`, { method: 'POST' });
      await done(res.message);
    } catch (err) {
      setCancelError(err);
    }
  };
  const status = (r) => {
    const [tone, label] = STATUS[r.status] ?? ['muted', r.status];
    return <span className={`badge ${tone}`}>{r.status === 'pending' && r.waitingFor ? `Waiting · ${r.waitingFor}` : label}</span>;
  };

  return (
    <div className="page desk-page pk-page">
      <div className="page-head">
        <div>
          <h1>Leave</h1>
          <p className="sub">
            {data.toApprove.length ? `${plural(data.toApprove.length, 'request')} waiting for you · ` : ''}
            {data.balances.filter((b) => b.allowance != null).map((b) => `${b.name}: ${plural(b.left, 'day')} left`).join(' · ') || 'Apply for leave and follow your requests.'}
          </p>
        </div>
        <div className="head-actions">
          {data.settings && <button type="button" className="btn" onClick={() => setDialog({ kind: 'settings' })}>Leave settings</button>}
          <button type="button" className="btn primary" onClick={() => setDialog({ kind: 'apply' })}>Apply for leave</button>
        </div>
      </div>
      {message && <div className="alert success mb-12" role="status">{message}</div>}
      {outside.length > 0 && <OutsideList items={outside} title="Booked while they’re away: move or hand these to a colleague" />}

      {data.toApprove.length > 0 && (
        <section className="card desk-card mb-16" aria-labelledby="approve-title">
          <CardHead id="approve-title" icon="clipboardCheck" tone="amber" title="To approve"><span className="seg-count">{data.toApprove.length}</span></CardHead>
          <ul className="leave-list">
            {data.toApprove.map((r) => <ToApprove key={r.id} r={r} year={Number(data.today.slice(0, 4))} onDecide={(req, decision) => setDialog({ kind: 'decide', request: req, decision })} />)}
          </ul>
        </section>
      )}

      <section className="card desk-card mb-16" aria-labelledby="mine-title">
        <CardHead id="mine-title" icon="sunrise" title="My leave" />
        {[data.balances, data.balancesNext].filter(Boolean).map((list, i) => (
          <div key={list[0]?.year ?? i}>
            {data.balancesNext && <p className="muted small mt-8">{i ? `In ${list[0]?.year}` : `This year (${list[0]?.year})`}</p>}
            <div className="leave-balances">
              {list.map((b) => (
                <div key={b.key} className="leave-balance">
                  <b>{b.name}</b>
                  <span>{b.allowance == null ? `${b.taken} taken · no limit` : `${b.left} of ${b.allowance} days left`}{b.waiting ? ` · ${b.waiting} waiting` : ''}</span>
                </div>
              ))}
            </div>
          </div>
        ))}
        {cancelError && <div className="alert error mt-12" role="alert">{cancelError.message}</div>}
        {data.mine.length === 0 ? <Empty icon="calendar">No leave in the last 12 months or coming up.</Empty> : (
          <div className="mt-12">
            <ListTable className="compact">
              <thead><tr><th scope="col">Leave</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr></thead>
              <tbody>
                {data.mine.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <span className="nowrap">{fmtRange(r.startDate, r.endDate)}</span>
                      <span className="muted small block">{r.type?.name ?? 'Leave'}{r.days != null ? ` · ${plural(r.days, 'day')}` : ''}{r.note ? ` · ${r.note}` : ''}</span>
                    </td>
                    <td>
                      {status(r)}
                      {r.approvals.filter((a) => a.note).map((a) => <span key={a.at} className="muted small block">{a.name}: {a.note}</span>)}
                    </td>
                    <td className="act">{r.can.cancel && <button type="button" className="btn sm ghost danger-text" onClick={() => cancel(r)} aria-label={`Cancel leave ${fmtRange(r.startDate, r.endDate)}`}>Cancel</button>}</td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
          </div>
        )}
      </section>

      {data.offSoon && (
        <section className="card desk-card" aria-labelledby="off-title">
          <CardHead id="off-title" icon="users" tone="violet" title="Off in the next 30 days" />
          {data.offSoon.length === 0 ? <p className="muted">Nobody{data.settings ? '' : ' of those who assist you'} is off.</p> : (
            <ul className="leave-off">
              {data.offSoon.map((o) => (
                <li key={o.id}><b>{o.name}</b> {fmtRange(o.startDate, o.endDate)}{o.status === 'pending' && <span className="badge warn task-badge">Waiting</span>}</li>
              ))}
            </ul>
          )}
        </section>
      )}

      {dialog?.kind === 'apply' && <ApplyDialog page={data} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'decide' && <DecideDialog request={dialog.request} decision={dialog.decision} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'settings' && <SettingsDialog settings={data.settings} onClose={() => setDialog(null)} onDone={done} />}
    </div>
  );
}
