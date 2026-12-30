// HR for everyone: an overview, then their own leave, shifts, payslips, reviews, announcements and details.
import { Link, useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { CardHead } from '../pageKit.jsx';
import { PageHead, shortDay, useMoney, useWhen } from '../ops/opsKit.jsx';
import { DayLeaf, HrGate, Tabs, rangeText } from './hrKit.jsx';
import { Balances, MyLeave } from './Leave.jsx';
import { MyShifts } from './Shifts.jsx';
import { MyPay } from './Payroll.jsx';
import { MyPerformance } from './Performance.jsx';
import { MyNotices } from './Notices.jsx';
import { MyDetails } from './People.jsx';
import { MyInterviews } from './Recruitment.jsx';

const TABS = {
  home: ['Overview', 'layers', Home], leave: ['Leave', 'sunrise', MyLeave], shifts: ['Shifts', 'clock', MyShifts], pay: ['Payslips', 'cash', MyPay], performance: ['Performance', 'activity', MyPerformance],
  notices: ['Announcements', 'bell', MyNotices], details: ['My details', 'user', MyDetails], interviews: ['Interviews', 'badge', MyInterviews],
};
const TODO = { notices: 'bell', performance: 'activity', shifts: 'clock', interviews: 'badge', details: 'listChecks' };
const AWAY = { off: 'Day off', leave: 'On leave', holiday: 'Holiday' };

/** What to do, the days ahead, the leave left, the last payslip and the news. */
function Home() {
  const { to } = useClinic();
  const money = useMoney();
  const when = useWhen();
  const { data: d, error, reload } = useClinicData('/my-hr/home');
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!d) return <Loading />;
  const tab = (k) => to(`my-hr?tab=${k}`);
  const at = (day, opts) => new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });
  return (
    <div className="hr-stack">
      {d.todo.length > 0 && (
        <section className="card desk-card" aria-labelledby="mh-do"><CardHead id="mh-do" icon="clipboardCheck" tone="amber" title="To do" />
          <ul className="hr-links">{d.todo.map((x) => <li key={x.tab}><Link to={tab(x.tab)}><Icon name={TODO[x.tab]} size={17} /><span><b>{x.n}</b> {x.text}</span><Icon name="chevron" size={15} /></Link></li>)}</ul>
        </section>
      )}
      <section className="card desk-card" aria-labelledby="mh-days"><CardHead id="mh-days" icon="clock" title="My next 7 days"><Link className="btn sm" to={tab('shifts')}>All shifts</Link></CardHead>
        <ol className="hr-week">
          {d.next.map((x) => (
            <li key={x.date} className={`${x.kind}${x.date === d.today ? ' today' : ''}`}>
              <span>{x.date === d.today ? 'Today' : at(x.date, { weekday: 'short' })}</span><b>{at(x.date, { day: 'numeric', month: 'short' })}</b>
              <em>{x.kind === 'work' ? x.sessions.map((s) => <span key={s.from}>{s.from}–{s.to}</span>) : x.holiday || AWAY[x.kind]}</em>
            </li>
          ))}
        </ol>
      </section>
      <section className="card desk-card" aria-labelledby="mh-leave"><CardHead id="mh-leave" icon="sunrise" tone="violet" title="My leave this year"><Link className="btn sm" to={tab('leave')}>Leave calendar</Link></CardHead>
        <Balances list={d.balances} />
        {d.leave.length > 0 && <ul className="hr-rows mt-12">{d.leave.map((l) => <li key={l.id} className="hr-row"><span>{rangeText(l.from, l.to)}</span><span className={`badge ${l.status === 'approved' ? 'ok' : 'warn'}`}>{l.status === 'approved' ? 'Approved' : 'Waiting'}</span></li>)}</ul>}
      </section>
      <div className="hr-cols">
        <section className="card desk-card" aria-labelledby="mh-pay"><CardHead id="mh-pay" icon="cash" tone="teal" title="Last payslip">{d.slip && <Link className="btn sm" to={tab('pay')}>All payslips</Link>}</CardHead>
          {!d.slip ? <p className="muted">No payslips yet.</p> : (
            <Link className="hr-lastpay" to={to(`hr/payslips/${d.slip.id}`)}><span>{d.slip.name}<strong>{money(d.slip.net)}</strong><small>{d.slip.paidOn ? `Paid on ${shortDay(d.slip.paidOn)}` : 'Approved, not paid yet'}</small></span><Icon name="chevron" size={16} /></Link>
          )}
        </section>
        <section className="card desk-card" aria-labelledby="mh-news"><CardHead id="mh-news" icon="bell" title="Announcements">{d.notices.length > 0 && <Link className="btn sm" to={tab('notices')}>See all</Link>}</CardHead>
          {d.notices.length + d.holidays.length === 0 && <p className="muted">Nothing new.</p>}
          <ul className="hr-rows">
            {d.notices.map((n) => <li key={n.id} className="hr-row"><span><Link to={tab('notices')}><b>{n.title}</b></Link><span className="muted small block">{when(n.at)}</span></span>{n.fresh && <span className="badge info">New</span>}</li>)}
            {d.holidays.map((h) => <li key={h.date} className="hr-next"><DayLeaf day={h.date} /><span>Holiday: {h.name}</span></li>)}
          </ul>
        </section>
      </div>
    </div>
  );
}

function Mine() {
  const [params, setParams] = useSearchParams();
  const tab = TABS[params.get('tab')] ? params.get('tab') : 'home';
  // Counts of what waits for this person, again after each change of tab.
  const { data } = useClinicData(`/my-hr?tab=${tab}`);
  const Tab = TABS[tab][2];
  const shown = Object.entries(TABS).filter(([k]) => k !== 'interviews' || data?.hasInterviews || tab === 'interviews');
  return (
    <div className="page desk-page pk-page">
      <PageHead title="HR" />
      <Tabs label="HR" items={shown.map(([k, [label, icon]]) => [k, label, icon, data?.[k]])} value={tab} onChange={(k) => setParams(k === 'home' ? {} : { tab: k })} />
      <Tab key={tab} />
    </div>
  );
}
export default function MyHr() {
  return <HrGate><Mine /></HrGate>;
}
