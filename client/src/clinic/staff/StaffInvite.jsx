// Invite staff, in up to two steps: who they are and their role, then (practitioners) what patients see and what
// they can be booked for, or (nurses and assistants) which practitioners they assist.
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import Icon from '../../components/Icon.jsx';
import PhoneInput, { fullNumber } from '../../components/PhoneInput.jsx';
import { ErrorBox, Field, Loading, useForm } from '../../components/ui.jsx';
import { useClinicMeta } from '../ClinicLayout.jsx';
import { useClinic, useClinicData } from '../session.jsx';
import { Crumbs, PractitionerFields, profileBody, profileForm } from './staffKit.jsx';

const PHOTO_MAX_BYTES = 2 * 1024 * 1024; // as the server takes

/** The second step a role has: a practitioner profile (roles patients can book) or who they assist (nurses). */
const stepTwo = (role) => (role?.bookable ? 'Practitioner profile' : role?.assists ? 'Who they assist' : null);

function Steps({ step, second }) {
  return (
    <ol className="staff-steps" aria-label="Steps">
      <li className={step === 1 ? 'current' : 'done'} aria-current={step === 1 ? 'step' : undefined}>
        <span className="staff-step-mark" aria-hidden="true">{step === 1 ? 1 : <Icon name="check" size={13} />}</span> Details &amp; role
      </li>
      {second && (
        <>
          <li aria-hidden="true" className="staff-step-arrow"><Icon name="arrow" size={14} /></li>
          <li className={step === 2 ? 'current' : ''} aria-current={step === 2 ? 'step' : undefined}>
            <span className="staff-step-mark" aria-hidden="true">2</span> {second}
          </li>
        </>
      )}
    </ol>
  );
}

function seatNote(role, seats) {
  if (!seats) return null;
  const s = role.bookable ? seats.practitioners : seats.staffLogins;
  if (s.total == null) return null; // no seat limits: nothing to count down
  const full = s.used >= s.total;
  const what = role.bookable ? 'practitioner seats' : 'staff logins';
  return { full, text: full ? `All ${s.total} ${what} in use` : `${s.total - s.used} of ${s.total} ${what} free` };
}

export default function StaffInvite() {
  const { api, to, user } = useClinic();
  const meta = useClinicMeta();
  const navigate = useNavigate();
  const { data: form, error: loadError, reload } = useClinicData('/staff/invite-form');
  const [step, setStep] = useState(1);
  const [mobileCountry, setMobileCountry] = useState(meta.country);
  const { values, set, errors, setErrors } = useForm({ name: '', email: '', mobile: '', role: '' });
  const profile = useForm(null);
  const [assists, setAssists] = useState([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // Hired in the HR portal's recruitment (?candidate=): what is known about them is filled in, and goes onto their record.
  const [params] = useSearchParams();
  const candidate = params.get('candidate');
  const hired = useClinicData(candidate ? `/hr/candidates/${candidate}/invite` : null);
  const found = hired.data?.candidate;
  useEffect(() => { for (const k of ['name', 'email', 'role']) if (found?.[k]) set(k, found[k]); if (found?.mobile) set('mobile', found.mobile); }, [found]); // eslint-disable-line react-hooks/exhaustive-deps
  // The practitioner's photo: kept here and uploaded once the invite has created them.
  const [photo, setPhoto] = useState(null);
  const [photoError, setPhotoError] = useState(null);
  const pickPhoto = (file) => {
    setPhotoError(null);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > PHOTO_MAX_BYTES) {
      setPhotoError('Choose a JPG, PNG or WebP photo up to 2 MB.');
      return false;
    }
    setPhoto(file);
    return true;
  };

  if (loadError) return <div className="page"><ErrorBox error={loadError} onRetry={reload} /></div>;
  if (hired.error) return <div className="page"><ErrorBox error={hired.error} /></div>;
  if (!form || (candidate && !found)) return <Loading />;

  const country = meta.worldCountries.find((c) => c.code === mobileCountry);
  const details = () => ({ name: values.name, email: values.email, mobile: fullNumber(values.mobile, country), mobileCountry, role: values.role });
  const roleInfo = form.roles.find((r) => r.key === values.role) ?? null;
  const second = stepTwo(roleInfo);
  const hasStep2 = !!second;
  const asPractitioner = !!roleInfo?.bookable;
  const asAssistant = !asPractitioner && !!roleInfo?.assists;

  const fail = (err, setFieldErrors) => {
    setFieldErrors(err.fields ?? {});
    setError(err);
  };

  const next = async () => {
    setBusy(true);
    setError(null);
    try {
      await api('/staff/check', { method: 'POST', body: details() });
      setErrors({});
      if (asPractitioner && !profile.values) profile.setValues(profileForm(null, { name: values.name, specialties: form.specialties }));
      setStep(2);
      window.scrollTo(0, 0);
    } catch (err) {
      fail(err, setErrors);
    } finally {
      setBusy(false);
    }
  };

  const send = async (e) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const body = { ...details(), candidate: candidate ?? undefined };
      if (asPractitioner) body.practitioner = profileBody(profile.values);
      if (asAssistant) body.assists = assists;
      const r = await api('/staff', { method: 'POST', body });
      let photoProblem = null;
      if (asPractitioner && photo) {
        const data = new FormData();
        data.append('photo', photo);
        try {
          await api(`/staff/${r.staff.id}/photo`, { method: 'POST', form: data });
        } catch (err) {
          photoProblem = `The invite was sent, but the photo wasn't saved: ${err.message} Add it from their profile.`;
        }
      }
      navigate(to(`staff/${r.staff.id}/invite-sent`), { state: { invite: r.invite, photoProblem } });
    } catch (err) {
      // Something in step 1 became wrong meanwhile (e.g. the last seat was taken): go back to it.
      const stepOneFields = ['name', 'email', 'mobile', 'role'];
      if (Object.keys(err.fields ?? {}).some((k) => stepOneFields.includes(k))) {
        setStep(1);
        fail(err, setErrors);
      } else fail(err, profile.setErrors);
      setBusy(false);
    }
  };

  const generalError = error && !Object.keys(error.fields ?? {}).length ? error.message : null;
  const roleLabel = roleInfo?.label;

  return (
    <div className="page staff-page staff-form-page">
      <Crumbs items={[['Staff & roles', 'staff'], ['Invite staff']]} />
      <div className="page-head">
        <div>
          <h1>Invite staff</h1>
          {step === 2 && <p className="sub">{values.name} · {roleLabel}</p>}
        </div>
      </div>
      <Steps step={step} second={second} />

      {step === 1 ? (
        <form onSubmit={(e) => { e.preventDefault(); if (hasStep2 || !values.role) next(); else send(); }} noValidate className="staff-form">
          <section className="card staff-card">
            <h2>Details &amp; role</h2>
            <p className="staff-card-sub">They get an email and SMS to set their own password. The link works once, for 7 days.</p>
            <div className="form-grid">
              <Field label="Full name *" htmlFor="name" error={errors.name}>
                <input id="name" className="input" value={values.name} onChange={(e) => set('name', e.target.value)} maxLength={100} autoFocus autoComplete="off" placeholder="e.g. Neha Kulkarni" />
              </Field>
              <Field label="Work email *" htmlFor="email" error={errors.email} hint="They sign in with this email.">
                <input id="email" className="input" type="email" value={values.email} onChange={(e) => set('email', e.target.value)} maxLength={254} autoComplete="off" placeholder="e.g. neha@yourclinic.com" />
              </Field>
              <Field label="Mobile *" htmlFor="mobile" error={errors.mobile} hint="Saved on their profile for messages from the clinic.">
                <PhoneInput id="mobile" mobile countries={meta.worldCountries} country={mobileCountry} onCountryChange={setMobileCountry} value={values.mobile} onChange={(v) => set('mobile', v)} />
              </Field>
            </div>
            <fieldset className="role-choices" aria-describedby={errors.role ? 'role-error' : undefined}>
              <legend>Role <span className="req" aria-hidden="true">*</span></legend>
              {form.roles.map((r) => {
                const seat = seatNote(r, form.seats);
                return (
                  <label key={r.key} className={`role-choice${values.role === r.key ? ' on' : ''}${seat?.full ? ' full' : ''}${r.allowed ? '' : ' locked'}`}>
                    <input type="radio" name="role" value={r.key} checked={values.role === r.key} disabled={!r.allowed} onChange={() => set('role', r.key)} />
                    <span className="role-choice-text">
                      <b>{r.label}{r.custom && <span className="role-custom"> (custom)</span>}</b>
                      <span>{r.desc}</span>
                      {(!r.allowed || seat) && <span className={`role-seat${seat?.full ? ' warn-text' : ''}`}>{r.allowed ? seat.text : 'Only the owner can give this role'}</span>}
                    </span>
                  </label>
                );
              })}
              {errors.role && <p className="error-text" id="role-error" role="alert">{errors.role}</p>}
              <p className="muted small">The owner can’t be invited. {user.canManageStaff && <Link to={to('staff/roles')}>What each role can do</Link>}</p>
            </fieldset>
          </section>
          {generalError && <div className="alert error" role="alert">{generalError}</div>}
          <div className="card staff-bar">
            <p>{!values.role ? 'Choose a role to continue.' : hasStep2 ? `Next: ${second.toLowerCase()}.` : 'Nothing else to fill in for this role.'}</p>
            <Link to={to(user.canManageStaff ? 'staff' : 'hr/people')} className="btn">Cancel</Link>
            <button type="submit" className="btn primary" disabled={busy}>
              {hasStep2 || !values.role ? <>{busy ? 'Checking…' : 'Next'} <Icon name="arrow" size={15} /></> : busy ? 'Sending…' : 'Send invite'}
            </button>
          </div>
        </form>
      ) : (
        <form onSubmit={send} noValidate className="staff-form">
          {asPractitioner && profile.values && (
            <PractitionerFields
              values={profile.values}
              set={profile.set}
              errors={profile.errors}
              form={form}
              photo={{ url: null, onPick: pickPhoto, onRemove: () => { setPhoto(null); setPhotoError(null); }, error: photoError }}
              note="Working hours and leave are set after the invite, on their profile."
            />
          )}
          {asAssistant && (
            <section className="card staff-card" aria-labelledby="assists-title">
              <h2 id="assists-title">Who they assist</h2>
              <p className="staff-card-sub">Their day follows these practitioners’ patients. Leave all unticked if they assist everyone.</p>
              {form.practitioners.length ? (
                <ul className="service-ticks" role="group" aria-label="Practitioners">
                  {form.practitioners.map((p) => (
                    <li key={p.id}>
                      <label>
                        <input type="checkbox" checked={assists.includes(p.id)} onChange={(e) => setAssists(e.target.checked ? [...assists, p.id] : assists.filter((x) => x !== p.id))} />
                        <span>{p.name}</span>
                        <span className="service-mins">{p.label}{p.status === 'invited' ? ' · invited' : ''}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="muted small">No practitioners yet. They’ll assist everyone until you choose.</p>
              )}
              {profile.errors.assists && <p className="error-text mt-8" role="alert">{profile.errors.assists}</p>}
            </section>
          )}
          {generalError && <div className="alert error" role="alert">{generalError}</div>}
          <div className="card staff-bar">
            <p>{asPractitioner ? '' : 'You can change this later on their profile.'}</p>
            <button type="button" className="btn" onClick={() => { setStep(1); setError(null); }} disabled={busy}>Back</button>
            <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Sending…' : 'Send invite'}</button>
          </div>
        </form>
      )}
    </div>
  );
}
