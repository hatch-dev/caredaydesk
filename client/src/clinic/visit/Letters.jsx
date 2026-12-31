// Letters on the clinic's letterhead: a medical certificate, a referral or any other. Written from a visit or from the
// patient's record, printed, and shared in the patient portal. An issued letter isn't edited: a wrong one is withdrawn.
import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import PrintSheet, { Letterhead, patientWho, printDay } from '../../components/PrintSheet.jsx';
import { ErrorBox, Modal } from '../../components/ui.jsx';
import { longDate } from '../desk/deskKit.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { CardTitle, FieldError } from './visitKit.jsx';
import '../../styles/visit-extras.css';

const BLANK = '____';
const KINDS = {
  certificate: {
    label: 'Medical certificate',
    text: ({ name, clinic, date }) => `This is to certify that ${name} was seen at ${clinic} on ${date}.\n\nThey are unfit for work or school from ${date} to ${BLANK} because of ${BLANK}.`,
  },
  referral: {
    label: 'Referral letter',
    text: ({ name, dob, diagnoses, medicines }) => `Thank you for seeing ${name}${dob ? `, born ${dob}` : ''}.\n\nReason for referral: ${BLANK}\n\nDiagnosis: ${diagnoses || BLANK}\nCurrent medicines: ${medicines || 'none'}\n\nPlease assess and advise.`,
  },
  letter: { label: 'Letter', text: () => '' },
};

function WriteLetter({ patient, visit, head, canShare, onClose, onDone }) {
  const { api } = useClinic();
  const facts = {
    name: patient.name, clinic: head.clinic, date: longDate(visit?.date ?? new Date().toISOString().slice(0, 10)), dob: patient.dateOfBirth ? longDate(patient.dateOfBirth) : '',
    diagnoses: visit?.diagnoses?.join('; ') ?? '', medicines: visit?.medicines?.join('; ') ?? '',
  };
  const start = (kind) => ({ kind, title: KINDS[kind].label, to: '', body: KINDS[kind].text(facts), share: false });
  const [f, setF] = useState(() => start('certificate'));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const errors = error?.fields ?? {};
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); if (errors[k]) setError(null); };
  const change = (kind) => {
    if (f.body.trim() && f.body !== KINDS[f.kind].text(facts) && !window.confirm('Start again with another kind of letter? What you wrote is lost.')) return;
    setF(start(kind));
    setError(null);
  };
  const issue = async (print) => {
    setBusy(true);
    setError(null);
    try {
      const r = await api(`/patients/${patient.id}/letters`, { method: 'POST', body: { ...f, appointmentId: visit?.appointmentId } });
      onDone(r.letter, print);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal title={`Letter for ${patient.name}`} onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Close</button>
        <button type="button" className="btn" disabled={busy} onClick={() => issue(false)}>Issue</button>
        <button type="button" className="btn primary" disabled={busy} onClick={() => issue(true)}>{busy ? 'Issuing…' : 'Issue and print'}</button>
      </>
    )}>
      <div className="field">
        <label htmlFor="lt-kind">Kind</label>
        <select id="lt-kind" className="input" value={f.kind} onChange={(e) => change(e.target.value)}>
          {Object.entries(KINDS).map(([k, x]) => <option key={k} value={k}>{x.label}</option>)}
        </select>
      </div>
      <div className={`field${errors.title ? ' invalid' : ''}`}>
        <label htmlFor="lt-title">Title</label>
        <input id="lt-title" className="input" maxLength={120} value={f.title} onChange={(e) => set('title', e.target.value)} />
        <FieldError error={errors.title} />
      </div>
      <div className={`field${errors.to ? ' invalid' : ''}`}>
        <label htmlFor="lt-to">To{f.kind === 'referral' ? '' : ' (optional)'}</label>
        <input id="lt-to" className="input" maxLength={200} placeholder={f.kind === 'referral' ? 'e.g. The cardiologist, City Hospital' : 'e.g. To whom it may concern'} value={f.to} onChange={(e) => set('to', e.target.value)} />
        <FieldError error={errors.to} />
      </div>
      <div className={`field${errors.body ? ' invalid' : ''}`}>
        <label htmlFor="lt-body">Letter</label>
        <textarea id="lt-body" className="textarea" rows={9} maxLength={6000} value={f.body} onChange={(e) => set('body', e.target.value)} />
        <FieldError error={errors.body} />
        <span className="hint">Fill in the blanks. Your name and registration number are added below it.</span>
      </div>
      {canShare && <label className="check"><input type="checkbox" checked={f.share} onChange={(e) => set('share', e.target.checked)} /><span className="title">Share with the patient in the portal</span></label>}
      {error && !Object.keys(errors).length && <ErrorBox error={error} />}
    </Modal>
  );
}

/** `visit` ({ appointmentId, date, diagnoses, medicines }) when opened from a visit: the letter is started from it. */
export default function Letters({ patient, visit = null }) {
  const { api } = useClinic();
  const base = `/patients/${patient.id}/letters`;
  const { data, error, reload } = useClinicData(base);
  const [writing, setWriting] = useState(false);
  const [printing, setPrinting] = useState(null);
  const [busy, setBusy] = useState(null);
  const [failure, setFailure] = useState(null);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return null;
  if (!data.letters.length && !data.canWrite) return null;
  const run = async (l, path, body) => {
    setBusy(l.id);
    setFailure(null);
    try {
      await api(`${base}/${l.id}/${path}`, { method: 'POST', body });
      await reload({ background: true });
    } catch (err) {
      setFailure(err);
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="card rec-card" aria-labelledby="letters-title">
      <CardTitle id="letters-title" icon="mail" tone="violet" title="Letters" sub={data.letters.length ? null : 'Certificates and referrals you issue show here.'}>
        {data.canWrite && <button type="button" className="btn sm" onClick={() => setWriting(true)}>+ Write a letter</button>}
      </CardTitle>
      {failure && <ErrorBox error={failure} />}
      {data.letters.length > 0 && (
        <ul className="rec-rows op-refs in-card letter-list">
          {data.letters.map((l) => (
            <li key={l.id} className={l.withdrawn ? 'withdrawn' : ''}>
              <div className="op-ref">
                <span className="op-badges"><b className="title">{l.title}</b>{l.withdrawn ? <span className="badge muted">Withdrawn</span> : l.shared && <span className="badge info">Shared</span>}</span>
                {l.to && <span className="op-ref-to">To <b>{l.to}</b></span>}
                <span className="muted small">{longDate(l.date)} · {l.author}</span>
              </div>
              {!l.withdrawn && (
                <span className="op-row-actions">
                  <button type="button" className="btn sm" onClick={() => setPrinting(l)} aria-label={`Print ${l.title}, ${longDate(l.date)}`}><Icon name="file" size={14} /> Print</button>
                  {data.canShare && <button type="button" className="btn sm" disabled={busy === l.id} onClick={() => run(l, 'share', { shared: !l.shared })}>{l.shared ? 'Stop sharing' : 'Share'}</button>}
                  {data.canWrite && <button type="button" className="btn sm danger" disabled={busy === l.id} aria-label={`Withdraw ${l.title}, ${longDate(l.date)}`}
                    onClick={() => window.confirm(`Withdraw “${l.title}”? It stays on the record, marked as withdrawn${l.shared ? ', and the patient no longer sees it' : ''}.`) && run(l, 'withdraw')}>Withdraw</button>}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {writing && <WriteLetter patient={patient} visit={visit} head={data.letterhead} canShare={data.canShare} onClose={() => setWriting(false)}
        onDone={(l, print) => { setWriting(false); if (print) setPrinting(l); reload({ background: true }); }} />}
      {printing && (
        <PrintSheet onDone={() => setPrinting(null)}>
          <Letterhead head={{ ...data.letterhead, practitioner: printing.author, qualifications: printing.qualifications, registrationNo: printing.registrationNo }} title={printing.title}
            lines={[printDay(printing.date)]} who={[patientWho(patient), { label: 'To', name: printing.to, lines: [] }]}>
            <p className="ps-body">{printing.body}</p>
          </Letterhead>
        </PrintSheet>
      )}
    </section>
  );
}
