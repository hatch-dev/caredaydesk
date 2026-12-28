// Patient feedback: the stars and comments patients leave in the portal after a visit. Owners and managers see
// everyone's, a practitioner their own patients'.
import { useState } from 'react';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { longDate } from './desk/deskKit.jsx';
import { Empty, ListTable, Person, Seg, Tiles, Toolbar } from './pageKit.jsx';
import '../styles/questions.css';

const Stars = ({ n }) => <span className="fb-stars" role="img" aria-label={`${n} of 5 stars`}>{'★'.repeat(n)}<i>{'★'.repeat(5 - n)}</i></span>;

export default function Feedback() {
  const { to } = useClinic();
  const [days, setDays] = useState('90');
  const [who, setWho] = useState('');
  const { data, error, reload } = useClinicData(`/feedback?days=${days}${who ? `&practitioner=${who}` : ''}`);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const low = data.spread.filter((s) => s.rating <= 2).reduce((n, s) => n + s.count, 0);
  return (
    <div className="page desk-page pk-page">
      <div className="page-head"><div><h1>Patient feedback</h1><p className="sub">Patients rate a visit in the portal within 30 days. Only the clinic sees it.</p></div></div>
      <Toolbar>
        <Seg label="Period" value={days} onChange={setDays} options={[['30', '30 days'], ['90', '90 days'], ['365', '12 months']]} />
        {(data.practitioners.length > 1 || who) && (
          <select className="input" aria-label="Practitioner" value={who} onChange={(e) => setWho(e.target.value)}>
            <option value="">All practitioners</option>
            {data.practitioners.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.average} from {p.count})</option>)}
          </select>
        )}
      </Toolbar>
      <Tiles items={[
        { label: 'Average', value: data.average == null ? '–' : `${data.average} of 5`, icon: 'sparkle', tone: 'amber' },
        { label: 'Ratings', value: data.count, icon: 'message', tone: 'blue' },
        { label: '5 stars', value: data.spread[0].count, icon: 'check', tone: 'teal' },
        { label: '1 or 2 stars', value: low, icon: 'alert', tone: 'red' },
      ]} />
      <section className="card pk-list mt-16">
        {data.items.length === 0 ? <Empty icon="message">No ratings in this period.</Empty> : (
          <ListTable>
            <thead><tr><th scope="col">Rating</th><th scope="col">Patient</th><th scope="col">Visit</th><th scope="col">Comment</th></tr></thead>
            <tbody>
              {data.items.map((f) => (
                <tr key={f.id}>
                  <td><Stars n={f.rating} /></td>
                  <td><Person name={f.patient.name} to={to(`patients/${f.patient.id}`)} sub={longDate(f.date)} /></td>
                  <td>{f.service}<span className="muted small block">{longDate(f.visitDate)} · {f.practitioner}</span></td>
                  <td className="fb-comment">{f.comment || <span className="muted">No comment</span>}</td>
                </tr>
              ))}
            </tbody>
          </ListTable>
        )}
      </section>
    </div>
  );
}
