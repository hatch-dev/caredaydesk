// The HR portal's first page: the figures of today, what waits for a decision, who is off, and what comes up.
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { CardHead, Person, Tiles } from '../pageKit.jsx';
import { PageHead, plural, useMoney } from '../ops/opsKit.jsx';
import { HR_KEYS } from '../ClinicLayout.jsx';
import { Bars, DayLeaf, HrGate, rangeText } from './hrKit.jsx';

export default function HrOverview() {
  return <HrGate need={HR_KEYS}><div className="page desk-page pk-page"><PageHead title="HR overview" /><HrFigures /></div></HrGate>;
}
const ICONS = [['leave', 'sunrise'], ['shift', 'clock'], ['attendance', 'clipboardCheck'], ['payroll', 'cash']];
const iconOf = (label) => ICONS.find(([k]) => label.startsWith(k))?.[1] ?? 'listChecks';

/** Also the Dashboard of someone who only works in HR. */
export function HrFigures() {
  const { to, user } = useClinic();
  const money = useMoney();
  const { data: d, error, reload } = useClinicData('/hr');
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!d) return <Loading />;
  const c = d.counts;
  const a = d.attendance;
  const later = d.off.filter((o) => o.from > d.today).length;
  const tiles = [
    { label: 'Employees', value: c.people, sub: c.probation > 0 && `${c.probation} on probation`, icon: 'users', to: user.permissions?.['hr.people'] ? to('hr/people') : undefined },
    a && { label: 'In today', value: `${a.came} of ${a.expected}`, sub: a.notIn > 0 ? `${a.notIn} not in yet` : 'Everyone expected is in', icon: 'clipboardCheck', tone: 'teal', to: to('attendance?tab=today') },
    c.offToday != null && { label: 'On leave today', value: c.offToday, sub: later > 0 && `${later} more in two weeks`, icon: 'calendar', tone: 'violet', to: to('hr/leave') },
    c.openings != null && { label: 'Open jobs', value: c.openings, sub: plural(c.candidates, 'candidate'), icon: 'badge', tone: 'amber', to: to('hr/recruitment') },
    d.payroll && { label: `Payroll, ${d.payroll.name}`, value: money(d.payroll.net), sub: d.payroll.statusLabel, icon: 'cash', tone: 'teal', to: to(`hr/payroll/${d.payroll.id}`) },
  ].filter(Boolean);
  return (
    <>
      <Tiles className="hr-tiles" items={tiles} />
      <div className="hr-cols">
        <div className="hr-stack">
          <section className="card desk-card" aria-labelledby="ho-wait"><CardHead id="ho-wait" icon="clipboardCheck" tone="amber" title="Waiting" />
            {d.waiting.length === 0 ? <p className="muted">Nothing is waiting.</p> : (
              <ul className="hr-links">{d.waiting.map((w) => (
                <li key={w.path + w.label}><Link to={to(w.path)}><Icon name={iconOf(w.label)} size={17} /><span>{w.label[0].toUpperCase() + w.label.slice(1)}</span><b className="hr-links-n">{w.n}</b><Icon name="chevron" size={15} /></Link></li>
              ))}</ul>
            )}
          </section>
          {d.leave && <section className="card desk-card" aria-labelledby="ho-off"><CardHead id="ho-off" icon="calendar" tone="violet" title="Off in the next two weeks" />
            {d.off.length === 0 ? <p className="muted">Nobody is off.</p> : <ul className="hr-rows">{d.off.map((o) => <li key={o.id} className="hr-row"><Person name={o.name} sub={rangeText(o.from, o.to)} />{o.from <= d.today && <span className="badge info">Off now</span>}</li>)}</ul>}
          </section>}
        </div>
        <div className="hr-stack">
          <section className="card desk-card" aria-labelledby="ho-next"><CardHead id="ho-next" icon="bell" title="Coming up" />
            {d.coming.length === 0 ? <p className="muted">Nothing in the next 30 days.</p> : <ul className="hr-rows">{d.coming.map((x, i) => <li key={i}><Link className="hr-next" to={to(x.path)}><DayLeaf day={x.day} /><span>{x.text}</span>{x.late && <span className="badge danger">Overdue</span>}</Link></li>)}</ul>}
          </section>
          {d.departments.length > 1 && <section className="card desk-card" aria-labelledby="ho-dep"><CardHead id="ho-dep" icon="building" tone="teal" title="Departments" />
            <Bars rows={d.departments.map((x) => ({ key: x.id, name: x.name, n: x.n, text: plural(x.n, 'person', 'people'), to: to(`hr/people?department=${x.id}`) }))} />
          </section>}
        </div>
      </div>
    </>
  );
}
