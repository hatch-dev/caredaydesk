// The clinic app's landing, Dashboard and Today. Owners, managers and practitioners (whoever sets the clinic up or
// may see reports) land on the Dashboard: a greeting, the setup banner (progress and the next step) while the setup
// isn't finished, and the overview charts (HomeCharts.jsx). The full list of steps is in Clinic setup. Everyone else lands on Today (R01): the day's queue.
import { Link, Navigate } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { greeting } from '../format.js';
import { useClinic, useClinicData } from './session.jsx';
import { granted, seesDashboard } from './ClinicLayout.jsx';
import { TodayBoard } from './desk/Today.jsx';
import HomeCharts from './HomeCharts.jsx';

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
  return <Navigate to={seesDashboard(user) ? 'dashboard' : 'today'} replace />;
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

/** Dashboard: the setup banner while the setup isn't finished, then the overview charts. */
export function Dashboard() {
  const { user, to, notice, setNotice } = useClinic();
  const allowed = seesDashboard(user);
  const { data, error, reload } = useClinicData(allowed ? '/home' : null);
  if (!allowed) return <Navigate to={to('today')} replace />;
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
      {seesCharts && <div className={showsSetup ? 'mt-8' : ''}><HomeCharts /></div>}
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
