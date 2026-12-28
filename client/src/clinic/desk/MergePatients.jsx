// Merge duplicate patients: find the other record of the same person, see both side by side, choose the one to keep.
// Everything on the other moves to it; there is no undo, so the button says what happens and a different date of birth
// needs its own tick.
import { useState } from 'react';
import { ErrorBox, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { patientLine, usePatientSearch } from './deskKit.jsx';
import '../../styles/desk-lists.css';

/** Who sees "Merge duplicate…": people who edit patients and manage the clinic. */
export const mayMerge = (user) => !user.support && user.permissions?.['patients.edit'] === true && user.permissions?.['setup.manage'] === true;

export default function MergePatients({ patient, onClose, onDone }) {
  const { api } = useClinic();
  const tz = useClinicMeta()?.timezone;
  const [q, setQ] = useState('');
  const [other, setOther] = useState(null);
  const [picked, setPicked] = useState('');
  const [dobOk, setDobOk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);
  const [errors, setErrors] = useState({});
  const found = usePatientSearch(other ? '' : q);
  const { data, error, reload } = useClinicData(other ? `/patients/${patient.id}/merge?other=${other.id}` : null);
  const day = (iso, timeZone = 'UTC') => (iso ? new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone }) : '—');

  if (!other) {
    const list = found.patients.filter((p) => p.id !== patient.id);
    return (
      <Modal title="Merge duplicate" onClose={onClose} actions={<button type="button" className="btn" onClick={onClose}>Close</button>}>
        <p className="muted">Is {patient.name} registered twice? Find the other record.</p>
        <div className="field mt-12">
          <label htmlFor="merge-q">Other record</label>
          <input id="merge-q" type="search" className="input" value={q} onChange={(e) => setQ(e.target.value.replace(/^\s+/, ''))} placeholder="Search by name, mobile, email or patient ID" autoComplete="off" />
        </div>
        <ErrorBox error={found.error} />
        {q.trim().length >= 2 && (
          <ul className="dm-found" aria-label="Matching patients">
            {list.map((p) => (
              <li key={p.id}><button type="button" onClick={() => setOther(p)}><b>{p.name}</b><span className="muted small">{patientLine(p)}</span></button></li>
            ))}
            {!list.length && <li className="muted small" role="status">{found.busy || found.q !== q.trim() ? 'Searching…' : 'No other patients match.'}</li>}
          </ul>
        )}
      </Modal>
    );
  }

  const keepId = data?.mustKeep ?? picked;
  const keep = data?.patients.find((p) => p.id === keepId);
  const gone = data?.patients.find((p) => p.id !== keepId);
  const back = () => { setOther(null); setPicked(''); setDobOk(false); setFailure(null); setErrors({}); };
  const merge = async () => {
    setBusy(true); setFailure(null); setErrors({});
    try {
      const r = await api(`/patients/${patient.id}/merge`, { method: 'POST', body: { otherId: other.id, keepId, dobConfirmed: dobOk } });
      onDone(r);
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!err.fields) setFailure(err);
      setBusy(false);
    }
  };
  const ready = keep && (!data.dobDiffers || dobOk);
  return (
    <Modal title="Merge duplicate" onClose={busy ? undefined : onClose} actions={(
      <>
        <button type="button" className="btn" disabled={busy} onClick={back}>Back</button>
        {data && !data.refused && <button type="button" className="btn danger" disabled={busy || !ready} onClick={merge}>{busy ? 'Merging…' : 'Merge records'}</button>}
      </>
    )}>
      {error ? <ErrorBox error={error} onRetry={reload} /> : !data ? <Loading /> : (
        <div className="dm-body">
          {!data.refused && <p className="muted">{data.mustKeep ? 'The record with the patient portal account is the one kept.' : 'Which record do you want to keep?'}</p>}
          <div className="dm-sides" role="radiogroup" aria-label="Record to keep">
            {data.patients.map((p) => (
              <label key={p.id} className={`dm-side${p.id === keepId && !data.refused ? ' on' : ''}`}>
                <span className="dm-head">
                  {!data.refused && <input type="radio" name="keep" checked={p.id === keepId} disabled={!!data.mustKeep || busy} onChange={() => setPicked(p.id)} aria-label={`Keep ${p.name}, ${p.patientNo}`} />}
                  <span><b>{p.name}</b><span className="muted small block">{p.patientNo}</span></span>
                  {keep && !data.refused && <span className={`badge ${p.id === keepId ? 'ok' : 'muted'}`}>{p.id === keepId ? 'Keep' : 'Remove'}</span>}
                </span>
                <dl className="kv">
                  <dt>Date of birth</dt><dd className={data.dobDiffers ? 'dm-differs' : undefined}>{day(p.dateOfBirth)}</dd>
                  <dt>Mobile</dt><dd>{p.mobile || '—'}</dd>
                  <dt>Email</dt><dd className="dm-long">{p.email || '—'}</dd>
                  <dt>Visits</dt><dd>{p.visits}{p.lastVisit ? `, last ${day(p.lastVisit, tz)}` : ''}</dd>
                  {p.invoices != null && <><dt>Invoices</dt><dd>{p.invoices}</dd></>}
                  <dt>Documents</dt><dd>{p.documents}</dd>
                </dl>
              </label>
            ))}
          </div>
          {data.refused ? <div className="alert warn" role="status">{data.refused}</div> : (
            <>
              {data.dobDiffers && (
                <label className="dm-tick">
                  <input type="checkbox" checked={dobOk} onChange={(e) => setDobOk(e.target.checked)} />
                  <span>The dates of birth differ. I have checked that this is the same person.</span>
                </label>
              )}
              {keep && (
                <div className="alert warn" role="status">
                  <span>All visits, bills, documents and messages of {gone.name} ({gone.patientNo}) move to {keep.name} ({keep.patientNo}), and {gone.patientNo} is removed. <b>This can’t be undone.</b></span>
                </div>
              )}
            </>
          )}
          {Object.values(errors).map((m) => <p key={m} className="error" role="alert">{m}</p>)}
          <ErrorBox error={failure} />
        </div>
      )}
    </Modal>
  );
}
