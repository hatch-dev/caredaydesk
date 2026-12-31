// The links to the waiting-room screens: one per practitioner, for clinics where each has a waiting room, and one that
// shows everyone. Opened on the TV, no sign-in, queue numbers only.
import { useEffect, useState } from 'react';
import { BASE } from '../../api.js';
import { CopyButton, ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic } from '../session.jsx';

export default function QueueScreenDialog({ onClose }) {
  const { api, slug } = useClinic();
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const load = async (renew = false) => {
    setError(null);
    try {
      setData(await api('/queue-screen', { method: 'POST', body: { renew } }));
      if (renew) setNotice('New links made. Screens open on the old ones stop working.');
    } catch (err) {
      setError(err);
    }
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const url = data && `${window.location.origin}${BASE}/queue/${slug}/${data.key}`;
  const screens = data && [...data.practitioners.map((p) => ({ name: p.name, url: `${url}/${p.id}` })), { name: 'All practitioners', text: 'For one shared waiting room', url }];
  return (
    <Modal title="Waiting-room screens" onClose={onClose} actions={<button type="button" className="btn" onClick={onClose}>Close</button>}>
      <p className="muted">Patients get a number when they are checked in. Each practitioner has a screen for the TV in their waiting room: who is being seen and who is next, by number only. Checked-in patients can open it from the patient portal too.</p>
      {error ? <ErrorBox error={error} /> : !data ? <Loading /> : (
        <div className="mt-12">
          <ul className="screen-links">
            {screens.map((s) => (
              <li key={s.url}>
                <span><b>{s.name}</b>{s.text && <small className="muted">{s.text}</small>}</span>
                <CopyButton value={s.url} label="Copy link" />
                <a className="btn sm primary" href={s.url} target="_blank" rel="noopener" aria-label={`Open the screen: ${s.name}`}>Open</a>
              </li>
            ))}
          </ul>
          <p className="muted small mt-12" role="status">{notice ?? 'Anyone with a link can see the numbers.'} <button type="button" className="linklike small" onClick={() => load(true)}>Make new links</button></p>
        </div>
      )}
    </Modal>
  );
}
