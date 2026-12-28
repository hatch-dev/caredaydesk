// "Send a report to the clinic" on Bills & records: a scan, a test result or an earlier prescription, as a PDF or photo.
import { useRef, useState } from 'react';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Modal } from '../components/ui.jsx';
import { FieldErr, portal } from './kit.jsx';

const titleOf = (name) => name.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/_+/g, ' ').trim().slice(0, 120);

export default function SendDocument({ places, maxMb, onSent }) {
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(0);
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const input = useRef(null);
  if (!places?.length) return null;
  const people = new Set(places.map((p) => p.patientId)).size > 1;
  const close = () => { setOpen(false); setFile(null); setTitle(''); setError(null); };
  const pick = (f) => {
    setError(null);
    if (!f) return;
    if (f.size > maxMb * 1024 * 1024) { setError({ fields: { file: `That file is larger than ${maxMb} MB` } }); return; }
    setFile(f);
    setTitle(titleOf(f.name));
  };
  const send = async () => {
    if (!file) { setError({ fields: { file: 'Choose a file' } }); return; }
    setBusy(true);
    setError(null);
    const form = new FormData();
    form.append('clinic', places[to].slug);
    form.append('patientId', places[to].patientId);
    form.append('title', title);
    form.append('file', file);
    try {
      await portal('/records/documents', { method: 'POST', form });
      onSent(`“${title || titleOf(file.name)}” was sent to ${places[to].clinic}.`);
      close();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const errors = error?.fields ?? {};
  return (
    <>
      <button type="button" className="btn sm pt-icon-btn" onClick={() => setOpen(true)}><Icon name="upload" size={14} />Send a report</button>
      {open && (
        <Modal title="Send a report to your clinic" onClose={close} actions={(
          <>
            <button type="button" className="btn" onClick={close}>Close</button>
            <button type="button" className="btn primary" disabled={busy} onClick={send}>{busy ? 'Sending…' : 'Send'}</button>
          </>
        )}>
          <p className="muted">A test result, scan or earlier prescription. It goes on your record, for the people who treat you.</p>
          {places.length > 1 && (
            <div className="field mt-12">
              <label htmlFor="sd-to">Send to</label>
              <select id="sd-to" className="input" value={to} onChange={(e) => setTo(Number(e.target.value))}>
                {places.map((p, i) => <option key={`${p.slug}-${p.patientId}`} value={i}>{p.clinic}{people ? `, for ${p.patient}` : ''}</option>)}
              </select>
              <FieldErr id="sd-to-err" msg={errors.clinic} />
            </div>
          )}
          <div className={`field mt-12${errors.file ? ' invalid' : ''}`}>
            <label htmlFor="sd-file">File</label>
            <input id="sd-file" ref={input} type="file" className="input" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => pick(e.target.files?.[0])} />
            <FieldErr id="sd-file-err" msg={errors.file} />
            <span className="hint">PDF or photo, up to {maxMb} MB</span>
          </div>
          {file && (
            <div className="field">
              <label htmlFor="sd-title">What is it?</label>
              <input id="sd-title" className="input" maxLength={120} value={title} placeholder="e.g. Blood test, May" onChange={(e) => setTitle(e.target.value)} />
            </div>
          )}
          {error && !Object.keys(errors).length && <ErrorBox error={error} />}
        </Modal>
      )}
    </>
  );
}
