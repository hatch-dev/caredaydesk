// Upcoming bookings that no longer fit after a change to hours, leave or holidays (A02.2, A03.5a). They are listed to
// move or keep: nothing is cancelled by itself.
import { Link } from 'react-router';
import { useClinic } from './session.jsx';

export default function OutsideList({ items, showPractitioner = false, title = 'Bookings outside the hours' }) {
  const { to } = useClinic();
  if (!items?.length) return null;
  return (
    <section className="card staff-card outside-card mt-16" aria-labelledby="outside-title">
      <h2 id="outside-title">{title} ({items.length})</h2>
      <p className="staff-card-sub">Booked before the change. Move them, or keep them as they are: nothing is cancelled.</p>
      <ul className="outside-list">
        {items.map((a) => (
          <li key={a.id}>
            <span><b>{a.when}</b> · {a.patient} · {a.service}{showPractitioner ? ` · ${a.practitioner}` : ''}</span>
            <Link className="btn sm" to={to(`appointments/new?reschedule=${a.id}`)} aria-label={`Move ${a.patient}, ${a.when}`}>Move</Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
