// The link to the waiting-room screen: opened on the TV, no sign-in, queue numbers only.
import { useEffect, useState } from 'react';
import { BASE } from '../../api.js';
import { CopyField, ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic } from '../session.jsx';

export default function QueueScreenDialog({ onClose }) {
  const { api, slug } = useClinic();
  const [key, setKey] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const load = async (renew = false) => {
    setError(null);
    try {
      setKey((await api('/queue-screen', { method: 'POST', body: { renew } })).key);
      if (renew) setNotice('New link made. Screens open on the old one stop working.');
    } catch (err) {
      setError(err);
    }
  };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const url = `${window.location.origin}${BASE}/queue/${slug}/${key}`;
  return (
    <Modal title="Waiting-room screen" onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Close</button>
        {key && <a className="btn primary" href={url} target="_blank" rel="noopener">Open the screen</a>}
      </>
    )}>
      <p className="muted">Patients get a number when they are checked in. Open this on the TV in the waiting room: it shows who is being seen and who is next, by number only.</p>
      {error ? <ErrorBox error={error} /> : !key ? <Loading /> : (
        <div className="mt-12">
          <CopyField value={url} label="Copy link" />
          <p className="muted small mt-8" role="status">{notice ?? 'Anyone with the link can see the numbers.'} <button type="button" className="linklike small" onClick={() => load(true)}>Make a new link</button></p>
        </div>
      )}
    </Modal>
  );
}
