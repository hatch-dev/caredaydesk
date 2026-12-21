// The clinic app's landing and Today. Owners and managers land on Reports (A01) once the setup is done; everyone else,
// and owners while the setup isn't finished, land on Today (R01). While the setup isn't finished, its owner and
// managers see a greeting and the setup checklist first, with Today below.
import { Link, Navigate } from 'react-router';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Loading } from '../components/ui.jsx';
import { greeting } from '../format.js';
import { useClinic, useClinicData } from './session.jsx';
import { granted } from './ClinicLayout.jsx';
import { TodayBoard } from './desk/Today.jsx';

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
const landsOnReports = (user) => ['owner', 'manager'].includes(user.role) && granted(user.permissions?.['reports.view']);

/** The clinic's root address: sends each person to their home screen. */
export function ClinicLanding() {
  const { user } = useClinic();
  const wantsReports = landsOnReports(user);
  const { data, error } = useClinicData(wantsReports ? '/home' : null);
  if (!wantsReports || error) return <Navigate to="today" replace />;
  if (!data) return <Loading />;
  return <Navigate to={setupDone(data.checklist) ? 'reports' : 'today'} replace />;
}

export default function ClinicHome() {
  const { user, to, notice, setNotice } = useClinic();
  const { data, error, reload } = useClinicData('/home');
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const { checklist, clinic } = data;
  const allSet = setupDone(checklist);
  const pct = Math.round((checklist.done / checklist.total) * 100);
  const seesToday = granted(user.permissions?.['calendar.view']);
  if (seesToday && (allSet || !user.canManageSetup)) return <TodayBoard />;
  const nextKey = checklist.items.find((i) => !i.done && !i.soon && !i.blocked && i.path)?.key;

  return (
    <>
      <div className={`page home-setup${seesToday ? '' : ' narrow'}`}>
        <div className="page-head">
          <div>
            <h1>{greeting()}, {firstName(user.name)}</h1>
            <p className="sub">{clinic.name} · {user.roleLabel}</p>
          </div>
        </div>

        {notice && (
          <div className="alert warn row mb-16" role="status">
            <span>{notice}</span>
            <button type="button" className="linklike" style={{ marginLeft: 'auto' }} onClick={() => setNotice(null)}>Dismiss</button>
          </div>
        )}
      </div>
      {/* Today's numbers and queue first; the setup steps below them. */}
      {seesToday && <TodayBoard embedded />}
      <div className={`page${seesToday ? ' home-setup-steps' : ' narrow home-setup-only'}`}>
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
      </div>
    </>
  );
}
