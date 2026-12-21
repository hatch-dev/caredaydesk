import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { BASE, api } from '../../api.js';
import { Field, MultiSelect, Section, useForm } from '../../components/ui.jsx';
import Icon from '../../components/Icon.jsx';
import AddressFields from '../../components/AddressFields.jsx';
// The clinic phone's code follows the address country, so step 1 shows it fixed rather than as a picker.
import { fullNumber, localNumber } from '../../components/PhoneInput.jsx';
import StepFrame, { runSave } from './StepFrame.jsx';

const EMPTY = {
  displayName: '', legalName: '', registrationNo: '', specialties: [], primarySpecialty: '',
  phone: '', email: '', country: 'IN', stateCode: '', state: '', city: '', postalCode: '', addressLine: '', addressLine2: '',
};

// S05 Step 1: Clinic details
export default function StepDetails({ meta, draft, data, save, go, setDraft }) {
  const navigate = useNavigate();
  // Drafts saved before addresses went international kept the postal code as pinCode.
  const { pinCode, ...saved } = data.details ?? {};
  const { values, set, bind, errors, setErrors } = useForm({
    ...EMPTY,
    ...saved,
    country: saved.country || EMPTY.country, // India unless another country is chosen
    phone: localNumber(saved.phone ?? '', meta.worldCountry[saved.country || EMPTY.country]),
    postalCode: saved.postalCode ?? pinCode ?? '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [pendingLogo, setPendingLogo] = useState(null); // File chosen before the draft exists
  const [preview, setPreview] = useState(null);
  const [logoError, setLogoError] = useState(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const fileRef = useRef();

  useEffect(() => () => preview && URL.revokeObjectURL(preview), [preview]);

  const changeSpecialties = (next) => {
    set('specialties', next);
    // The primary specialty is always one of the selected ones; with a single specialty it is that one.
    const primary = next.includes(values.primarySpecialty) ? values.primarySpecialty : '';
    set('primarySpecialty', next.length === 1 ? next[0] : primary);
  };
  const chosenSpecialties = meta.specialties.filter((s) => values.specialties.includes(s.key));

  // Address and phone follow the chosen country: its dialling code, and its names for state and postal code.
  const country = meta.worldCountry[values.country];
  const changeCountry = (code) => {
    if (code === values.country) return;
    const next = meta.worldCountry[code];
    set('country', code);
    if (values.phone) set('phone', localNumber(values.phone, next));
    // State and city belong to the old country.
    set('stateCode', '');
    set('state', '');
    set('city', '');
    if (next && !next.postal) set('postalCode', '');
  };

  const uploadLogo = async (draftId, file) => {
    const form = new FormData();
    form.append('logo', file);
    const r = await api(`/drafts/${draftId}/logo`, { method: 'POST', form });
    setDraft(r.draft);
    return r.draft;
  };

  const chooseLogo = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLogoError(null);
    if (!['image/png', 'image/svg+xml'].includes(file.type)) return setLogoError('Choose a PNG or SVG file.');
    if (file.size > 2 * 1024 * 1024) return setLogoError('The file is larger than 2 MB.');
    if (!draft) {
      setPendingLogo(file);
      setPreview(URL.createObjectURL(file));
      return;
    }
    setLogoBusy(true);
    try {
      await uploadLogo(draft.id, file);
    } catch (err) {
      setLogoError(err.message);
    } finally {
      setLogoBusy(false);
    }
  };

  const removeLogo = async () => {
    if (pendingLogo) {
      setPendingLogo(null);
      setPreview(null);
      return;
    }
    const r = await api(`/drafts/${draft.id}/logo`, { method: 'DELETE' });
    setDraft(r.draft);
  };

  const submit = () =>
    runSave(setBusy, setError, async () => {
      try {
        let d = await save(1, { ...values, phone: fullNumber(values.phone, country) });
        if (pendingLogo) d = await uploadLogo(d.id, pendingLogo).catch(() => d);
        go(2, d);
      } catch (err) {
        setErrors(err.fields ?? {});
        throw err;
      }
    });

  const logoSrc = preview ?? (draft?.data?.details?.logoPath ? `${BASE}/uploads/${draft.data.details.logoPath}` : null);

  return (
    <StepFrame
      title="Clinic details"
      lead="Who the clinic is and how patients reach it"
      error={error}
      busy={busy}
      onSubmit={submit}
      note={<><span className="req">*</span> Required field</>}
      onBack={() => navigate('/clinics')}
      backLabel="Cancel"
    >
      <Section icon="building" title="Clinic identity" desc="How the clinic appears to patients, on invoices and in the admin panel.">
        <div className="form-grid">
          <Field label="Clinic display name *" htmlFor="displayName" error={errors.displayName}>
            <input className="input" {...bind('displayName')} autoFocus maxLength={80} placeholder="e.g. Smile Dental Care" />
          </Field>
          <Field label="Registered business name (optional)" htmlFor="legalName" error={errors.legalName}>
            <input className="input" {...bind('legalName')} maxLength={120} placeholder="e.g. Smile Dental Care Pvt. Ltd." />
          </Field>
          <Field label="Clinic registration no. (optional)" htmlFor="registrationNo" error={errors.registrationNo}>
            <input className="input" {...bind('registrationNo')} placeholder="As per state rules, e.g. KA/BLR/2024/1234" maxLength={60} />
          </Field>
          <Field label="Specialties offered *" htmlFor="specialties" className="row-start" error={errors.specialties}>
            <MultiSelect
              id="specialties"
              options={meta.specialties.map((s) => ({ value: s.key, label: s.label }))}
              value={values.specialties}
              onChange={changeSpecialties}
              placeholder="Select specialties"
            />
          </Field>
          <Field
            label="Primary specialty *"
            htmlFor="primarySpecialty"
            error={errors.primarySpecialty}
            hint="The clinic's main specialty, chosen from the ones selected."
          >
            <select className="select" {...bind('primarySpecialty')} disabled={!chosenSpecialties.length}>
              <option value="">{chosenSpecialties.length ? 'Choose the primary specialty' : 'Select specialties first'}</option>
              {chosenSpecialties.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </Field>
        </div>
      </Section>

      <Section icon="mapPin" title="Address and contact" desc="Where patients find and reach the clinic.">
        <AddressFields meta={meta} values={values} set={set} bind={bind} errors={errors} onCountryChange={changeCountry} />
      </Section>

      <Section icon="image" title="Logo" desc="Optional. Shown on the booking page, invoices and receipts. The owner can change it later.">
        <div className="logo-upload">
          <div className={`logo-box${logoSrc ? ' has-logo' : ''}`}>
            {logoSrc ? <img src={logoSrc} alt="Clinic logo" /> : <Icon name="image" size={28} />}
          </div>
          <div className="logo-upload-body">
            <b>{logoSrc ? 'Logo added' : 'Upload a square logo'}</b>
            <span>PNG or SVG, up to 2 MB</span>
            <input ref={fileRef} type="file" accept="image/png,image/svg+xml" hidden onChange={chooseLogo} />
            <div className="row wrap mt-8">
              <button type="button" className="btn sm" onClick={() => fileRef.current.click()} disabled={logoBusy}>
                <Icon name="upload" size={16} /> {logoBusy ? 'Uploading…' : logoSrc ? 'Replace logo' : 'Upload logo'}
              </button>
              {logoSrc && <button type="button" className="btn sm danger" onClick={removeLogo}>Remove</button>}
            </div>
            {logoError && <p className="small error-text mt-4">{logoError}</p>}
          </div>
        </div>
      </Section>
    </StepFrame>
  );
}
