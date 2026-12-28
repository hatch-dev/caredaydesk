// The prescription of a visit's note (V02): suggestions from what this practitioner has written before, saved sets,
// the patient's last prescription, and a printed copy on the clinic's letterhead.
import { useState } from 'react';
import Icon from '../../components/Icon.jsx';
import PrintSheet, { Letterhead, RxTable } from '../../components/PrintSheet.jsx';
import { ErrorBox, Modal } from '../../components/ui.jsx';
import { longDate } from '../desk/deskKit.jsx';
import { useClinic } from '../session.jsx';
import { CardTitle, FieldError } from './visitKit.jsx';
import '../../styles/visit-extras.css';

export const EMPTY_RX = { medicine: '', dose: '', frequency: '', duration: '', instructions: '' };
const FIELDS = [
  ['medicine', 'Medicine', 'e.g. Amoxicillin'], ['dose', 'Dose', 'e.g. 500 mg'], ['frequency', 'How often', 'e.g. Twice a day'],
  ['duration', 'For how long', 'e.g. 5 days'], ['instructions', 'Instructions', 'e.g. After food'],
];
const FREQUENCIES = ['Once a day', 'Twice a day', '3 times a day', '4 times a day', 'Every 6 hours', 'Every 8 hours', 'At night', 'In the morning', 'When needed'];
const INSTRUCTIONS = ['After food', 'Before food', 'With food', 'On an empty stomach', 'At bedtime', 'Apply on the skin'];
const used = (r) => Object.values(r).some(Boolean);
const count = (n) => `${n} medicine${n === 1 ? '' : 's'}`;

/** What the record says the patient reacts to, and whether a medicine's name appears in it. */
const allergiesOf = (alerts = []) => alerts.filter((a) => /^allerg/i.test(a));
const matches = (medicine, allergies) => {
  const words = medicine.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3);
  return allergies.find((a) => words.some((w) => a.toLowerCase().includes(w)));
};

function SaveSet({ items, onClose, onSaved }) {
  const { api } = useClinic();
  const [name, setName] = useState('');
  const [shared, setShared] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = async () => {
    if (busy || !name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      onSaved((await api('/prescribing/sets', { method: 'POST', body: { name, shared, items } })).set);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal title="Save as a set" onClose={onClose} actions={(
      <>
        <button type="button" className="btn" onClick={onClose}>Close</button>
        <button type="button" className="btn primary" disabled={busy || !name.trim()} onClick={save}>{busy ? 'Saving…' : 'Save set'}</button>
      </>
    )}>
      <div>
        <p className="muted small">{count(items.length)} to add in one go next time. A set of yours with the same name is replaced.</p>
        <div className={`field mt-12${error?.fields?.name ? ' invalid' : ''}`}>
          <label htmlFor="rx-set-name">Name</label>
          <input id="rx-set-name" className="input" maxLength={60} autoFocus placeholder="e.g. Fever, adult" value={name} onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); save(); } }} />
          <FieldError error={error?.fields?.name} />
        </div>
        <label className="check mt-12"><input type="checkbox" checked={shared} onChange={(e) => setShared(e.target.checked)} /><span className="title">Everyone who prescribes here can use it</span></label>
        {error && !error.fields?.name && <ErrorBox error={error} />}
      </div>
    </Modal>
  );
}

export default function Prescription({ data, value, onChange, errors, locked, help, onHelp }) {
  const { api } = useClinic();
  const [saving, setSaving] = useState(false);
  const [printing, setPrinting] = useState(false);
  const [failure, setFailure] = useState(null);
  const { appointment: a, patient, letterhead } = data;
  const allergies = allergiesOf(patient.alerts);
  const last = data.previous.find((v) => v.prescription?.length);
  const set = (i, k, v) => onChange(value.map((r, j) => {
    if (j !== i) return r;
    const next = { ...r, [k]: v };
    // A medicine written before: its usual dose, how often and for how long, unless something is there already.
    const known = k === 'medicine' && help?.medicines.find((m) => m.medicine.toLowerCase() === v.trim().toLowerCase());
    if (known) for (const f of ['dose', 'frequency', 'duration', 'instructions']) next[f] ||= known[f] ?? '';
    return next;
  }), `prescription.${i}.${k}`);
  const add = (rows) => onChange([...value.filter(used), ...rows.map((r) => ({ ...EMPTY_RX, ...r }))]);
  const removeSet = async (s) => {
    if (!window.confirm(`Delete the set “${s.name}”? Prescriptions already written don’t change.`)) return;
    setFailure(null);
    try {
      await api(`/prescribing/sets/${s.id}`, { method: 'DELETE' });
      onHelp({ ...help, sets: help.sets.filter((x) => x.id !== s.id) });
    } catch (err) {
      setFailure(err);
    }
  };
  const filled = value.filter(used);

  return (
    <section className="card rec-card" aria-labelledby="rx-title">
      <CardTitle id="rx-title" icon="file" tone="teal" title="Prescription" sub={value.length ? count(value.length) : 'No medicines yet.'}>
        {filled.length > 0 && (
          <button type="button" className="btn sm" onClick={() => setPrinting(true)}><Icon name="file" size={14} /> Print</button>
        )}
        {!locked && <button type="button" className="btn sm" onClick={() => onChange([...value, { ...EMPTY_RX }])}>+ Add medicine</button>}
      </CardTitle>
      {allergies.length > 0 && <p className="alert warn rx-allergy"><Icon name="alert" size={16} /> <span>{allergies.join(' · ')}</span></p>}
      {!locked && (last || help?.sets.length > 0) && (
        <div className="rx-quick">
          <span className="muted small">Add:</span>
          {last && <button type="button" className="rx-chip" onClick={() => add(last.prescription)}>Same as {longDate(last.date)}</button>}
          {help?.sets.map((s) => (
            <span key={s.id} className="rx-chip-wrap">
              <button type="button" className="rx-chip" title={s.items.map((r) => r.medicine).join(', ')} onClick={() => add(s.items)}>{s.name}</button>
              {s.mine && <button type="button" className="rx-chip-x" aria-label={`Delete the set ${s.name}`} onClick={() => removeSet(s)}>×</button>}
            </span>
          ))}
        </div>
      )}
      {value.length > 0 && (
        <fieldset disabled={locked} className="plain-fieldset"><ol className="cs-rx">
          {value.map((r, i) => {
            const clash = matches(r.medicine ?? '', allergies);
            return (
              // eslint-disable-next-line react/no-array-index-key
              <li key={i} className={clash ? 'rx-clash' : undefined}>
                <span className="cs-rx-no" aria-hidden="true">{i + 1}</span>
                <div className="cs-rx-fields rx-five">
                  {FIELDS.map(([k, label, ph]) => (
                    <div key={k} className={`cs-rx-field rx-${k}`}>
                      <span className="cs-rx-label" aria-hidden="true">{label}</span>
                      <input className="input" aria-label={`${label} ${i + 1}`} maxLength={k === 'instructions' ? 200 : 120} placeholder={locked ? '' : ph} autoComplete="off"
                        list={{ medicine: 'rx-medicines', frequency: 'rx-frequencies', instructions: 'rx-instructions' }[k]} value={r[k] ?? ''} onChange={(e) => set(i, k, e.target.value)} />
                      <FieldError error={errors[`prescription.${i}.${k}`]} />
                    </div>
                  ))}
                  {clash && <p className="rx-clash-text" role="alert">Check first. The record says: {clash}</p>}
                </div>
                {!locked && <button type="button" className="btn sm cs-rx-x" aria-label={`Remove medicine ${i + 1}`} onClick={() => onChange(value.filter((_, j) => j !== i))}>×</button>}
              </li>
            );
          })}
        </ol></fieldset>
      )}
      <FieldError error={errors.prescription} />
      {!locked && filled.length > 0 && <button type="button" className="linklike small rx-save-set" onClick={() => setSaving(true)}>Save these as a set</button>}
      {failure && <ErrorBox error={failure} />}
      <datalist id="rx-medicines">{help?.medicines.map((m) => <option key={m.medicine} value={m.medicine} />)}</datalist>
      <datalist id="rx-frequencies">{FREQUENCIES.map((x) => <option key={x} value={x} />)}</datalist>
      <datalist id="rx-instructions">{INSTRUCTIONS.map((x) => <option key={x} value={x} />)}</datalist>
      {saving && <SaveSet items={filled} onClose={() => setSaving(false)} onSaved={(s) => { onHelp({ ...help, sets: [...(help?.sets ?? []).filter((x) => x.id !== s.id), s] }); setSaving(false); }} />}
      {printing && (
        <PrintSheet onDone={() => setPrinting(false)}>
          <Letterhead head={letterhead} title="Prescription" facts={[
            ['Patient', patient.name], ['Date', longDate(a.date)], ['Age and gender', [patient.age != null && `${patient.age} years`, patient.gender].filter(Boolean).join(', ')],
            ['Patient no.', patient.patientNo], ['Allergies', allergies.map((x) => x.replace(/^Allergy: /, '')).join(', ')],
          ]}>
            <RxTable items={filled} />
          </Letterhead>
        </PrintSheet>
      )}
    </section>
  );
}
