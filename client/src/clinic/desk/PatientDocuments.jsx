// The Documents card of the patient record: reports, scans and letters, encrypted on the server. Opening one is
// logged; sharing one shows it in the patient portal. With `visitId` it is a visit's Attachments card (V02): what is
// added there belongs to the visit and is on the patient's record too.
import { useRef, useState } from 'react';
import { BASE } from '../../api.js';
import Icon from '../../components/Icon.jsx';
import { useClinic } from '../session.jsx';

const day = (iso) => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
const size = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);
const titleOf = (name) => name.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/_+/g, ' ').trim().slice(0, 120);

// With `icon`, the heading carries an icon like the other cards of the patient record.
export default function PatientDocuments({ patientId, docs, visitId = null, heading = 'Documents', icon = false }) {
  const { api, slug } = useClinic();
  const [items, setItems] = useState(docs.items);
  const [file, setFile] = useState(null);
  const [title, setTitle] = useState('');
  const [share, setShare] = useState(false);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const input = useRef(null);
  const base = `/patients/${patientId}/documents`;

  const pick = (f) => {
    setError(null);
    if (!f) return;
    if (f.size > docs.maxMb * 1024 * 1024) {
      setError(`${f.name} is larger than ${docs.maxMb} MB.`);
      return;
    }
    setFile(f);
    setTitle(titleOf(f.name));
    setShare(false);
  };
  const cancel = () => {
    setFile(null);
    if (input.current) input.current.value = '';
  };
  const run = async (key, fn) => {
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(err.fields?.file ? `${err.fields.file}.` : err.message);
    } finally {
      setBusy(null);
    }
  };
  const upload = () => run('upload', async () => {
    const form = new FormData();
    form.append('title', title);
    if (share) form.append('share', 'true');
    if (visitId) form.append('visitId', visitId);
    form.append('file', file);
    const r = await api(base, { method: 'POST', form });
    setItems((x) => [r.document, ...x]);
    cancel();
  });
  const toggleShare = (d) => run(d.id, async () => {
    const r = await api(`${base}/${d.id}/share`, { method: 'POST', body: { shared: !d.shared } });
    setItems((x) => x.map((i) => (i.id === d.id ? r.document : i)));
  });
  const remove = (d) => {
    if (!window.confirm(`Remove “${d.title}” from the record?${d.shared ? ' The patient will no longer see it.' : ''}`)) return;
    run(d.id, async () => {
      await api(`${base}/${d.id}`, { method: 'DELETE' });
      setItems((x) => x.filter((i) => i.id !== d.id));
    });
  };

  return (
    <section className="card desk-card" aria-labelledby={`docs-title${visitId ? '-visit' : ''}`}>
      <div className="card-title-row">
        <span className="rec-title-ic">
          {icon && <span className="pt-ic blue" aria-hidden="true"><Icon name="file" size={16} /></span>}
          <h2 id={`docs-title${visitId ? '-visit' : ''}`}>{heading}</h2>
        </span>
        {docs.canUpload && !file && (
          <label className="btn sm">
            {icon && <Icon name="plus" size={14} />} Add
            <input ref={input} type="file" className="sr-only" aria-label={visitId ? 'Add an attachment' : 'Add a document'} accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => pick(e.target.files?.[0])} />
          </label>
        )}
      </div>
      {error && <p className="error-text small mt-8" role="alert">{error}</p>}
      {file && (
        <form className="doc-new mt-8" onSubmit={(e) => { e.preventDefault(); upload(); }}>
          <div className="field">
            <label htmlFor="doc-title">Title</label>
            <input id="doc-title" className="input" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} />
            <span className="muted small">{file.name} · {size(file.size)}</span>
          </div>
          {docs.canShare && (
            <label className="check"><input type="checkbox" checked={share} onChange={(e) => setShare(e.target.checked)} /><span className="title">Share with the patient</span></label>
          )}
          <div className="row">
            <button className="btn sm primary" disabled={busy === 'upload'}>{busy === 'upload' ? 'Uploading…' : 'Upload'}</button>
            <button type="button" className="btn sm ghost" onClick={cancel} disabled={busy === 'upload'}>Cancel</button>
          </div>
        </form>
      )}
      <ul className="record-list mt-8">
        {items.map((d) => (
          <li key={d.id}>
            <span>
              <a href={`${BASE}/api/clinic/${slug}${base}/${d.id}`} target="_blank" rel="noopener">{d.title}</a>
              <span className="muted small"> {day(d.uploadedAt)} · {size(d.size)}</span>
              {d.fromPatient ? <> <span className="badge ok">From the patient</span></> : d.shared && <> <span className="badge info">Shared</span></>}
            </span>
            {(docs.canShare || docs.canUpload) && (
              <span className="row">
                {docs.canShare && !d.fromPatient && <button type="button" className="btn sm ghost" disabled={busy === d.id} onClick={() => toggleShare(d)}>{d.shared ? 'Stop sharing' : 'Share'}</button>}
                {docs.canUpload && <button type="button" className="btn sm ghost danger" disabled={busy === d.id} onClick={() => remove(d)} aria-label={`Remove ${d.title}`}>Remove</button>}
              </span>
            )}
          </li>
        ))}
        {!items.length && !file && <li className="muted">{visitId ? 'Nothing attached, such as an X-ray or a report.' : 'No documents yet.'}</li>}
      </ul>
    </section>
  );
}
