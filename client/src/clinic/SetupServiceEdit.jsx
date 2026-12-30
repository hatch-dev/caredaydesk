// A02.5 Add or edit a service: name, length, price and whether patients can book it online. "More options" holds
// what is already filled in sensibly: who offers it, the room it needs, the clean-up buffer and the tax.
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ErrorBox, Field, Loading, Modal } from '../components/ui.jsx';
import { taxLabel } from '../format.js';
import { useClinicMeta } from './ClinicLayout.jsx';
import { ReadOnlyNote, useSetupHead } from './SetupKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

const LENGTHS = [5, 10, 15, 20, 25, 30, 40, 45, 50, 60, 75, 90, 105, 120, 150, 180, 240];
const BUFFERS = [0, 5, 10, 15, 20, 30, 45, 60];
const withValue = (list, v) => (v == null || list.includes(v) ? list : [...list, v].sort((a, b) => a - b));
export const fmtLength = (m) => (m >= 60 ? `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`);
const num = (v) => (String(v ?? '').trim() === '' ? null : Number(v));
// Fields checked behind "More options": a problem there opens it.
const MORE_FIELDS = ['specialty', 'practitionerIds', 'resourceIds', 'bufferMin', 'taxRateId'];

function formOf(s, practitioners, specialty, taxRates) {
  return {
    name: s?.name ?? '',
    specialty: s?.specialty ?? specialty,
    durationMin: s?.durationMin ?? 30,
    bufferMin: s?.bufferMin ?? 0,
    price: s?.price == null ? '' : String(s.price),
    taxRateId: s?.taxRateId ?? taxRates[0]?.id ?? '',
    onlineBooking: s?.onlineBooking ?? true,
    testOnly: s?.testOnly ?? false,
    // null: everyone of the specialty (a new service, or after changing the specialty).
    practitionerIds: s ? practitioners.filter((p) => p.serviceIds.includes(s.id)).map((p) => p.id) : null,
    roomId: s?.resourceIds[0] ?? '',
  };
}

function ServiceForm({ service, practitioners, rooms, taxRates, specialties, currency, canManage }) {
  const { api, to } = useClinic();
  const navigate = useNavigate();
  const [v, setV] = useState(() => formOf(service, practitioners, specialties[0]?.key ?? '', taxRates));
  const [errors, setErrors] = useState({});
  const [failure, setFailure] = useState(null);
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  // Changing a field clears its error.
  const set = (k, val) => {
    setV((x) => ({ ...x, [k]: val }));
    const field = k === 'roomId' ? 'resourceIds' : k;
    setErrors((e) => (e[field] ? { ...e, [field]: undefined } : e));
  };

  const spec = specialties.find((s) => s.key === v.specialty);
  const eligible = practitioners.filter((p) => (p.specialties ?? [p.specialty]).includes(v.specialty));
  const picked = (v.practitionerIds ?? eligible.map((p) => p.id)).filter((id) => eligible.some((p) => p.id === id));
  const toggle = (id) => set('practitionerIds', picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id]);
  const roomOptions = rooms.filter((r) => r.category === 'room');
  const equipmentOptions = rooms.filter((r) => r.category === 'equipment');

  useSetupHead({
    title: service ? service.name : 'Add service',
    sub: spec?.label ?? '',
    crumbs: [['Services & prices', 'setup/services'], [service ? service.name : 'Add service']],
  });

  const body = (extra = {}) => ({
    name: v.name, specialty: v.specialty, durationMin: Number(v.durationMin), bufferMin: Number(v.bufferMin), price: num(v.price),
    taxRateId: v.taxRateId || null, onlineBooking: v.onlineBooking, testOnly: v.testOnly, practitionerIds: picked, resourceIds: v.roomId ? [v.roomId] : [],
    // Not on this form: kept as they are.
    description: service?.description ?? '', deposit: service?.deposit ?? null, isActive: service?.isActive ?? true,
    ...extra,
  });
  const save = async (e, extra) => {
    e?.preventDefault();
    setBusy(true);
    setErrors({});
    setFailure(null);
    try {
      const r = service
        ? await api(`/services/${service.id}`, { method: 'PUT', body: body(extra) })
        : await api('/services', { method: 'POST', body: body() });
      const notice = !service ? `${r.service.name} added.`
        : extra?.isActive === false ? `${r.service.name} is no longer offered.`
          : extra?.isActive ? `${r.service.name} is offered again.`
            : r.changed.length ? `${r.service.name}: saved ${r.changed.join(', ').toLowerCase()}.` : `No changes to ${r.service.name}.`;
      navigate(to('setup/services'), { state: { notice } });
    } catch (err) {
      const fields = err.fields ?? {};
      setErrors(fields);
      if (!err.fields) setFailure(err.message);
      if (Object.keys(fields).some((k) => MORE_FIELDS.includes(k))) setMore(true);
      setBusy(false);
      setConfirmStop(false);
    }
  };

  return (
    <form onSubmit={save} noValidate>
      {service && !service.isActive && (
        <div className="alert warn svc-off" role="note">Not offered: patients and staff can’t book it. Use “Offer again” below to bring it back.</div>
      )}
      <fieldset className="svc-fieldset" disabled={!canManage}>
        <section className="card svc-main" aria-label="Service">
          <div className="svc-main-row">
            <Field label="Name *" htmlFor="svc-name" error={errors.name}>
              <input id="svc-name" className="input" value={v.name} maxLength={80} placeholder="e.g. Check-up & cleaning" onChange={(e) => set('name', e.target.value)} autoFocus={!service} />
            </Field>
            <Field label="Length *" htmlFor="svc-length" error={errors.durationMin}>
              <select id="svc-length" className="select" value={v.durationMin} onChange={(e) => set('durationMin', Number(e.target.value))}>
                {withValue(LENGTHS, v.durationMin).map((m) => <option key={m} value={m}>{fmtLength(m)}</option>)}
              </select>
            </Field>
            <Field label="Price (optional)" htmlFor="svc-price" error={errors.price}>
              <div className="input-prefix">
                <span>{currency.symbol}</span>
                <input id="svc-price" type="number" min={0} step="0.01" inputMode="decimal" value={v.price} placeholder="No price" onChange={(e) => set('price', e.target.value)} />
              </div>
            </Field>
          </div>
          <label className="check svc-online">
            <input type="checkbox" checked={v.onlineBooking} onChange={(e) => set('onlineBooking', e.target.checked)} />
            <span>
              <span className="title">Patients can book this online</span>
              <span className="desc">Off = only staff can book it, e.g. after a consultation.</span>
            </span>
          </label>
        </section>

        <details className="card svc-more" open={more} onToggle={(e) => setMore(e.currentTarget.open)}>
          <summary>
            <b>More options</b>
            <span className="svc-more-summary"> · already filled in, change only if needed</span>
          </summary>
          <div className="svc-more-body form-grid">
            {specialties.length > 1 && (
              <Field label="Specialty" htmlFor="svc-specialty" error={errors.specialty} className="full">
                <select id="svc-specialty" className="select" value={v.specialty} onChange={(e) => setV((x) => ({ ...x, specialty: e.target.value, practitionerIds: null }))}>
                  {specialties.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                </select>
              </Field>
            )}
            <div className={`field${errors.practitionerIds ? ' invalid' : ''}`}>
              <span className="label" id="svc-pract-label">Practitioners</span>
              {eligible.length ? (
                <div className="svc-checks" role="group" aria-labelledby="svc-pract-label">
                  {eligible.map((p) => (
                    <label key={p.id} className="svc-check">
                      <input type="checkbox" checked={picked.includes(p.id)} onChange={() => toggle(p.id)} />
                      <span>{p.label || p.name}{p.status === 'invited' ? ' (invited)' : ''}</span>
                    </label>
                  ))}
                </div>
              ) : (
                <p className="muted small">No {spec?.label ?? ''} practitioners yet. <Link to={to('staff/invite')}>Invite one</Link>.</p>
              )}
              {errors.practitionerIds ? <span className="error">{errors.practitionerIds}</span> : eligible.length > 0 && <span className="hint">Everyone in {spec?.label} by default.</span>}
            </div>
            <Field label="Room" htmlFor="svc-room" error={errors.resourceIds}>
              <select id="svc-room" className="select" value={v.roomId} onChange={(e) => set('roomId', e.target.value)}>
                <option value="">Any free room</option>
                {roomOptions.length > 0 && equipmentOptions.length > 0 ? (
                  <>
                    <optgroup label="Rooms">{roomOptions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</optgroup>
                    <optgroup label="Equipment">{equipmentOptions.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</optgroup>
                  </>
                ) : (
                  rooms.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)
                )}
              </select>
            </Field>
            <Field label="Buffer after" htmlFor="svc-buffer" error={errors.bufferMin} hint="Clean-up time. Not shown to patients.">
              <select id="svc-buffer" className="select" value={v.bufferMin} onChange={(e) => set('bufferMin', Number(e.target.value))}>
                {withValue(BUFFERS, v.bufferMin).map((m) => <option key={m} value={m}>{m ? fmtLength(m) : 'None'}</option>)}
              </select>
            </Field>
            <Field label="Tax" htmlFor="svc-tax" error={errors.taxRateId} hint={<>Rates are in <Link to={to('setup/tax')}>Tax &amp; invoices</Link>.</>}>
              <select id="svc-tax" className="select" value={v.taxRateId} onChange={(e) => set('taxRateId', e.target.value)}>
                {taxRates.map((t) => <option key={t.id} value={t.id}>{taxLabel(t.name, t.rate)}</option>)}
              </select>
            </Field>
            <label className="check full">
              <input type="checkbox" checked={v.testOnly} onChange={(e) => set('testOnly', e.target.checked)} />
              <span>
                <span className="title">Test or scan only</span>
                <span className="desc">The visit goes from check-in to the report, without consultation notes or a treatment plan.</span>
              </span>
            </label>
          </div>
        </details>
      </fieldset>

      {failure && <div className="alert error svc-failure" role="alert">{failure}</div>}
      <div className="card svc-bar">
        {canManage && service && (
          service.isActive
            ? <button type="button" className="btn danger" onClick={() => setConfirmStop(true)} disabled={busy}>Stop offering</button>
            : <button type="button" className="btn" onClick={() => save(null, { isActive: true })} disabled={busy}>Offer again</button>
        )}
        <span className="svc-bar-gap" />
        <Link to={to('setup/services')} className="btn">{canManage ? 'Cancel' : 'Back'}</Link>
        {canManage && <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : service ? 'Save' : 'Add service'}</button>}
      </div>

      {confirmStop && (
        <Modal
          title={`Stop offering ${service.name}?`}
          onClose={() => setConfirmStop(false)}
          actions={(
            <>
              <button type="button" className="btn" onClick={() => setConfirmStop(false)} disabled={busy}>Keep offering</button>
              <button type="button" className="btn danger-solid" onClick={() => save(null, { isActive: false })} disabled={busy}>{busy ? 'Saving…' : 'Stop offering'}</button>
            </>
          )}
        >
          <p className="muted">Patients and staff can’t book it any more. Past visits and invoices keep it. You can offer it again later.</p>
        </Modal>
      )}
    </form>
  );
}

export default function SetupServiceEdit() {
  const { id } = useParams();
  const { user } = useClinic();
  const meta = useClinicMeta();
  const { data, error, reload } = useClinicData(id ? `/services/${id}` : '/service-form');
  const specialties = useMemo(() => meta.specialties, [meta]);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <>
      {!user.canManageSetup && <ReadOnlyNote />}
      <ServiceForm
        key={data.service?.id ?? 'new'}
        service={data.service ?? null}
        practitioners={data.practitioners}
        rooms={data.rooms}
        taxRates={data.taxRates}
        specialties={specialties}
        currency={meta.currency}
        canManage={user.canManageSetup}
      />
    </>
  );
}
