// A02.1 Clinic profile: the name, logo and contact details patients see, and the address. Saving updates the
// booking page, invoices and messages. The country is fixed when the clinic is created.
import { useMemo, useState } from 'react';
import AddressFields, { ClinicPhoneInput } from '../components/AddressFields.jsx';
import { fullNumber, localNumber } from '../components/PhoneInput.jsx';
import { initials } from '../components/AdminLayout.jsx';
import { ErrorBox, Field, Loading, useForm } from '../components/ui.jsx';
import { useClinicMeta } from './ClinicLayout.jsx';
import { ReadOnlyNote, SaveMessage, useSaver } from './SetupKit.jsx';
import { useClinic, useClinicData } from './session.jsx';

const formOf = (p, country) => ({
  displayName: p.name, about: p.about, ...p.address, phone: localNumber(p.address.phone ?? '', country),
  latitude: p.location ? String(p.location.latitude) : '', longitude: p.location ? String(p.location.longitude) : '',
});

/** Fills the map location from this device (best done at the clinic). */
function UseDeviceLocation({ set, disabled }) {
  const [note, setNote] = useState('');
  if (typeof navigator === 'undefined' || !navigator.geolocation) return null;
  const locate = () => {
    setNote('Finding this device…');
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        set('latitude', pos.coords.latitude.toFixed(6));
        set('longitude', pos.coords.longitude.toFixed(6));
        setNote('Filled from this device. Save to keep it.');
      },
      (err) => setNote(err.code === 1 ? 'Location is blocked for this site in the browser.' : 'Couldn’t find this device’s location.'),
      { enableHighAccuracy: true, timeout: 15000 },
    );
  };
  return (
    <div className="map-locate">
      <button type="button" className="btn sm" onClick={locate} disabled={disabled}>Use this device’s location</button>
      {note && <span className="muted small" role="status">{note}</span>}
    </div>
  );
}

/** The logo patients see: uploaded at once (PNG or SVG), or the clinic's initials until there is one. */
function LogoPicker({ name, logoUrl, onChange, disabled }) {
  const { api } = useClinic();
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const call = async (fn) => {
    setError(null);
    setBusy(true);
    try {
      onChange((await fn()).logoUrl);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  const upload = (file) => {
    const data = new FormData();
    data.append('logo', file);
    call(() => api('/profile/logo', { method: 'POST', form: data }));
  };
  return (
    <div>
      <div className="logo-pick">
        <span className="logo-preview" aria-hidden="true">{logoUrl ? <img src={logoUrl} alt="" /> : initials(name || '?')}</span>
        {!disabled && (
          <>
            <label className={`btn sm${busy ? ' disabled' : ''}`}>
              {busy ? 'Uploading…' : logoUrl ? 'Change logo' : 'Add logo'}
              <input
                type="file"
                accept=".png,.svg,image/png,image/svg+xml"
                className="sr-only"
                aria-label={logoUrl ? 'Change logo' : 'Add logo'}
                disabled={busy}
                onChange={(e) => { const f = e.target.files[0]; e.target.value = ''; if (f) upload(f); }}
              />
            </label>
            {logoUrl && <button type="button" className="btn sm ghost" disabled={busy} onClick={() => call(() => api('/profile/logo', { method: 'DELETE' }))}>Remove</button>}
          </>
        )}
      </div>
      {error ? <span className="error" role="alert">{error}</span> : !disabled && <span className="hint">PNG or SVG, up to 2 MB. Saved as soon as you choose it.</span>}
    </div>
  );
}

function ProfileForm({ profile, meta, canManage, onSaved }) {
  const { api, updateInfo } = useClinic();
  const country = meta.worldCountry[profile.address.country];
  const { values, set, bind, errors, setErrors } = useForm(formOf(profile, country));
  const [logoUrl, setLogoUrl] = useState(profile.logoUrl);
  const saver = useSaver();

  const submit = async (e) => {
    e.preventDefault();
    const { country: _c, countryName: _n, ...rest } = values;
    const r = await saver.run(() => api('/profile', { method: 'PUT', body: { ...rest, phone: fullNumber(values.phone, country) } }), setErrors);
    if (r) {
      onSaved(r.profile);
      updateInfo({ name: r.profile.name, phone: r.profile.address.phone, email: r.profile.address.email });
    }
  };
  const changeLogo = (url) => {
    setLogoUrl(url);
    updateInfo({ logoUrl: url });
  };

  return (
    <form onSubmit={submit} noValidate>
      <fieldset className="plain-fieldset" disabled={!canManage}>
        <section className="card setup-form-card" aria-labelledby="shown-title">
          <h2 id="shown-title">Shown to patients</h2>
          <div className="form-grid">
            <Field label="Clinic name *" htmlFor="displayName" error={errors.displayName}>
              <input className="input" {...bind('displayName')} maxLength={80} autoComplete="organization" />
            </Field>
            <Field label="Logo">
              <LogoPicker name={values.displayName} logoUrl={logoUrl} onChange={changeLogo} disabled={!canManage} />
            </Field>
            <Field label="Phone *" htmlFor="phone" error={errors.phone}>
              <ClinicPhoneInput country={country} bind={bind} set={set} />
            </Field>
            <Field label="Email *" htmlFor="email" error={errors.email}>
              <input className="input" type="email" {...bind('email')} placeholder="e.g. hello@yourclinic.com" autoComplete="off" />
            </Field>
            <Field label="About the clinic" htmlFor="about" className="full" error={errors.about} hint="One line for the booking page, e.g. Family dental care since 2012.">
              <input className="input" {...bind('about')} maxLength={300} />
            </Field>
          </div>
        </section>

        <section className="card setup-form-card mt-16" aria-labelledby="address-title">
          <h2 id="address-title">Address</h2>
          <AddressFields meta={meta} values={values} set={set} bind={bind} errors={errors} contact={false} />
          <h3 className="mt-16">Map location</h3>
          <p className="muted small mt-4">Patients who share their location see the nearest clinics first. Use this device’s location while at the clinic, or copy the two numbers from Google Maps.</p>
          <div className="form-grid mt-8">
            <Field label="Latitude" htmlFor="latitude" error={errors.latitude}>
              <input className="input" {...bind('latitude')} inputMode="decimal" placeholder="e.g. 30.7046" />
            </Field>
            <Field label="Longitude" htmlFor="longitude" error={errors.longitude}>
              <input className="input" {...bind('longitude')} inputMode="decimal" placeholder="e.g. 76.7179" />
            </Field>
          </div>
          <UseDeviceLocation set={set} disabled={!canManage} />
        </section>
      </fieldset>

      {canManage && (
        <div className="card staff-bar mt-16">
          <p>Updates the booking page, invoices and messages.</p>
          <span className="setup-save-msg" aria-live="polite"><SaveMessage saver={saver} /></span>
          <button type="submit" className="btn primary" disabled={saver.busy}>{saver.busy ? 'Saving…' : 'Save changes'}</button>
        </div>
      )}
    </form>
  );
}

export default function SetupProfile() {
  const { user } = useClinic();
  const raw = useClinicMeta();
  const meta = useMemo(() => ({ ...raw, worldCountry: Object.fromEntries(raw.worldCountries.map((c) => [c.code, c])) }), [raw]);
  const { data, error, reload, setData } = useClinicData('/profile');
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <>
      {!user.canManageSetup && <ReadOnlyNote />}
      <ProfileForm profile={data.profile} meta={meta} canManage={user.canManageSetup} onSaved={(profile) => setData({ profile })} />
    </>
  );
}
