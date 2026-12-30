// Leave. On the HR page everyone has: my calendar, what is left, and (for a practitioner nurses assist) approving theirs.
// In the HR portal: the team's calendar, requests to decide with who else is off and the patients booked, a year's leave
// and balances, and the types.
import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Field, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import OutsideList from '../OutsideList.jsx';
import { dayText } from '../attendanceKit.jsx';
import { CalendarBar, ClearFilters, Legend, PeopleFilters, CountRow, PeopleGrid, PickFilter, WallCalendar, WhoCell, addDays, calendarAt, columnClass, daysFrom, peopleShown, periodText, useAddress } from '../calendarKit.jsx';
import { CardHead, Empty, ListTable, Person, Seg, Tiles, Toolbar } from '../pageKit.jsx';
import { Facts, PageHead, Said, plural, useAct } from '../ops/opsKit.jsx';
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
function ApplyDialog({ page, forOthers = false, person = '', from = '', onClose, onDone }) {
  const act = useAct();
  const f = useFields({ person, type: page.types[0]?.key ?? '', startDate: from, endDate: from, note: '' }, act);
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
      <ul className="hr-asks">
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
      {list.map((b) => {
        const used = b.allowance ? Math.min(100, ((b.taken + b.waiting) / b.allowance) * 100) : 0;
        return (
          <div key={b.key}>
            <span className="hr-bal-name">{b.name}</span>
            {b.allowance == null ? <span className="hr-bal-n"><b>{b.taken}</b> {b.taken === 1 ? 'day' : 'days'} taken</span> : <span className="hr-bal-n"><b>{b.left}</b> of {b.allowance} days left</span>}
            {b.allowance != null && <span className="hr-bar" aria-hidden="true"><span style={{ width: `${used}%` }} /></span>}
            <span className="muted small">{[b.allowance != null && `${b.taken} taken`, b.waiting > 0 && `${b.waiting} waiting`].filter(Boolean).join(' · ') || 'No limit'}</span>
          </div>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- the calendars
const LEAVE_TONES = ['leave', 'tone-4', 'tone-2', 'tone-3', 'tone-1', 'tone-6', 'tone-5'];
/** Each type of leave has its colour (one since removed: grey). Leave still waiting is striped. */
const toneOf = (types, r) => {
  const i = types.findIndex((t) => t.key === r.type?.key);
  return `${i < 0 ? 'own' : LEAVE_TONES[i % LEAVE_TONES.length]}${r.status === 'pending' ? ' is-waiting' : ''}`;
};
const typeOf = (r) => r.type?.name ?? 'Leave';
const words = (r) => `${typeOf(r)}, ${rangeText(r.startDate, r.endDate)}${r.status === 'pending' ? ', waiting' : ''}`;
/** The key to the colours, with the clinic's holidays in the period by name. */
const LeaveLegend = ({ types, holidays }) => <Legend items={[...types.map((t) => [toneOf(types, { type: t }), t.name.slice(0, 1).toUpperCase(), t.name]), ['leave is-waiting', '', 'Waiting for approval'], ...holidays.map((h) => ['holiday', 'H', `${h.name}, ${dayText(h.day)}`])]} />;
const queryOf = (address, extra = {}) => new URLSearchParams([...['view', 'date'].map((k) => [k, address.get(k)]), ...Object.entries(extra)].filter(([, v]) => v));

/** Everyone's leave: a row per person, each leave a bar over its days. Pressing a free day adds leave from there. */
function TeamCalendar({ l, address }) {
  const { data, error, reload } = useClinicData(`/leave/calendar?${queryOf(address)}`);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const cal = calendarAt(address, data.today);
  const status = ['approved', 'pending'].includes(address.get('status')) ? address.get('status') : '';
  const people = peopleShown(address, data.people);
  const leave = data.leave.filter((r) => (!status || r.status === status) && people.some((p) => p.id === r.person.id));
  const { view, from, to, today } = data;
  const show = (r) => l.setDialog({ kind: 'show', request: r });
  const pick = (id) => address.set({ person: address.get('person') === id ? '' : id });
  const onDay = (d) => address.set({ view: 'day', date: d === today ? '' : d });
  const closed = new Map(data.holidays.map((h) => [h.day, h.name]));
  const mayAdd = new Set(l.data.people.map((p) => p.id));
  const cells = (p) => {
    const own = leave.filter((r) => r.person.id === p.id);
    const out = [];
    for (let date = from; date <= to;) {
      const day = date;
      const r = own.find((x) => x.startDate <= day && x.endDate >= day);
      if (r) {
        const end = r.endDate > to ? to : r.endDate;
        const n = daysFrom(day, end).length;
        out.push(
          <td key={day} colSpan={n} className="hr-span">
            <button type="button" className={`hr-leave ${toneOf(data.types, r)}${r.startDate < from ? ' from-before' : ''}${r.endDate > to ? ' goes-on' : ''}`} title={words(r)} aria-label={`${p.name}: ${words(r)}`} onClick={() => show(r)}>
              {n > 3 || view === 'week' ? typeOf(r) : typeOf(r).slice(0, 1)}
            </button>
          </td>,
        );
        date = addDays(end, 1);
      } else {
        out.push(<td key={day} className={columnClass(day, { ...data, closed })}>{closed.has(day) && <span className="ac-mark holiday" title={closed.get(day)}>H</span>}{mayAdd.has(p.id) && !closed.has(day) && day >= today && <button type="button" className="hr-free" aria-label={`Add leave for ${p.name} from ${dayText(day)}`} onClick={() => l.setDialog({ kind: 'enter', person: p.id, start: day })}><Icon name="plus" size={14} /></button>}</td>);
        date = addDays(day, 1);
      }
    }
    return out;
  };
  const offOn = (d) => new Set(leave.filter((r) => r.startDate <= d && r.endDate >= d).map((r) => r.person.id)).size;
  return (
    <>
      <CalendarBar cal={cal}>
        <PeopleFilters address={address} people={data.people} names={['status']}>
          <PickFilter address={address} name="status" label="Status" all="Approved and waiting" options={[['approved', 'Approved'], ['pending', 'Waiting']]} />
        </PeopleFilters>
      </CalendarBar>
      <section className="card pk-list ac-card" aria-label="Leave calendar">
        {people.length === 0 ? <Empty icon="users">Nobody matches these filters.</Empty> : view === 'day' ? (
          leave.length === 0 ? <Empty icon="sunrise">{closed.has(from) ? `${closed.get(from)}: the clinic is closed.` : 'Nobody is off on this day.'}</Empty> : (
            <ListTable>
              <thead><tr><th>Name</th><th>Type</th><th>Days</th><th>Status</th></tr></thead>
              <tbody>{leave.map((r) => (
                <tr key={r.id}>
                  <td><Person name={r.person.name} sub={people.find((p) => p.id === r.person.id).role} /></td>
                  <td><button type="button" className="tk-title" onClick={() => show(r)}>{typeOf(r)}</button></td><td>{rangeText(r.startDate, r.endDate)}<span className="muted small block">{plural(r.days ?? 0, 'working day')}</span></td><td><Status r={r} /></td>
                </tr>
              ))}</tbody>
            </ListTable>
          )
        ) : (
          <>
          {leave.length === 0 && <p className="ck-none"><Icon name="sunrise" size={16} /> Nobody is off in {view === 'month' ? periodText(cal.period) : 'this week'}{to >= today ? '. Press a free day to add leave.' : '.'}</p>}
          <PeopleGrid label="Leave by person" className="hr-leaves" {...data} onDay={onDay}>
            {people.map((p) => (
              <tr key={p.id}><WhoCell p={p} onPick={pick} />{cells(p)}</tr>
            ))}
            {people.length > 1 && leave.length > 0 && <CountRow label="People off" days={daysFrom(from, to)} countOn={(d) => offOn(d) || null} classOf={(d) => columnClass(d, { ...data, closed })} />}
          </PeopleGrid>
          </>
        )}
        {view !== 'day' && <LeaveLegend {...data} />}
      </section>
    </>
  );
}

/** My own leave on a wall calendar. Pressing a day still to come asks for leave from there. */
function MyCalendar({ l }) {
  const address = useAddress();
  const { data, error, reload } = useClinicData(`/leave/calendar?${queryOf(address, { mine: '1' })}`);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const cal = calendarAt(address, data.today);
  const closed = new Map(data.holidays.map((h) => [h.day, h.name]));
  const cell = (date) => {
    const r = data.leave.find((x) => x.startDate <= date && x.endDate >= date);
    if (r) return { tone: toneOf(data.types, r), code: typeOf(r).slice(0, 1), text: typeOf(r), lines: [r.status === 'pending' ? 'Waiting' : 'Approved'], label: `${dayText(date)}, ${words(r)}`, onClick: () => l.setDialog({ kind: 'show', request: r }) };
    if (closed.has(date)) return { tone: 'holiday', code: 'H', text: closed.get(date) };
    if (data.off.includes(date)) return { tone: 'off', code: '–', text: 'Day off' };
    return date < data.today ? null : { label: `Apply for leave from ${dayText(date)}`, onClick: () => l.setDialog({ kind: 'apply', start: date }) };
  };
  return (
    <>
      <CalendarBar cal={cal} actions={<button type="button" className="btn primary" onClick={() => l.setDialog({ kind: 'apply' })}><Icon name="plus" size={15} /> Apply for leave</button>} />
      <section className="card pk-list ac-card" aria-label="My leave calendar">
        <WallCalendar {...data} cell={cell} />
        <LeaveLegend {...data} />
      </section>
    </>
  );
}

/** One leave: when, its status, and what this person can do with it. */
function ShowDialog({ request: r, l, onClose }) {
  return (
    <Modal title={r.person.me ? 'My leave' : `${r.person.name}’s leave`} onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Close</button>
        {r.can.cancel && <button type="button" className="btn danger" disabled={!!l.busy} onClick={() => l.cancel(r)}>Cancel leave</button>}
        {r.can.decide && <button type="button" className="btn" onClick={() => l.setDialog({ kind: 'decide', request: r, approve: false })}>Turn down</button>}
        {r.can.decide && <button type="button" className="btn primary" onClick={() => l.setDialog({ kind: 'decide', request: r, approve: true })}>Approve</button>}
      </>
    )}>
      <Facts rows={[['Type', typeOf(r)], ['Days', [rangeText(r.startDate, r.endDate), plural(r.days ?? 0, 'working day')]], ['Status', <Status key="s" r={r} />], ['Note', r.note]]} />
    </Modal>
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
  const cancel = async (r) => { const x = await act.run(r.id, `/leave/${r.id}/cancel`); if (x) done(x.message); else setDialog(null); };
  const parts = data && (
    <>
      <Said act={act} />
      {outside.length > 0 && <OutsideList items={outside} title="Booked while they’re away: move or hand these to a colleague" />}
      <ToApprove page={data} onDecide={(request, approve) => setDialog({ kind: 'decide', request, approve })} />
      {['apply', 'enter'].includes(dialog?.kind) && <ApplyDialog page={data} forOthers={dialog.kind === 'enter'} person={dialog.person} from={dialog.start} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'show' && <ShowDialog request={dialog.request} l={{ setDialog, cancel, busy: act.busy }} onClose={() => setDialog(null)} />}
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
      <Balances list={data.balances} />
      {data.balancesNext && <><h2 className="hr-h3 mt-16">Next year</h2><Balances list={data.balancesNext} /></>}
      <div className="mt-16"><MyCalendar key={l.version} l={l} /></div>
      <section className="card pk-list mt-16" aria-labelledby="mine-title">
        <div className="ac-head"><h2 id="mine-title">My leave</h2></div>
        {data.mine.length === 0 ? <Empty icon="sunrise">No leave yet.</Empty> : (
          <ListTable>
            <thead><tr><th>Days</th><th>Type</th><th>Status</th><th><span className="sr-only">Cancel</span></th></tr></thead>
            <tbody>
              {data.mine.map((r) => (
                <tr key={r.id}>
                  <td><b>{rangeText(r.startDate, r.endDate)}</b><span className="muted small block">{plural(r.days ?? 0, 'day')}</span></td>
                  <td>{typeOf(r)}{r.note && <span className="muted small block">{r.note}</span>}</td>
                  <td><Status r={r} /></td>
                  <td className="act"><CancelButton r={r} l={l} /></td>
                </tr>
              ))}
            </tbody>
          </ListTable>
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

/** A year's leave as a list, or what everyone has left. */
function YearList({ l, address, balances }) {
  const { get, set } = address;
  const { data, error, reload } = useClinicData(`/leave/history?${new URLSearchParams({ year: get('year'), status: balances ? '' : get('status'), person: get('person') })}`);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <>
      <Toolbar>
        <select className="input op-sel" aria-label="Year" value={data.year} onChange={(e) => set({ year: e.target.value })}>{[1, 0, -1, -2, -3].map((n) => <option key={n}>{data.thisYear + n}</option>)}</select>
        <PickFilter address={address} name="person" label="Staff member" all="Everyone" options={data.people.map((p) => [p.id, p.name])} />
        {!balances && <PickFilter address={address} name="status" label="Status" all="Any status" options={Object.entries(LABEL)} />}
        <ClearFilters address={address} names={balances ? ['person'] : ['person', 'status']} />
      </Toolbar>
      <section className="card pk-list" aria-label={balances ? 'Balances' : 'Leave'}>
        {balances ? (
          <ListTable className="hr-left">
            <thead><tr><th>Name</th>{data.balances[0]?.types.map((t) => <th key={t.key}>{t.name}</th>)}</tr></thead>
            <tbody>{data.balances.map((p) => <tr key={p.id}><td><Person name={p.name} /></td>{p.types.map((t) => <td key={t.key}>{t.allowance == null ? `${t.taken} taken` : `${t.left} of ${t.allowance} left`}{t.waiting > 0 && <span className="muted small block">{t.waiting} waiting</span>}</td>)}</tr>)}</tbody>
          </ListTable>
        ) : data.rows.length === 0 ? <Empty icon="calendar">No leave matches.</Empty> : (
          <ListTable>
            <thead><tr><th>Name</th><th>Days</th><th>Type</th><th>Status</th><th><span className="sr-only">Cancel</span></th></tr></thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id}>
                  <td><Person name={r.person.name} /></td>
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

/** Who is away now and next, what waits for a decision, and the next day the clinic is closed. */
function Figures({ data }) {
  const { to } = useClinic();
  const approved = (data.offSoon ?? []).filter((o) => o.status === 'approved');
  const now = approved.filter((o) => o.startDate <= data.today);
  const next = approved.filter((o) => o.startDate > data.today);
  const names = (list) => (list.length > 2 ? `${list[0].name} and ${list.length - 1} more` : list.map((o) => o.name).join(', '));
  const h = data.nextHoliday;
  return (
    <Tiles className="hr-tiles" items={[
      { label: 'Off today', value: now.length, sub: now.length ? names(now) : 'Nobody', icon: 'sunrise', tone: 'violet', to: to('hr/leave?view=day') },
      { label: 'To approve', value: data.toApprove.length, sub: data.toApprove.length ? names(data.toApprove.map((r) => r.person)) : 'Nothing waiting', icon: 'clipboardCheck', tone: 'amber' },
      { label: 'Next 30 days', value: next.length, sub: next.length ? `${next[0].name}, from ${dayText(next[0].startDate)}` : 'No leave planned', icon: 'calendar', tone: 'blue', to: next.length ? to(`hr/leave?date=${next[0].startDate}`) : undefined },
      { label: 'Next holiday', value: h ? dayText(h.day) : 'None', sub: h ? h.name : 'No holidays entered', icon: 'building', tone: 'teal' },
    ]} />
  );
}

export default function HrLeave() {
  return <HrGate need={['hr.leave']}><LeavePage /></HrGate>;
}
function LeavePage() {
  const l = useLeave();
  const address = useAddress();
  const shown = ['list', 'balances'].includes(address.get('show')) ? address.get('show') : 'calendar';
  if (l.error) return <div className="page"><ErrorBox error={l.error} onRetry={l.reload} /></div>;
  if (!l.data) return <Loading />;
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Leave">
        <button type="button" className="btn" onClick={() => l.setDialog({ kind: 'settings' })}><Icon name="sliders" size={15} /> Leave settings</button>
        <button type="button" className="btn primary" onClick={() => l.setDialog({ kind: 'enter' })}><Icon name="plus" size={15} /> Add leave</button>
      </PageHead>
      <Figures data={l.data} />
      {l.parts}
      <div className="mb-16"><Seg label="Show" options={[['calendar', 'Calendar'], ['list', 'List'], ['balances', 'Balances']]} value={shown} onChange={(k) => address.set({ show: k === 'calendar' ? '' : k, status: '' })} /></div>
      {shown === 'calendar' ? <TeamCalendar key={l.version} l={l} address={address} /> : <YearList key={l.version} l={l} address={address} balances={shown === 'balances'} />}
    </div>
  );
}
