// The Dashboard's box for staff tasks: what is due for the person, and what waits for their decision. Hidden when there is nothing.
import { useEffect } from 'react';
import { Link } from 'react-router';
import Icon from '../components/Icon.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { onNotesChanged } from './notesSignal.js';

export default function TaskBox() {
  const { user, to } = useClinic();
  const { data: n, reload } = useClinicData(user.role === 'support' ? null : '/tasks/counts');
  useEffect(() => onNotesChanged(() => reload({ background: true })), [reload]);
  if (!n || (!n.open && !n.needMe)) return null;
  const later = n.open - n.overdue - n.today;
  return (
    <section className="card tk-box" aria-labelledby="tk-box-title">
      <span className="side-ic blue" aria-hidden="true"><Icon name="listChecks" size={16} /></span>
      <h2 id="tk-box-title">Tasks</h2>
      <div className="tk-box-links">
        {n.overdue > 0 && <Link to={to('tasks?show=overdue')} className="badge danger">{n.overdue} overdue</Link>}
        {n.today > 0 && <Link to={to('tasks')} className="badge warn">{n.today} due today</Link>}
        {later > 0 && <Link to={to('tasks')} className="badge info">{later} due later</Link>}
        {n.needMe > 0 && <Link to={to('tasks?tab=given')} className="badge warn">{n.needMe} waiting for you to decide</Link>}
      </div>
    </section>
  );
}
