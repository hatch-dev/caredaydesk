// A02.3 Rooms & equipment: what a booking takes up besides the practitioner (a room or chair, a shared area like a
// gym, or a machine). A booking is offered only when its room and equipment are free.
import { useState } from 'react';
import Icon from '../components/Icon.jsx';
import { ErrorBox, Field, Loading, Modal } from '../components/ui.jsx';
import { ReadOnlyNote } from './SetupKit.jsx';
import OutsideList from './OutsideList.jsx';
import { useClinic, useClinicData } from './session.jsx';

// The three types people pick; stored as a category (room or equipment) and how many bookings fit at once.
const TYPES = [
  { value: 'room', label: 'Room' },
  { value: 'shared', label: 'Shared area' },
  { value: 'equipment', label: 'Equipment' },
];
const typeOf = (r) => (r.category === 'equipment' ? 'equipment' : r.capacity > 1 ? 'shared' : 'room');
const typeLabel = (r) => {
  const label = TYPES.find((t) => t.value === typeOf(r)).label;
  return r.capacity > 1 ? `${label} · ${r.capacity} at once` : label;
};
const dayMonth = (iso) => new Date(`${iso}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const localToday = () => new Date().toLocaleDateString('en-CA');

/** What the API takes, from the form: type → category and capacity. */
const bodyOf = (room, changes) => {
  const v = { name: room?.name ?? '', type: room ? typeOf(room) : 'room', capacity: room?.capacity ?? 1, isActive: room?.isActive ?? true, outUntil: room?.outUntil ?? null, ...changes };
  return {
    name: v.name,
    category: v.type === 'equipment' ? 'equipment' : 'room',
    capacity: v.type === 'room' ? 1 : v.type === 'shared' ? Number(v.capacity) || 0 : Number(v.capacity) || 1,
    isActive: v.isActive,
    outUntil: v.isActive ? null : v.outUntil || null,
    ...(room ? { kind: room.kind, equipment: room.equipment } : {}),
  };
};

function Status({ r }) {
  if (r.isActive) return <span className="room-status ok">Available</span>;
  return <span className="room-status off">Out of service{r.outUntil ? ` until ${dayMonth(r.outUntil)}` : ''}</span>;
}

/** Name, type and (for a shared area) how many at once: used by "Add" and "Edit". */
function TypeFields({ v, set, errors, idPrefix }) {
  return (
    <>
      <Field label="Type *" htmlFor={`${idPrefix}-type`} error={errors.category}>
        <select id={`${idPrefix}-type`} className="select" value={v.type} onChange={(e) => set({ type: e.target.value, capacity: e.target.value === 'shared' && Number(v.capacity) < 2 ? 4 : v.capacity })}>
          {TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
      </Field>
      {v.type === 'shared' && (
        <Field label="At once *" htmlFor={`${idPrefix}-capacity`} error={errors.capacity}>
          <input id={`${idPrefix}-capacity`} className="input" type="number" min={2} max={50} value={v.capacity} onChange={(e) => set({ capacity: e.target.value })} />
        </Field>
      )}
    </>
  );
}

function AddForm({ suggestions, onAdded }) {
  const { api } = useClinic();
  const blank = { name: '', type: 'room', capacity: 1 };
  const [v, setV] = useState(blank);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const set = (patch) => {
    setV((x) => ({ ...x, ...patch }));
    setErrors({});
  };
  const post = async (body) => {
    setBusy(true);
    setErrors({});
    try {
      const r = await api('/rooms', { method: 'POST', body });
      onAdded(`${r.room.name} added.`);
      return true;
    } catch (err) {
      setErrors(err.fields ?? { name: err.message });
      return false;
    } finally {
      setBusy(false);
    }
  };
  const submit = async (e) => {
    e.preventDefault();
    if (await post(bodyOf(null, v))) setV(blank);
  };
  return (
    <form className="card rooms-add" onSubmit={submit} noValidate aria-labelledby="add-title">
      <h2 id="add-title">Add</h2>
      <div className={`rooms-add-row${v.type === 'shared' ? ' shared' : ''}`}>
        <Field label="Name *" htmlFor="add-name" error={errors.name}>
          <input id="add-name" className="input" value={v.name} maxLength={60} placeholder="e.g. Dental chair 3" onChange={(e) => set({ name: e.target.value })} />
        </Field>
        <TypeFields v={v} set={set} errors={errors} idPrefix="add" />
        <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Adding…' : 'Add'}</button>
      </div>
      {suggestions.length > 0 && (
        <div className="rooms-suggest" role="group" aria-labelledby="suggest-label">
          <span id="suggest-label">Suggested for your specialties:</span>
          {suggestions.map((s) => (
            <button
              key={s.name}
              type="button"
              className="rooms-chip"
              aria-label={`Add ${s.name}`}
              title={typeLabel(s)}
              disabled={busy}
              onClick={() => post({ name: s.name, category: s.category, capacity: s.capacity, kind: s.kind })}
            >
              + {s.name}
            </button>
          ))}
        </div>
      )}
    </form>
  );
}

function EditDialog({ room, onClose, onSaved, onRemove }) {
  const { api } = useClinic();
  const [v, setV] = useState({ name: room.name, type: typeOf(room), capacity: room.capacity });
  const [errors, setErrors] = useState({});
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const set = (patch) => setV((x) => ({ ...x, ...patch }));
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api(`/rooms/${room.id}`, { method: 'PUT', body: bodyOf(room, v) });
      onSaved(`${r.room.name} saved.`);
    } catch (err) {
      setErrors(err.fields ?? {});
      if (!err.fields) setError(err.message);
      setBusy(false);
    }
  };
  return (
    <Modal title={`Edit ${room.name}`} onClose={onClose}>
      <form onSubmit={submit} noValidate className="grid">
        <Field label="Name *" htmlFor="edit-name" error={errors.name}>
          <input id="edit-name" className="input" value={v.name} maxLength={60} onChange={(e) => set({ name: e.target.value })} autoFocus />
        </Field>
        <div className="form-grid">
          <TypeFields v={v} set={set} errors={errors} idPrefix="edit" />
        </div>
        {error && <div className="alert error" role="alert">{error}</div>}
        <div className="actions">
          <button type="button" className="btn danger" style={{ marginRight: 'auto' }} onClick={onRemove} disabled={busy}>Remove</button>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Out of service: until someone puts it back, or until a date. */
function OutDialog({ room, onClose, onSaved }) {
  const { api } = useClinic();
  const today = localToday();
  const [until, setUntil] = useState('');
  const [withDate, setWithDate] = useState(true);
  const [errors, setErrors] = useState({});
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const outUntil = withDate ? until || null : null;
      if (withDate && !outUntil) {
        setErrors({ outUntil: 'Choose the date it is back' });
        setBusy(false);
        return;
      }
      const r = await api(`/rooms/${room.id}`, { method: 'PUT', body: bodyOf(room, { isActive: false, outUntil }) });
      onSaved(`${room.name} is out of service${outUntil ? ` until ${dayMonth(outUntil)}` : ''}.`, r.outside);
    } catch (err) {
      setErrors(err.fields ?? { outUntil: err.message });
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Take ${room.name} out of service?`}
      onClose={onClose}
      actions={(
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Out of service'}</button>
        </>
      )}
    >
      <p className="muted">No new bookings will use it, e.g. while it is being repaired. Bookings already made are not changed: you’ll see them, to move.</p>
      <div className="room-out-options" role="radiogroup" aria-label="Out of service until">
        <label className="check">
          <input type="radio" name="out" checked={withDate} onChange={() => setWithDate(true)} />
          <span className="title">Until a date</span>
        </label>
        {withDate && (
          <Field label="Back in service on" htmlFor="out-until" error={errors.outUntil}>
            <input id="out-until" className="input" type="date" min={addDays(today, 1)} value={until} onChange={(e) => { setUntil(e.target.value); setErrors({}); }} />
          </Field>
        )}
        <label className="check">
          <input type="radio" name="out" checked={!withDate} onChange={() => { setWithDate(false); setErrors({}); }} />
          <span className="title">Until I put it back</span>
        </label>
      </div>
    </Modal>
  );
}

function RemoveDialog({ room, onClose, onRemoved }) {
  const { api } = useClinic();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const remove = async () => {
    setBusy(true);
    try {
      const r = await api(`/rooms/${room.id}`, { method: 'DELETE' });
      onRemoved(`${room.name} removed.`, r.outside);
    } catch (err) {
      setError(err);
      setBusy(false);
    }
  };
  return (
    <Modal
      title={`Remove ${room.name}?`}
      onClose={onClose}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="button" className="btn danger-solid" onClick={remove} disabled={busy}>{busy ? 'Removing…' : 'Remove'}</button>
        </>
      }
    >
      <p className="muted">Working hours and services that use it keep everything else, without it. To stop bookings for a while, use “Out of service” instead.</p>
      {error && <div className="alert error mt-12" role="alert">{error.message}</div>}
    </Modal>
  );
}

export default function SetupRooms() {
  const { user, api } = useClinic();
  const { data, error, reload } = useClinicData('/rooms');
  const [dialog, setDialog] = useState(null); // { edit | out | remove: room }
  const [message, setMessage] = useState(null);
  const [busyId, setBusyId] = useState(null);
  const [outside, setOutside] = useState(null); // bookings with a room just taken out of service or removed
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  const canManage = user.canManageSetup;
  const done = (msg, affected = null) => {
    setDialog(null);
    setOutside(affected);
    if (msg) setMessage(msg);
    reload();
  };
  const open = (d) => {
    setMessage(null);
    setDialog(d);
  };
  const backInService = async (r) => {
    setBusyId(r.id);
    setMessage(null);
    try {
      await api(`/rooms/${r.id}`, { method: 'PUT', body: bodyOf(r, { isActive: true }) });
      done(`${r.name} is back in service.`);
    } catch (err) {
      setMessage(err.message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      {!canManage && <ReadOnlyNote />}
      <section className="card rooms-card" aria-labelledby="rooms-title">
        <div className="rooms-head">
          <h2 id="rooms-title">Rooms and equipment</h2>
          {message && <p className="rooms-message" role="status"><Icon name="check" size={14} /> {message}</p>}
        </div>
        {data.rooms.length === 0 ? (
          <p className="rooms-empty muted">Nothing added yet. Add your rooms, chairs and machines below, or pick a suggestion.</p>
        ) : (
          <div className="table-wrap">
            <table className="table rooms-table">
              <thead>
                <tr>
                  <th scope="col">Name</th><th scope="col">Type</th><th scope="col">Status</th>
                  {canManage && <th scope="col"><span className="sr-only">Actions</span></th>}
                </tr>
              </thead>
              <tbody>
                {data.rooms.map((r) => (
                  <tr key={r.id}>
                    <td className="name">{r.name}</td>
                    <td>{typeLabel(r)}</td>
                    <td><Status r={r} /></td>
                    {canManage && (
                      <td className="right">
                        <span className="rooms-actions">
                          <button type="button" className="btn sm" aria-label={`Edit ${r.name}`} onClick={() => open({ edit: r })}>Edit</button>
                          {r.isActive ? (
                            <button type="button" className="btn sm" aria-label={`Take ${r.name} out of service`} onClick={() => open({ out: r })}>Out of service</button>
                          ) : (
                            <button type="button" className="btn sm" aria-label={`Put ${r.name} back in service`} onClick={() => backInService(r)} disabled={busyId === r.id}>
                              Back in service
                            </button>
                          )}
                        </span>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <OutsideList items={outside} showPractitioner title="Bookings with this room" />
      {canManage && <AddForm suggestions={data.suggestions} onAdded={done} />}

      {dialog?.edit && <EditDialog room={dialog.edit} onClose={() => setDialog(null)} onSaved={done} onRemove={() => setDialog({ remove: dialog.edit })} />}
      {dialog?.out && <OutDialog room={dialog.out} onClose={() => setDialog(null)} onSaved={done} />}
      {dialog?.remove && <RemoveDialog room={dialog.remove} onClose={() => setDialog(null)} onRemoved={done} />}
    </>
  );
}
