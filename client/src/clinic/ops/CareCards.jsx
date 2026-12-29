// What the visit and the patient record show of the lab, the pharmacy and referrals, and the forms to order tests, to
// write the rows of a prescription and to change one after signing.
import { useEffect, useId, useState } from 'react';
import { Link } from 'react-router';
import { ErrorBox, Field, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { CardTitle, FieldError } from '../visit/visitKit.jsx';
import { onNotesChanged } from '../notesSignal.js';
import { Flag, LabStatus, RxStatus, plural, useAct, useFileUrl, useMoney, useWhen } from './opsKit.jsx';
import MedicineSearch from './MedicineSearch.jsx';
import { ReferForm, ReferralList } from './Referrals.jsx';

export function OrderTests({ patient, appointmentId, onClose, onDone }) {
  const { to } = useClinic();
  const { data, error } = useClinicData(`/patients/${patient.id}/lab-form`);
  const act = useAct();
  const money = useMoney();
  const [picked, setPicked] = useState([]);
  const [q, setQ] = useState('');
  const [urgent, setUrgent] = useState(false);
  const [note, setNote] = useState('');
  const send = async () => {
    const r = await act.run('order', `/patients/${patient.id}/lab-orders`, { tests: picked, priority: urgent ? 'urgent' : 'routine', note, ...(appointmentId ? { appointmentId } : {}) });
    if (r) onDone(`${r.number} is sent to the lab.`);
  };
  const shown = (data?.tests ?? []).filter((t) => t.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Modal wide title={`Order tests for ${patient.name}`} onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={!picked.length || !!act.busy} onClick={send}>{act.busy ? 'Sending…' : picked.length ? `Order ${plural(picked.length, 'test')}` : 'Order tests'}</button></>}>
      <ErrorBox error={error} />
      {!data && !error && <Loading />}
      {data && (data.tests.length === 0 ? (
        <p className="alert info">The test list is empty. {data.canAddTests ? <Link to={to('lab/tests')}>Add tests</Link> : 'Ask the lab or a manager to add the tests your clinic does.'}</p>
      ) : (
        <>
          {data.tests.length > 8 && <input className="input" type="search" aria-label="Search tests" placeholder="Search tests" value={q} onChange={(e) => setQ(e.target.value)} />}
          <div className="op-tests" role="group" aria-label="Tests">
            {shown.map((t) => (
              <label key={t.id} className="check">
                <input type="checkbox" checked={picked.includes(t.id)} onChange={() => { setPicked((x) => (x.includes(t.id) ? x.filter((y) => y !== t.id) : [...x, t.id])); act.clear('tests'); }} />
                <span><span className="title">{t.name}</span><span className="desc">{[t.category === 'imaging' ? 'Imaging' : t.sampleType, t.preparation, t.price != null && money(t.price)].filter(Boolean).join(' · ')}</span></span>
              </label>
            ))}
            {!shown.length && <p className="muted small">No tests match.</p>}
          </div>
          <FieldError error={act.errors.tests} />
          <Field label="Note for the lab (optional)" error={act.errors.note} htmlFor="lo-note" className="mt-12"><input id="lo-note" className="input" maxLength={500} placeholder="What you are looking for" value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <label className="check mt-12"><input type="checkbox" checked={urgent} onChange={(e) => setUrgent(e.target.checked)} /><span className="title">Urgent</span></label>
        </>
      ))}
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

/** What the lab released, without leaving the page: open until it is reviewed, one click away after. */
function LabResults({ o, mayReview }) {
  const { to } = useClinic();
  const url = useFileUrl();
  return (
    <details className="op-lab-out" open={!o.reviewedAt}>
      <summary>Results</summary>
      {o.results.map((t) => (
        <div key={t.id}>
          {o.results.length > 1 && <b className="small">{t.name}</b>}
          {t.components.length > 0 && (
            <dl>
              {t.components.map((c) => (
                <div key={c.key}>
                  <dt>{c.name}{c.range && <span className="muted small block">Normal: {c.range}</span>}</dt>
                  <dd><Flag flag={c.flag} label={c.flagLabel} /><span><b>{c.value}</b> {c.unit}</span></dd>
                </div>
              ))}
            </dl>
          )}
          {t.comment && <p className="op-comment">{t.comment}</p>}
        </div>
      ))}
      {o.reports.map((d) => <a key={d.id} className="block" href={url(`/lab/orders/${o.id}/reports/${d.id}`)} target="_blank" rel="noopener">{d.title}</a>)}
      {mayReview && !o.reviewedAt && <Link className="btn sm" to={to(`lab/orders/${o.id}`)}>Review</Link>}
    </details>
  );
}

/**
 * The patient's lab orders, with the results once the lab releases them. In a visit (`appointmentId`) a new order belongs
 * to that visit. Loads on its own, also when the lab releases something, so it doesn't touch the note being written.
 */
export function LabCard({ patient, appointmentId = null, canOrder }) {
  const { to, user } = useClinic();
  const when = useWhen();
  const { data, error, reload } = useClinicData(`/lab/orders?patient=${patient.id}&results=1`);
  useEffect(() => onNotesChanged(() => reload({ background: true })), [reload]);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState(null);
  const orders = data?.orders ?? [];
  return (
    <section className="card rec-card" aria-labelledby="lab-title">
      <CardTitle id="lab-title" icon="activity" tone="violet" title="Lab tests" sub={data && !orders.length ? 'None ordered.' : null}>
        {canOrder && <button type="button" className="btn sm" onClick={() => { setNotice(null); setOpen(true); }}>+ Order tests</button>}
      </CardTitle>
      <ErrorBox error={error} onRetry={reload} />
      {notice && <p className="alert success" role="status">{notice}</p>}
      {orders.length > 0 && (
        <ul className="rec-rows">
          {orders.slice(0, appointmentId ? 6 : 200).map((o) => (
            <li key={o.id}>
              <span><Link to={to(`lab/orders/${o.id}`)}><b>{o.tests.join(', ')}</b></Link><span className="muted small block">{o.number} · {when(o.orderedAt)}</span></span>
              <span className="op-badges">{o.flags && <Flag flag={o.flags.flag} label={o.flags.label} />}<LabStatus o={o} /></span>
              {o.results && <LabResults o={o} mayReview={user.permissions?.['clinical.write'] === true} />}
            </li>
          ))}
        </ul>
      )}
      {open && <OrderTests patient={patient} appointmentId={appointmentId} onClose={() => setOpen(false)} onDone={(m) => { setOpen(false); setNotice(m); reload(); }} />}
    </section>
  );
}

export function RxCard({ patient }) {
  const { to } = useClinic();
  const when = useWhen();
  const { data, error, reload } = useClinicData(`/prescriptions?patient=${patient.id}`);
  const list = data?.prescriptions ?? [];
  return (
    <section className="card rec-card" aria-labelledby="rxs-title">
      <CardTitle id="rxs-title" icon="file" tone="teal" title="Prescriptions" sub={data && !list.length ? 'None yet. They are written in a visit.' : null} />
      <ErrorBox error={error} onRetry={reload} />
      {list.length > 0 && (
        <ul className="rec-rows">
          {list.map((x) => (
            <li key={x.id}>
              <span><Link to={to(`prescriptions/${x.id}`)}><b>{x.items.map((i) => i.medicine).join(', ')}</b></Link><span className="muted small block">{x.number} · {when(x.signedAt)} · {x.practitioner}</span></span>
              <RxStatus x={x} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Referrals of a patient. */
export function ReferralsCard({ patient, appointmentId = null, canRefer }) {
  const { data, error, reload } = useClinicData(`/referrals?patient=${patient.id}`);
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState(null);
  const list = data?.referrals ?? [];
  return (
    <section className="card rec-card" aria-labelledby="ref-title">
      <CardTitle id="ref-title" icon="transfer" tone="amber" title="Referrals" sub={data && !list.length ? 'None yet.' : null}>
        {canRefer && <button type="button" className="btn sm" onClick={() => { setNotice(null); setOpen(true); }}>Refer</button>}
      </CardTitle>
      <ErrorBox error={error} onRetry={reload} />
      {notice && <p className="alert success" role="status">{notice}</p>}
      {list.length > 0 && <ReferralList list={list} clinic={data.clinic} hidePatient onChanged={async (m) => { setNotice(m); await reload(); }} />}
      {open && <ReferForm patient={patient} appointmentId={appointmentId} onClose={() => setOpen(false)} onDone={(m) => { setOpen(false); setNotice(m); reload(); }} />}
    </section>
  );
}

// ---------------------------------------------------------------- writing a prescription
export const EMPTY_RX = { medicine: '', dose: '', frequency: '', duration: '', route: '', quantity: '', instructions: '' };
const RX_LABEL = { medicine: 'Medicine', dose: 'Dose', frequency: 'How often', duration: 'For how long', route: 'How to take', quantity: 'Quantity', instructions: 'Instructions' };
const RX_PH = { medicine: 'e.g. Amoxicillin', dose: 'e.g. 500 mg', frequency: 'e.g. Twice a day', duration: 'e.g. 5 days', quantity: 'e.g. 10', instructions: 'e.g. After food' };

const RX_USUAL = {
  frequency: ['Once a day', 'Twice a day', '3 times a day', '4 times a day', 'Every 6 hours', 'Every 8 hours', 'At night', 'In the morning', 'When needed'],
  instructions: ['After food', 'Before food', 'With food', 'On an empty stomach', 'At bedtime', 'Apply on the skin'],
};
/** What the record says the patient reacts to. */
export const allergiesOf = (alerts = []) => alerts.filter((a) => /^allerg/i.test(a));
const wordsOf = (s) => s.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3);
/**
 * The allergy that names this medicine, by any of its names (written, on the list, generic). Only names are compared:
 * a related medicine, such as amoxicillin for a penicillin allergy, isn't found.
 */
export const clashOf = (names, allergies) => {
  const own = names.filter(Boolean).flatMap(wordsOf);
  return allergies.find((a) => wordsOf(a.replace(/^allerg\w*:?\s*/i, '')).some((x) => own.some((w) => x.includes(w) || w.includes(x))));
};
export function ClashNote({ clash }) {
  return clash ? <p className="rx-clash-text" role="alert">Check first. The record says: {clash}</p> : null;
}

/**
 * The rows of a prescription. Medicines on the clinic's list, and those the practitioner has written before (`known`), are
 * suggested; anything else can still be typed. A medicine the patient's `alerts` name as an allergy is marked.
 */
export function RxRows({ rows, routes = [], errors, onChange, locked = false, known = [], alerts = [] }) {
  const meta = useClinicMeta();
  const id = useId();
  const suggest = meta.modules?.pharmacy !== false && !locked;
  const allergies = allergiesOf(alerts);
  const set = (i, patch, k) => onChange(rows.map((r, j) => {
    if (j !== i) return r;
    const next = { ...r, ...patch };
    // Written before: its usual dose, how often and for how long, unless something is there already.
    const usual = k === 'medicine' && known.find((m) => m.medicine.toLowerCase() === next.medicine.trim().toLowerCase());
    if (usual) for (const f of ['dose', 'frequency', 'duration', 'route', 'instructions']) next[f] ||= usual[f] ?? '';
    return next;
  }), `prescription.${i}.${k}`);
  return (
    <>
    <ol className="cs-rx">
      {rows.map((r, i) => {
        const clash = clashOf([r.medicine], allergies);
        return (
        // eslint-disable-next-line react/no-array-index-key
        <li key={i} className={clash ? 'rx-clash' : undefined}>
          <span className="cs-rx-no" aria-hidden="true">{i + 1}</span>
          <div className="cs-rx-fields">
            {Object.keys(EMPTY_RX).map((k) => {
              const props = { 'aria-label': `${RX_LABEL[k]} ${i + 1}`, maxLength: k === 'instructions' ? 300 : 120, placeholder: locked ? '' : RX_PH[k], autoComplete: 'off', list: RX_USUAL[k] && `${id}-${k}` };
              return (
                <div key={k} className={`cs-rx-field rx-${k}`}>
                  <span className="cs-rx-label" aria-hidden="true">{RX_LABEL[k]}</span>
                  {k === 'medicine' && suggest ? (
                    <MedicineSearch inputProps={props} known={known} value={r.medicine ?? ''} onText={(v) => set(i, { medicine: v, medicineId: undefined }, k)} onPick={(m) => set(i, { medicine: m.name, medicineId: m.id }, k)} />
                  ) : k === 'route' ? (
                    <select className="input" aria-label={props['aria-label']} value={r.route ?? ''} onChange={(e) => set(i, { route: e.target.value }, k)}><option value="">Not said</option>{routes.map((x) => <option key={x}>{x}</option>)}</select>
                  ) : <input className="input" {...props} list={k === 'medicine' ? `${id}-medicines` : props.list} inputMode={k === 'quantity' ? 'decimal' : undefined} value={r[k] ?? ''} onChange={(e) => set(i, { [k]: e.target.value }, k)} />}
                  <FieldError error={errors[`prescription.${i}.${k}`]} />
                </div>
              );
            })}
            <ClashNote clash={clash} />
          </div>
          {!locked && <button type="button" className="btn sm cs-rx-x" aria-label={`Remove medicine ${i + 1}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>×</button>}
        </li>
        );
      })}
    </ol>
    <datalist id={`${id}-medicines`}>{known.map((m) => <option key={m.medicine} value={m.medicine} />)}</datalist>
    {Object.entries(RX_USUAL).map(([k, list]) => <datalist key={k} id={`${id}-${k}`}>{list.map((x) => <option key={x} value={x} />)}</datalist>)}
    </>
  );
}

/** After signing: a new prescription takes the place of the one in force, with the reason. */
export function RevisePrescription({ appointmentId, routes, alerts, inForce, onClose, onDone }) {
  const now = useClinicData(inForce ? `/prescriptions/${inForce.id}` : null);
  if (inForce && !now.data) return now.error ? <ErrorBox error={now.error} /> : null;
  const start = (now.data?.items ?? []).map((i) => ({ ...EMPTY_RX, ...Object.fromEntries(Object.keys(EMPTY_RX).map((k) => [k, i[k] ?? ''])), medicineId: i.listed?.id }));
  return <ReviseForm {...{ appointmentId, routes, alerts, inForce, onClose, onDone, start }} />;
}
function ReviseForm({ appointmentId, routes, alerts, inForce, onClose, onDone, start }) {
  const [rows, setRows] = useState(start.length ? start : [{ ...EMPTY_RX }]);
  const [reason, setReason] = useState('');
  const act = useAct();
  const save = async () => {
    const r = await act.run('rx', `/visits/${appointmentId}/prescription`, { prescription: rows, reason });
    if (r) onDone(inForce ? 'The new prescription replaces the earlier one.' : 'The prescription is saved.');
  };
  return (
    <Modal wide title={inForce ? 'Change the prescription' : 'Write a prescription'} onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Cancel</button><button type="button" className="btn primary" disabled={!!act.busy} onClick={save}>{act.busy ? 'Saving…' : 'Sign prescription'}</button></>}>
      {inForce && <p className="muted small mb-16">The one in force is kept on the record as replaced.</p>}
      <RxRows rows={rows} routes={routes} alerts={alerts} errors={act.errors} onChange={(v, k) => { setRows(v); if (k) act.clear(k); }} />
      <button type="button" className="btn sm mt-12" onClick={() => setRows((x) => [...x, { ...EMPTY_RX }])}>+ Add medicine</button>
      {inForce && <Field label="Why is it changed?" error={act.errors.reason} htmlFor="rx-why" className="mt-12"><input id="rx-why" className="input" maxLength={200} value={reason} onChange={(e) => { setReason(e.target.value); act.clear('reason'); }} /></Field>}
      <ErrorBox error={act.failure} />
    </Modal>
  );
}
