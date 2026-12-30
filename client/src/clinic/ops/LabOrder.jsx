// One lab order, from the request to the reviewed result. Each role sees the step it does: the lab accepts, takes
// samples, enters and releases; the practitioner reviews and shares. A correction after release keeps the old values.
import { useRef, useState } from 'react';
import { Link, useParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import LabReport from '../../components/LabReport.jsx';
import PrintSheet from '../../components/PrintSheet.jsx';
import { ErrorBox, Field, Loading } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { ListTable } from '../pageKit.jsx';
import { CardTitle, FieldError } from '../visit/visitKit.jsx';
import { Ask, Facts, Flag, LabStatus, PageHead, Said, shortDay, useAct, useFileUrl, useWhen } from './opsKit.jsx';

const STEPS = [['ordered', 'Ordered'], ['accepted', 'Accepted'], ['collected', 'Collected'], ['entered', 'Results entered'], ['released', 'Released'], ['reviewed', 'Reviewed']];

function Steps({ o }) {
  if (['rejected', 'cancelled'].includes(o.status)) return null;
  const at = o.status === 'released' ? (o.reviewedAt ? 5 : 4) : STEPS.findIndex(([k]) => k === o.status);
  return (
    <ol className="op-steps no-print" aria-label="Progress">
      {STEPS.map(([k, l], i) => <li key={k} className={i <= at ? 'done' : ''} aria-current={i === at ? 'step' : undefined}><span aria-hidden="true">{i <= at ? <Icon name="check" size={12} /> : i + 1}</span>{l}</li>)}
    </ol>
  );
}

/** The results as they stand; before release only the lab gets values. */
function Results({ items, released }) {
  return items.map((i) => (
    <div key={i.id} className="op-test">
      <h3>{i.name}{i.version > 1 && <> <span className="badge info">Corrected</span></>}</h3>
      {i.components.length > 0 && (
        <ListTable className="compact">
          <thead><tr><th scope="col">Measured</th><th scope="col">Result</th><th scope="col">Normal range</th></tr></thead>
          <tbody>
            {i.components.map((c) => (
              <tr key={c.key}>
                <td>{c.name}</td>
                <td><b>{c.value || '—'}</b> {c.value && c.unit} <Flag flag={c.flag} label={c.flagLabel} /></td>
                <td>{c.range ? `${c.range}${c.unit ? ` ${c.unit}` : ''}` : '—'}</td>
              </tr>
            ))}
          </tbody>
        </ListTable>
      )}
      {i.comment && <p className="op-comment">{i.comment}</p>}
      {!i.components.length && !i.comment && released && <p className="muted small">See the attached report.</p>}
      {i.earlier?.map((v) => (
        <details key={v.version} className="op-earlier no-print">
          <summary>Before the correction (version {v.version})</summary>
          <p className="small">{v.values.map((x) => `${x.name}: ${x.value} ${x.unit}`.trim()).join(', ') || v.comment || 'Nothing entered'}</p>
          <p className="muted small">Corrected by {v.by}: {v.reason}</p>
        </details>
      ))}
    </div>
  ));
}

/** Entering results, and correcting released ones (`amend`: with a reason). */
function ResultForm({ order, items, act, amend = false, onClose, hasReport }) {
  const [vals, setVals] = useState(() => Object.fromEntries(items.map((i) => [i.id, { values: Object.fromEntries(i.components.map((c) => [c.key, c.value ?? ''])), comment: i.comment ?? '' }])));
  const [reason, setReason] = useState('');
  const setV = (id, k, v) => { setVals((x) => ({ ...x, [id]: { ...x[id], values: { ...x[id].values, [k]: v } } })); act.clear(`${id}.${k}`); };
  const setC = (id, v) => { setVals((x) => ({ ...x, [id]: { ...x[id], comment: v } })); act.clear(`${id}.comment`); };
  const sent = items.map((i) => ({ id: i.id, ...vals[i.id] }));
  const base = `/lab/orders/${order.id}`;
  const save = async (submit) => {
    if (amend) {
      if (await act.run('amend', `${base}/amend`, { items: sent, reason }, { message: 'The correction is saved. The practitioner was told.' })) onClose();
    } else await act.run(submit ? 'submit' : 'save', `${base}/results`, { items: sent, submit }, { message: submit ? 'Sent to be checked.' : 'Saved.' });
  };
  return (
    <form className="op-form" noValidate onSubmit={(e) => { e.preventDefault(); save(true); }}>
      {items.map((i) => (
        <fieldset key={i.id} className="plain-fieldset op-test">
          <legend>{i.name}</legend>
          {i.components.map((c) => {
            const err = act.errors[`${i.id}.${c.key}`];
            return (
              <div key={c.key} className={`op-result${err ? ' invalid' : ''}`}>
                <label htmlFor={`r-${i.id}-${c.key}`}>{c.name}</label>
                <span className="op-result-in">
                  <input id={`r-${i.id}-${c.key}`} className="input" maxLength={200} value={vals[i.id].values[c.key]} onChange={(e) => setV(i.id, c.key, e.target.value)} />
                  {c.unit && <span className="muted small">{c.unit}</span>}
                </span>
                <span className="muted small">{c.range ? `Normal: ${c.range}` : ''}</span>
                <FieldError error={err} />
              </div>
            );
          })}
          <Field label={i.components.length ? 'Comment (optional)' : hasReport ? 'Finding (optional)' : 'Finding'} error={act.errors[`${i.id}.comment`]} htmlFor={`c-${i.id}`}>
            <textarea id={`c-${i.id}`} className="textarea" rows={i.components.length ? 2 : 4} maxLength={1000} value={vals[i.id].comment} onChange={(e) => setC(i.id, e.target.value)} />
          </Field>
        </fieldset>
      ))}
      {amend && (
        <Field label="Why is it corrected?" error={act.errors.reason} htmlFor="amend-reason">
          <input id="amend-reason" className="input" maxLength={300} placeholder="e.g. Typed into the wrong row" value={reason} onChange={(e) => { setReason(e.target.value); act.clear('reason'); }} />
        </Field>
      )}
      <div className="op-actions">
        {amend && <button type="button" className="btn" onClick={onClose}>Back</button>}
        {!amend && <button type="button" className="btn" disabled={!!act.busy} onClick={() => save(false)}>{act.busy === 'save' ? 'Saving…' : 'Save for later'}</button>}
        <button className="btn primary" disabled={!!act.busy}>{amend ? (act.busy ? 'Saving…' : 'Save correction') : act.busy === 'submit' ? 'Sending…' : 'Send to be checked'}</button>
      </div>
    </form>
  );
}

function Collect({ order, toCollect, act }) {
  const [on, setOn] = useState(toCollect);
  const [notes, setNotes] = useState({});
  const submit = (e) => {
    e.preventDefault();
    act.run('collect', `/lab/orders/${order.id}/samples`, { samples: on.map((s) => ({ sampleType: s, note: notes[s] ?? '' })) }, { message: (r) => `Collected. Label the sample${r.codes.length === 1 ? '' : 's'}: ${r.codes.join(', ')}` });
  };
  return (
    <form onSubmit={submit} noValidate>
      {toCollect.map((s) => (
        <div key={s} className="op-sample-new">
          <label className="check"><input type="checkbox" checked={on.includes(s)} onChange={() => setOn((x) => (x.includes(s) ? x.filter((y) => y !== s) : [...x, s]))} /><span className="title">{s}</span></label>
          <input className="input" aria-label={`Note on the ${s} sample`} maxLength={200} placeholder="Note (optional)" value={notes[s] ?? ''} onChange={(e) => setNotes((x) => ({ ...x, [s]: e.target.value }))} />
        </div>
      ))}
      <FieldError error={act.errors.samples} />
      <button className="btn primary block mt-12" disabled={!!act.busy || !on.length}>{act.busy === 'collect' ? 'Saving…' : 'Mark as collected'}</button>
    </form>
  );
}

function Reports({ order, reports, canAdd, act }) {
  const url = useFileUrl();
  const input = useRef(null);
  const base = `/lab/orders/${order.id}/reports`;
  if (!reports.length && !canAdd) return null;
  const add = async (file) => {
    if (!file) return;
    const form = new FormData();
    form.append('title', file.name.replace(/\.[a-z0-9]{1,5}$/i, '').replace(/_+/g, ' ').trim().slice(0, 120));
    form.append('file', file);
    await act.run('upload', base, null, { form, message: 'The report is attached.' });
    if (input.current) input.current.value = '';
  };
  return (
    <section className="card rec-card no-print" aria-labelledby="rep-title">
      <CardTitle id="rep-title" icon="file" tone="blue" title="Report files" sub={reports.length ? null : 'e.g. the analyser’s PDF or a scan'}>
        {canAdd && (
          <label className="btn sm">{act.busy === 'upload' ? 'Uploading…' : 'Attach'}
            <input ref={input} type="file" className="sr-only" aria-label="Attach a report" accept="application/pdf,image/jpeg,image/png,image/webp" disabled={!!act.busy} onChange={(e) => add(e.target.files?.[0])} />
          </label>
        )}
      </CardTitle>
      <FieldError error={act.errors.file} />
      {reports.length > 0 && (
        <ul className="rec-rows">
          {reports.map((d) => (
            <li key={d.id}>
              <a href={url(`${base}/${d.id}`)} target="_blank" rel="noopener">{d.title}</a>
              {canAdd && <button type="button" className="btn sm ghost danger" disabled={!!act.busy} onClick={() => window.confirm(`Remove “${d.title}”?`) && act.run('rm', `${base}/${d.id}`, {}, { method: 'DELETE' })}>Remove</button>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

const ASK = {
  reject: { title: 'Reject this order?', text: 'Whoever ordered it is told why.', label: 'Reason', button: 'Reject order', danger: true, options: ['Test not done here', 'Ordered twice', 'Details missing'], path: 'reject', message: 'The order is rejected.' },
  cancel: { title: 'Cancel this order?', text: 'The lab stops working on it.', label: 'Reason', button: 'Cancel order', danger: true, options: ['No longer needed', 'Ordered by mistake'], path: 'cancel', message: 'The order is cancelled.' },
  return: { title: 'Send back to be checked again?', text: 'The results open for the lab again.', label: 'What to check', button: 'Send back', options: ['Repeat the test', 'Value looks wrong'], path: 'check', body: { action: 'return' }, message: 'Sent back.' },
};

export default function LabOrder() {
  const { orderId } = useParams();
  const { api, to, info } = useClinic();
  const meta = useClinicMeta();
  const when = useWhen();
  const { data, error, reload } = useClinicData(`/lab/orders/${orderId}`);
  const act = useAct(reload);
  const [ask, setAsk] = useState(null); // a key of ASK, or { sample }
  const [amend, setAmend] = useState(false);
  const [note, setNote] = useState('');
  const [printing, setPrinting] = useState(false);
  if (error) return <div className="page"><ErrorBox error={error} onRetry={reload} /></div>;
  if (!data) return <Loading />;
  const { order: o, items, samples, can } = data;
  const base = `/lab/orders/${o.id}`;
  const seen = items.some((i) => i.comment || i.components.some((c) => c.value));
  const released = o.status === 'released';
  const age = o.patient.dateOfBirth ? shortDay(o.patient.dateOfBirth) : null;
  const send = async (value) => {
    const a = ask.sample ? { path: `samples/${ask.sample.id}/reject`, message: `Sample ${ask.sample.code} is rejected: collect a new one.` } : ASK[ask];
    await api(`${base}/${a.path}`, { method: 'POST', body: { ...a.body, reason: value } });
    setAsk(null);
    await reload();
    act.setNotice(a.message);
  };
  return (
    <div className="page desk-page pk-page op-page">
      <PageHead title={o.number} back={['Lab orders', 'lab/orders']}
        sub={<><b>{can.record ? <Link to={to(`patients/${o.patient.id}`)}>{o.patient.name}</Link> : o.patient.name}</b> · {[o.patient.patientNo, o.patient.gender, age && `born ${age}`].filter(Boolean).join(' · ')}</>}>
        {data.letterhead && <button type="button" className="btn" disabled={printing} onClick={() => setPrinting(true)}><Icon name="file" size={15} /> Print report</button>}
        {can.accept && <button type="button" className="btn primary" disabled={!!act.busy} onClick={() => act.run('accept', `${base}/accept`, {}, { message: 'Accepted.' })}>{act.busy === 'accept' ? 'Accepting…' : 'Accept order'}</button>}
      </PageHead>
      {printing && <PrintSheet onDone={() => setPrinting(false)}><LabReport data={data} timezone={meta.timezone} /></PrintSheet>}
      <p className="print-only"><strong>{info.clinic.name}{meta.phone ? ` · ${meta.phone}` : ''}</strong><br />Ordered by {o.practitioner} · released {when(o.releasedAt)}{o.amendedAt ? ` · corrected ${when(o.amendedAt)}` : ''}</p>
      <Said act={act} />
      <Steps o={o} />
      {o.reason && ['rejected', 'cancelled', 'accepted', 'collected'].includes(o.status) && <p className="alert warn mb-16">{o.reason}</p>}
      <div className="two-col visit-cols">
        <div className="desk-col">
          <section className="card rec-card" aria-labelledby="res-title">
            <CardTitle id="res-title" icon="activity" tone="violet" title={can.enter ? 'Enter results' : amend ? 'Correct the results' : released || seen ? 'Results' : 'Tests'}
              sub={o.amendedAt ? `Corrected ${when(o.amendedAt)}` : null}>
              {can.amend && !amend && <button type="button" className="btn sm no-print" onClick={() => { act.setNotice(null); setAmend(true); }}>Correct</button>}
            </CardTitle>
            {can.enter ? <ResultForm key={o.status} order={o} items={items} act={act} hasReport={data.reports.length > 0} />
              : amend ? <ResultForm amend order={o} items={items} act={act} hasReport onClose={() => setAmend(false)} />
                : released || seen ? <Results items={items} released={released} />
                  : (
                    <ul className="rec-rows">
                      {items.map((i) => <li key={i.id}><b>{i.name}</b><span className="muted small">{i.sampleType || (i.category === 'imaging' ? 'Imaging' : '')}</span></li>)}
                    </ul>
                  )}
            {can.check && (
              <div className="op-actions">
                <button type="button" className="btn" disabled={!!act.busy} onClick={() => setAsk('return')}>Send back</button>
                <button type="button" className="btn primary" disabled={!!act.busy} onClick={() => act.run('release', `${base}/check`, { action: 'release' }, { message: 'Released. The practitioner was told.' })}>{act.busy === 'release' ? 'Releasing…' : 'Release results'}</button>
              </div>
            )}
          </section>
          {can.review && (
            <section className="card rec-card no-print" aria-labelledby="rev-title">
              <CardTitle id="rev-title" icon="stethoscope" tone="teal" title="Your review" sub="Confirms you have seen these results." />
              <Field label="Note (optional)" error={act.errors.note} htmlFor="rev-note">
                <textarea id="rev-note" className="textarea" rows={2} maxLength={1000} placeholder="What it means, what happens next" value={note} onChange={(e) => setNote(e.target.value)} />
              </Field>
              <div className="op-actions"><button type="button" className="btn primary" disabled={!!act.busy} onClick={() => act.run('review', `${base}/review`, { note }, { message: 'Marked as reviewed.' })}>{act.busy === 'review' ? 'Saving…' : 'Mark as reviewed'}</button></div>
            </section>
          )}
          <Reports order={o} reports={data.reports} canAdd={can.enter} act={act} />
        </div>
        <div className="desk-col no-print">
          <section className="card rec-card" aria-labelledby="ord-title">
            <CardTitle id="ord-title" icon="clipboard" tone="blue" title="Order"><span className="op-badges">{o.priority === 'urgent' && <span className="badge error">Urgent</span>}<LabStatus o={o} /></span></CardTitle>
            <Facts rows={[
              ['Practitioner', o.practitioner], ['Ordered', when(o.orderedAt)], ['Note', o.note], ['Accepted', o.acceptedAt && [when(o.acceptedAt), o.acceptedBy]],
              ['Results entered', o.enteredAt && [when(o.enteredAt), o.enteredBy]], ['Released', o.releasedAt && [when(o.releasedAt), o.releasedBy]],
              ['Reviewed', o.reviewedAt && [when(o.reviewedAt), o.reviewedBy]], ['Review note', o.reviewNote],
              ['Visit', o.appointmentId && can.record && meta.clinicalRecords !== false && <Link to={to(`visits/${o.appointmentId}/2`)}>Open the visit</Link>],
            ]} />
            {can.share && (
              <button type="button" className="btn block mt-16" disabled={!!act.busy} onClick={() => act.run('share', `${base}/share`, { shared: !o.shared }, { message: o.shared ? 'The patient no longer sees it.' : 'The patient can see it in the portal.' })}>
                {o.shared ? 'Stop sharing with the patient' : 'Share with the patient'}
              </button>
            )}
            {(can.reject || can.cancel) && <button type="button" className="btn block ghost danger mt-8" disabled={!!act.busy} onClick={() => setAsk(can.cancel ? 'cancel' : 'reject')}>{can.cancel ? 'Cancel order' : 'Reject order'}</button>}
          </section>
          {(samples.length > 0 || can.collect) && (
            <section className="card rec-card" aria-labelledby="smp-title">
              <CardTitle id="smp-title" icon="stack" tone="amber" title="Samples" />
              {samples.length > 0 && (
                <ul className="rec-rows op-samples">
                  {samples.map((s) => (
                    <li key={s.id} className={s.status}>
                      <span><span className="op-badges"><b className="op-code">{s.code}</b><span className="badge muted">{s.sampleType}</span></span><span className="muted small block">{[when(s.at), s.by, s.note].filter(Boolean).join(' · ')}</span>
                        {s.status === 'rejected' && <span className="warn-text small block">Rejected: {s.rejectReason}</span>}</span>
                      {can.rejectSample && s.status === 'collected' && <button type="button" className="btn sm ghost danger" onClick={() => setAsk({ sample: s })} aria-label={`Reject sample ${s.code}`}>Reject</button>}
                    </li>
                  ))}
                </ul>
              )}
              {can.collect && <Collect key={data.toCollect.join()} order={o} toCollect={data.toCollect} act={act} />}
            </section>
          )}
        </div>
      </div>
      {ask && (ask.sample
        ? <Ask title={`Reject sample ${ask.sample.code}?`} text="A new sample has to be collected." label="What is wrong with it" options={data.rejectSampleReasons} button="Reject sample" danger onSend={send} onClose={() => setAsk(null)} />
        : <Ask {...ASK[ask]} onSend={send} onClose={() => setAsk(null)} />)}
    </div>
  );
}
