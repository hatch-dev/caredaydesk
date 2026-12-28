// My visits: a practitioner's patients for a day, in the order they'll be seen, each with alerts, their last visit
// and any open treatment plan. Opening a visit goes to the visit screens.
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { ErrorBox, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { AlertChips, StatusBadge, addDays, longDate } from '../desk/deskKit.jsx';
import { DayStepper, Empty, ListTable, Person, Seg, Toolbar } from '../pageKit.jsx';

const short = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const pctOf = (done, total) => (total ? Math.round((done / total) * 100) : 0);
const SHOW = { all: (v) => v.status !== 'cancelled', toSee: (v) => ['confirmed', 'arrived', 'in_treatment'].includes(v.status), waiting: (v) => v.status === 'arrived', done: (v) => v.status === 'completed' };
const ACTION = { arrived: 'Start visit', in_treatment: 'Continue', completed: 'View' };
const WAIT = { confirmed: 'Not arrived yet', booked: 'Not arrived yet', no_show: 'Did not come', cancelled: 'Cancelled' };

export default function MyVisits() {
  const { to } = useClinic();
  const [params, setParams] = useSearchParams();
  const date = params.get('date') ?? '';
  const { data, error, reload } = useClinicData(`/my-visits${date ? `?date=${date}` : ''}`);
  const [show, setShow] = useState('all');
  const go = (d) => setParams(d ? { date: d } : {});
  // Step from the day asked for, not the one last loaded, so quick clicks all count.
  const step = (days) => setParams((p) => ({ date: addDays(p.get('date') || data.today, days) }));
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const c = data.counts;
  const list = data.visits.filter(SHOW[show] ?? SHOW.all).concat(show === 'all' ? data.visits.filter((v) => v.status === 'cancelled') : []);
  const order = new Map(data.visits.map((v, i) => [v.id, i]));
  list.sort((x, y) => order.get(x.id) - order.get(y.id));
  return (
    <div className="page desk-page pk-page mv-page">
      <div className="page-head">
        <div>
          <h1>My visits</h1>
          <p className="sub">{c.all ? `${c.all} ${c.all === 1 ? 'patient' : 'patients'} · ${c.toSee} to see · ${c.waiting} waiting · ${c.done} done` : ''}</p>
        </div>
      </div>
      <Toolbar>
        <DayStepper label={longDate(data.date)} onPrev={() => step(-1)} onNext={() => step(1)} onToday={data.date !== data.today ? () => go(null) : null} />
        {data.visits.length > 0 && (
          <Seg label="Show" value={show} onChange={setShow}
            options={[['all', 'All', c.all], ['toSee', 'To see', c.toSee], ['waiting', 'Waiting', c.waiting], ['done', 'Done', c.done]]} />
        )}
      </Toolbar>
      <section className="card pk-list">
        {data.visits.length === 0 ? <Empty icon="stethoscope">No patients booked with you on this day.</Empty>
          : list.length === 0 ? <Empty icon="check">{show === 'waiting' ? 'Nobody is waiting right now.' : show === 'done' ? 'No visits finished yet on this day.' : 'Nothing left to see on this day.'}</Empty> : (
          <ListTable className="my-visits">
              <thead>
                <tr><th scope="col">Time</th><th scope="col">Patient</th><th scope="col">Last visit</th><th scope="col">Treatment plan</th><th scope="col">Status</th><th scope="col"><span className="sr-only">Actions</span></th></tr>
              </thead>
              <tbody>
                {list.map((v) => (
                  <tr key={v.id} className={`pk-row is-${v.status}${v.status === 'cancelled' ? ' muted-row' : ''}`}>
                    <td className="nowrap pk-time"><b>{v.time}</b><span>–{v.endTime}</span>{v.urgent && <span className="badge error">Urgent</span>}{v.status === 'arrived' && <span className="mv-tag waiting">Waiting{v.waitingMin != null ? ` ${v.waitingMin} min` : ''}</span>}{v.status === 'in_treatment' && <span className="mv-tag now">With you</span>}</td>
                    <td>
                      <Person name={v.patient.name} to={to(`patients/${v.patient.id}`)} tone={`tone-${v.status}`}
                        sub={[v.token != null && `No. ${v.token}`, v.service, v.practitioner && `with ${v.practitioner}`, v.patient.age != null ? `${v.patient.age} y` : null].filter(Boolean).join(' · ')}>
                        <AlertChips alerts={v.patient.alerts} />
                        {v.reason && <span className="mv-note"><Icon name="info" size={13} /> <span>Reason: {v.reason}</span></span>}
                        {v.note && <span className="mv-note"><Icon name="message" size={13} /> <span>Desk: {v.note}</span></span>}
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
                          <span className="plan-bar mv-bar" aria-hidden="true"><span style={{ width: `${pctOf(v.plan.done, v.plan.total)}%` }} /></span>
                          <span className="muted small block">{v.plan.next ? `Next: ${v.plan.next}` : v.plan.statusLabel}</span>
                        </>
                      ) : <span className="muted">—</span>}
                    </td>
                    <td><StatusBadge status={v.status} label={v.statusLabel} /></td>
                    <td className="nowrap num">
                      {v.canOpen
                        ? <Link className={`btn mv-open${v.status !== 'completed' ? ' primary' : ''}`} to={to(`visits/${v.id}`)} aria-label={`Open visit: ${v.patient.name}`}>{ACTION[v.status] ?? 'Open visit'}{v.status !== 'completed' && <Icon name="arrow" size={14} />}</Link>
                        : WAIT[v.status] && <span className="muted small mv-wait">{WAIT[v.status]}</span>}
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
