// Running late: tell a practitioner's patients still to come today that they are behind. Shows who will be told first,
// then who couldn't be reached, to call them.
import { useState } from 'react';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { plural } from '../../format.js';
import { useClinic, useClinicData } from '../session.jsx';
import { Seg } from '../pageKit.jsx';
import '../../styles/desk-lists.css';

/** `practitionerId`: who the queue is showing, if one was picked. onDone(message) once everyone has been told. */
export default function RunningLate({ practitionerId = '', onClose, onDone }) {
  const { api } = useClinic();
  const { data, error, reload } = useClinicData('/running-late');
  const [who, setWho] = useState(practitionerId);
  const [minutes, setMinutes] = useState(15);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const [sent, setSent] = useState(null);
  const people = data?.practitioners ?? [];
  const p = people.find((x) => x.id === who) ?? people[0];
  const reach = p?.patients.filter((x) => !x.noContact) ?? [];
  const summary = (r) => `${plural(r.told, 'patient')} told that ${r.practitioner} is running about ${r.minutes} minutes late.`;
  const send = async () => {
    setBusy(true); setFailure(null);
    try {
      const r = await api('/running-late', { method: 'POST', body: { practitionerId: p.id, minutes } });
      if (r.notReached.length) setSent(r);
      else onDone(summary(r));
    } catch (err) {
      setFailure(err);
    }
    setBusy(false);
  };

  if (sent) {
    return (
      <Modal title="Running late" onClose={() => onDone(summary(sent))} actions={<button type="button" className="btn primary" onClick={() => onDone(summary(sent))}>Done</button>}>
        <p role="status">{summary(sent)}</p>
        <p className="mt-12"><b>Not reached, please call:</b></p>
        <ul className="dr-list">
          {sent.notReached.map((x) => <li key={x.id}><b>{x.time}</b><span>{x.name}</span>{x.mobile ? <a href={`tel:${x.mobile.replace(/[^\d+]/g, '')}`}>{x.mobile}</a> : <span className="muted">No mobile</span>}</li>)}
        </ul>
      </Modal>
    );
  }
  const ready = data?.on && p;
  return (
    <Modal title="Running late" onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Close</button>
        {ready && <button type="button" className="btn primary" disabled={busy || !reach.length} onClick={send}>{busy ? 'Sending…' : `Tell ${plural(reach.length, 'patient')}`}</button>}
      </>
    )}>
      {error ? <ErrorBox error={error} onRetry={reload} /> : !data ? <Loading />
        : !data.on ? <p className="muted">The “running late” message is turned off. The owner or a manager can turn it on in Messages.</p>
          : !p ? <p className="muted">No one is still to come today.</p> : (
            <div className="dr-body">
              <div className="field">
                <label htmlFor="late-who">Practitioner</label>
                <select id="late-who" className="input" value={p.id} onChange={(e) => { setWho(e.target.value); setFailure(null); }}>
                  {people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              </div>
              <div className="field">
                <span className="dr-label">Minutes late</span>
                <Seg label="Minutes late" value={minutes} onChange={(m) => { setMinutes(m); setFailure(null); }} options={data.minutes.map((m) => [m, String(m)])} />
              </div>
              <div>
                <p className="dr-label" id="late-list">Still to come today</p>
                <ul className="dr-list" aria-labelledby="late-list">
                  {p.patients.map((x) => <li key={x.id}><b>{x.time}</b><span>{x.name}</span>{x.noContact && <span className="badge warn">Can’t be messaged</span>}</li>)}
                </ul>
              </div>
              <ErrorBox error={failure} />
            </div>
          )}
    </Modal>
  );
}
