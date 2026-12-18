// Edit a practitioner's profile: what patients see, the services they can be booked for, online booking, photo.
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { ErrorBox, Loading, useForm } from '../../components/ui.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { SaveMessage, useSaver } from '../SetupKit.jsx';
import { Crumbs, PractitionerFields, profileBody, profileForm } from './staffKit.jsx';

function EditForm({ s, form }) {
  const { api, to } = useClinic();
  const navigate = useNavigate();
  const { values, set, errors, setErrors } = useForm(profileForm(s.practitioner, { name: s.name, specialties: form.specialties }));
  const [photoUrl, setPhotoUrl] = useState(s.photoUrl);
  const [photoError, setPhotoError] = useState(null);
  const saver = useSaver();

  const uploadPhoto = async (file) => {
    setPhotoError(null);
    const data = new FormData();
    data.append('photo', file);
    try {
      setPhotoUrl((await api(`/staff/${s.id}/photo`, { method: 'POST', form: data })).photoUrl);
    } catch (err) {
      setPhotoError(err.message);
    }
  };
  const removePhoto = async () => {
    setPhotoError(null);
    try {
      setPhotoUrl((await api(`/staff/${s.id}/photo`, { method: 'DELETE' })).photoUrl);
    } catch (err) {
      setPhotoError(err.message);
    }
  };

  const submit = async (e) => {
    e.preventDefault();
    const r = await saver.run(() => api(`/staff/${s.id}/profile`, { method: 'PUT', body: profileBody(values) }), setErrors);
    if (r) navigate(to(`staff/${s.id}`), { state: { notice: r.changed.length ? `Saved: ${r.changed.join(', ')}.` : 'No changes to save.' } });
  };

  return (
    <form onSubmit={submit} noValidate className="staff-form">
      <PractitionerFields
        values={values}
        set={set}
        errors={errors}
        form={form}
        photo={{ url: photoUrl, onPick: uploadPhoto, onRemove: photoUrl ? removePhoto : null, error: photoError }}
      />
      <div className="card staff-bar">
        <p aria-live="polite">{saver.error ? <SaveMessage saver={saver} /> : 'Photo changes save at once. The rest saves with the button.'}</p>
        <Link to={to(`staff/${s.id}`)} className="btn">Cancel</Link>
        <button type="submit" className="btn primary" disabled={saver.busy}>{saver.busy ? 'Saving…' : 'Save profile'}</button>
      </div>
    </form>
  );
}

export default function StaffEdit() {
  const { id } = useParams();
  const person = useClinicData(`/staff/${id}`);
  const form = useClinicData('/staff/invite-form');
  const error = person.error ?? form.error;
  if (error) return <div className="page"><ErrorBox error={error} onRetry={() => { person.reload(); form.reload(); }} /></div>;
  if (!person.data || !form.data) return <Loading />;
  const s = person.data.staff;
  return (
    <div className="page staff-page staff-form-page">
      <Crumbs items={[['Staff & roles', 'staff'], [s.name, `staff/${s.id}`], ['Edit profile']]} />
      <div className="page-head">
        <div>
          <h1>Practitioner profile</h1>
          <p className="sub">{s.name} · {s.roleLabel}</p>
        </div>
      </div>
      {s.practitioner ? <EditForm s={s} form={form.data} /> : <div className="alert info">{s.name} isn’t a practitioner, so there’s no profile for patients.</div>}
    </div>
  );
}
