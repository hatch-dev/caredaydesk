// Leave. In My HR: apply, follow my requests and what is left, and (for a practitioner nurses assist) approve theirs. In the
// HR portal: decide requests with who else is off and the patients booked, everyone's leave by year, and the types.
import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Field, Loading } from '../../components/ui.jsx';
import { useClinicData } from '../session.jsx';
import OutsideList from '../OutsideList.jsx';
import { CardHead, Empty, ListTable, Seg, Toolbar } from '../pageKit.jsx';
import { PageHead, Said, plural, useAct, useFilter } from '../ops/opsKit.jsx';
import { FormModal, HrGate, nameOptions, rangeText, useFields } from './hrKit.jsx';

const TONE = { pending: 'warn', approved: 'ok', rejected: 'danger', cancelled: 'muted' };
const LABEL = { pending: 'Waiting', approved: 'Approved', rejected: 'Turned down', cancelled: 'Cancelled' };
const Status = ({ r }) => (
  <>
    <span className={`badge ${TONE[r.status]}`}>{LABEL[r.status]}</span>
    {r.status === 'pending' && r.waitingFor && <span className="muted small block">for {r.waitingFor}</span>}
    {r.approvals.filter((a) => a.note).map((a) => <span key={a.at} className="muted small block">{a.name}: {a.note}</span>)}
  </>
);

/** Apply for my own leave, or (`forOthers`) enter it for someone, e.g. who called in sick. */
function ApplyDialog({ page, forOthers = false, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ person: '', type: page.types[0]?.key ?? '', startDate: '', endDate: '', note: '' }, act);
  const { v } = f;
  // Allowances are per year: the days left shown are for the year the leave starts in.
  const year = v.startDate ? Number(v.startDate.slice(0, 4)) : page.balances[0]?.year;
  const shown = forOthers ? null : year === page.balances[0]?.year ? page.balances : year === page.balancesNext?.[0]?.year ? page.balancesNext : null;
  const start = (e) => { const d = e.target.value; f.setV((o) => ({ ...o, startDate: d, endDate: !o.endDate || o.endDate < d ? d : o.endDate })); act.setErrors({}); };
  const send = async () => { const r = await act.run('apply', '/leave', { ...v, person: forOthers ? v.person || 'none' : undefined }); if (r) onDone(r.message); };
  return (
    <FormModal title={forOthers ? 'Add leave for someone' : 'Apply for leave'} act={act} button={forOthers || page.ownerNoApproval ? 'Add leave' : 'Send request'} onSubmit={send} onClose={onClose}>
      <div className="form-grid">
        {forOthers && f.select('person', 'Who', nameOptions(page.people), { empty: 'Choose…', className: 'full' })}
        {f.select('type', 'Type', page.types.map((t) => {
          const left = shown?.find((b) => b.key === t.key)?.left;
          return [t.key, `${t.name}${left != null ? ` · ${plural(left, 'day')} left` : ''}`];
        }), { className: 'full' })}
        {f.input('startDate', 'First day', { type: 'date', min: forOthers ? undefined : page.today, onChange: start })}
        {f.input('endDate', 'Last day', { type: 'date', min: v.startDate || undefined })}
        {f.input('note', 'Note (optional)', { maxLength: 300, className: 'full' })}
      </div>
      <p className="muted small mt-8">{forOthers ? 'It counts straight away. Only the days they work count.' : page.ownerNoApproval ? 'As the owner, your leave is added straight away.' : 'Only the days you work count.'}</p>
    </FormModal>
  );
}

function DecideDialog({ request: r, approve, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ note: '' }, act);
  const go = async () => { const x = await act.run('go', `/leave/${r.id}/${approve ? 'approve' : 'reject'}`, f.v); if (x) onDone(x.message, x.outside); };
  return (
    <FormModal title={approve ? 'Approve leave' : 'Turn down leave'} act={act} button={approve ? 'Approve' : 'Turn down'} onSubmit={go} onClose={onClose}>
      <p className="mb-12"><b>{r.person.name}</b> · {r.type?.name ?? 'Leave'} · {rangeText(r.startDate, r.endDate)} ({plural(r.days ?? 0, 'working day')})</p>
      {f.input('note', approve ? 'Note (optional)' : 'Why', { maxLength: 300 })}
    </FormModal>
  );
}

/** Requests waiting for me, with what to check first. */
function ToApprove({ page, onDecide }) {
  if (!page.toApprove.length) return null;
  return (
    <section className="card desk-card mb-16" aria-labelledby="approve-title">
      <CardHead id="approve-title" icon="clipboardCheck" tone="amber" title="To approve"><span className="seg-count">{page.toApprove.length}</span></CardHead>
      <ul className="hr-rows">
        {page.toApprove.map((r) => {
          const c = r.checks;
          return (
            <li key={r.id} className="hr-ask">
              <div>
                <p><b>{r.person.name}</b> · {r.type?.name ?? 'Leave'}</p>
                <p>{rangeText(r.startDate, r.endDate)} · {plural(r.days ?? 0, 'working day')}</p>
                {r.note && <p className="muted small">“{r.note}”</p>}
                {r.approvals.filter((a) => a.decision === 'approved').map((a) => <p key={a.at} className="muted small">Approved by {a.name}{a.note ? `: ${a.note}` : ''}</p>)}
                <ul className="hr-checks">
                  <li className={c.alsoOff.length ? 'warn' : ''}>{c.alsoOff.length ? `Also off: ${c.alsoOff.map((o) => `${o.name} (${rangeText(o.startDate, o.endDate)}${o.status === 'pending' ? ', waiting' : ''})`).join('; ')}` : 'Nobody else is off'}</li>
                  {r.person.practitioner && <li className={c.booked.count ? 'warn' : ''}>{c.booked.count ? `${plural(c.booked.count, 'patient')} booked: ${c.booked.first.map((b) => `${b.when} ${b.patient}`).join(', ')}${c.booked.count > c.booked.first.length ? ', …' : ''}` : 'No patients booked'}</li>}
                  {c.balance?.allowance != null && <li className={c.balance.left < 0 ? 'warn' : ''}>{plural(Math.max(c.balance.left, 0), 'day')} of {c.balance.allowance} left after this</li>}
                </ul>
              </div>
              <div className="hr-ask-do">
                <button type="button" className="btn sm" onClick={() => onDecide(r, false)} aria-label={`Turn down ${r.person.name}’s leave`}>Turn down</button>
                <button type="button" className="btn sm primary" onClick={() => onDecide(r, true)} aria-label={`Approve ${r.person.name}’s leave`}>Approve</button>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function Balances({ list }) {
  return (
    <div className="hr-balances">
      {list.map((b) => (
        <div key={b.key}>
          <b>{b.name}</b>
          <span>{b.allowance == null ? `${b.taken} taken` : `${b.left} of ${b.allowance} days left`}{b.waiting ? ` · ${b.waiting} waiting` : ''}</span>
        </div>
      ))}
    </div>
  );
}

function SettingsDialog({ settings, onClose, onDone }) {
  const act = useAct();
  const [types, setTypes] = useState(settings.types.map((t) => ({ ...t, days: t.days ?? '' })));
  const [levels, setLevels] = useState(Object.fromEntries(settings.roles.map((r) => [r.key, r.levels])));
  const setType = (i, patch) => { setTypes(types.map((t, j) => (j === i ? { ...t, ...patch } : t))); act.setErrors({}); };
  const save = async () => {
    const r = await act.run('save', '/leave/settings', { types: types.map((t) => ({ key: t.key, name: t.name, days: t.days === '' ? null : Number(t.days), paid: t.paid })), levels }, { method: 'PUT' });
    if (r) onDone('Leave settings saved.');
  };
  return (
    <FormModal title="Leave settings" wide act={act} button="Save" onSubmit={save} onClose={onClose}>
      <h3 className="hr-h3">Types of leave</h3>
      <p className="muted small">Days a year for each person. Leave it empty for no limit.</p>
      <div className="hr-lines mt-8">
        {types.map((t, i) => (
          <div key={t.key ?? `new-${i}`} className="hr-line">
            <input className="input grow" aria-label={`Type ${i + 1} name`} placeholder="Name" value={t.name} maxLength={40} onChange={(e) => setType(i, { name: e.target.value })} />
            <input className="input narrow" type="number" min={0} max={365} aria-label={`${t.name || `Type ${i + 1}`} days a year`} placeholder="No limit" value={t.days} onChange={(e) => setType(i, { days: e.target.value })} />
            <select className="input narrow" aria-label={`${t.name || `Type ${i + 1}`} pay`} value={t.paid ? 'yes' : 'no'} onChange={(e) => setType(i, { paid: e.target.value === 'yes' })}><option value="yes">Paid</option><option value="no">Unpaid</option></select>
            {types.length > 1 && <button type="button" className="btn sm ghost icon-only" aria-label={`Remove ${t.name || `type ${i + 1}`}`} onClick={() => setTypes(types.filter((_, j) => j !== i))}><Icon name="close" size={16} /></button>}
            {(act.errors[`types.${i}.name`] ?? act.errors[`types.${i}.days`]) && <span className="error">{act.errors[`types.${i}.name`] ?? act.errors[`types.${i}.days`]}</span>}
          </div>
        ))}
        {types.length < 10 && <button type="button" className="linklike week-add" onClick={() => setTypes([...types, { name: '', days: '', paid: true }])}><Icon name="plus" size={14} /> Add a type</button>}
      </div>
      {settings.roles.filter((r) => r.assists).map((r) => (
        <Field key={r.key} className="mt-16" label={`Who approves ${r.name}`} htmlFor={`lv-${r.key}`}>
          <select id={`lv-${r.key}`} className="input" value={levels[r.key]} onChange={(e) => setLevels({ ...levels, [r.key]: Number(e.target.value) })}>
            <option value={1}>Whoever approves leave</option>
            <option value={2}>The practitioner they assist first, then whoever approves leave</option>
          </select>
        </Field>
      ))}
    </FormModal>
  );
}

/** The parts both pages share: the message, bookings to move, and the dialogs. */
function useLeave() {
  const { data, error, reload } = useClinicData('/leave');
  const [dialog, setDialog] = useState(null);
  const [outside, setOutside] = useState([]);
  const [version, setVersion] = useState(0);
  const act = useAct();
  const done = async (message, list = []) => { setDialog(null); setOutside(list ?? []); await reload(); setVersion((n) => n + 1); act.setNotice(message); };
  const cancel = async (r) => { const x = await act.run(r.id, `/leave/${r.id}/cancel`); if (x) done(x.message); };
  const parts = data && (
    <>
      <Said act={act} />
      {outside.length > 0 && <OutsideList items={outside} title="Booked while they’re away: move or hand these to a colleague" />}
      <ToApprove page={data} onDecide={(request, approve) => setDialog({ kind: 'decide', request, approve })} />
      {['apply', 'enter'].includes(dialog?.kind) && <ApplyDialog page={data} forOthers={dialog.kind === 'enter'} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'decide' && <DecideDialog {...dialog} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'settings' && <SettingsDialog settings={data.settings} onClose={() => setDialog(null)} onDone={done} />}
    </>
  );
  return { data, error, reload, setDialog, parts, cancel, version, busy: act.busy };
}
const CancelButton = ({ r, l }) => (r.can.cancel ? <button type="button" className="btn sm" disabled={!!l.busy} onClick={() => l.cancel(r)} aria-label={`Cancel ${r.person.me ? '' : `${r.person.name}’s `}leave ${rangeText(r.startDate, r.endDate)}`}>Cancel</button> : null);

export function MyLeave() {
  const l = useLeave();
  const { data } = l;
  if (l.error) return <ErrorBox error={l.error} onRetry={l.reload} />;
  if (!data) return <Loading />;
  return (
    <>
      {l.parts}
      <section className="card desk-card" aria-labelledby="mine-title">
        <CardHead id="mine-title" icon="calendar" title="My leave"><button type="button" className="btn primary ml-auto" onClick={() => l.setDialog({ kind: 'apply' })}>Apply for leave</button></CardHead>
        <Balances list={data.balances} />
        {data.balancesNext && <><p className="muted small mt-12">Next year</p><Balances list={data.balancesNext} /></>}
        {data.mine.length === 0 ? <Empty icon="calendar">No leave yet.</Empty> : (
          <div className="mt-16">
            <ListTable>
              <thead><tr><th>Days</th><th>Type</th><th>Status</th><th><span className="sr-only">Cancel</span></th></tr></thead>
              <tbody>
                {data.mine.map((r) => (
                  <tr key={r.id}>
                    <td><b>{rangeText(r.startDate, r.endDate)}</b><span className="muted small block">{plural(r.days ?? 0, 'day')}</span></td>
                    <td>{r.type?.name ?? 'Leave'}{r.note && <span className="muted small block">{r.note}</span>}</td>
                    <td><Status r={r} /></td>
                    <td className="act"><CancelButton r={r} l={l} /></td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
          </div>
        )}
      </section>
      {data.offSoon && !data.settings && (
        <section className="card desk-card mt-16" aria-labelledby="off-title">
          <CardHead id="off-title" icon="users" tone="violet" title="Off in the next 30 days" />
          {data.offSoon.length === 0 ? <p className="muted">Nobody who assists you is off.</p> : <ul className="hr-rows">{data.offSoon.map((o) => <li key={o.id}><b>{o.name}</b> · {rangeText(o.startDate, o.endDate)}{o.status === 'pending' && ' · waiting'}</li>)}</ul>}
        </section>
      )}
    </>
  );
}

function Everyone({ l }) {
  const [tab, setTab] = useFilter('show', 'requests');
  const [status, setStatus] = useFilter('status', '');
  const [person, setPerson] = useFilter('person', '');
  const [year, setYear] = useFilter('year', '');
  const { data, error, reload } = useClinicData(`/leave/history?${new URLSearchParams({ year, status, person })}`);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <>
      <Toolbar>
        <Seg label="Show" options={[['requests', 'Leave'], ['balances', 'Balances']]} value={tab} onChange={setTab} />
        <select className="input op-sel" aria-label="Year" value={data.year} onChange={(e) => setYear(e.target.value)}>{[1, 0, -1, -2, -3].map((n) => <option key={n}>{data.thisYear + n}</option>)}</select>
        <select className="input op-sel" aria-label="Person" value={person} onChange={(e) => setPerson(e.target.value)}><option value="">Everyone</option>{data.people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        {tab === 'requests' && <select className="input op-sel" aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option>{Object.entries(LABEL).map(([k, x]) => <option key={k} value={k}>{x}</option>)}</select>}
      </Toolbar>
      <section className="card pk-list" aria-label={tab === 'requests' ? 'Leave' : 'Balances'}>
        {tab === 'balances' ? (
          <ListTable>
            <thead><tr><th>Name</th>{data.balances[0]?.types.map((t) => <th key={t.key}>{t.name}</th>)}</tr></thead>
            <tbody>{data.balances.map((p) => <tr key={p.id}><td><b>{p.name}</b></td>{p.types.map((t) => <td key={t.key}>{t.allowance == null ? `${t.taken} taken` : `${t.left} of ${t.allowance} left`}{t.waiting > 0 && <span className="muted small block">{t.waiting} waiting</span>}</td>)}</tr>)}</tbody>
          </ListTable>
        ) : data.rows.length === 0 ? <Empty icon="calendar">No leave matches.</Empty> : (
          <ListTable>
            <thead><tr><th>Name</th><th>Days</th><th>Type</th><th>Status</th><th><span className="sr-only">Cancel</span></th></tr></thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id}>
                  <td><b>{r.person.name}</b></td>
                  <td><span className="nowrap">{rangeText(r.startDate, r.endDate)}</span><span className="muted small block">{plural(r.days ?? 0, 'day')}</span></td>
                  <td>{r.type?.name ?? 'Leave'}{r.note && <span className="muted small block">{r.note}</span>}</td>
                  <td><Status r={r} /></td>
                  <td className="act"><CancelButton r={r} l={l} /></td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        )}
      </section>
    </>
  );
}

export default function HrLeave() {
  return <HrGate need={['hr.leave']}><LeavePage /></HrGate>;
}
function LeavePage() {
  const l = useLeave();
  if (l.error) return <div className="page"><ErrorBox error={l.error} onRetry={l.reload} /></div>;
  if (!l.data) return <Loading />;
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Leave">
        <button type="button" className="btn" onClick={() => l.setDialog({ kind: 'settings' })}>Leave settings</button>
        <button type="button" className="btn primary" onClick={() => l.setDialog({ kind: 'enter' })}><Icon name="plus" size={15} /> Add leave</button>
      </PageHead>
      {l.parts}
      <Everyone key={l.version} l={l} />
    </div>
  );
}
