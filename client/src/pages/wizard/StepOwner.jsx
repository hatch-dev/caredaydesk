import { useState } from 'react';
import { Field, Section, useForm } from '../../components/ui.jsx';
import Icon from '../../components/Icon.jsx';
import PhoneInput, { countryOfNumber, fullNumber, localNumber } from '../../components/PhoneInput.jsx';
import StepFrame, { runSave } from './StepFrame.jsx';

// S09 Step 4: Owner account (the last step before review). Only the owner is set up here; they add their own team later.
export default function StepOwner({ meta, data, save, go }) {
  const saved = data.owner;
  // The mobile's country code starts as the clinic's country; it can be changed for a number from elsewhere.
  const [mobileCountry, setMobileCountry] = useState(() => saved?.mobileCountry ?? countryOfNumber(saved?.mobile, meta.worldCountries, data.details.country));
  const dial = meta.worldCountry[mobileCountry];
  const { values, set, bind, errors, setErrors } = useForm({
    fullName: saved?.fullName ?? '',
    email: saved?.email ?? '',
    mobile: localNumber(saved?.mobile, dial),
    // A specialty dropped from step 1 since this was saved can't be kept.
    practitionerType: data.details.specialties.includes(saved?.practitionerType) ? saved.practitionerType : '',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // Only the specialties the clinic offers (step 1), primary first.
  const practitionerOptions = data.details.specialties.map((k) => meta.specialty[k]).filter(Boolean);

  const submit = () =>
    runSave(setBusy, setError, async () => {
      try {
        await save(4, { ...values, mobile: fullNumber(values.mobile, dial), mobileCountry });
        go(5);
      } catch (err) {
        setErrors(err.fields ?? {});
        throw err;
      }
    });

  return (
    <StepFrame title="Owner account" lead="Who runs the clinic workspace and receives the invite" error={error} busy={busy} onSubmit={submit} onBack={() => go(3)} submitLabel="Save and review">
      <Section icon="user" title="Clinic owner" desc="The first admin. They receive the invite and set their own password.">
        <div className="form-grid">
          <Field label="Full name *" htmlFor="fullName" error={errors.fullName}>
            <input className="input" {...bind('fullName')} autoFocus placeholder="e.g. Dr. Ananya Rao" autoComplete="off" />
          </Field>
          <Field label="Work email *" htmlFor="email" error={errors.email}>
            <input className="input" type="email" {...bind('email')} placeholder="e.g. ananya@smiledental.in" autoComplete="off" />
          </Field>
          <Field label="Mobile *" htmlFor="mobile" error={errors.mobile} hint="The invite link is also sent here by SMS.">
            <PhoneInput
              id="mobile"
              countries={meta.worldCountries}
              country={mobileCountry}
              onCountryChange={(code) => { setMobileCountry(code); setErrors((e) => ({ ...e, mobile: undefined })); }}
              value={values.mobile}
              onChange={(v) => set('mobile', v)}
              placeholder="Mobile number"
              mobile
            />
          </Field>
          <Field label="Also a practitioner?" htmlFor="practitionerType" error={errors.practitionerType}>
            <select className="select" {...bind('practitionerType')}>
              <option value="">No</option>
              {practitionerOptions.map((s) => <option key={s.key} value={s.key}>Yes · {s.practitioner}</option>)}
            </select>
          </Field>
        </div>
        <label className="inline-check">
          <input type="checkbox" checked disabled /> Two-factor sign-in required (owners and managers)
        </label>
      </Section>

      <div className="card step-note">
        <Icon name="mail" size={17} />
        <p>
          The owner gets an invite email and SMS as soon as the workspace is created. They add their own team (managers, reception,
          practitioners, nurses) later from Staff & roles (A03).
        </p>
      </div>
    </StepFrame>
  );
}
