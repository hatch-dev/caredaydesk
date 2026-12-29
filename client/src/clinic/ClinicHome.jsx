// The clinic app's landing, Dashboard and Today. Owners, managers and practitioners (whoever sets the clinic up or
// may see reports) land on the Dashboard: a greeting, the setup banner (progress and the next step) while the setup
// isn't finished, and the overview charts (HomeCharts.jsx). The full list of steps is in Clinic setup. Everyone else lands on a Dashboard for their own job (MyDashboard.jsx).
import { useState } from 'react';
import { Link, Navigate, useNavigate } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { greeting } from '../format.js';
import { useClinic, useClinicData } from './session.jsx';
import { granted, seesDashboard } from './ClinicLayout.jsx';
import { TodayBoard } from './desk/Today.jsx';
import HomeCharts from './HomeCharts.jsx';
import MyDashboard from './MyDashboard.jsx';
import TaskBox from './TaskBox.jsx';
import AttendanceCard from './AttendanceCard.jsx';
import { formatMoney } from './desk/deskKit.jsx';
import { useClinicMeta } from './ClinicLayout.jsx';

const firstName = (name = '') => name.replace(/^(dr\.?|mr\.?|mrs\.?|ms\.?)\s+/i, '').split(/\s+/)[0];

/** One step of the setup. Only the next step to do (`next`) has the primary button, so it's clear where to start. */
function ChecklistItem({ item, n, canManage, to, next }) {
  const state = item.done ? 'done' : item.soon ? 'soon' : 'todo';
  return (
    <li className={`setup-item ${state}${next ? ' next' : ''}`} aria-current={next ? 'step' : undefined}>
      <span className="setup-item-mark" aria-hidden="true">{item.done ? <Icon name="check" size={16} /> : n}</span>
      <div className="setup-item-text">
        <h3>
          {item.label}
          <span className="sr-only">{item.done ? ' (done)' : item.soon ? ' (coming soon)' : ' (to do)'}</span>
        </h3>
        <p>{item.blocked && !item.done ? item.blocked : item.detail}</p>
      </div>
      <div className="setup-item-action">
        {item.soon ? (
          <span className="tag">Coming soon</span>
        ) : item.path && canManage ? (
          <Link to={to(item.path)} className={`btn sm${next ? ' primary' : ''}`} aria-label={`${item.done ? 'Review' : 'Set up'} ${item.label.toLowerCase()}`}>
            {item.done ? 'Review' : 'Set up'} {!item.done && <Icon name="arrow" size={15} />}
          </Link>
        ) : item.done ? (
          <span className="tag done-tag"><Icon name="check" size={13} /> Done</span>
        ) : null}
      </div>
    </li>
  );
}

const setupDone = (checklist) => checklist.items.filter((i) => !i.soon).every((i) => i.done);

/** The clinic's root address: each person's home screen. */
export function ClinicLanding() {
  const { user } = useClinic();
  return <Navigate to={user?.support ? 'setup' : user ? 'dashboard' : 'today'} replace />;
}

/** Today (R01): the day's queue. Someone who can't see the calendar sees how far the setup is instead. */
export default function ClinicHome() {
  const { user, to } = useClinic();
  const seesToday = granted(user.permissions?.['calendar.view']);
  const { data, error, reload } = useClinicData(seesToday ? null : '/home');
  if (seesToday) return <TodayBoard />;
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const { checklist, clinic } = data;
  return (
    <div className="page narrow">
      <Greeting user={user} clinic={clinic} />
      <SetupCard checklist={checklist} allSet={setupDone(checklist)} pct={Math.round((checklist.done / checklist.total) * 100)} user={user} to={to} />
    </div>
  );
}

function Greeting({ user, clinic }) {
  return (
    <div className="page-head">
      <div>
        <h1>{greeting()}, {firstName(user.name)}</h1>
        <p className="sub">{clinic.name} · {user.roleLabel}</p>
      </div>
    </div>
  );
}

/**
 * Emergency booking on or off, right from the Dashboard. Setup roles switch it (the times, fee and who takes them
 * stay as set in Clinic setup → Booking rules); everyone else sees whether it's on. With no times set yet, turning it
 * on opens Booking rules to set them.
 */
function EmergencyCard() {
  const { user, to, api } = useClinic();
  const meta = useClinicMeta();
  const navigate = useNavigate();
  const { data, reload } = useClinicData('/special-bookings');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  if (!data) return null;
  const e = data.emergency;
  const can = !!user.canManageSetup;
  const toggle = async () => {
    if (!e.enabled && !e.windows.length) {
      navigate(to('setup/booking'));
      return;
    }
    setBusy(true);
    setProblem(null);
    try {
      await api('/special-bookings', { method: 'PUT', body: { emergency: { ...e, enabled: !e.enabled }, other: data.other } });
      await reload();
    } catch (err) {
      setProblem(Object.values(err.fields ?? {})[0] ?? err.message);
    } finally {
      setBusy(false);
    }
  };
  const fee = e.price != null ? formatMoney(e.price, meta.currency?.code || 'INR') : null;
  return (
    <section className={`card emg-card${e.enabled ? ' on' : ''}`} aria-labelledby="emg-title">
      <span className="emg-ic" aria-hidden="true"><Icon name="alert" size={20} /></span>
      <div className="emg-body">
        <h2 id="emg-title">Emergency booking <span className={`badge ${e.enabled ? 'danger' : 'muted'}`}>{e.enabled ? 'On' : 'Off'}</span></h2>
        <p className="muted small">
          {e.enabled
            ? <>Patients can book emergency visits online{e.times ? <> · <b>{e.times}</b></> : null} · {e.durationMin} min{fee ? ` · ${fee}` : ''}</>
            : 'Patients can only book regular visits online.'}
        </p>
        {problem && <p className="error small mt-4" role="alert">{problem}</p>}
      </div>
      {can && (
        <div className="emg-side">
          <Link to={to('setup/booking')} className="btn sm">Edit times</Link>
          <label className="emg-toggle">
            <input type="checkbox" role="switch" className="pt-switch emg-switch" checked={e.enabled} disabled={busy} onChange={toggle} aria-label="Take emergency bookings online" />
            <span className="sr-only">Take emergency bookings online</span>
          </label>
        </div>
      )}
    </section>
  );
}

/** Dashboard: the setup banner while the setup isn't finished, then the overview charts. */
export function Dashboard() {
  const { user, to, notice, setNotice, info } = useClinic();
  const allowed = seesDashboard(user);
  const { data, error, reload } = useClinicData(allowed ? '/home' : null);
  // Everyone else: figures for their own job (MyDashboard.jsx).
  if (!allowed) {
    return (
      <div className="page dashboard-page">
        <Greeting user={user} clinic={info?.clinic ?? { name: '' }} />
        <AttendanceCard />
        <TaskBox />
        <MyDashboard emergency={<EmergencyCard />} />
      </div>
    );
  }
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const { checklist, clinic } = data;
  const allSet = setupDone(checklist);
  const pct = Math.round((checklist.done / checklist.total) * 100);
  const seesCharts = granted(user.permissions?.['reports.view']);
  const showsSetup = !allSet && user.canManageSetup;
  const nextItem = checklist.items.find((i) => !i.done && !i.soon && !i.blocked && i.path);

  return (
    <div className="page dashboard-page">
      <Greeting user={user} clinic={clinic} />
      <AttendanceCard />
      <TaskBox />

      {notice && (
        <div className="alert warn row mb-16" role="status">
          <span>{notice}</span>
          <button type="button" className="linklike" style={{ marginLeft: 'auto' }} onClick={() => setNotice(null)}>Dismiss</button>
        </div>
      )}

      {showsSetup && (
        <section className="hero home-hero" aria-labelledby="setup-title">
          <div className="hero-icon" aria-hidden="true"><Icon name="building" size={28} /></div>
          <div className="hero-body">
            <h2 id="setup-title">Set up your clinic</h2>
            <p>Finish these so your team can start taking bookings. You can come back to any step.</p>
            <div className="setup-bar-hero" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
          </div>
          <div className="home-hero-side">
            <div className="setup-progress" aria-label={`${checklist.done} of ${checklist.total} done`}>
              <b>{checklist.done}<span>/{checklist.total}</span></b>
              <span>done</span>
            </div>
            {nextItem && (
              <Link to={to(nextItem.path)} className="btn hero-btn" aria-label={`Next step: ${nextItem.label.toLowerCase()}`}>
                Next: {nextItem.label} <Icon name="arrow" />
              </Link>
            )}
          </div>
        </section>
      )}
      {/* Without charts or a banner (a setup role that can't see reports, once setup is done), the steps instead. */}
      {!showsSetup && !seesCharts && <SetupCard checklist={checklist} allSet={allSet} pct={pct} user={user} to={to} />}
      {seesCharts ? <div className={showsSetup ? 'mt-8' : ''}><HomeCharts extra={<EmergencyCard />} /></div> : <EmergencyCard />}
    </div>
  );
}

/** The setup steps (Today for someone who can't see the calendar, or a Dashboard without charts). */
function SetupCard({ checklist, allSet, pct, user, to }) {
  const nextKey = checklist.items.find((i) => !i.done && !i.soon && !i.blocked && i.path)?.key;
  return (
    <section className="card setup-card" aria-labelledby="setup-title">
      <div className="setup-head">
        <div>
          <h2 id="setup-title">{allSet ? 'Your clinic is set up' : 'Set up your clinic'}</h2>
          <p className="muted">
            {allSet
              ? 'Everything you can set up so far is done. Online booking comes next.'
              : user.canManageSetup
                ? 'Finish these so your team can start taking bookings. You can come back to any step.'
                : 'Your clinic owner is setting these up.'}
          </p>
        </div>
        <div className="setup-progress" aria-label={`${checklist.done} of ${checklist.total} done`}>
          <b>{checklist.done}<span>/{checklist.total}</span></b>
          <span>done</span>
        </div>
      </div>
      <div className="setup-bar" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
      <ol className="setup-list">
        {checklist.items.map((item, i) => (
          <ChecklistItem key={item.key} item={item} n={i + 1} canManage={user.canManageSetup} to={to} next={item.key === nextKey} />
        ))}
      </ol>
    </section>
  );
}
