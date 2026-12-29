// The HR portal's first page: what waits for a decision, who is off, and what comes up.
import { Link } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { CardHead, Person, Tiles } from '../pageKit.jsx';
import { PageHead, plural } from '../ops/opsKit.jsx';
import { HR_KEYS } from '../ClinicLayout.jsx';
import { DayLeaf, HrGate, rangeText } from './hrKit.jsx';

export default function HrOverview() {
  return <HrGate need={HR_KEYS}><div className="page desk-page pk-page"><PageHead title="HR overview" /><HrFigures /></div></HrGate>;
}
/** Also the Dashboard of someone who only works in HR. */
export function HrFigures() {
  const { to } = useClinic();
  const { data: d, error, reload } = useClinicData('/hr');
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!d) return <Loading />;
  const c = d.counts;
  const most = Math.max(...d.departments.map((x) => x.n), 1);
  return (
    <>
      <Tiles items={[
        { label: 'Employees', value: c.people, icon: 'users' }, c.offToday != null && { label: 'On leave today', value: c.offToday, icon: 'calendar', tone: 'violet' },
        c.probation != null && { label: 'On probation', value: c.probation, icon: 'clock', tone: 'amber' }, c.openings != null && { label: 'Open jobs', value: c.openings, icon: 'badge', tone: 'teal' },
      ].filter(Boolean)} />
      <div className="hr-cols">
        <div className="hr-stack">
          <section className="card desk-card" aria-labelledby="ho-wait"><CardHead id="ho-wait" icon="clipboardCheck" tone="amber" title="Waiting" />
            {d.waiting.length === 0 ? <p className="muted">Nothing is waiting.</p> : <ul className="hr-rows">{d.waiting.map((w) => <li key={w.path + w.label}><Link className="hr-row" to={to(w.path)}><span>{w.label[0].toUpperCase() + w.label.slice(1)}</span><span className="seg-count">{w.n}</span></Link></li>)}</ul>}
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
            <ul className="hr-bars">{d.departments.map((x) => <li key={x.name}><span>{x.name}</span><span className="hr-bar" aria-hidden="true"><span style={{ width: `${(x.n / most) * 100}%` }} /></span><span className="muted">{plural(x.n, 'person', 'people')}</span></li>)}</ul>
          </section>}
        </div>
      </div>
    </>
  );
}
