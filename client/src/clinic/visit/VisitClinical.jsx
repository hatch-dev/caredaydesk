// Visit steps 2–4: consultation and charting (V02), the treatment plan (V03), and procedures done with the sign-off
// that locks the notes and completes the appointment (V04).
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import Icon from '../../components/Icon.jsx';
import { longDate } from '../desk/deskKit.jsx';
import PatientDocuments from '../desk/PatientDocuments.jsx';
import { useClinic } from '../session.jsx';
import { CardTitle, Failure, FieldError, NotForRole, useVisitAction } from './visitKit.jsx';
import Measurements from './Measurements.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import PrintSheet from '../../components/PrintSheet.jsx';
import { LabCard, ReferralsCard, RevisePrescription } from '../ops/CareCards.jsx';
import { RxStatus } from '../ops/opsKit.jsx';
import ConsultationSheet from './ConsultationSheet.jsx';
import Letters from './Letters.jsx';
import Prescription from './Prescription.jsx';

const AUTOSAVE_MS = 4000;
const clock = (d) => d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

/**
 * Saves the draft a few seconds after the last change (V02), quietly: field problems wait for the next Save. Returns
 * a short status line, `mark()` to call after a manual save so the same text isn't sent again, and whether there is
 * anything not saved yet.
 */
function useAutosave(appointmentId, path, value, enabled) {
  const { api } = useClinic();
  const last = useRef(JSON.stringify(value));
  const [status, setStatus] = useState(null);
  const json = JSON.stringify(value);
  useEffect(() => {
    if (!enabled || json === last.current) return undefined;
    const timer = setTimeout(async () => {
      setStatus({ busy: true });
      try {
        await api(`/visits/${appointmentId}${path}`, { method: 'POST', body: JSON.parse(json) });
        last.current = json;
        setStatus({ at: new Date() });
      } catch {
        setStatus({ failed: true });
      }
    }, AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [api, appointmentId, path, json, enabled]);
  return { status, unsaved: () => json !== last.current, mark: () => { last.current = json; setStatus({ at: new Date() }); } };
}

function AutosaveNote({ status }) {
  if (!status) return <span className="muted small autosave">Drafts save automatically</span>;
  if (status.busy) return <span className="muted small autosave" role="status">Saving…</span>;
  if (status.failed) return <span className="warn-text small autosave" role="status">Not saved yet: use Save draft</span>;
  return <span className="muted small autosave" role="status">Draft saved {clock(status.at)}</span>;
}

/** Signed notes stay locked; anything later is added below them, with who and when (V02). */
function Addenda({ data }) {
  const { appointment: a, can, notes: n } = data;
  const [items, setItems] = useState(data.addenda ?? []);
  const [textValue, setText] = useState('');
  const [writing, setWriting] = useState(false);
  const act = useVisitAction(a.id, null);
  if (!n?.signedAt || n.hidden) return null;
  const add = async (e) => {
    e.preventDefault();
    const r = await act.run('add', '/addendum', { text: textValue });
    if (r) { setItems((x) => [...x, r.addendum]); setText(''); setWriting(false); }
  };
  return (
    <section className="card rec-card" aria-labelledby="addenda-title">
      <CardTitle id="addenda-title" icon="edit" tone="blue" title="Addenda" sub={items.length ? null : 'Nothing added since signing.'}>
        {can.write && !writing && <button type="button" className="btn sm" onClick={() => setWriting(true)}>+ Add addendum</button>}
      </CardTitle>
      {items.length > 0 && (
        <ul className="record-list">
          {items.map((d) => (
            <li key={d.id} className="addendum">
              <span><span className="addendum-text">{d.text}</span><span className="muted small"><br />{d.by} · {new Date(d.at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}</span></span>
            </li>
          ))}
        </ul>
      )}
      {can.write && writing && (
        <form className={items.length ? 'mt-12' : undefined} onSubmit={add} noValidate>
          <div className={`field${act.errors.text ? ' invalid' : ''}`}>
            <label htmlFor="addendum">Add to the signed notes</label>
            <textarea id="addendum" className="textarea" rows={3} autoFocus maxLength={4000} value={textValue} onChange={(e) => { setText(e.target.value); act.clear('text'); }} />
            <FieldError error={act.errors.text} />
          </div>
          <Failure failure={act.failure} />
          <div className="row mt-12">
            <button className="btn sm primary" disabled={!!act.busy || !textValue.trim()}>{act.busy ? 'Adding…' : 'Save addendum'}</button>
            <button type="button" className="btn sm" disabled={!!act.busy} onClick={() => { setWriting(false); setText(''); act.clear('text'); }}>Cancel</button>
          </div>
        </form>
      )}
    </section>
  );
}

// The first four always show; the rest open with "More vitals", or when one of them was recorded.
const VITALS = [
  ['bp', 'BP', '120/80', 'mmHg'], ['pulse', 'Pulse', '72', 'bpm'], ['temp', 'Temp', '98.6', '°'], ['weight', 'Weight', '60', 'kg'],
  ['height', 'Height', '165', 'cm'], ['spo2', 'Oxygen', '98', '%'], ['resp', 'Breathing', '16', '/min'], ['glucose', 'Glucose', '100', 'mg/dL'], ['pain', 'Pain', '0–10', '/10'],
];
const NO_VITALS = Object.fromEntries(VITALS.map(([k]) => [k, '']));

/** After signing: the visit's prescriptions, the one in force first, and changing it. */
function SignedRx({ data, done }) {
  const { to } = useClinic();
  const [open, setOpen] = useState(false);
  const { appointment: a, notes: n, can } = data;
  if (!n?.signedAt || n.hidden) return null;
  const list = data.prescriptions ?? [];
  const inForce = list.find((x) => x.status === 'active');
  if (!list.length && !can.write) return null;
  return (
    <section className="card rec-card" aria-labelledby="srx-title">
      <CardTitle id="srx-title" icon="file" tone="teal" title="Prescription in force" sub={inForce ? null : 'None.'}>
        {can.write && <button type="button" className="btn sm" onClick={() => setOpen(true)}>{inForce ? 'Change' : 'Write one'}</button>}
      </CardTitle>
      {list.length > 0 && (
        <ul className="rec-rows">
          {[...list].sort((x, y) => (y.status === 'active') - (x.status === 'active')).map((x) => (
            <li key={x.id}>
              <span><Link to={to(`prescriptions/${x.id}`)}><b>{x.number}</b></Link>{x.items.map((i, j) => <span key={j} className="small block">{i.medicine}{i.line ? ` · ${i.line}` : ''}</span>)}</span>
              <RxStatus x={x} />
            </li>
          ))}
        </ul>
      )}
      {open && <RevisePrescription appointmentId={a.id} inForce={inForce} routes={data.rxRoutes} alerts={data.patient.alerts} onClose={() => setOpen(false)} onDone={(m) => { setOpen(false); done(m); }} />}
    </section>
  );
}

/** Worked out as the note is written; the server does the same when it saves. */
function calcOf(kind, f, day) {
  if (kind === 'bmi') {
    const [h, w] = [Number(f.assessment.height) / 100, Number(f.vitals.weight)];
    return h > 0 && w > 0 ? String(Math.round((w / (h * h)) * 10) / 10) : '';
  }
  if (!f.assessment.last_period || f.assessment.pregnant === 'No') return '';
  const weeks = Math.floor((Date.parse(day) - Date.parse(f.assessment.last_period)) / (7 * 86_400_000));
  return weeks >= 0 && weeks <= 45 ? `${weeks} weeks` : '';
}

/** One answer of the assessment as text; empty when it wasn't recorded. */
function answerOf(q, f, day) {
  if (q.calc) return calcOf(q.calc, f, day);
  const v = f.assessment[q.key];
  if (Array.isArray(v)) return v.join(', ');
  const t = String(v ?? '').trim();
  if (!t) return '';
  if (/^\d+ to \d+$/.test(q.unit ?? '')) return `${t} (${q.unit})`; // a scale, not a unit
  return q.type === 'date' ? longDate(t) : q.unit ? `${t} ${q.unit}` : t;
}

/** Notes that can't be changed here (signed, restricted, or not this role's to write): what was recorded, to read. */
function ReadNotes({ data, f, vitalsOnly, children }) {
  const { appointment: a, notes: n } = data;
  const vitals = VITALS.filter(([k]) => String(f.vitals[k] ?? '').trim());
  const found = data.assessmentForm.map((q) => ({ ...q, answer: answerOf(q, f, a.date) }));
  const answered = found.filter((q) => q.answer);
  const parts = [
    !vitalsOnly && ['Chief complaint', f.complaint.trim() && <p className="sn-text">{f.complaint}</p>],
    // Once signed, only what the note itself says: the record may have changed since.
    !vitalsOnly && ['Medical history', (n?.history ?? '').trim() && <p className="sn-text">{n.history}</p>],
    ['Vitals', vitals.length > 0 && (
      <dl className="sn-vitals">
        {vitals.map(([k, label, , unit]) => <div key={k}><dt>{label}</dt><dd>{f.vitals[k]} <small>{unit}</small></dd></div>)}
      </dl>
    )],
    !vitalsOnly && ['Assessment', answered.length > 0 && (
      <dl className="rec-kv sn-found">
        {answered.map((q) => <div key={q.key} className={q.long ? 'wide' : undefined}><dt>{q.label}</dt><dd className="sn-text">{q.answer}</dd></div>)}
      </dl>
    )],
    !vitalsOnly && ['Diagnoses', f.diagnoses.length > 0 && <div className="alert-chips sn-dx">{f.diagnoses.map((d) => <span key={d} className="badge info">{d}</span>)}</div>],
    !vitalsOnly && ['Clinical notes', f.notes.trim() && <p className="sn-text">{f.notes}</p>],
  ].filter(Boolean);
  const missing = parts.flatMap(([label, body]) => (body ? [] : [label]));
  return (
    <section className="card rec-card" aria-labelledby="sn-title">
      <CardTitle id="sn-title" icon={n?.signedAt ? 'shieldCheck' : 'clipboard'} tone="teal" title={vitalsOnly ? 'Vitals' : 'Consultation notes'}
        sub={n?.signedAt ? `Signed on ${new Date(n.signedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}. The notes are locked.` : 'Not signed yet.'}>
        {n?.restricted && <span className="badge warn">Restricted</span>}
        {children}
      </CardTitle>
      {n?.hidden && <p className="alert info">This note is restricted to its author.</p>}
      {parts.map(([label, body]) => body && <div key={label} className="sn-part"><h3>{label}</h3>{body}</div>)}
      {!n?.hidden && missing.length > 0 && <p className="sn-missing muted small">Not recorded: {missing.join(', ').toLowerCase()}</p>}
    </section>
  );
}

// ---------------------------------------------------------------- V02 consultation and charting
export function Consultation({ data, done, stepTo }) {
  const { appointment: a, notes: n, can } = data;
  const meta = useClinicMeta();
  const [more, setMore] = useState(() => VITALS.slice(4).some(([k]) => n?.vitals?.[k]));
  const [readyNote, setReadyNote] = useState(data.visit?.readyNote ?? '');
  const [f, setF] = useState(() => ({
    complaint: n?.complaint ?? '', history: n?.history || data.historyFromRecord || '', vitals: { ...NO_VITALS, ...n?.vitals },
    assessment: { ...n?.assessment }, notes: n?.notes ?? '', diagnoses: n?.diagnoses ?? [], restricted: !!n?.restricted,
    shareSummary: !!n?.shareSummary, prescription: n?.prescription ?? [],
  }));
  const [dx, setDx] = useState('');
  // What this practitioner has prescribed and diagnosed before, and the saved sets: typing help, never needed to go on.
  const { api } = useClinic();
  const [help, setHelp] = useState(null);
  const writes = can.write && !n?.signedAt;
  useEffect(() => {
    if (writes) api('/prescribing').then(setHelp, () => {});
  }, [api, writes]);
  const act = useVisitAction(a.id, null);
  const [report, setReport] = useState(null); // being printed
  const [printError, setPrintError] = useState(null);
  const locked = !!n?.signedAt || n?.hidden || !can.vitals;
  // Only the vitals changed here are sent: someone else may have recorded the others since this page opened.
  const [touched, setTouched] = useState([]);
  const body = { ...f, vitals: Object.fromEntries(touched.map((k) => [k, f.vitals[k]])) };
  const auto = useAutosave(a.id, '/notes', body, can.clinicalView && !locked && !!data.visit);
  if (!can.clinicalView) return <NotForRole what="clinical notes" />;
  const vitalsOnly = !can.write;
  const set = (k, v) => { setF((x) => ({ ...x, [k]: v })); act.clear(k); };
  const setIn = (k, key, v) => { if (k === 'vitals') setTouched((x) => (x.includes(key) ? x : [...x, key])); setF((x) => ({ ...x, [k]: { ...x[k], [key]: v } })); act.clear(`${k}.${key}`); };
  /** The nurse's hand-over: saves the vitals, then tells the practitioner the patient can go in. */
  const ready = async () => {
    if (!(await act.run('ready', '/notes', body))) return;
    auto.mark();
    if (await act.run('ready', '/ready', { note: readyNote })) await done(`${a.practitioner} is told the patient is ready.`);
  };
  const setRx = (rows, field) => { set('prescription', rows); if (field) act.clear(field); };
  const addDx = () => {
    const t = dx.trim();
    if (t && !f.diagnoses.includes(t)) set('diagnoses', [...f.diagnoses, t]);
    setDx('');
  };
  const save = async (how) => {
    const r = await act.run(how, '/notes', { ...body, next: how === 'next', skipPlan: how === 'skip', sign: how === 'sign' });
    if (r) auto.mark();
    if (r) await done(how === 'save' ? 'Draft saved.' : how === 'sign' ? 'Note signed and locked. Later changes are added as addenda.' : null, how === 'next' ? 3 : how === 'skip' ? 4 : null);
  };

  /** The report is made from what is saved, so what was just typed is saved first. */
  const print = async () => {
    setPrintError(null);
    if (!locked && auto.unsaved()) {
      if (!(await act.run('print', '/notes', body))) return;
      auto.mark();
    }
    try {
      setReport(await api(`/visits/${a.id}/report`));
    } catch (err) {
      setPrintError(err);
    }
  };

  const pick = (q) => (o) => setIn('assessment', q.key, f.assessment[q.key] === o ? '' : o);
  const printButton = data.visit && !n?.hidden && <button type="button" className={locked ? 'btn sm' : 'btn block'} disabled={!!act.busy || !!report} onClick={print}><Icon name="file" size={16} /> Print consultation</button>;
  const canShareNow = n?.signedAt && can.share && !n.restricted;
  const canGoOn = n?.signedAt && (data.visit?.signedAt || can.write);
  // An addendum has a form of its own, so locked notes aren't inside one.
  const Main = locked ? 'div' : 'form';
  const filledVitals = VITALS.filter(([k]) => String(f.vitals[k] ?? '').trim()).length;

  return (
    <div className="two-col visit-cols cs">
      <Main className="desk-col" {...(locked ? {} : { noValidate: true, onSubmit: (e) => { e.preventDefault(); save('save'); } })}>
        {!vitalsOnly && a.status === 'arrived' && data.visit?.readyAt && <p className="alert info">Ready since {clock(new Date(data.visit.readyAt))}{data.visit.readyNote ? `: ${data.visit.readyNote}` : ''}</p>}
        {locked ? (
          <>
            <ReadNotes data={data} f={f} vitalsOnly={vitalsOnly}>{printButton}</ReadNotes>
            <Failure failure={printError} />
            <Addenda data={data} />
          </>
        ) : <>
          {!vitalsOnly && (
            <section className="card rec-card" aria-labelledby="cc-title">
              <CardTitle id="cc-title" icon="message" tone="blue" title="Complaint and history" sub="Why the patient came, in their words, and anything relevant from before." />
              <div className="field">
                <label htmlFor="complaint">Chief complaint</label>
                <input id="complaint" className="input" maxLength={1000} placeholder="e.g. Pain in the lower back for 3 weeks" value={f.complaint} onChange={(e) => set('complaint', e.target.value)} />
                <FieldError error={act.errors.complaint} />
              </div>
              <div className="field">
                <label htmlFor="history">Medical history</label>
                <textarea id="history" className="textarea" rows={3} maxLength={4000} placeholder="Past illnesses, surgeries, current medicines, allergies" value={f.history} onChange={(e) => set('history', e.target.value)} />
                {!n?.history && data.historyFromRecord && <span className="hint">Filled in from the record. Check it with the patient.</span>}
              </div>
            </section>
          )}
          <section className="card rec-card" aria-labelledby="vitals-title">
            <CardTitle id="vitals-title" icon="activity" tone="rose" title="Vitals" sub={filledVitals ? `${filledVitals} recorded` : 'Leave blank what you didn’t take.'}>
              {!more && <button type="button" className="btn sm" onClick={() => setMore(true)}>More vitals</button>}
            </CardTitle>
            <div className="vitals-row">
              {VITALS.slice(0, more ? undefined : 4).map(([k, label, ph, unit]) => (
                <div key={k} className={`field${act.errors[`vitals.${k}`] ? ' invalid' : ''}`}>
                  <label htmlFor={`v-${k}`}>{label}</label>
                  <div className="cs-unit">
                    <input id={`v-${k}`} className="input" inputMode={k === 'bp' ? 'text' : 'decimal'} placeholder={ph} maxLength={10} value={f.vitals[k]} onChange={(e) => setIn('vitals', k, e.target.value)} />
                    <span aria-hidden="true">{unit}</span>
                  </div>
                  <FieldError error={act.errors[`vitals.${k}`]} />
                </div>
              ))}
            </div>
          </section>
          {!vitalsOnly && (
            <>
              <section className="card rec-card" aria-labelledby="exam-title">
                <CardTitle id="exam-title" icon="stethoscope" tone="violet" title="Assessment" sub="What you examined and found." />
                <div className="cs-grid">
                  {data.assessmentForm.map((q) => (q.calc ? (
                    <div key={q.key} className="field">
                      <span className="cs-legend">{q.label}</span>
                      <output className="cs-calc">{calcOf(q.calc, f, a.date) || <span className="muted small">{q.calc === 'bmi' ? 'From height and weight' : 'From the last period'}</span>}</output>
                    </div>
                  ) : q.type === 'select' && q.options.length > 6 ? (
                    <div key={q.key} className="field">
                      <label htmlFor={`as-${q.key}`}>{q.label}</label>
                      <select id={`as-${q.key}`} className="input" value={f.assessment[q.key] ?? ''} onChange={(e) => setIn('assessment', q.key, e.target.value)}>
                        <option value="">Not recorded</option>
                        {q.options.map((o) => <option key={o} value={o}>{o}</option>)}
                      </select>
                    </div>
                  ) : q.type === 'multi' ? (
                    <fieldset key={q.key} className="plain-fieldset field cs-wide">
                      <legend className="cs-legend">{q.label}</legend>
                      <div className="cs-pills">
                        {q.options.map((o) => {
                          const list = f.assessment[q.key] ?? [];
                          return (
                            <label key={o} className={`cs-pill${list.includes(o) ? ' on' : ''}`}>
                              <input type="checkbox" checked={list.includes(o)} onChange={() => setIn('assessment', q.key, list.includes(o) ? list.filter((x) => x !== o) : [...list, o])} />
                              {o}
                            </label>
                          );
                        })}
                      </div>
                    </fieldset>
                  ) : q.options ? (
                    <fieldset key={q.key} className="plain-fieldset field cs-wide">
                      <legend className="cs-legend">{q.label}</legend>
                      <div className={`cs-pills${q.options.length > 6 ? ' scale' : ''}`}>
                        {q.options.map((o) => (
                          <label key={o} className={`cs-pill${f.assessment[q.key] === o ? ' on' : ''}`}>
                            <input type="radio" name={`as-${q.key}`} value={o} checked={f.assessment[q.key] === o} onChange={() => {}} onClick={() => pick(q)(o)} />
                            {o}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  ) : (
                    <div key={q.key} className={`field${q.long ? ' cs-wide' : ''}`}>
                      <label htmlFor={`as-${q.key}`}>{q.label}</label>
                      {q.long
                        ? <textarea id={`as-${q.key}`} className="textarea" rows={3} maxLength={2000} placeholder="What you saw, felt or tested" value={f.assessment[q.key] ?? ''} onChange={(e) => setIn('assessment', q.key, e.target.value)} />
                        : (
                          <div className={q.unit ? 'cs-unit' : undefined}>
                            <input id={`as-${q.key}`} className="input" type={q.type === 'date' ? 'date' : 'text'} inputMode={q.type === 'number' ? 'decimal' : undefined} maxLength={q.type === 'number' ? 10 : 2000}
                              style={q.unit ? { paddingRight: `${q.unit.length * 0.5 + 1.8}em` } : undefined} value={f.assessment[q.key] ?? ''} onChange={(e) => setIn('assessment', q.key, e.target.value)} />
                            {q.unit && <span aria-hidden="true">{q.unit}</span>}
                          </div>
                        )}
                      <FieldError error={act.errors[`assessment.${q.key}`]} />
                    </div>
                  )))}
                </div>
              </section>
              <section className="card rec-card" aria-labelledby="notes-title">
                <CardTitle id="notes-title" icon="clipboard" tone="blue" title="Notes and diagnosis" sub="Your notes stay inside the clinic unless you share a summary." />
                <div className="field">
                  <label htmlFor="notes">Clinical notes</label>
                  <textarea id="notes" className="textarea" rows={4} maxLength={8000} placeholder="What you found, what you advised, what happens next" value={f.notes} onChange={(e) => set('notes', e.target.value)} />
                </div>
                <div className="field">
                  <label htmlFor="dx">Diagnoses</label>
                  <div className="dx-row">
                    <input id="dx" className="input" maxLength={120} placeholder="Type a diagnosis and press Enter" list="dx-known" autoComplete="off" value={dx} onChange={(e) => setDx(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addDx(); } }} />
                    <button type="button" className="btn" onClick={addDx} disabled={!dx.trim()}>Add</button>
                    <datalist id="dx-known">{help?.diagnoses.map((d) => <option key={d} value={d} />)}</datalist>
                  </div>
                  {f.diagnoses.length > 0 && (
                    <div className="alert-chips cs-chips">
                      {f.diagnoses.map((d) => (
                        <span key={d} className="badge info">{d} <button type="button" className="chip-x" aria-label={`Remove ${d}`} onClick={() => set('diagnoses', f.diagnoses.filter((x) => x !== d))}>×</button></span>
                      ))}
                    </div>
                  )}
                  <FieldError error={act.errors.diagnoses} />
                </div>
                {(can.restricted !== 'none' || can.share) && (
                  <div className="cs-options">
                    {can.restricted !== 'none' && (
                      <label className={`check cs-option${f.restricted ? ' on' : ''}`}><input type="checkbox" checked={f.restricted} onChange={(e) => set('restricted', e.target.checked)} />
                        <span><span className="title">Restricted note</span><span className="desc">Only {can.restricted === 'author' ? 'you' : 'clinicians allowed restricted notes'} can read it</span></span></label>
                    )}
                    {can.share && (
                      <label className={`check cs-option${f.shareSummary && !f.restricted ? ' on' : ''}`}><input type="checkbox" checked={f.shareSummary && !f.restricted} disabled={f.restricted} onChange={(e) => set('shareSummary', e.target.checked)} />
                        <span><span className="title">Share a visit summary with the patient</span>
                          <span className="desc">{f.restricted ? 'A restricted note isn’t shared' : 'Seen in the patient portal after signing: diagnosis, procedures done, prescription'}</span></span></label>
                    )}
                  </div>
                )}
              </section>
            </>
          )}
        </>}
        {/* Once signed, "Prescription in force" shows it: a later change would leave this one out of date. */}
        {!vitalsOnly && !(locked && (data.prescriptions?.length > 0 || !f.prescription.length)) && <Prescription data={data} value={f.prescription} onChange={setRx} errors={act.errors} locked={locked} help={help} onHelp={setHelp} />}
        <Failure failure={act.failure} />
        {!locked && vitalsOnly && a.status === 'arrived' && (
          <section className="card rec-card" aria-labelledby="ready-title">
            <CardTitle id="ready-title" icon="check" tone="teal" title="Ready for the practitioner" sub={data.visit?.readyAt ? `Told at ${clock(new Date(data.visit.readyAt))}.` : 'When the vitals are done and the patient can go in.'} />
            <div className="field">
              <label htmlFor="ready-note">Note <span className="muted">(optional)</span></label>
              <input id="ready-note" className="input" maxLength={300} placeholder="e.g. BP taken twice, feels dizzy" value={readyNote} onChange={(e) => setReadyNote(e.target.value)} />
              <FieldError error={act.errors.note} />
            </div>
            <button type="button" className="btn primary mt-12" disabled={!!act.busy} onClick={ready}>{act.busy === 'ready' ? 'Sending…' : data.visit?.readyAt ? 'Tell them again' : 'Save and tell the practitioner'}</button>
          </section>
        )}
        {!locked && (
          <div className="cs-bar">
            <AutosaveNote status={auto.status} />
            <button type="submit" className="btn" disabled={!!act.busy}>{act.busy === 'save' ? 'Saving…' : vitalsOnly ? 'Save vitals' : 'Save draft'}</button>
            {!vitalsOnly && <button type="button" className="btn" disabled={!!act.busy} onClick={() => save('sign')} title="Locks the note. Later changes are addenda"><Icon name="shieldCheck" size={16} /> Sign note</button>}
            {!vitalsOnly && <button type="button" className="btn" disabled={!!act.busy} onClick={() => save('skip')} title="No treatment plan needed: go straight to procedures">Skip to procedures</button>}
            {!vitalsOnly && <button type="button" className="btn primary" disabled={!!act.busy} onClick={() => save('next')}>Next: treatment plan <Icon name="arrow" size={16} /></button>}
          </div>
        )}
        {(canShareNow || canGoOn) && (
          <div className="cs-bar sn-bar">
            {canShareNow && (
              <label className="check"><input type="checkbox" checked={f.shareSummary} disabled={!!act.busy}
                onChange={async (e) => { const r = await act.run('share', '/share', { shared: e.target.checked }); if (r) set('shareSummary', r.shareSummary); }} />
                <span><span className="title">Share a visit summary with the patient</span>
                  <span className="desc">Seen in the patient portal: diagnosis, procedures done, prescription</span></span></label>
            )}
            {canGoOn && (data.visit?.signedAt
              ? <Link className="btn primary" to={stepTo(5)}>Go to invoice <Icon name="arrow" size={16} /></Link>
              : (
                <>
                  <Link className="btn" to={stepTo(4)}>No plan needed: procedures</Link>
                  <Link className="btn primary" to={stepTo(3)}>Next: treatment plan <Icon name="arrow" size={16} /></Link>
                </>
              ))}
          </div>
        )}
      </Main>
      <div className="desk-col">
        {!locked && <>{printButton}<Failure failure={printError} /></>}
        {report && <ConsultationSheet report={report} onDone={() => setReport(null)} />}
        <SignedRx data={data} done={done} />
        {data.visit && meta.modules?.lab !== false && <LabCard patient={data.patient} appointmentId={a.id} canOrder={can.write} />}
        {data.visit && <ReferralsCard patient={data.patient} appointmentId={a.id} canRefer={can.write} />}
        <Measurements list={data.measurements} />
        {data.attachments && <PatientDocuments patientId={data.patient.id} docs={data.attachments} visitId={data.visit.id} heading="Attachments" />}
        {data.visit && !n?.hidden && (
          <Letters patient={data.patient} visit={{
            appointmentId: a.id, date: a.date, diagnoses: f.restricted ? [] : f.diagnoses,
            medicines: f.restricted ? [] : (data.prescriptions?.length ? data.prescriptions.find((x) => x.status === 'active')?.items.map((i) => ({ medicine: i.medicine, dose: i.line })) ?? [] : f.prescription).filter((r) => r.medicine).map((r) => [r.medicine, r.dose, r.frequency].filter(Boolean).join(' ')),
          }} />
        )}
        <section className="card rec-card" aria-labelledby="prev-title">
          <CardTitle id="prev-title" icon="calendarCheck" tone="amber" title="Previous visits" sub={data.previous.length ? `${data.previous.length} before this one` : 'This is the first visit.'} />
          {data.previous.length > 0 && (
            <ul className="cs-prev">
              {data.previous.map((v) => (
                <li key={v.id}>
                  <strong>{longDate(v.date)}</strong>
                  <span className="muted small">{v.service} · {v.practitioner}</span>
                  {v.diagnoses.length > 0 && <span className="small">{v.diagnoses.join('; ')}</span>}
                  {v.prescription?.length > 0 && <span className="small">℞ {v.prescription.map((r) => r.medicine).join(', ')}</span>}
                  {v.notes && <span className="muted small">{v.notes.slice(0, 160)}{v.notes.length > 160 ? '…' : ''}</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- V03 treatment plan
/** The estimate on paper: the clinic's letterhead, who it is for, the procedures by stage, the total and room to sign. */
function EstimateSheet({ data, plan, rows, money }) {
  const { patient: p, letterhead: head, catalog } = data;
  const priceOf = (r) => Number(r.price) || 0;
  const sum = (list) => list.reduce((t, r) => t + priceOf(r), 0);
  const nameOf = (r) => r.name || catalog.find((c) => c.id === r.serviceId)?.name || 'Procedure';
  const stages = [...new Set(rows.map((r) => Number(r.stage)))].sort((x, y) => x - y)
    .map((no) => ({ no, title: plan.stages?.[no - 1]?.title || `Stage ${no}`, rows: rows.filter((r) => Number(r.stage) === no) }));
  // Columns nobody filled in are left out.
  const area = rows.some((r) => r.area);
  const planned = rows.some((r) => r.plannedOn);
  const span = 1 + area + planned;
  const contact = [head.phone, head.email].filter(Boolean).join(' · ');
  return (
    <div className="es">
      <header className="es-head">
        {head.logo && <img src={head.logo} alt="" />}
        <div className="es-clinic">
          <strong>{head.clinic}</strong>
          {head.address && <span>{head.address}</span>}
          {contact && <span>{contact}</span>}
        </div>
        <div className="es-doc">
          <h1>Treatment estimate</h1>
          <span>{new Date().toLocaleDateString('en-GB', { dateStyle: 'long' })}</span>
          {plan.version > 1 && <span>Version {plan.version}</span>}
        </div>
      </header>
      <div className="es-who">
        <div><small>Patient</small><strong>{p.name}</strong>{p.patientNo && <span>{p.patientNo}</span>}</div>
        {head.practitioner && <div><small>Practitioner</small><strong>{head.practitioner}</strong>{head.qualifications && <span>{head.qualifications}</span>}{head.registrationNo && <span>Reg. no. {head.registrationNo}</span>}</div>}
        <div><small>Plan</small><strong>{plan.title}</strong><span>{rows.length} procedure{rows.length === 1 ? '' : 's'}</span></div>
      </div>
      <table>
        <thead><tr><th>Procedure</th>{area && <th>Tooth / area</th>}{planned && <th>Planned for</th>}<th className="num">Estimate</th></tr></thead>
        {stages.map((st) => (
          <tbody key={st.no}>
            {stages.length > 1 && <tr className="es-stage"><td colSpan={span}>{st.title}</td><td className="num">{money(sum(st.rows))}</td></tr>}
            {st.rows.map((r, i) => (
              // eslint-disable-next-line react/no-array-index-key
              <tr key={i}><td>{nameOf(r)}</td>{area && <td>{r.area}</td>}{planned && <td>{r.plannedOn ? longDate(r.plannedOn) : ''}</td>}<td className="num">{money(priceOf(r))}</td></tr>
            ))}
          </tbody>
        ))}
      </table>
      <div className="es-end">
        <p className="es-total"><span>Total estimate</span><strong>{money(sum(rows))}</strong></p>
        <p className="es-note">This is an estimate. The final bill follows what is done at each visit.</p>
        <div className="es-sign"><span>Patient’s signature and date</span><span>For {head.clinic}</span></div>
      </div>
    </div>
  );
}

const SEND_BY = [['email', 'Email'], ['whatsapp', 'WhatsApp'], ['sms', 'SMS']];
const planRows = (plan) => (plan?.items ?? []).map((i) => ({
  id: i.id, stage: i.stage, serviceId: i.serviceId ?? '', area: i.area, practitionerId: i.practitionerId ?? '', plannedOn: i.plannedOn ?? '',
  price: String(i.price), today: i.status === 'today', status: i.status, name: i.name,
}));

const ITEM_STATUS = { done: ['ok', 'Done'], today: ['info', 'Today'], planned: ['muted', 'Planned'] };

/** Where the plan stands: its status, version, and who accepted it. */
function PlanStatus({ plan }) {
  const tone = ['accepted', 'in_progress'].includes(plan.status) ? 'ok' : plan.status === 'proposed' ? 'info' : 'muted';
  return (
    <>
      <span className={`badge ${tone}`}>{plan.statusLabel}</span>
      {plan.version > 1 && <span> · version {plan.version}</span>}
      {plan.accepted && <span> · accepted {new Date(plan.accepted.at).toLocaleDateString('en-GB', { dateStyle: 'medium' })} · {plan.accepted.how} · {plan.accepted.name}</span>}
    </>
  );
}

/** A plan that can't be changed here (the visit is signed, or not this role's to write): its procedures, to read. */
function ReadPlan({ data, money }) {
  const { to } = useClinic();
  const { plan, patient } = data;
  if (!plan) {
    return (
      <section className="card rec-card" aria-labelledby="plan-title">
        <CardTitle id="plan-title" icon="clipboard" tone="violet" title="Treatment plan" sub="No plan is open. Finished and declined plans are on the patient’s record.">
          <Link className="btn sm" to={to(`patients/${patient.id}?tab=plans`)}>View plans</Link>
        </CardTitle>
      </section>
    );
  }
  const live = plan.items.filter((i) => i.status !== 'cancelled');
  const stages = [...new Set(live.map((i) => Number(i.stage)))].sort((x, y) => x - y)
    .map((no) => ({ no, title: plan.stages?.[no - 1]?.title || `Stage ${no}`, items: live.filter((i) => Number(i.stage) === no) }));
  return (
    <section className="card rec-card" aria-labelledby="plan-title">
      <CardTitle id="plan-title" icon="clipboard" tone="violet" title={plan.title} sub={<PlanStatus plan={plan} />} />
      {!live.length && <p className="muted small">No procedures in this plan.</p>}
      {stages.map((st) => (
        <div key={st.no} className="tp-read">
          {(stages.length > 1 || st.title !== 'Stage 1') && (
            <div className="tp-read-head"><span className="tp-stage-no" aria-hidden="true">{st.no}</span><h3>{st.title}</h3><strong>{money(st.items.reduce((t, i) => t + i.price, 0))}</strong></div>
          )}
          <ul className="rec-rows">
            {st.items.map((i) => {
              const [tone, label] = ITEM_STATUS[i.status] ?? ITEM_STATUS.planned;
              const facts = [i.area, i.practitioner, i.plannedOn && i.status !== 'done' && `Planned for ${longDate(i.plannedOn)}`].filter(Boolean).join(' · ');
              return (
                <li key={i.id}>
                  <span className="tp-read-main"><b>{i.name}</b>{facts && <span className="muted small">{facts}</span>}</span>
                  <span className="tp-read-end"><span className={`badge ${tone}`}>{label}</span><strong>{money(i.price)}</strong></span>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </section>
  );
}

export function Plan({ data, done, stepTo, money }) {
  const { appointment: a, plan, can, catalog } = data;
  const [title, setTitle] = useState(plan?.title ?? `${a.service} plan`);
  const [stages, setStages] = useState(() => (plan?.stages?.length ? plan.stages.map((s) => s.title) : ['Stage 1']));
  const [rows, setRows] = useState(() => planRows(plan));
  const [accepting, setAccepting] = useState(null); // null | 'accept' | 'decline'
  const [how, setHow] = useState('in_clinic');
  const [name, setName] = useState(data.patient.guardian?.name ?? data.patient.name);
  const [reason, setReason] = useState('');
  const [sendBy, setSendBy] = useState('email');
  const [printing, setPrinting] = useState(false);
  const act = useVisitAction(a.id, null);
  if (!can.clinicalView) return <NotForRole what="treatment plans" />;
  const editable = can.write && !data.visit.signedAt;
  const initial = JSON.stringify([plan?.title ?? `${a.service} plan`, plan?.stages?.length ? plan.stages.map((s) => s.title) : ['Stage 1'], planRows(plan)]);
  const dirty = JSON.stringify([title, stages, rows]) !== initial;
  const live = rows.filter((r) => r.status !== 'cancelled');
  const estimate = live.reduce((s, r) => s + (Number(r.price) || 0), 0);
  const setRow = (i, k, v) => {
    setRows((x) => x.map((r, j) => {
      if (j !== i) return r;
      const next = { ...r, [k]: v };
      if (k === 'serviceId') next.price = String(catalog.find((c) => c.id === v)?.price ?? 0);
      return next;
    }));
    act.clear(`items.${i}.${k}`);
  };
  const add = (stage) => setRows((x) => [...x, { id: null, stage, serviceId: '', area: '', practitionerId: a.practitionerId, plannedOn: '', price: '0', today: false, status: 'planned' }]);
  const body = (next) => ({
    title, next, stages: stages.map((t) => ({ title: t })),
    items: rows.filter((r) => r.status !== 'cancelled').map((r) => ({ ...r, price: r.price === '' ? '' : Number(r.price), stage: Number(r.stage) })),
  });
  const save = async (next) => {
    const r = await act.run(next ? 'next' : 'save', '/plan', body(next));
    if (r) await done(r.revised ? 'Saved as a new version. The patient needs to accept it again.' : next ? null : 'Plan saved.', next ? 4 : null);
  };
  const status = async (action) => {
    const r = await act.run(action, '/plan/status', { action, how, name, reason });
    if (r) {
      setAccepting(null);
      await done(action === 'propose' ? 'Plan proposed to the patient.' : action === 'accept' ? 'Acceptance recorded.' : 'Plan marked declined.');
    }
  };
  const skip = async () => {
    const r = await act.run('skip', '/step', { step: 3 });
    if (r) await done(null, 4);
  };

  const cur = money(0).replace(/[\d.,\s]/g, '') || '₹';
  const todayCount = live.filter((r) => r.today && r.status !== 'done').length;
  const stageTotal = (no) => live.filter((r) => Number(r.stage) === no).reduce((t, r) => t + (Number(r.price) || 0), 0);
  const doneCount = live.filter((r) => r.status === 'done').length;
  const counts = [`${live.length} procedure${live.length === 1 ? '' : 's'}`, doneCount && `${doneCount} done`, todayCount && `${todayCount} today`].filter(Boolean).join(' · ');

  return (
    <div className={editable || plan ? 'two-col visit-cols tp' : 'desk-col tp'}>
      <div className="desk-col">
        {!editable ? <ReadPlan data={data} money={money} /> : <section className="card rec-card" aria-labelledby="plan-title">
          <CardTitle id="plan-title" icon="clipboard" tone="violet" title="Treatment plan"
            sub={plan ? <PlanStatus plan={plan} /> : 'Group the procedures into stages. Tick “Do today” for what you do at this visit.'} />
          <div>
            <div className="field">
              <label htmlFor="plan-name">Plan name</label>
              <input id="plan-name" className="input" maxLength={120} placeholder="e.g. Root canal and crown, lower right" value={title} onChange={(e) => setTitle(e.target.value)} />
            </div>
            <div className="tp-stages">
              {stages.map((st, si) => {
                const no = si + 1;
                const inStage = rows.map((r, i) => [r, i]).filter(([r]) => Number(r.stage) === no && r.status !== 'cancelled');
                return (
                  <div key={no} className="tp-stage">
                    <div className="tp-stage-head">
                      <span className="tp-stage-no" aria-hidden="true">{no}</span>
                      <input className="input stage-title" aria-label={`Stage ${no} name`} maxLength={60} value={st} onChange={(e) => setStages((x) => x.map((t, j) => (j === si ? e.target.value : t)))} />
                      <span className="tp-stage-sum">{inStage.length} procedure{inStage.length === 1 ? '' : 's'} · <strong>{money(stageTotal(no))}</strong></span>
                    </div>
                    {inStage.length === 0 && <p className="muted small tp-empty">No procedures in this stage yet.</p>}
                    <ol className="tp-items">
                      {inStage.map(([r, i]) => (r.status === 'done' ? (
                        <li key={r.id} className="tp-item done">
                          <span className="tp-done-ic" aria-hidden="true"><Icon name="check" size={14} /></span>
                          <span className="tp-done-text"><strong>{r.name}</strong>{r.area && <span className="muted"> · {r.area}</span>}</span>
                          <span className="badge ok">Done</span>
                          <strong className="tp-done-price">{money(Number(r.price))}</strong>
                        </li>
                      ) : (
                        // eslint-disable-next-line react/no-array-index-key
                        <li key={r.id ?? `new-${i}`} className={`tp-item${r.today ? ' today' : ''}`}>
                          <div className="tp-grid">
                            <div className="tp-f tp-proc">
                              <span className="tp-label" aria-hidden="true">Procedure</span>
                              <select className="input" aria-label={`Procedure ${i + 1}`} value={r.serviceId} onChange={(e) => setRow(i, 'serviceId', e.target.value)}>
                                <option value="">Choose a procedure…</option>
                                {catalog.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                              </select>
                              <FieldError error={act.errors[`items.${i}.serviceId`]} />
                            </div>
                            <div className="tp-f tp-prac">
                              <span className="tp-label" aria-hidden="true">Practitioner</span>
                              <select className="input" aria-label={`Practitioner ${i + 1}`} value={r.practitionerId} onChange={(e) => setRow(i, 'practitionerId', e.target.value)}>
                                <option value="">Any</option>
                                {data.practitioners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                              </select>
                            </div>
                            <div className="tp-f">
                              <span className="tp-label" aria-hidden="true">Tooth / area</span>
                              <input className="input" aria-label={`Tooth or area ${i + 1}`} maxLength={60} placeholder="e.g. 46" value={r.area} onChange={(e) => setRow(i, 'area', e.target.value)} />
                            </div>
                            <div className="tp-f">
                              <span className="tp-label" aria-hidden="true">Planned for</span>
                              <input type="date" className="input" aria-label={`Planned date ${i + 1}`} value={r.plannedOn} onChange={(e) => setRow(i, 'plannedOn', e.target.value)} />
                            </div>
                            <div className="tp-f">
                              <span className="tp-label" aria-hidden="true">Estimate</span>
                              <div className="tp-money"><span aria-hidden="true">{cur}</span>
                                <input className="input" inputMode="decimal" aria-label={`Estimate ${i + 1}`} value={r.price} onChange={(e) => setRow(i, 'price', e.target.value)} /></div>
                              <FieldError error={act.errors[`items.${i}.price`]} />
                            </div>
                          </div>
                          <div className="tp-item-foot">
                            <label className={`tp-today${r.today ? ' on' : ''}`}>
                              <input type="checkbox" aria-label={`Do today ${i + 1}`} checked={r.today} onChange={(e) => setRow(i, 'today', e.target.checked)} />
                              <span aria-hidden="true">Do today</span>
                            </label>
                            <button type="button" className="btn sm tp-remove" aria-label={`Remove procedure ${i + 1}`} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>Remove</button>
                          </div>
                        </li>
                      )))}
                    </ol>
                    <button type="button" className="btn sm tp-add" onClick={() => add(no)}>+ Add procedure</button>
                  </div>
                );
              })}
              {stages.length < 10 && <button type="button" className="btn tp-add-stage" onClick={() => setStages((x) => [...x, `Stage ${x.length + 1}`])}>+ Add stage</button>}
            </div>
          </div>
        </section>}
        <Failure failure={act.failure} />
        {!editable && (
          <div className="cs-bar sn-bar">
            <span className="muted small">{data.visit.signedAt ? `This visit is signed. ${plan ? 'Change the plan' : 'Start one'} at the next visit.` : 'Your role can read the plan, not change it.'}</span>
            <Link className="btn primary" to={stepTo(4)}>Go to procedures <Icon name="arrow" size={16} /></Link>
          </div>
        )}
        {editable && (
          <div className="cs-bar">
            <span className="muted small autosave">{dirty ? 'Unsaved changes' : plan ? 'All changes saved' : 'Not saved yet'}</span>
            <button type="button" className="btn" disabled={!!act.busy || !dirty} onClick={() => save(false)}>{act.busy === 'save' ? 'Saving…' : 'Save plan'}</button>
            {!plan && !rows.length && <button type="button" className="btn" disabled={!!act.busy} onClick={skip}>No plan needed</button>}
            <button type="button" className="btn primary" disabled={!!act.busy || (!rows.length && !plan)} onClick={() => save(true)}>Next: procedures <Icon name="arrow" size={16} /></button>
          </div>
        )}
      </div>

      <div className="desk-col">
        {(editable || plan) && <section className="card rec-card" aria-labelledby="est-title">
          <CardTitle id="est-title" icon="receipt" tone="teal" title="Estimate" sub={live.length ? counts : editable ? 'Add procedures to build the estimate.' : 'No procedures.'} />
          <div className="plan-total tp-total"><span className="muted">Total estimate</span> <strong>{money(estimate)}</strong></div>
          {editable && stages.length > 1 && (
            <ul className="tp-stage-list">
              {stages.map((st, si) => <li key={si}><span>{si + 1}. {st || `Stage ${si + 1}`}</span><strong>{money(stageTotal(si + 1))}</strong></li>)}
            </ul>
          )}
          {plan && live.length > 0 && (
            <div className="tp-share">
              {dirty && <p className="muted small">Save the plan first to print or send it.</p>}
              <button type="button" className="btn block" disabled={dirty} onClick={() => setPrinting(true)}><Icon name="file" size={15} /> Print estimate</button>
              {can.write && (
                <div className="send-estimate">
                  <span className="tp-send-label" id="send-by">Send to the patient by</span>
                  <div className="seg" role="group" aria-labelledby="send-by">
                    {SEND_BY.map(([k, l]) => <button key={k} type="button" className={sendBy === k ? 'on' : ''} aria-pressed={sendBy === k} disabled={dirty} onClick={() => setSendBy(k)}>{l}</button>)}
                  </div>
                  <button type="button" className="btn block" disabled={dirty || !!act.busy}
                    aria-busy={act.busy === 'send' || undefined}
                    onClick={async () => { const r = await act.run('send', '/plan/send', { channel: sendBy }); if (r) await done(`Estimate sent to ${r.to}.`); }}>
                    <Icon name="send" size={15} /> Send estimate
                  </button>
                </div>
              )}
            </div>
          )}
          {printing && <PrintSheet onDone={() => setPrinting(false)}><EstimateSheet data={data} plan={plan} rows={live} money={money} /></PrintSheet>}
        </section>}

        {plan && editable && ['draft', 'proposed'].includes(plan.status) && (
          <section className="card rec-card" aria-labelledby="accept-title">
            <CardTitle id="accept-title" icon="shieldCheck" tone="blue" title="Patient acceptance" sub={dirty ? 'Save the plan first.' : 'Record the patient’s answer once they have seen the estimate.'} />
            <div className="tp-accept-actions">
              {plan.status === 'draft' && <button type="button" className="btn block" disabled={dirty || !!act.busy} onClick={() => status('propose')}>Propose to patient</button>}
              <button type="button" className={`btn block${accepting === 'accept' ? ' primary' : ''}`} disabled={dirty} onClick={() => setAccepting('accept')}>Record acceptance</button>
              <button type="button" className="btn block danger" disabled={dirty} onClick={() => setAccepting('decline')}>Patient declined</button>
            </div>
            {accepting === 'accept' && (
              <div className="tp-panel">
                <fieldset className="plain-fieldset">
                  <legend className="cs-legend">How the patient accepted</legend>
                  <div className="cs-options">
                    <label className={`check cs-option${how === 'in_clinic' ? ' on' : ''}`}><input type="radio" name="how" checked={how === 'in_clinic'} onChange={() => setHow('in_clinic')} /><span><span className="title">Signed in the clinic</span></span></label>
                    <label className={`check cs-option${how === 'verbal' ? ' on' : ''}`}><input type="radio" name="how" checked={how === 'verbal'} onChange={() => setHow('verbal')} /><span><span className="title">Verbal consent</span></span></label>
                  </div>
                </fieldset>
                <div className="field mt-12">
                  <label htmlFor="acc-name">Accepted by (patient or guardian)</label>
                  <input id="acc-name" className="input" maxLength={120} value={name} onChange={(e) => { setName(e.target.value); act.clear('name'); }} />
                  <FieldError error={act.errors.name} />
                </div>
                <button type="button" className="btn primary block mt-12" disabled={!!act.busy} onClick={() => status('accept')}>Record acceptance of {money(plan.estimate)}</button>
              </div>
            )}
            {accepting === 'decline' && (
              <div className="tp-panel field">
                <label htmlFor="decline">Why the patient declined</label>
                <input id="decline" className="input" maxLength={300} placeholder="e.g. Wants to think about the cost" value={reason} onChange={(e) => { setReason(e.target.value); act.clear('reason'); }} />
                <FieldError error={act.errors.reason} />
                <button type="button" className="btn danger block mt-12" disabled={!!act.busy} onClick={() => status('decline')}>Mark declined</button>
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- V04 procedures completed
function startRows(data, me) {
  const { plan, appointment: a, catalog } = data;
  // Recorded earlier by a nurse or assistant: start from their list.
  if (data.procedureDraft?.items?.length) {
    return data.procedureDraft.items.map((r) => ({
      planItemId: r.planItemId, serviceId: r.serviceId ?? '', name: r.name || catalog.find((c) => c.id === r.serviceId)?.name || '', area: r.area ?? '',
      performedBy: r.performedBy, notes: r.notes ?? '', materials: r.materials ?? '', done: !!r.done,
      price: r.price === '' || r.price == null ? String(catalog.find((c) => c.id === r.serviceId)?.price ?? (plan?.items ?? []).find((i) => i.id === r.planItemId)?.price ?? 0) : String(r.price),
    }));
  }
  const by = me ?? a.practitionerId;
  const open = (plan?.items ?? []).filter((i) => i.status === 'today' || i.status === 'planned');
  const rows = open.map((i) => ({ planItemId: i.id, serviceId: i.serviceId, name: i.name, area: i.area, performedBy: by, notes: '', materials: '', price: String(i.price), done: i.status === 'today' }));
  // Nothing planned for today: the booked service (often just the consultation) is what was done.
  if (!rows.some((r) => r.done)) {
    // Every service of the booking.
    rows.unshift(...[a.serviceId, ...(a.extraServiceIds ?? [])].map((id) => {
      const s = catalog.find((c) => c.id === id);
      return { planItemId: null, serviceId: id, name: s?.name ?? a.service, area: '', performedBy: by, notes: '', materials: '', price: String(s?.price ?? 0), done: true };
    }));
  }
  return rows;
}

export function Procedures({ data, done, stepTo, money }) {
  const { appointment: a, can, visit } = data;
  // A nurse or assistant records what they did for the practitioner to sign; they are named as having done it.
  // A test-only visit is signed by whoever did the test.
  const assisting = !can.write && can.vitals && !a.testOnly;
  const [rows, setRows] = useState(() => (data.catalog.length ? startRows(data, assisting ? data.me?.id : null) : []));
  const people = [...(data.practitioners ?? []), ...(data.me && !(data.practitioners ?? []).some((x) => x.id === data.me.id) ? [data.me] : [])];
  const [note, setNote] = useState('');
  const [consent, setConsent] = useState(false);
  const [aftercare, setAftercare] = useState(false);
  const act = useVisitAction(a.id, null);
  if (!can.clinicalView) return <NotForRole what="clinical notes" />;
  if (visit.signedAt) {
    const doneList = data.procedures.filter((p) => p.done);
    return (
      <div className="two-col visit-cols pr">
        <section className="card rec-card" aria-labelledby="proc-title">
          <CardTitle id="proc-title" icon="clipboardCheck" tone="teal" title="Procedures"
            sub={`Signed ${new Date(visit.signedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}. The visit is completed.`} />
          <ul className="pr-done-list">
            {data.procedures.map((p) => (
              <li key={p.id} className={p.done ? 'done' : 'skipped'}>
                <span className={`ci-state ${p.done ? 'done' : 'info'}`} aria-hidden="true"><Icon name={p.done ? 'check' : 'info'} size={14} /></span>
                <span className="pr-done-text">
                  <strong>{p.name}{p.area ? <span className="muted"> · {p.area}</span> : ''}</strong>
                  <span className="muted small">{[p.by, p.materials && `Materials: ${p.materials}`, p.notes].filter(Boolean).join(' · ')}</span>
                </span>
                <span className={`badge ${p.done ? 'ok' : 'muted'}`}>{p.done ? 'Done' : 'Not done'}</span>
                <strong className="pr-done-price">{money(p.price)}</strong>
              </li>
            ))}
          </ul>
          {data.signoff?.note && <p className="pr-note"><span className="muted small">Procedure note</span><br />{data.signoff.note}</p>}
        </section>
        <section className="card rec-card" aria-labelledby="bill-title">
          <CardTitle id="bill-title" icon="receipt" tone="blue" title="To billing" sub={`${doneList.length} item${doneList.length === 1 ? '' : 's'} done`} />
          <div className="plan-total tp-total"><span className="muted">Total</span> <strong>{money(doneList.reduce((t, p) => t + Number(p.price || 0), 0))}</strong></div>
          <Link className="btn primary block mt-12 pr-big" to={stepTo(5)}>Go to invoice <Icon name="arrow" size={16} /></Link>
        </section>
      </div>
    );
  }
  if (!can.write && !can.vitals) return <NotForRole what="signing visit notes" />;
  const setRow = (i, k, v) => {
    setRows((x) => x.map((r, j) => {
      if (j !== i) return r;
      const next = { ...r, [k]: v };
      if (k === 'serviceId') {
        const s = data.catalog.find((c) => c.id === v);
        next.name = s?.name ?? '';
        next.price = String(s?.price ?? 0);
      }
      return next;
    }));
    act.clear(`items.${i}.${k}`);
  };
  const ticked = rows.filter((r) => r.done);
  const saveDraft = async () => {
    const r = await act.run('draft', '/procedures', { items: rows.map((x) => ({ ...x, price: x.price === '' ? '' : Number(x.price) })) });
    if (r) await done('Saved for the practitioner to sign.');
  };
  const total = ticked.reduce((s, r) => s + (Number(r.price) || 0), 0);
  const sign = async () => {
    const r = await act.run('sign', '/sign', {
      items: rows.map((x) => ({ ...x, price: x.price === '' ? '' : Number(x.price) })), note, consentOnFile: consent, aftercareShared: aftercare,
    });
    if (r) await done(r.billed ? 'Signed. The visit is completed and ready to bill.' : 'Signed. Nothing to bill.', r.billed ? 5 : 8);
  };

  const cur = money(0).replace(/[\d.,\s]/g, '') || '₹';
  const addUnplanned = () => setRows((x) => [...x, { planItemId: null, serviceId: '', name: '', area: '', performedBy: assisting ? data.me?.id : a.practitionerId, notes: '', materials: '', price: '0', done: true }]);

  return (
    <div className="two-col visit-cols pr">
      <section className="card rec-card" aria-labelledby="proc-title">
        <CardTitle id="proc-title" icon="clipboardCheck" tone="teal" title="Done today" sub="Tick what was done at this visit. Only ticked procedures go to the invoice.">
          <button type="button" className="btn sm" onClick={addUnplanned}>+ Add unplanned</button>
        </CardTitle>
        {data.procedureDraft && !assisting && <p className="alert info">Recorded by {data.procedureDraft.by}. Check it and sign.</p>}
        {rows.length === 0 && <p className="muted small">Nothing listed yet. Add what was done.</p>}
        <ol className="pr-list">
          {rows.map((r, i) => (
            // eslint-disable-next-line react/no-array-index-key
            <li key={r.planItemId ?? `u-${i}`} className={`pr-item${r.done ? ' on' : ''}`}>
              <div className="pr-top">
                <label className={`pr-tick${r.done ? ' on' : ''}`}>
                  <input type="checkbox" aria-label={`Done: ${r.name || `procedure ${i + 1}`}`} checked={r.done} onChange={(e) => setRow(i, 'done', e.target.checked)} />
                  <span aria-hidden="true">{r.done ? 'Done' : 'Not done'}</span>
                </label>
                <div className="pr-name">
                  {r.planItemId ? (
                    <><strong>{r.name}</strong> <span className="badge info">From the plan</span></>
                  ) : (
                    <select className="input" aria-label={`Procedure ${i + 1}`} value={r.serviceId} onChange={(e) => setRow(i, 'serviceId', e.target.value)}>
                      <option value="">Choose a procedure…</option>
                      {data.catalog.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  )}
                  <FieldError error={act.errors[`items.${i}.serviceId`] ?? act.errors[`items.${i}.planItemId`]} />
                </div>
                <div className="pr-charge">
                  <span className="tp-label" aria-hidden="true">Charge</span>
                  <div className="tp-money"><span aria-hidden="true">{cur}</span>
                    <input className="input" inputMode="decimal" aria-label={`Charge ${i + 1}`} value={r.price} onChange={(e) => setRow(i, 'price', e.target.value)} /></div>
                  <FieldError error={act.errors[`items.${i}.price`]} />
                </div>
              </div>
              {r.done && <div className="pr-grid">
                <div className="tp-f">
                  <span className="tp-label" aria-hidden="true">Tooth / area</span>
                  <input className="input" aria-label={`Tooth or area ${i + 1}`} maxLength={60} placeholder="e.g. 46" value={r.area} onChange={(e) => setRow(i, 'area', e.target.value)} />
                </div>
                <div className="tp-f">
                  <span className="tp-label" aria-hidden="true">Done by</span>
                  <select className="input" aria-label={`Done by ${i + 1}`} value={r.performedBy} onChange={(e) => setRow(i, 'performedBy', e.target.value)}>
                    {people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </div>
                <div className="tp-f">
                  <span className="tp-label" aria-hidden="true">Materials</span>
                  <input className="input" aria-label={`Materials ${i + 1}`} placeholder="e.g. Composite A2" maxLength={300} value={r.materials} onChange={(e) => setRow(i, 'materials', e.target.value)} />
                  <FieldError error={act.errors[`items.${i}.materials`]} />
                </div>
                <div className="tp-f pr-notes">
                  <span className="tp-label" aria-hidden="true">Notes</span>
                  <input className="input" aria-label={`Notes ${i + 1}`} maxLength={500} placeholder="What you did, anything to watch" value={r.notes} onChange={(e) => setRow(i, 'notes', e.target.value)} />
                </div>
              </div>}
            </li>
          ))}
        </ol>
      </section>
      <div className="desk-col">
        {a.testOnly && data.attachments && <PatientDocuments patientId={data.patient.id} docs={data.attachments} visitId={visit.id} heading="Report" />}
        {assisting ? (
          <section className="card rec-card" aria-labelledby="sign-title">
            <CardTitle id="sign-title" icon="user" tone="blue" title="For the practitioner" sub="The practitioner checks this list and signs the visit. Nothing is billed until then." />
            <Failure failure={act.failure} />
            <button type="button" className="btn primary block pr-big" disabled={!!act.busy} onClick={saveDraft}>{act.busy ? 'Saving…' : 'Save procedures'}</button>
          </section>
        ) : (
          <section className="card rec-card pr-sign" aria-labelledby="sign-title">
            <CardTitle id="sign-title" icon="shieldCheck" tone="blue" title="Sign-off" sub="Signing locks the notes and marks the appointment completed." />
            <div className={`pr-bill${ticked.length ? '' : ' none'}`}>
              {ticked.length ? <><span>To billing: {ticked.length} item{ticked.length === 1 ? '' : 's'}</span><strong>{money(total)}</strong></> : <span>Nothing ticked: nothing to bill.</span>}
            </div>
            <div className="field">
              <label htmlFor="sign-note">Procedure note <span className="muted">(optional)</span></label>
              <textarea id="sign-note" className="textarea" rows={3} maxLength={2000} placeholder="How it went, what the patient should know" value={note} onChange={(e) => setNote(e.target.value)} />
            </div>
            <div className="cs-options">
              <label className={`check cs-option${consent ? ' on' : ''}`}><input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                <span><span className="title">Consent on file</span><span className="desc">The patient agreed to today’s procedures</span></span></label>
              <label className={`check cs-option${aftercare ? ' on' : ''}`}><input type="checkbox" checked={aftercare} onChange={(e) => setAftercare(e.target.checked)} />
                <span><span className="title">Aftercare instructions given</span><span className="desc">Told or handed to the patient</span></span></label>
            </div>
            <Failure failure={act.failure} />
            <button type="button" className="btn primary block pr-big" disabled={!!act.busy} onClick={sign}><Icon name="check" size={16} /> {act.busy ? 'Signing…' : 'Sign & complete visit'}</button>
          </section>
        )}
      </div>
    </div>
  );
}
