// One prescription: what the practitioner wrote, the patient's allergies, and for the pharmacy what to hand out from
// which batch (the first to expire is offered first). Taking medicine back and stopping short both ask why.
import { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import PrintSheet, { Letterhead, PrintAllergies, RxTable, doctorWho, patientWho } from '../../components/PrintSheet.jsx';
import { ErrorBox, Field, Loading, Modal } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { ListTable } from '../pageKit.jsx';
import { CardTitle, FieldError } from '../visit/visitKit.jsx';
import { Ask, Facts, PageHead, RxStatus, Said, shortDay, useAct, useWhen } from './opsKit.jsx';
import MedicineSearch from './MedicineSearch.jsx';
import { ClashNote, allergiesOf, clashOf } from './CareCards.jsx';
import '../../styles/visit-extras.css';

const doseLine = (i) => [i.dose, i.route, i.frequency, i.duration].filter(Boolean).join(' · ');
const batchLabel = (b) => `${b.batchNo} · ${b.qty} left${b.expiresOn ? ` · expires ${shortDay(b.expiresOn)}` : ''}`;
const r2 = (n) => Math.round(n * 100) / 100;

/** What to hand out of an item: as many batches as it takes, the first to expire first. */
function startLines(i, medicine = i.listed, batches = i.batches) {
  if (!medicine || !batches.length) return [{ batchId: '', qty: '' }];
  let left = i.quantity == null ? null : r2(i.quantity - i.dispensed);
  if (left == null) return [{ batchId: batches[0].id, qty: '' }];
  const out = [];
  for (const b of batches) {
    if (left <= 0) break;
    const n = Math.min(left, b.qty);
    out.push({ batchId: b.id, qty: String(n) });
    left = r2(left - n);
  }
  return out;
}

function DispenseItem({ item, st, allergies, onChange, errorsOf }) {
  const { api } = useClinic();
  const [other, setOther] = useState(false);
  const { medicine, batches, lines, reason, off } = st;
  const swapped = medicine && (!item.listed || medicine.id !== item.listed.id);
  // What is about to be given counts: the medicine written no longer does once another one takes its place.
  const clash = clashOf([medicine?.name, medicine?.genericName, !(swapped && item.listed) && item.medicine], allergies);
  const pick = async (m) => {
    const r = await api(`/medicines/${m.id}/batches`).catch(() => ({ batches: [] }));
    setOther(false);
    onChange({ ...st, medicine: m, batches: r.batches, lines: startLines(item, m, r.batches) });
  };
  const setLine = (n, k, v) => onChange({ ...st, lines: lines.map((l, j) => (j === n ? { ...l, [k]: v } : l)) });
  return (
    <li className={`op-disp${off ? ' off' : ''}${clash ? ' rx-clash' : ''}`}>
      <div className="op-disp-head">
        <div>
          <b>{item.medicine}</b>
          <span className="muted small block">{doseLine(item)}</span>
          {item.instructions && <span className="muted small block">{item.instructions}</span>}
          <span className="small block">{item.quantity == null ? 'No quantity written' : `Quantity ${item.quantity}`}{item.dispensed > 0 ? ` · ${item.dispensed} handed out` : ''}</span>
        </div>
        <label className="check"><input type="checkbox" checked={off} onChange={(e) => onChange({ ...st, off: e.target.checked })} /><span className="title">Not now</span></label>
      </div>
      <ClashNote clash={clash} />
      {!off && (
        <>
          {!medicine || other ? (
            <div className="op-pick">
              <MedicineSearch label={medicine ? 'Give a different medicine' : 'Not matched to your medicine list. Choose it'} onPick={pick} />
              {other && <button type="button" className="btn sm" onClick={() => setOther(false)}>Back</button>}
            </div>
          ) : (
            <>
              {swapped && <p className="small mt-8">Giving <b>{medicine.name}</b></p>}
              {!batches.length ? <p className="warn-text small mt-8">None in stock.</p> : lines.map((l, n) => {
                const err = errorsOf(n);
                return (
                  // eslint-disable-next-line react/no-array-index-key
                  <div key={n} className="op-batch">
                    <div className="field">
                      <label htmlFor={`b-${item.id}-${n}`}>Batch</label>
                      <select id={`b-${item.id}-${n}`} className="input" value={l.batchId} onChange={(e) => setLine(n, 'batchId', e.target.value)}>
                        {batches.map((b) => <option key={b.id} value={b.id}>{batchLabel(b)}</option>)}
                      </select>
                      <FieldError error={err.batchId} />
                    </div>
                    <div className="field">
                      <label htmlFor={`q-${item.id}-${n}`}>Hand out</label>
                      <div className="cs-unit"><input id={`q-${item.id}-${n}`} className="input" inputMode="decimal" value={l.qty} onChange={(e) => setLine(n, 'qty', e.target.value)} /><span aria-hidden="true">{medicine.unit}</span></div>
                      <FieldError error={err.qty} />
                    </div>
                    {lines.length > 1 && <button type="button" className="btn sm ghost" aria-label={`Remove batch ${n + 1} of ${item.medicine}`} onClick={() => onChange({ ...st, lines: lines.filter((_, j) => j !== n) })}>×</button>}
                    {err.itemId && <FieldError error={err.itemId} />}
                  </div>
                );
              })}
              {swapped && (
                <Field label="Why a different medicine?" error={errorsOf(0).substituteReason} htmlFor={`s-${item.id}`}>
                  <input id={`s-${item.id}`} className="input" maxLength={200} placeholder="e.g. Same medicine, other brand" value={reason} onChange={(e) => onChange({ ...st, reason: e.target.value })} />
                </Field>
              )}
              <div className="row op-links">
                {batches.length > lines.length && <button type="button" className="linklike small" onClick={() => onChange({ ...st, lines: [...lines, { batchId: batches.find((b) => !lines.some((l) => l.batchId === b.id)).id, qty: '' }] })}>Use another batch too</button>}
                <button type="button" className="linklike small" onClick={() => setOther(true)}>Give a different medicine</button>
              </div>
            </>
          )}
        </>
      )}
    </li>
  );
}

function Dispense({ rx, items, allergies, act }) {
  const open = items.filter((i) => !i.closed);
  const [st, setSt] = useState(() => Object.fromEntries(open.map((i) => [i.id, { medicine: i.listed, batches: i.batches, lines: startLines(i), reason: '', off: false }])));
  const [later, setLater] = useState(true);
  const [note, setNote] = useState('');
  // The lines sent, with where each came from, so an error finds its row again.
  const sent = useMemo(() => open.flatMap((i) => (st[i.id].off || !st[i.id].medicine ? [] : st[i.id].lines.map((l, n) => ({ item: i, n, l })).filter((x) => x.l.batchId && String(x.l.qty).trim()))), [open, st]);
  const givenOf = (i) => sent.filter((x) => x.item.id === i.id).reduce((s, x) => s + (Number(x.l.qty) || 0), 0);
  // Something is left when an item gets less than was written, or nothing at all.
  const short = open.filter((i) => (i.quantity == null ? !givenOf(i) : r2(i.dispensed + givenOf(i)) < i.quantity));
  const errorsOf = (id) => (n) => {
    const at = sent.findIndex((x) => x.item.id === id && x.n === n);
    return Object.fromEntries(['itemId', 'batchId', 'qty', 'substituteReason'].map((k) => [k, act.errors[`lines.${at}.${k}`]]));
  };
  const submit = (e) => {
    e.preventDefault();
    // Without a written quantity, what is given now is all of it. Short items close only when the rest isn't coming.
    const done = open.filter((i) => (short.includes(i) ? !later : i.quantity == null)).map((i) => i.id);
    act.run('dispense', `/prescriptions/${rx.id}/dispense`, { lines: sent.map((x) => ({ itemId: x.item.id, batchId: x.l.batchId, qty: x.l.qty, substituteReason: st[x.item.id].reason })), finish: done, note }, { message: (r) => `${r.statusLabel}.` });
  };
  return (
    <form onSubmit={submit} noValidate>
      <ol className="op-disps">
        {open.map((i) => <DispenseItem key={i.id} item={i} st={st[i.id]} allergies={allergies} errorsOf={errorsOf(i.id)} onChange={(v) => { setSt((x) => ({ ...x, [i.id]: v })); act.setErrors({}); }} />)}
      </ol>
      {short.length > 0 && (
        <div className="op-short">
          <p><b>Not everything is handed out:</b> {short.map((i) => i.medicine).join(', ')}</p>
          <div className="seg pk-seg" role="group" aria-label="The rest">
            {[[true, 'The rest later'], [false, 'The rest isn’t needed']].map(([k, l]) => <button key={l} type="button" className={later === k ? 'on' : ''} aria-pressed={later === k} onClick={() => setLater(k)}>{l}</button>)}
          </div>
          <Field label="Why" error={act.errors.note} htmlFor="d-note"><input id="d-note" className="input" maxLength={300} placeholder="e.g. Out of stock, more on Friday" value={note} onChange={(e) => { setNote(e.target.value); act.clear('note'); }} /></Field>
        </div>
      )}
      <FieldError error={act.errors.lines} />
      <div className="op-actions"><button className="btn primary" disabled={!!act.busy}>{act.busy === 'dispense' ? 'Saving…' : sent.length ? 'Hand out' : 'Save'}</button></div>
    </form>
  );
}

function TakeBack({ rx, line, onClose, onDone }) {
  const act = useAct();
  const out = r2(line.qty - line.returned);
  const [f, setF] = useState({ qty: String(out), reason: '', restock: false });
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); act.clear(k); };
  const go = async () => {
    const r = await act.run('back', `/prescriptions/${rx.id}/take-back`, { dispenseItemId: line.id, ...f });
    if (r) onDone(r.billed ? 'Recorded. It is on an invoice already: the desk makes the refund.' : 'Recorded.');
  };
  return (
    <Modal title={`Take back ${line.name}`} onClose={onClose} actions={<><button type="button" className="btn" onClick={onClose}>Back</button><button type="button" className="btn primary" disabled={!!act.busy} onClick={go}>{act.busy ? 'Saving…' : 'Take back'}</button></>}>
      <Field label={`How many (${out} out)`} error={act.errors.qty} htmlFor="tb-qty"><input id="tb-qty" className="input" inputMode="decimal" value={f.qty} onChange={(e) => set('qty', e.target.value)} /></Field>
      <Field label="Reason" error={act.errors.reason} htmlFor="tb-reason" className="mt-12"><input id="tb-reason" className="input" maxLength={200} placeholder="e.g. Not needed any more" value={f.reason} onChange={(e) => set('reason', e.target.value)} /></Field>
      <label className="check mt-12"><input type="checkbox" checked={f.restock} onChange={(e) => set('restock', e.target.checked)} /><span><span className="title">Put back on the shelf</span><span className="desc">Only when it is unopened and was stored well</span></span></label>
      <ErrorBox error={act.failure} />
    </Modal>
  );
}

export default function Prescription() {
  const { rxId } = useParams();
  const { api, user, to, info } = useClinic();
  const meta = useClinicMeta();
  const when = useWhen();
  const { data, error, reload } = useClinicData(`/prescriptions/${rxId}`);
  const act = useAct(reload);
  const [ask, setAsk] = useState(null); // 'close' | 'cancel' | a dispensed line
  const [printing, setPrinting] = useState(false);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const { prescription: x, items, dispensed, can } = data;
  const p = x.patient;
  const record = user.permissions?.['patients.view'] && user.permissions['patients.view'] !== 'none';
  const send = async (reason) => {
    await api(`/prescriptions/${x.id}/${ask}`, { method: 'POST', body: { reason } });
    setAsk(null);
    await reload();
    act.setNotice(ask === 'cancel' ? 'The prescription is cancelled.' : 'Closed.');
  };
  // The alerts come as labels: "Allergy: Penicillin", "Condition: Asthma".
  const allergies = allergiesOf(p.alerts);
  const others = p.alerts.filter((a) => !allergies.includes(a));
  return (
    <div className="page desk-page pk-page op-page">
      <PageHead title={x.number} back={['Prescriptions', 'prescriptions']}
        sub={<><b>{record ? <Link to={to(`patients/${p.id}`)}>{p.name}</Link> : p.name}</b> · {[p.patientNo, p.age != null && `${p.age} yrs`].filter(Boolean).join(' · ')}</>}>
        <button type="button" className="btn" disabled={printing} onClick={() => setPrinting(true)}><Icon name="file" size={15} /> Print</button>
      </PageHead>
      {printing && (
        <PrintSheet onDone={() => setPrinting(false)}>
          <Letterhead head={data.letterhead} title="Prescription" mark={x.status !== 'active' && `${x.statusLabel}: not valid`}
            lines={[x.number, new Date(x.signedAt).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: meta.timezone })]} who={[patientWho(p), doctorWho('Prescribed by', data.letterhead)]}>
            <PrintAllergies alerts={p.alerts} />
            <RxTable items={items} foot={[p.name, p.patientNo, x.number].filter(Boolean).join(' · ')} />
          </Letterhead>
        </PrintSheet>
      )}
      <p className="print-only"><strong>{info.clinic.name}</strong><br />Prescription {x.number} · {when(x.signedAt)} · {x.practitioner}</p>
      <Said act={act} />
      {x.status !== 'active' && <p className="alert error mb-16">{x.statusLabel}: {x.cancelReason}. Don’t hand it out.</p>}
      <p className={`alert ${allergies.length ? 'error' : 'info'} mb-16`}>
        <Icon name="alert" size={15} /> {allergies.length ? <b>Allergies: {allergies.map((a) => a.replace(/^allergy:\s*/i, '')).join(', ')}.</b> : 'No allergies recorded.'}{others.length > 0 && ` ${others.join(', ')}.`}
      </p>
      <div className="two-col visit-cols">
        <div className="desk-col">
          {can.dispense && (
            <section className="card rec-card no-print" aria-labelledby="disp-title">
              <CardTitle id="disp-title" icon="stack" tone="teal" title="Hand out" sub="The batch that expires first is chosen for you." />
              <Dispense key={`${x.dispenseStatus}-${dispensed.length}`} rx={x} items={items} allergies={allergies} act={act} />
            </section>
          )}
          <section className={`card rec-card${can.dispense ? ' print-only-block' : ''}`} aria-labelledby="rx-title">
            <CardTitle id="rx-title" icon="file" tone="blue" title="Prescribed" />
            <ol className="op-rx">
              {items.map((i) => (
                <li key={i.id}><b>{i.medicine}</b>{i.quantity != null && <> × {i.quantity}</>}<span className="muted small block">{doseLine(i)}</span>{i.instructions && <span className="small block">{i.instructions}</span>}<div className="no-print"><ClashNote clash={clashOf([i.medicine, i.listed?.name, i.listed?.genericName], allergies)} /></div></li>
              ))}
            </ol>
          </section>
          {dispensed.length > 0 && (
            <section className="card rec-card no-print" aria-labelledby="out-title">
              <CardTitle id="out-title" icon="check" tone="amber" title="Handed out" />
              <ListTable className="compact">
                <thead><tr><th scope="col">Medicine</th><th scope="col">Batch</th><th scope="col" className="num">Given</th><th scope="col">When</th><th scope="col"><span className="sr-only">Take back</span></th></tr></thead>
                <tbody>
                  {dispensed.map((d) => (
                    <tr key={d.id}>
                      <td>{d.name}{d.substituteReason && <span className="muted small block">Instead of what was written: {d.substituteReason}</span>}</td>
                      <td>{d.batchNo}</td>
                      <td className="num">{d.qty} {d.unit}{d.returned > 0 && <span className="muted small block">{d.returned} back</span>}</td>
                      <td>{when(d.at)}<span className="muted small block">{d.by}</span></td>
                      <td className="num">{can.takeBack && d.returned < d.qty && <button type="button" className="btn sm" onClick={() => setAsk(d)} aria-label={`Take back ${d.name}`}>Take back</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </ListTable>
            </section>
          )}
        </div>
        <section className="card rec-card no-print" aria-labelledby="info-title">
          <CardTitle id="info-title" icon="clipboard" tone="blue" title="Prescription"><RxStatus x={x} /></CardTitle>
          <Facts rows={[
            ['Signed', when(x.signedAt)], ['Practitioner', x.practitioner], ['Closed because', x.closeReason],
            ['Visit', x.appointmentId && record && user.permissions?.['clinical.view'] !== 'none' && meta.clinicalRecords !== false && <Link to={to(`visits/${x.appointmentId}/2`)}>Open the visit</Link>],
          ]} />
          {can.close && <button type="button" className="btn block mt-12" onClick={() => setAsk('close')}>Not dispensed here</button>}
          {can.cancel && <button type="button" className="btn block ghost danger mt-8" onClick={() => setAsk('cancel')}>Cancel prescription</button>}
        </section>
      </div>
      {ask === 'close' && <Ask title="Not dispensed here?" text="It leaves the list of prescriptions to dispense." label="Reason" options={['Patient buys it elsewhere', 'Patient declined', 'Not stocked here']} button="Close it" onSend={send} onClose={() => setAsk(null)} />}
      {ask === 'cancel' && <Ask title="Cancel this prescription?" text="The pharmacy can’t hand it out any more." label="Reason" button="Cancel prescription" danger onSend={send} onClose={() => setAsk(null)} />}
      {ask?.id && <TakeBack rx={x} line={ask} onClose={() => setAsk(null)} onDone={async (m) => { setAsk(null); await reload(); act.setNotice(m); }} />}
    </div>
  );
}
