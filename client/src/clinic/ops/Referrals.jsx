// Referrals between colleagues and to outside clinics. A colleague accepts, then writes the outcome; a letter can be
// printed for one sent outside.
import { useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import PrintSheet, { Letterhead, PrintAllergies, doctorWho, patientWho, printDay } from '../../components/PrintSheet.jsx';
import { ErrorBox, Field, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { ClinicalDetails } from '../visit/ConsultationSheet.jsx';
import { Empty, Seg, Toolbar } from '../pageKit.jsx';
import { Ask, PageHead, Said, useAct, useFilter, useWhen } from './opsKit.jsx';

const TONE = { sent: 'warn', accepted: 'info', completed: 'ok', declined: 'danger', cancelled: 'muted' };
const ASK = {
  decline: { title: 'Decline this referral?', text: 'The sender sees why.', label: 'Reason', button: 'Decline', danger: true, message: 'Declined.' },
  complete: { title: 'Write the outcome', text: 'It goes back to the sender and closes the referral.', label: 'Outcome', button: 'Save outcome', message: 'The outcome is saved.' },
  cancel: { title: 'Cancel this referral?', label: 'Reason', button: 'Cancel referral', danger: true, message: 'Cancelled.' },
};

/** Sends a patient to a colleague, or to someone outside. */
export function ReferForm({ patient, appointmentId, onClose, onDone }) {
  const { data, error } = useClinicData(`/patients/${patient.id}/referral-form`);
  const act = useAct();
  const [inside, setInside] = useState(true);
  const [f, setF] = useState({ toUserId: '', toName: '', toPlace: '', specialty: '', urgency: 'routine', reason: '' });
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); act.clear(k); };
  const colleague = inside && data?.colleagues.length > 0;
  const send = async () => {
    const { toUserId, toName, toPlace, ...rest } = f;
    if (colleague && !toUserId) { act.setErrors({ toUserId: 'Choose a colleague' }); return; }
    const r = await act.run('send', `/patients/${patient.id}/referrals`, { ...rest, ...(colleague ? { toUserId } : { toName, toPlace }), ...(appointmentId ? { appointmentId } : {}) });
    if (r) onDone(`Referral ${r.number} is ${colleague ? 'sent' : 'saved. Print its letter below'}.`);
  };
  return (
    <Modal wide title={`Refer ${patient.name}`} onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={!data || !!act.busy} onClick={send}>{act.busy ? 'Sending…' : 'Send referral'}</button></>}>
      <ErrorBox error={error} />
      {!data && !error && <Loading />}
      {data && (
        <div className="form-grid">
          {data.colleagues.length > 0 && (
            <div className="full seg pk-seg" role="group" aria-label="Refer to">
              {[[true, 'A colleague here'], [false, 'Someone outside']].map(([k, l]) => <button key={l} type="button" className={inside === k ? 'on' : ''} aria-pressed={inside === k} onClick={() => setInside(k)}>{l}</button>)}
            </div>
          )}
          {colleague ? (
            <Field label="Colleague" error={act.errors.toUserId} htmlFor="rf-to"><select id="rf-to" className="input" value={f.toUserId} onChange={(e) => set('toUserId', e.target.value)}><option value="">Choose…</option>{data.colleagues.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>
          ) : (
            <>
              <Field label="Refer to" error={act.errors.toName} htmlFor="rf-name"><input id="rf-name" className="input" maxLength={120} placeholder="Name of the doctor or service" value={f.toName} onChange={(e) => set('toName', e.target.value)} /></Field>
              <Field label="Hospital or clinic (optional)" error={act.errors.toPlace} htmlFor="rf-place"><input id="rf-place" className="input" maxLength={160} value={f.toPlace} onChange={(e) => set('toPlace', e.target.value)} /></Field>
            </>
          )}
          <Field label="Specialty (optional)" error={act.errors.specialty} htmlFor="rf-spec"><input id="rf-spec" className="input" maxLength={80} placeholder="e.g. Cardiology" value={f.specialty} onChange={(e) => set('specialty', e.target.value)} /></Field>
          <Field label="How soon" htmlFor="rf-urg"><select id="rf-urg" className="input" value={f.urgency} onChange={(e) => set('urgency', e.target.value)}><option value="routine">Routine</option><option value="urgent">Urgent</option></select></Field>
          <Field className="full" label="Why" error={act.errors.reason} htmlFor="rf-why"><textarea id="rf-why" className="textarea" rows={4} maxLength={2000} placeholder="What you found and what you ask for" value={f.reason} onChange={(e) => set('reason', e.target.value)} /></Field>
        </div>
      )}
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

/** The letter for someone outside, on the clinic's letterhead, with what the consultation it comes from found. */
function Letter({ r, letter, onDone }) {
  const { letterhead: head, patient: p } = letter;
  return (
    <PrintSheet onDone={onDone}>
      <Letterhead head={head} title="Referral letter" mark={r.urgency === 'urgent' && 'Urgent'} lines={[r.number, printDay(letter.date)]}
        who={[patientWho(p), { label: 'Referred to', name: r.to, lines: [r.specialty, r.place] }, doctorWho('Referred by', head)]}
        foot={[p.name, p.patientNo, r.number].filter(Boolean).join(' · ')}>
        <PrintAllergies alerts={p.alerts} />
        <p className="ps-body">Thank you for seeing {p.name}.</p>
        <h2>Reason for referral</h2>
        <p className="ps-body">{r.reason}</p>
        {letter.consultation && <ClinicalDetails c={letter.consultation} />}
      </Letterhead>
    </PrintSheet>
  );
}

/** `hidePatient`: inside a patient's card (a visit, their record), where each referral is stacked to fit a narrow column. */
export function ReferralList({ list, hidePatient = false, onChanged }) {
  const { api, to } = useClinic();
  const when = useWhen();
  const [ask, setAsk] = useState(null); // { action, r }
  const [print, setPrint] = useState(null); // { r, letter }
  const act = useAct();
  const post = (r, action, reply = '') => api(`/referrals/${r.id}/act`, { method: 'POST', body: { action, reply } });
  const accept = async (r) => { if (await act.run(`a:${r.id}`, `/referrals/${r.id}/act`, { action: 'accept' })) await onChanged('Accepted.'); };
  const letter = async (r) => {
    act.setFailure(null);
    try {
      setPrint({ r, letter: await api(`/referrals/${r.id}/letter`) });
    } catch (err) {
      act.setFailure(err);
    }
  };
  const outcome = (r) => r.can.complete && <button type="button" className="btn sm primary" onClick={() => setAsk({ action: 'complete', r })}>Write outcome</button>;
  return (
    <>
      {act.failure && <ErrorBox error={act.failure} />}
      <ul className={`rec-rows op-refs no-print${hidePatient ? ' in-card' : ''}`}>
        {list.map((r) => (
          <li key={r.id}>
            <div className="op-ref">
              <span className="op-badges">{hidePatient ? <b>{r.number}</b> : <Link to={to(`patients/${r.patient.id}`)}><b>{r.patient.name}</b></Link>}<span className={`badge ${TONE[r.status]}`}>{r.statusLabel}</span>{r.urgency === 'urgent' && <span className="badge error">Urgent</span>}</span>
              {hidePatient ? (
                <>
                  <span className="op-ref-to">To <b>{r.to}</b>{[r.place, r.specialty].filter(Boolean).map((x) => `, ${x}`).join('')}</span>
                  <span className="muted small">From {r.from} · {when(r.at)}</span>
                </>
              ) : <span className="muted small">{r.from} to {[r.to, r.place, r.specialty].filter(Boolean).join(', ')} · {when(r.at)}</span>}
              <span className="op-comment">{r.reason}</span>
              {r.reply && <span className="op-comment small"><b>{r.status === 'completed' ? 'Outcome' : 'Reply'}:</b> {r.reply}</span>}
            </div>
            <span className="op-row-actions">
              {hidePatient && outcome(r)}
              {!r.inside && r.status !== 'cancelled' && <button type="button" className="btn sm" onClick={() => letter(r)} aria-label={`Print the letter for ${r.number}`}><Icon name="file" size={14} /> Letter</button>}
              {r.can.cancel && <button type="button" className="btn sm" onClick={() => setAsk({ action: 'cancel', r })}>Cancel</button>}
              {r.can.decline && <button type="button" className="btn sm" onClick={() => setAsk({ action: 'decline', r })}>Decline</button>}
              {r.can.accept && <button type="button" className="btn sm primary" disabled={!!act.busy} onClick={() => accept(r)}>Accept</button>}
              {!hidePatient && outcome(r)}
            </span>
          </li>
        ))}
      </ul>
      {print && <Letter {...print} onDone={() => setPrint(null)} />}
      {ask && <Ask {...ASK[ask.action]} field="reply" onClose={() => setAsk(null)} onSend={async (reply) => { await post(ask.r, ask.action, reply); const m = ASK[ask.action].message; setAsk(null); await onChanged(m); }} />}
    </>
  );
}

export default function Referrals() {
  const { user } = useClinic();
  const [tab, setTab] = useFilter('tab', user.permissions?.['clinical.write'] ? 'received' : 'all');
  const { data, error, reload } = useClinicData(`/referrals?tab=${tab}`);
  const act = useAct();
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const c = data.counts;
  return (
    <div className="page desk-page pk-page op-page">
      <PageHead title="Referrals" sub="Open ones first. Refer a patient from their visit or their record." />
      <div className="no-print"><Said act={act} />
        <Toolbar><Seg label="Show" options={[['received', 'To me', c.received], ['sent', 'From me', c.sent], ['all', 'All', c.all]]} value={tab} onChange={setTab} /></Toolbar></div>
      {data.referrals.length === 0 ? <section className="card pk-list"><Empty icon="transfer">No referrals here.</Empty></section> : (
        <section className="card rec-card op-print-plain" aria-label="Referrals"><ReferralList list={data.referrals} onChanged={async (m) => { await reload(); act.setNotice(m); }} /></section>
      )}
    </div>
  );
}
