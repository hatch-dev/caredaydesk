// A02.2 Hours & holidays: when the clinic is open each week, and the dates it is closed or open shorter hours.
// Practitioners are only bookable inside these; their own hours and leave are on each person in Staff & roles.
import { useState } from 'react';
import OutsideList from './OutsideList.jsx';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Field, Loading, Modal } from '../components/ui.jsx';
import { useClinicMeta } from './ClinicLayout.jsx';
import { ReadOnlyNote, SaveMessage, useSaver } from './SetupKit.jsx';
import { useClinic, useClinicData } from './session.jsx';
import WeekEditor, { DAY_KEYS, copyWeek, dayMinutes, fmtMinutes } from './WeekEditor.jsx';

// Suggested until the clinic saves its own: Monday to Saturday, 9 to 1 and 5 to 8; Sunday closed.
const SUGGESTED = Object.fromEntries(
  DAY_KEYS.map((d) => [d, d === 'sun' ? [] : [{ from: '09:00', to: '13:00' }, { from: '17:00', to: '20:00' }]]),
);
const utc = (iso, opts) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' });
const dayOf = (iso) => utc(iso, { day: 'numeric' });
const monthOf = (iso) => utc(iso, { month: 'short' });
const weekdayOf = (iso) => utc(iso, { weekday: 'long' });
const fmtDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

const range = (from, to) => [{ from, to }];
/** Common weeks to start from; the clinic adjusts any day after. */
const PRESETS = [
  { label: 'Mon–Fri, 9–6', week: { mon: range('09:00', '18:00'), tue: range('09:00', '18:00'), wed: range('09:00', '18:00'), thu: range('09:00', '18:00'), fri: range('09:00', '18:00'), sat: [], sun: [] } },
  { label: 'Mon–Sat, 9–1 and 5–8', week: SUGGESTED },
  { label: 'Every day, 9–9', week: Object.fromEntries(DAY_KEYS.map((d) => [d, range('09:00', '21:00')])) },
];

function OpeningHours({ hours, days, canManage, onSaved }) {
  const { api } = useClinic();
  const [saved, setSaved] = useState(() => copyWeek(hours ?? SUGGESTED));
  const [week, setWeek] = useState(() => copyWeek(hours ?? SUGGESTED));
  const [errors, setErrors] = useState({});
  const saver = useSaver();
  const dirty = JSON.stringify(week) !== JSON.stringify(saved);
  const openDays = DAY_KEYS.filter((d) => week[d]?.length).length;
  const total = DAY_KEYS.reduce((n, d) => n + dayMinutes(week[d]), 0);

  const change = (next) => {
    saver.clear();
    setWeek(next);
  };
  const submit = async (e) => {
    e.preventDefault();
    const r = await saver.run(() => api('/hours', { method: 'PUT', body: { hours: week } }), setErrors);
    if (r) {
      setSaved(copyWeek(week));
      onSaved(r.profile.hours, r.outside);
    }
  };
  const copyMonday = () => change({ ...week, ...Object.fromEntries(['tue', 'wed', 'thu', 'fri'].map((d) => [d, week.mon.map((x) => ({ ...x }))])) });

  return (
    <form onSubmit={submit} noValidate>
      <section className="card setup-form-card hours-card" aria-labelledby="hours-title">
        <div className="setup-card-head">
          <div>
            <h2 id="hours-title">Opening hours</h2>
            <p className="muted small">Practitioners can only be booked inside these hours. Tick the days you open; add a session for a break.</p>
          </div>
        </div>
        {canManage && (
          <div className="hours-tools" role="group" aria-label="Quick fill">
            <span className="hours-tools-label">Quick fill:</span>
            {PRESETS.map((p) => (
              <button key={p.label} type="button" className="chip-btn" onClick={() => change(copyWeek(p.week))}>{p.label}</button>
            ))}
            <span className="hours-tools-sep" aria-hidden="true" />
            <button type="button" className="chip-btn" onClick={copyMonday}>Copy Monday to weekdays</button>
          </div>
        )}
        {!hours && <div className="alert info mb-12" role="note">These are suggested hours. Change them to your clinic’s and save.</div>}
        <WeekEditor id="hours" days={days} value={week} onChange={change} errors={errors} disabled={!canManage} compact />
        {errors._ && <p className="error-text mt-8" role="alert">{errors._}</p>}
        <div className="hours-foot">
          <p className="hours-summary">
            <b>{openDays ? `Open ${openDays} ${openDays === 1 ? 'day' : 'days'} a week` : 'Closed every day'}</b>
            {total > 0 && <span> · {fmtMinutes(total)} in total</span>}
            {canManage && (dirty || !hours) && <span className="hours-dirty"> · {hours ? 'Unsaved changes' : 'Not saved yet'}</span>}
          </p>
          {canManage && (
            <>
              <span className="setup-save-msg" aria-live="polite"><SaveMessage saver={saver} /></span>
              <button type="submit" className="btn primary" disabled={saver.busy || (!dirty && !!hours)}>{saver.busy ? 'Saving…' : 'Save opening hours'}</button>
            </>
          )}
        </div>
      </section>
    </form>
  );
}

/** Add or change a holiday: closed all day, or open shorter hours. Saved straight away. */
function HolidayDialog({ entry, today, onClose, onSaved }) {
  const { api } = useClinic();
  const [date, setDate] = useState(entry?.date ?? '');
  const [name, setName] = useState(entry?.name ?? '');
  const [closed, setClosed] = useState(entry ? entry.closed : true);
  const [from, setFrom] = useState(entry?.from ?? '09:00');
  const [to, setTo] = useState(entry?.to ?? '13:00');
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const call = async (fn, message) => {
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const r = await fn();
      onSaved(r.holidays, message ?? r.message, r.outside);
    } catch (err) {
      setErrors(err.fields ?? {});
      setError(err);
      setBusy(false);
    }
  };
  const save = (e) => {
    e.preventDefault();
    const body = { date, name, closed, from: closed ? '' : from, to: closed ? '' : to };
    call(() => (entry ? api(`/holidays/${entry.id}`, { method: 'PUT', body }) : api('/holidays', { method: 'POST', body })));
  };

  if (confirmRemove) {
    return (
      <Modal
        title={`Remove ${entry.name}?`}
        onClose={onClose}
        actions={(
          <>
            <button type="button" className="btn" onClick={() => setConfirmRemove(false)} disabled={busy}>Keep it</button>
            <button type="button" className="btn danger-solid" disabled={busy} onClick={() => call(() => api(`/holidays/${entry.id}`, { method: 'DELETE' }), `${entry.name} removed.`)}>
              {busy ? 'Removing…' : 'Remove'}
            </button>
          </>
        )}
      >
        <p className="muted">{fmtDate(entry.date)} goes back to the usual opening hours.</p>
      </Modal>
    );
  }

  return (
    <Modal title={entry ? 'Edit holiday' : 'Add holiday'} onClose={onClose}>
      <form onSubmit={save} noValidate className="grid">
        <div className="form-grid">
          <Field label="Date *" htmlFor="holiday-date" error={errors.date}>
            <input id="holiday-date" type="date" className="input" value={date} min={today} onChange={(e) => setDate(e.target.value)} />
          </Field>
          <Field label="Name *" htmlFor="holiday-name" error={errors.name}>
            <input id="holiday-name" className="input" value={name} maxLength={60} placeholder="e.g. Diwali" onChange={(e) => setName(e.target.value.replace(/^\s+/, ''))} />
          </Field>
        </div>
        <fieldset className="leave-kinds">
          <legend className="sr-only">Hours that day</legend>
          <label className={`role-choice${closed ? ' on' : ''}`}>
            <input type="radio" name="holiday-kind" checked={closed} onChange={() => setClosed(true)} />
            <span className="role-choice-text"><b>Closed</b><span>No bookings all day.</span></span>
          </label>
          <label className={`role-choice${!closed ? ' on' : ''}`}>
            <input type="radio" name="holiday-kind" checked={!closed} onChange={() => setClosed(false)} />
            <span className="role-choice-text"><b>Shorter hours</b><span>Open only for these hours.</span></span>
          </label>
        </fieldset>
        {!closed && (
          <div className="form-grid">
            <Field label="Opens *" htmlFor="holiday-from" error={errors.from}>
              <input id="holiday-from" type="time" step={300} className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
            </Field>
            <Field label="Closes *" htmlFor="holiday-to" error={errors.to}>
              <input id="holiday-to" type="time" step={300} className="input" value={to} onChange={(e) => setTo(e.target.value)} />
            </Field>
          </div>
        )}
        {error && !Object.keys(error.fields ?? {}).length && <div className="alert error" role="alert">{error.message}</div>}
        <div className="actions">
          {entry && <button type="button" className="btn danger" style={{ marginRight: 'auto' }} onClick={() => setConfirmRemove(true)} disabled={busy}>Remove</button>}
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : entry ? 'Save holiday' : 'Add holiday'}</button>
        </div>
      </form>
    </Modal>
  );
}

function Holidays({ holidays, today, canManage, onChange }) {
  const [dialog, setDialog] = useState(null); // { entry: holiday | null }
  const [message, setMessage] = useState(null);
  return (
    <section className="card setup-form-card mt-16" aria-labelledby="holidays-title">
      <div className="setup-card-head">
        <div>
          <h2 id="holidays-title">Holidays and closures</h2>
          <p className="muted small" aria-live="polite">{message ?? 'Days the clinic is closed or open shorter hours. Saved as you add them.'}</p>
        </div>
        {canManage && (
          <button type="button" className="btn sm" onClick={() => { setMessage(null); setDialog({ entry: null }); }}>
            <Icon name="plus" size={15} /> Add holiday
          </button>
        )}
      </div>
      {holidays.length === 0 ? (
        <div className="holiday-empty">
          <span className="empty-icon" aria-hidden="true"><Icon name="clock" size={20} /></span>
          <div>
            <p><b>No holidays coming up.</b></p>
            <p className="muted small">Add festival days, clinic events or half days. Patients can’t book on a closed day.</p>
          </div>
        </div>
      ) : (
        <div className="table-wrap">
          <table className="table holiday-table">
            <thead>
              <tr><th scope="col">Date</th><th scope="col">Name</th><th scope="col">Hours</th>{canManage && <th scope="col"><span className="sr-only">Actions</span></th>}</tr>
            </thead>
            <tbody>
              {holidays.map((h) => (
                <tr key={h.id}>
                  <td>
                    <span className="holiday-date">
                      <span className="date-badge" aria-hidden="true"><b>{dayOf(h.date)}</b>{monthOf(h.date)}</span>
                      <span className="sr-only">{fmtDate(h.date)}</span>
                      <span aria-hidden="true" className="muted small">{weekdayOf(h.date)}</span>
                    </span>
                  </td>
                  <td className="holiday-name">{h.name}</td>
                  <td>{h.closed ? <span className="tag">Closed</span> : <span className="tag info-tag">{h.from} – {h.to}</span>}</td>
                  {canManage && (
                    <td className="right">
                      <button type="button" className="btn sm" aria-label={`Edit ${h.name}`} onClick={() => { setMessage(null); setDialog({ entry: h }); }}>Edit</button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {dialog && (
        <HolidayDialog
          entry={dialog.entry}
          today={today}
          onClose={() => setDialog(null)}
          onSaved={(list, msg, outside) => { onChange(list, outside); setMessage(msg); setDialog(null); }}
        />
      )}
    </section>
  );
}

export default function SetupHours() {
  const { user } = useClinic();
  const meta = useClinicMeta();
  const { data, error, reload, setData } = useClinicData('/hours');
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const canManage = user.canManageSetup;
  return (
    <>
      {!canManage && <ReadOnlyNote />}
      <OpeningHours hours={data.hours} days={meta.days} canManage={canManage} onSaved={(hours, outside) => setData({ ...data, hours, outside })} />
      <Holidays holidays={data.holidays} today={data.today} canManage={canManage} onChange={(holidays, outside) => setData({ ...data, holidays, outside })} />
      <OutsideList items={data.outside} showPractitioner />
    </>
  );
}
