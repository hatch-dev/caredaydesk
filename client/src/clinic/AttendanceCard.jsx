// The Dashboard's card for the person's own working day: check in to work, check out. It names them, because the
// computer may be shared. Hidden when the clinic doesn't keep attendance.
import { useEffect, useState } from 'react';
import Icon from '../components/Icon.jsx';
import { useClinic, useClinicData } from './session.jsx';
import { useClinicMeta } from './ClinicLayout.jsx';
import { fmtMinutes } from './WeekEditor.jsx';
import { dateIn, hoursText, timeIn } from './attendanceKit.jsx';

export default function AttendanceCard() {
  const { user, api } = useClinic();
  const { timezone } = useClinicMeta();
  const { data, reload, setData } = useClinicData(user.role === 'support' ? null : '/attendance/me');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // Pressed on another device, or a new day: up to date when they come back to this screen.
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && reload({ background: true });
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [reload]);
  if (!data?.on) return null;
  const { today: d, openSince } = data;
  const press = async (path) => {
    setBusy(true);
    setError(null);
    try {
      setData(await api(`/attendance/${path}`, { method: 'POST' }));
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const before = openSince && dateIn(timezone, openSince) !== d.date;
  const text = openSince ? `Working since ${timeIn(timezone, openSince)}${before ? ' yesterday' : ''}`
    : d.firstIn ? `Checked out${d.lastOut ? ` at ${timeIn(timezone, d.lastOut)}` : ''} · worked ${fmtMinutes(d.workedMinutes)} today`
      : d.expected.length ? `Not checked in yet · your day: ${hoursText(d.expected)}`
        : d.kind === 'leave' ? 'You are on leave today' : d.kind === 'holiday' ? 'The clinic is closed today' : 'Not a working day for you';
  return (
    <section className="card tk-box at-card" aria-labelledby="at-card-title">
      <span className={`side-ic ${openSince ? 'teal' : 'blue'}`} aria-hidden="true"><Icon name="clock" size={16} /></span>
      <div className="at-card-text">
        <h2 id="at-card-title">{data.name}</h2>
        <p className="muted small" role="status">{text}</p>
        {error && <p className="error small" role="alert">{error.message}</p>}
      </div>
      {openSince
        ? <button type="button" className="btn" disabled={busy} onClick={() => press('check-out')}>{busy ? 'Saving…' : 'Check out'}</button>
        : <button type="button" className={`btn${d.firstIn || !d.expected.length ? '' : ' primary'}`} disabled={busy} onClick={() => press('check-in')}>{busy ? 'Saving…' : d.firstIn ? 'Check in again' : 'Check in to work'}</button>}
    </section>
  );
}
