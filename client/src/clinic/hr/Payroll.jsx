// Payroll: salaries, one pay run a month (worked out, approved, paid) and payslips. Their own HR page shows each person theirs.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { Checkbox, ErrorBox, Field, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { CardHead, Empty, ListTable, Person, Seg, Tiles } from '../pageKit.jsx';
import { fmtMinutes } from '../WeekEditor.jsx';
import { Ask, Facts, PageHead, Said, plural, shortDay, useAct, useFilter, useMoney } from '../ops/opsKit.jsx';
import { csvCell } from '../../format.js';
import { Confirm, FormModal, HrGate, saveCsv, useFields } from './hrKit.jsx';

const TONE = { draft: 'muted', submitted: 'warn', approved: 'info', paid: 'ok' };
const monthName = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const shift = (m, n) => { const [y, x] = m.split('-').map(Number); return new Date(Date.UTC(y, x - 1 + n, 1)).toISOString().slice(0, 7); };
const partText = (p, money) => (p.unit === 'percent' ? `${p.value}%` : money(p.value));

/** Lines of a name and an amount to add to. */
function Lines({ list, setList, errors, prefix, blank, add, children }) {
  return (
    <div className="hr-lines">
      {list.map((x, i) => (
        <div key={i} className="hr-line">
          <input className="input grow" aria-label={`Line ${i + 1} name`} placeholder="Name" maxLength={60} value={x.name} onChange={(e) => setList(list.map((o, j) => (j === i ? { ...o, name: e.target.value } : o)))} />
          {children(x, (patch) => setList(list.map((o, j) => (j === i ? { ...o, ...patch } : o))), i)}
          <button type="button" className="btn sm ghost icon-only" aria-label={`Remove line ${i + 1}`} onClick={() => setList(list.filter((_, j) => j !== i))}><Icon name="close" size={16} /></button>
          {errors[`${prefix}.${i}`] && <span className="error">{errors[`${prefix}.${i}`]}</span>}
        </div>
      ))}
      <button type="button" className="linklike week-add" onClick={() => setList([...list, blank])}><Icon name="plus" size={14} /> {add}</button>
    </div>
  );
}

function SalaryDialog({ person, salary, month, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ month, basic: salary?.basic ?? '', overtimeTimes: salary ? salary.overtimeTimes : '' }, act);
  const [parts, setParts] = useState(salary?.parts ?? []);
  const save = async () => { if (await act.run('save', `/hr/salaries/${person.id}`, { ...f.v, parts })) onDone(`${person.name}’s salary is set from ${monthName(f.v.month)}.`); };
  return (
    <FormModal title={`Salary of ${person.name}`} wide act={act} button="Save salary" onSubmit={save} onClose={onClose}>
      <div className="form-grid three">
        {f.select('month', 'From', Array.from({ length: 16 }, (_, i) => shift(month, 3 - i)).map((m) => [m, monthName(m)]))}
        {f.input('basic', 'Basic pay a month', { inputMode: 'decimal' })}
        {f.select('overtimeTimes', 'Overtime pay', [['1', 'Same as usual pay'], ['1.25', '1.25 times'], ['1.5', '1.5 times'], ['2', '2 times'], ...(salary && ![0, 1, 1.25, 1.5, 2].includes(salary.overtimeTimes) ? [[String(salary.overtimeTimes), `${salary.overtimeTimes} times`]] : [])], { empty: 'Not paid' })}
      </div>
      <h3 className="hr-h3 mt-16">Allowances and deductions</h3>
      <Lines list={parts} setList={(l) => { setParts(l); act.setErrors({}); }} errors={act.errors} prefix="parts" blank={{ name: '', kind: 'allowance', unit: 'amount', value: '' }} add="Add a line">
        {(x, set, i) => (
          <>
            <select className="input narrow" aria-label={`Line ${i + 1} kind`} value={x.kind} onChange={(e) => set({ kind: e.target.value })}><option value="allowance">Added</option><option value="deduction">Taken off</option></select>
            <input className="input narrow" inputMode="decimal" aria-label={`Line ${i + 1} amount`} placeholder="0" value={x.value} onChange={(e) => set({ value: e.target.value })} />
            <select className="input narrow" aria-label={`Line ${i + 1} unit`} value={x.unit} onChange={(e) => set({ unit: e.target.value })}><option value="amount">a month</option><option value="percent">% of basic</option></select>
          </>
        )}
      </Lines>
      <p className="muted small mt-8">Taxes aren’t worked out for you: add them as a line taken off.</p>
    </FormModal>
  );
}

/** On an employee's record: the salary now and the earlier ones. */
export function SalaryCard({ id }) {
  const money = useMoney();
  const { data, error, reload } = useClinicData(`/hr/salaries/${id}`);
  const [edit, setEdit] = useState(false);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return null;
  const now = data.salaries.find((s) => s.month <= data.month) ?? data.salaries[0];
  return (
    <section className="card desk-card" aria-labelledby="sal-title">
      <CardHead id="sal-title" icon="cash" tone="teal" title="Salary">{data.canEdit && <button type="button" className="btn sm ml-auto" onClick={() => setEdit(true)}>{now ? 'Change' : 'Set salary'}</button>}</CardHead>
      {!now ? <p className="muted">Not set yet.</p> : (
        <Facts rows={[
          ['Basic pay', money(now.basic)], ...now.parts.map((p) => [p.name, `${p.kind === 'deduction' ? '− ' : ''}${partText(p, money)}`]), ['Overtime', now.overtimeTimes ? `${now.overtimeTimes} times the hourly pay` : 'Not paid'],
          ['Net a month', <b key="n">{money(now.net)}</b>], ['From', monthName(now.month)],
        ]} />
      )}
      {data.salaries.length > 1 && <><h3 className="hr-h3 mt-16">All salaries</h3><ul className="hr-rows">{data.salaries.map((s) => <li key={s.id} className="hr-row"><span>From {monthName(s.month)}</span><span>{money(s.net)}</span></li>)}</ul></>}
      {edit && <SalaryDialog person={data.person} salary={now} month={data.month} onClose={() => setEdit(false)} onDone={() => { setEdit(false); reload({ background: true }); }} />}
    </section>
  );
}

function StartDialog({ data, onClose }) {
  const { to } = useClinic();
  const go = useNavigate();
  const act = useAct();
  const taken = new Set(data.runs.map((r) => r.month));
  const free = Array.from({ length: 13 }, (_, i) => shift(data.month, -i)).filter((m) => !taken.has(m));
  // Usually the month that just ended.
  const f = useFields({ month: free.find((m) => m < data.month) ?? free[0] ?? '' }, act);
  return (
    <FormModal title="Start payroll" act={act} button="Start" onSubmit={async () => { const r = await act.run('start', '/hr/payroll', f.v); if (r) go(to(`hr/payroll/${r.id}`)); }} onClose={onClose}>
      {f.select('month', 'Month', free.map((m) => [m, monthName(m)]))}
      <p className="muted small mt-8">Everyone with a salary gets a payslip, worked out from their leave and attendance. You can still change it before it is approved.</p>
    </FormModal>
  );
}

export default function HrPayroll() {
  return <HrGate need={['hr.payroll']}><PayrollPage /></HrGate>;
}
function PayrollPage() {
  const { to } = useClinic();
  const money = useMoney();
  const [tab, setTab] = useFilter('tab', 'runs');
  const { data, error, reload } = useClinicData('/hr/payroll');
  const [dialog, setDialog] = useState(null);
  const act = useAct();
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const none = data.people.filter((p) => !p.salary && !p.next).length;
  const paid = data.people.filter((p) => p.salary);
  const sum = (k) => paid.reduce((n, p) => n + p.salary[k], 0);
  const last = data.runs.find((r) => r.status === 'paid');
  const open = data.runs.find((r) => r.status !== 'paid');
  return (
    <div className="page desk-page pk-page">
      <PageHead title="Payroll"><button type="button" className="btn primary" disabled={none === data.people.length} onClick={() => setDialog('start')}><Icon name="plus" size={15} /> Start payroll</button></PageHead>
      <Said act={act} />
      <Tiles className="hr-tiles" items={[
        { label: 'Salaries a month', value: money(sum('net')), sub: `${plural(paid.length, 'person', 'people')}, after deductions`, icon: 'users' },
        open && { label: `${open.name}`, value: money(open.net), sub: open.statusLabel, icon: 'clock', tone: 'amber', to: to(`hr/payroll/${open.id}`) },
        last && { label: 'Last paid', value: money(last.net), sub: `${last.name}, on ${shortDay(last.paidOn)}`, icon: 'cash', tone: 'teal', to: to(`hr/payroll/${last.id}`) },
      ].filter(Boolean)} />
      <div className="mb-16"><Seg label="Payroll" options={[['runs', 'Months'], ['salaries', 'Salaries', none || null]]} value={tab} onChange={setTab} /></div>
      {tab === 'runs' ? (
        <section className="card pk-list" aria-label="Months">
          {data.runs.length === 0 ? <Empty icon="cash">{none === data.people.length ? 'Set salaries first, then start the first month.' : 'No payroll yet.'}</Empty> : (
            <ListTable className="hr-short">
              <thead><tr><th>Month</th><th className="num">People</th><th className="num">Gross</th><th className="num">Deductions</th><th className="num">Net pay</th><th>Status</th></tr></thead>
              <tbody>{data.runs.map((r) => <tr key={r.id}><td><Link to={to(`hr/payroll/${r.id}`)}><b>{r.name}</b></Link></td><td className="num">{r.people}</td><td className="num">{money(r.gross)}</td><td className="num">{money(r.less)}</td><td className="num"><b>{money(r.net)}</b></td><td><span className={`badge ${TONE[r.status]}`}>{r.statusLabel}</span>{r.paidOn && <span className="muted small block">{shortDay(r.paidOn)}</span>}</td></tr>)}</tbody>
            </ListTable>
          )}
        </section>
      ) : (
        <section className="card pk-list" aria-label="Salaries">
          <ListTable className="hr-short">
            <thead><tr><th>Name</th><th className="num">Basic</th><th className="num">With allowances</th><th className="num">Net a month</th><th><span className="sr-only">Change</span></th></tr></thead>
            <tbody>
              {data.people.map((p) => (
                <tr key={p.id}>
                  <td><Person name={p.name} to={to(`hr/people/${p.id}`)} sub={p.job} /></td>
                  <td className="num">{p.salary && money(p.salary.basic)}</td><td className="num">{p.salary && money(p.salary.gross)}</td>
                  <td className="num">{p.salary ? <b>{money(p.salary.net)}</b> : !p.next && <span className="badge warn">Not set</span>}{p.next && <span className="muted small block">{money(p.next.net)} from {monthName(p.next.month)}</span>}</td>
                  <td className="num">{p.canEdit && <button type="button" className="btn sm" onClick={() => setDialog({ person: p })} aria-label={`${p.salary ? 'Change' : 'Set'} ${p.name}’s salary`}>{p.salary ? 'Change' : 'Set'}</button>}</td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        </section>
      )}
      {dialog === 'start' && <StartDialog data={data} onClose={() => setDialog(null)} />}
      {dialog?.person && <SalaryDialog person={dialog.person} salary={dialog.person.next ?? dialog.person.salary} month={data.month} onClose={() => setDialog(null)} onDone={async (m) => { setDialog(null); await reload({ background: true }); act.setNotice(m); }} />}
    </div>
  );
}

// ---------------------------------------------------------------- one month
function SlipDialog({ slip, attendance, onClose, onDone }) {
  const act = useAct();
  const [extras, setExtras] = useState(slip.extras.map((x) => ({ ...x })));
  const [hours, setHours] = useState(slip.overtimeSet == null ? '' : String(slip.overtimeSet / 60));
  const save = async () => { if (await act.run('save', `/hr/payslips/${slip.id}`, { extras, overtimeMinutes: hours.trim() === '' ? null : Math.round(Number(hours.replace(',', '.')) * 60) }, { method: 'PUT' })) onDone(`${slip.name}’s payslip is changed.`); };
  return (
    <FormModal title={`Payslip of ${slip.name}`} wide act={act} button="Save" onSubmit={save} onClose={onClose}>
      <h3 className="hr-h3">Only this month</h3>
      <p className="muted small mb-12">A bonus, an advance to take off (start with a minus) or anything else once.</p>
      <Lines list={extras} setList={(l) => { setExtras(l); act.setErrors({}); }} errors={act.errors} prefix="extras" blank={{ name: '', amount: '' }} add="Add a line">
        {(x, set, i) => <input className="input narrow" aria-label={`Line ${i + 1} amount`} placeholder="0" value={x.amount} onChange={(e) => set({ amount: e.target.value })} />}
      </Lines>
      {slip.overtimeTimes > 0 && (
        <Field className="mt-16" label="Overtime hours" htmlFor="sl-ot" error={act.errors.overtimeMinutes} hint={attendance ? `Attendance counts ${fmtMinutes(slip.overtimeFound)}. Leave it empty to use that.` : 'Attendance is off, so enter them here.'}>
          <input id="sl-ot" className="input narrow" inputMode="decimal" value={hours} onChange={(e) => { setHours(e.target.value); act.clear('overtimeMinutes'); }} />
        </Field>
      )}
    </FormModal>
  );
}
function PaidDialog({ run, onClose, onDone }) {
  const act = useAct();
  const f = useFields({ paidOn: run.today, expense: run.expenses }, act);
  return (
    <FormModal title={`Mark ${run.name} as paid`} act={act} button="Mark as paid" onClose={onClose} onSubmit={async () => { if (await act.run('paid', `/hr/payroll/${run.id}/paid`, f.v)) onDone('Marked as paid.'); }}>
      {f.input('paidOn', 'Paid on', { type: 'date', max: run.today })}
      {run.expenses && <div className="mt-12"><Checkbox checked={f.v.expense} onChange={(v) => f.set('expense', v)} title="Add it to Expenses" desc="As Salaries, already approved." /></div>}
    </FormModal>
  );
}

const STEPS = [['draft', 'Draft'], ['submitted', 'Sent for approval'], ['approved', 'Approved'], ['paid', 'Paid']];
/** How far a month's payroll is. */
function Progress({ run: r }) {
  const at = STEPS.findIndex(([k]) => k === r.status);
  const more = { draft: r.preparedBy, approved: r.approvedBy, paid: shortDay(r.paidOn) };
  return (
    <ol className="card hr-steps" aria-label="Progress">
      {STEPS.map(([k, label], i) => (
        <li key={k} className={i < at || r.status === 'paid' ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}>
          <span className="hr-steps-mark" aria-hidden="true">{i < at || r.status === 'paid' ? <Icon name="check" size={14} /> : i + 1}</span>
          <span><b>{label}</b>{i <= at && more[k] && <small>{more[k]}</small>}</span>
        </li>
      ))}
    </ol>
  );
}

export function HrPayRun() {
  return <HrGate need={['hr.payroll']}><PayRun /></HrGate>;
}
function PayRun() {
  const { id } = useParams();
  const { to, api } = useClinic();
  const go = useNavigate();
  const money = useMoney();
  const { data: r, error, reload } = useClinicData(`/hr/payroll/${id}`);
  const [dialog, setDialog] = useState(null);
  const act = useAct();
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!r) return <Loading />;
  const done = async (m) => { setDialog(null); await reload({ background: true }); act.setNotice(m); };
  const press = async (what, message) => { if (await act.run(what, `/hr/payroll/${id}/${what}`)) done(message); };
  const bankList = async () => {
    act.setNotice(null);
    const x = await act.run('bank', `/hr/payroll/${id}/bank-list`);
    if (!x) return;
    // A tab before an account number: a spreadsheet then keeps it as text, with its zeros, not as 1.2E+11.
    const account = (v) => (/^[\d ]+$/.test(v) ? `"\t${v}"` : csvCell(v));
    const rows = x.rows.map((b) => [...[b.name, b.employeeNo, b.accountName, b.bank].map(csvCell), account(b.account), csvCell(b.code), csvCell(b.net)]);
    saveCsv(`salaries-${x.month}-bank-list.csv`, [['Name', 'Employee number', 'Name on the account', 'Bank', 'Account number', 'Bank code', 'Net pay'].map(csvCell), ...rows].map((l) => l.join(',')).join('\r\n'));
  };
  const days = (d) => [d.unpaidLeave && `${d.unpaidLeave} unpaid leave`, d.absent && `${d.absent} absent`, d.notHere && `${d.notHere} not employed`].filter(Boolean).join(', ');
  return (
    <div className="page desk-page pk-page">
      <PageHead title={r.name} back={['Payroll', 'hr/payroll']} sub={r.expense && `In Expenses as ${r.expense}`}>
        {r.can.change && <button type="button" className="btn" onClick={() => setDialog({ kind: 'delete' })}>Delete</button>}
        {r.can.change && <button type="button" className="btn" disabled={!!act.busy} onClick={() => press('refresh', 'Worked out again.')}>Work out again</button>}
        {r.can.submit && <button type="button" className="btn primary" disabled={!!act.busy} onClick={() => press('submit', 'Sent for approval.')}>Send for approval</button>}
        {r.can.bankList && <button type="button" className="btn" disabled={!!act.busy} onClick={bankList}><Icon name="download" size={15} /> Bank list</button>}
        {r.can.sendBack && <button type="button" className="btn" onClick={() => setDialog({ kind: 'back' })}>Send back</button>}
        {r.can.approve && <button type="button" className="btn primary" disabled={!!act.busy} onClick={() => press('approve', 'Approved. Everyone can see their payslip.')}>Approve</button>}
        {r.can.pay && <button type="button" className="btn primary" onClick={() => setDialog({ kind: 'paid' })}>Mark as paid</button>}
      </PageHead>
      <Said act={act} />
      <Progress run={r} />
      {r.note && r.status === 'draft' && <div className="alert warn mb-16">Sent back: {r.note}</div>}
      {r.status === 'draft' && !r.over && <div className="alert info mb-16">This month isn’t over: days still to come count as worked. Work it out again before you approve it.</div>}
      {r.status === 'submitted' && !r.can.approve && <div className="alert info mb-16">Someone else who runs payroll, or the owner, approves it.</div>}
      {r.without.length > 0 && <div className="alert warn mb-16">No salary set, so no payslip: {r.without.map((p) => p.name).join(', ')}. <Link to={to('hr/payroll?tab=salaries')}>Set salaries</Link></div>}
      {r.noBank.length > 0 && r.noBank.length < r.slips.length && <div className="alert info mb-16">No bank account on record: {r.noBank.map((p, i) => <span key={p.id}>{i > 0 && ', '}<Link to={to(`hr/people/${p.id}?tab=pay`)}>{p.name}</Link></span>)}.</div>}
      <Tiles className="hr-tiles" items={[
        { label: 'Net pay', value: money(r.totals.net), sub: plural(r.slips.length, 'person', 'people'), icon: 'cash', tone: 'teal' },
        { label: 'Before deductions', value: money(r.totals.gross), icon: 'plus' }, { label: 'Deductions', value: money(r.totals.deductions), icon: 'refund', tone: 'amber' },
      ]} />
      <section className="card pk-list" aria-label="Payslips">
        <ListTable className="hr-short">
          <thead><tr><th>Name</th><th>Unpaid days</th><th>Overtime</th><th className="num">Gross</th><th className="num">Deductions</th><th className="num">Net pay</th><th><span className="sr-only">Change</span></th></tr></thead>
          <tbody>
            {r.slips.map((s) => (
              <tr key={s.id}>
                <td><Person name={s.name} to={to(`hr/payslips/${s.id}`)} sub={s.job} /></td>
                <td>{days(s.days)}</td><td>{s.overtimeMinutes > 0 && s.overtimeTimes > 0 && fmtMinutes(s.overtimeMinutes)}</td>
                <td className="num">{money(s.gross)}{s.extras.length > 0 && <span className="muted small block">{s.extras.map((x) => x.name).join(', ')}</span>}</td><td className="num">{money(s.less)}</td><td className="num"><b className={s.net < 0 ? 'danger-text' : ''}>{money(s.net)}</b></td>
                <td className="num">{s.canEdit && <button type="button" className="btn sm" onClick={() => setDialog({ kind: 'slip', slip: s })} aria-label={`Change ${s.name}’s payslip`}>Change</button>}</td>
              </tr>
            ))}
            <tr className="hr-total"><td><b>Total</b></td><td /><td /><td className="num">{money(r.totals.gross)}</td><td className="num">{money(r.totals.deductions)}</td><td className="num"><b>{money(r.totals.net)}</b></td><td /></tr>
          </tbody>
        </ListTable>
      </section>
      {dialog?.kind === 'slip' && <SlipDialog slip={dialog.slip} attendance={r.attendance} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'paid' && <PaidDialog run={r} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'back' && <Ask title="Send back" label="What to change" field="note" button="Send back" onClose={() => setDialog(null)} onSend={async (note) => { await api(`/hr/payroll/${id}/send-back`, { method: 'POST', body: { note } }); done('Sent back.'); }} />}
      {dialog?.kind === 'delete' && <Confirm title={`Delete ${r.name}?`} text="The draft and its payslips go. Salaries stay." button="Delete" act={act} onClose={() => setDialog(null)} onYes={async () => { if (await act.run('del', `/hr/payroll/${id}`, undefined, { method: 'DELETE' })) go(to('hr/payroll')); }} />}
    </div>
  );
}

// ---------------------------------------------------------------- payslips
export function Payslip() {
  const { id } = useParams();
  const money = useMoney();
  const { data: s, error, reload } = useClinicData(`/hr/payslips/${id}`);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!s) return <Loading />;
  const d = s.days;
  const lines = (title, list, total) => (
    <div>
      <h2>{title}</h2>
      <dl>{list.map((l, i) => <div key={i}><dt>{l.name}</dt><dd>{money(l.amount)}</dd></div>)}<div className="total"><dt>Total</dt><dd>{money(total)}</dd></div></dl>
    </div>
  );
  return (
    <div className="page desk-page pk-page">
      <PageHead title={`Payslip, ${s.monthName}`} back={s.runId ? [s.monthName, `hr/payroll/${s.runId}`] : ['My payslips', 'my-hr?tab=pay']}><button type="button" className="btn" onClick={() => window.print()}><Icon name="file" size={15} /> Print or save as PDF</button></PageHead>
      <article className="card hr-slip">
        <header><div><strong>{s.clinic.name}</strong><span className="muted small block">{s.clinic.address}</span></div><div className="hr-slip-month">{s.monthName}{['draft', 'submitted'].includes(s.status) && <span className="badge warn">Not approved yet</span>}</div></header>
        <Facts rows={[['Name', s.name], ['Employee number', s.employeeNo], ['Designation', s.job], ['Department', s.department], ['Joined', shortDay(s.joinedOn)], ['Paid to', s.bank], ['Paid on', shortDay(s.paidOn)],
          ['Days', [`${d.worked} of ${d.planned} worked`, [d.paidLeave && `${d.paidLeave} paid leave`, d.unpaidLeave && `${d.unpaidLeave} unpaid leave`, d.absent && `${d.absent} absent`, d.notHere && `${d.notHere} not employed`].filter(Boolean).join(', ')]]]} />
        <div className="hr-slip-cols">{lines('Pay', s.earnings, s.gross)}{lines('Deductions', s.deductions, s.less)}</div>
        <p className="hr-slip-net"><span>Net pay</span><strong>{money(s.net)}</strong></p>
      </article>
    </div>
  );
}

function SlipTable({ label, title, slips }) {
  const { to } = useClinic();
  const money = useMoney();
  return (
    <section className="card pk-list" aria-label={label}>
      {title && <h2 className="hr-list-head">{title}</h2>}
      {slips.length === 0 ? <Empty icon="file">No payslips yet.</Empty> : (
        <ListTable>
          <thead><tr><th>Month</th><th className="num">Gross</th><th className="num">Deductions</th><th className="num">Net pay</th><th>Paid on</th></tr></thead>
          <tbody>{slips.map((s) => <tr key={s.id}><td><Link to={to(`hr/payslips/${s.id}`)}><b>{s.name}</b></Link></td><td className="num">{money(s.gross)}</td><td className="num">{money(s.less)}</td><td className="num"><b>{money(s.net)}</b></td><td>{shortDay(s.paidOn)}</td></tr>)}</tbody>
        </ListTable>
      )}
    </section>
  );
}
/** On an employee's record: their payslips so far. */
export function PaySlips({ id }) {
  const { data, error, reload } = useClinicData(`/hr/people/${id}/payslips`);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return null;
  return <SlipTable label="Payslips" title="Payslips" slips={data.slips} />;
}
export function MyPay() {
  const { user } = useClinic();
  const money = useMoney();
  const { data, error, reload } = useClinicData('/my-hr/payslips');
  const salary = useClinicData(`/hr/salaries/${user.id}`);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const now = salary.data?.salaries.find((s) => s.month <= salary.data.month);
  return (
    <>
      {now && <Tiles items={[{ label: 'My salary', value: money(now.net), sub: `a month after deductions, since ${monthName(now.month)}`, icon: 'cash', tone: 'teal' }]} />}
      <SlipTable label="My payslips" slips={data.slips} />
    </>
  );
}
