// My visits: a practitioner's patients for a day, in the order they'll be seen, each with alerts, their last visit
// and any open treatment plan. Opening a visit goes to the visit screens.
import { Link, useSearchParams } from 'react-router';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { AlertChips, StatusBadge, addDays, longDate } from '../desk/deskKit.jsx';
import { DayStepper, Empty, ListTable, Person, Toolbar } from '../pageKit.jsx';

const short = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const pctOf = (done, total) => (total ? Math.round((done / total) * 100) : 0);

export default function MyVisits() {
  const { to } = useClinic();
  const [params, setParams] = useSearchParams();
  const date = params.get('date') ?? '';
  const { data, error, reload } = useClinicData(`/my-visits${date ? `?date=${date}` : ''}`);
  const go = (d) => setParams(d ? { date: d } : {});
  // Step from the day asked for, not the one last loaded, so quick clicks all count.
  const step = (days) => setParams((p) => ({ date: addDays(p.get('date') || data.today, days) }));
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const c = data.counts;
  return (
    <div className="page desk-page pk-page">
      <div className="page-head">
        <div>
          <h1>My visits</h1>
          <p className="sub">{c.all ? `${c.all} ${c.all === 1 ? 'patient' : 'patients'} · ${c.toSee} to see · ${c.waiting} waiting · ${c.done} done` : ''}</p>
        </div>
      </div>
      <Toolbar>
        <DayStepper label={longDate(data.date)} onPrev={() => step(-1)} onNext={() => step(1)} onToday={data.date !== data.today ? () => go(null) : null} />
      </Toolbar>
      <section className="card pk-list">
        {data.visits.length === 0 ? <Empty icon="stethoscope">No patients booked with you on this day.</Empty> : (
          <ListTable className="my-visits">
              <thead>
                <tr><th scope="col">Time</th><th scope="col">Patient</th><th scope="col">Last visit</th><th scope="col">Treatment plan</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr>
              </thead>
              <tbody>
                {data.visits.map((v) => (
                  <tr key={v.id} className={`pk-row is-${v.status}${v.status === 'cancelled' ? ' muted-row' : ''}`}>
                    <td className="nowrap pk-time"><b>{v.time}</b><span>–{v.endTime}</span></td>
                    <td>
                      <Person name={v.patient.name} to={to(`patients/${v.patient.id}`)} tone={`tone-${v.status}`}
                        sub={[v.service, v.patient.age != null ? `${v.patient.age} y` : null].filter(Boolean).join(' · ')}>
                        <AlertChips alerts={v.patient.alerts} />
                        {v.note && <span className="pk-person-sub">Desk: {v.note}</span>}
                      </Person>
                    </td>
                    <td>
                      {v.lastVisit ? (
                        <>
                          {short(v.lastVisit.date)} · {v.lastVisit.service}
                          <span className="muted small block">
                            {v.lastVisit.restricted ? 'Restricted notes' : v.lastVisit.diagnoses.join('; ') || `With ${v.lastVisit.practitioner}`}
                          </span>
                        </>
                      ) : <span className="badge muted">First visit</span>}
                    </td>
                    <td>
                      {v.plan ? (
                        <>
                          {v.plan.title} <span className="muted small">· {v.plan.done} of {v.plan.total} done</span>
                          <span className="plan-bar wide" aria-hidden="true"><span style={{ width: `${pctOf(v.plan.done, v.plan.total)}%` }} /></span>
                          <span className="muted small block">{v.plan.next ? `Next: ${v.plan.next}` : v.plan.statusLabel}</span>
                        </>
                      ) : <span className="muted">—</span>}
                    </td>
                    <td><StatusBadge status={v.status} label={v.statusLabel} /></td>
                    <td className="nowrap num">
                      {v.canOpen && <Link className={`btn sm${v.status !== 'completed' ? ' primary' : ''}`} to={to(`visits/${v.id}`)} aria-label={`Open visit: ${v.patient.name}`}>{v.status === 'completed' ? 'View' : 'Open visit'}</Link>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </ListTable>
        )}
      </section>
    </div>
  );
}
