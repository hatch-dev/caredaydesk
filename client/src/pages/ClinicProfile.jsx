import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api.js';
import { useMeta } from '../meta.jsx';
import { Badge, Field, MultiSelect, useForm } from '../components/ui.jsx';
import Icon from '../components/Icon.jsx';
import AddressFields from '../components/AddressFields.jsx';
import { Flag } from '../components/CountrySelect.jsx';
import PhoneInput, { countryOfNumber, fullNumber, localNumber } from '../components/PhoneInput.jsx';
import { fmtDate, workspaceAddress } from '../format.js';

// S13 clinic page: everything set in the create-clinic wizard, shown and editable section by section with the
// wizard's own rules. Workspace name, country, currency and data region are locked after creation.

const notGiven = <span className="muted">Not given</span>;

function Card({ id, icon, tone, title, desc, editing, onEdit, onCancel, notice, form, children }) {
  const editButton = useRef(null);
  return (
    <section className="card profile-card" aria-labelledby={`${id}-title`}>
      <div className="profile-head">
        <span className={`card-icon ${tone}`} aria-hidden="true"><Icon name={icon} size={17} /></span>
        <div className="profile-title">
          <h2 id={`${id}-title`}>{title}</h2>
          <p className="small muted">{desc}</p>
        </div>
        <button ref={editButton} type="button" className="btn sm" onClick={onEdit} aria-label={`Edit ${title.toLowerCase()}`}>
          <Icon name="edit" size={15} /> Edit
        </button>
      </div>
      {notice && <div className={`alert ${notice.tone} profile-notice`} role="status">{notice.text}</div>}
      {children}
      {editing && (
        <EditDialog id={id} icon={icon} tone={tone} title={title} desc={desc} onClose={onCancel} returnFocus={editButton}>
          {form}
        </EditDialog>
      )}
    </section>
  );
}

/**
 * The edit form of a card, in a dialog over the page, so the cards never move. The page behind scrolls (not the dialog),
 * so long forms and their dropdowns are never cut off. Escape and the close button discard the changes; a click outside
 * doesn't, so nothing typed is lost by accident. Focus returns to the card's Edit button.
 */
function EditDialog({ id, icon, tone, title, desc, onClose, returnFocus, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const opener = returnFocus.current;
    const { overflow } = document.body.style;
    document.body.style.overflow = 'hidden';
    if (!ref.current.contains(document.activeElement)) {
      (ref.current.querySelector('[autofocus], input:not([disabled]), select:not([disabled]), button.select') ?? ref.current).focus();
    }
    return () => {
      document.body.style.overflow = overflow;
      opener?.focus?.();
    };
  }, []);
  return createPortal(
    <div className="edit-backdrop" onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <div ref={ref} className="edit-dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-dialog-title`} tabIndex={-1}>
        <div className="edit-dialog-head">
          <span className={`card-icon ${tone}`} aria-hidden="true"><Icon name={icon} size={17} /></span>
          <div className="profile-title">
            <h2 id={`${id}-dialog-title`}>Edit {title.toLowerCase()}</h2>
            <p className="small muted">{desc}</p>
          </div>
          <button type="button" className="btn sm ghost icon-only" onClick={onClose} aria-label="Close">
            <Icon name="close" size={18} />
          </button>
        </div>
        <div className="edit-dialog-body">{children}</div>
      </div>
    </div>,
    document.body,
  );
}

/** Save one section; field errors go back to the form. */
function useSave(clinicId, section, onSaved) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const save = async (body, setErrors) => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await api(`/clinics/${clinicId}/profile/${section}`, { method: 'PUT', body }));
    } catch (err) {
      setErrors(err.fields ?? {});
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, save };
}

function FormActions({ busy, error, onCancel }) {
  return (
    <>
      {error && (
        <div className="alert error mt-12" role="alert">
          {Object.keys(error.fields ?? {}).length ? "Some fields need attention. They're marked in red above." : error.message}
        </div>
      )}
      <div className="profile-actions">
        <button type="button" className="btn" onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
      </div>
    </>
  );
}

const Locked = () => (
  <span className="lock-tag" title="Locked after creation"><Icon name="lock" size={12} /> Locked</span>
);

// ---------------------------------------------------------------- clinic identity
function Identity({ d, meta, card, onSaved, reload }) {
  const c = d.clinic;
  const { values, set, bind, errors, setErrors } = useForm({
    displayName: c.name, legalName: c.legalName ?? '', registrationNo: c.registrationNo ?? '',
    specialties: c.specialties, primarySpecialty: c.primarySpecialty ?? '',
  });
  const { busy, error, save } = useSave(c.id, 'identity', onSaved);
  const chosen = meta.specialties.filter((s) => values.specialties.includes(s.key));
  const changeSpecialties = (next) => {
    set('specialties', next);
    const primary = next.includes(values.primarySpecialty) ? values.primarySpecialty : '';
    set('primarySpecialty', next.length === 1 ? next[0] : primary);
  };

  // The logo is saved as soon as it is chosen, as in the wizard.
  const fileRef = useRef();
  const [logoBusy, setLogoBusy] = useState(false);
  const [logoError, setLogoError] = useState(null);
  const chooseLogo = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setLogoError(null);
    if (!['image/png', 'image/svg+xml'].includes(file.type)) return setLogoError('Choose a PNG or SVG file.');
    if (file.size > 2 * 1024 * 1024) return setLogoError('The file is larger than 2 MB.');
    const form = new FormData();
    form.append('logo', file);
    setLogoBusy(true);
    try {
      await api(`/clinics/${c.id}/logo`, { method: 'POST', form });
      reload();
    } catch (err) {
      setLogoError(err.message);
    } finally {
      setLogoBusy(false);
    }
  };
  const removeLogo = async () => {
    setLogoBusy(true);
    try {
      await api(`/clinics/${c.id}/logo`, { method: 'DELETE' });
      reload();
    } catch (err) {
      setLogoError(err.message);
    } finally {
      setLogoBusy(false);
    }
  };

  return (
    <Card id="identity" icon="building" tone="primary" title="Clinic identity" desc="Name, registration and specialties" {...card} form={(
      <form onSubmit={(e) => { e.preventDefault(); save(values, setErrors); }} noValidate>
        <div className="form-grid">
          <Field label="Clinic display name *" htmlFor="displayName" error={errors.displayName}>
            <input className="input" {...bind('displayName')} maxLength={80} autoFocus />
          </Field>
          <Field label="Registered business name (optional)" htmlFor="legalName" error={errors.legalName}>
            <input className="input" {...bind('legalName')} maxLength={120} />
          </Field>
          <Field label="Clinic registration no. (optional)" htmlFor="registrationNo" error={errors.registrationNo}>
            <input className="input" {...bind('registrationNo')} maxLength={60} />
          </Field>
          <Field
            label="Specialties offered *"
            htmlFor="specialties"
            className="row-start"
            error={errors.specialties}
            hint="Specialty modules follow these. A newly added specialty gets its starter services and forms."
          >
            <MultiSelect
              id="specialties"
              options={meta.specialties.map((s) => ({ value: s.key, label: s.label }))}
              value={values.specialties}
              onChange={changeSpecialties}
              placeholder="Select specialties"
            />
          </Field>
          <Field label="Primary specialty *" htmlFor="primarySpecialty" error={errors.primarySpecialty}>
            <select className="select" {...bind('primarySpecialty')} disabled={!chosen.length}>
              <option value="">{chosen.length ? 'Choose the primary specialty' : 'Select specialties first'}</option>
              {chosen.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
            </select>
          </Field>
        </div>
        <div className="logo-upload mt-16">
          <div className={`logo-box${c.logoUrl ? ' has-logo' : ''}`}>
            {c.logoUrl ? <img src={c.logoUrl} alt="Clinic logo" /> : <Icon name="image" size={28} />}
          </div>
          <div className="logo-upload-body">
            <b>{c.logoUrl ? 'Logo' : 'No logo yet'}</b>
            <span>PNG or SVG, up to 2 MB. Saved as soon as it's chosen.</span>
            <input ref={fileRef} type="file" accept="image/png,image/svg+xml" hidden onChange={chooseLogo} />
            <div className="row wrap mt-8">
              <button type="button" className="btn sm" onClick={() => fileRef.current.click()} disabled={logoBusy}>
                <Icon name="upload" size={16} /> {logoBusy ? 'Saving…' : c.logoUrl ? 'Replace logo' : 'Upload logo'}
              </button>
              {c.logoUrl && <button type="button" className="btn sm danger" onClick={removeLogo} disabled={logoBusy}>Remove</button>}
            </div>
            {logoError && <p className="small error-text mt-4">{logoError}</p>}
          </div>
        </div>
        <FormActions busy={busy} error={error} onCancel={card.onCancel} />
      </form>
    )}>
      <dl className="profile-kv">
        <dt>Display name</dt><dd>{c.name}</dd>
        <dt>Registered business name</dt><dd>{c.legalName || notGiven}</dd>
        <dt>Registration no.</dt><dd>{c.registrationNo || notGiven}</dd>
        <dt>Specialties</dt>
        <dd>
          <span className="tag-list">
            {c.specialties.map((k) => (
              <span key={k} className={`tag${k === c.primarySpecialty ? ' primary' : ''}`}>
                {meta.specialty[k]?.label ?? k}{k === c.primarySpecialty && <b className="tag-note">Primary</b>}
              </span>
            ))}
          </span>
        </dd>
        <dt>Logo</dt>
        <dd>{c.logoUrl ? <img className="profile-logo" src={c.logoUrl} alt={`${c.name} logo`} /> : <span className="muted">Not uploaded</span>}</dd>
      </dl>
    </Card>
  );
}

// ---------------------------------------------------------------- address and contact
function Contact({ d, meta, card, onSaved }) {
  const c = d.clinic;
  const a = c.address;
  const country = meta.worldCountry[a.country];
  const { values, set, bind, errors, setErrors } = useForm({
    country: a.country, stateCode: a.stateCode ?? '', state: a.state ?? '', city: a.city ?? '', postalCode: a.postalCode ?? '',
    addressLine: a.line ?? '', addressLine2: a.line2 ?? '', phone: localNumber(c.phone ?? '', country), email: c.email ?? '',
  });
  const { busy, error, save } = useSave(c.id, 'contact', onSaved);
  const submit = (e) => {
    e.preventDefault();
    const { country: _country, ...rest } = values;
    save({ ...rest, phone: fullNumber(values.phone, country) }, setErrors);
  };
  const place = [a.city, [a.state, a.postalCode].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  return (
    <Card id="contact" icon="mapPin" tone="success" title="Address and contact" desc="Where patients find and reach the clinic" {...card} form={(
      <form onSubmit={submit} noValidate>
        <AddressFields meta={meta} values={values} set={set} bind={bind} errors={errors} />
        <FormActions busy={busy} error={error} onCancel={card.onCancel} />
      </form>
    )}>
      <dl className="profile-kv">
        <dt>Address</dt>
        <dd>
          {a.line}
          {a.line2 && <><br />{a.line2}</>}
          {place && <><br />{place}</>}
          <br />
          <span className="nowrap">{country && <Flag code={country.code} />} {country?.name ?? a.country}</span>
        </dd>
        <dt>Phone</dt><dd><a href={`tel:${c.phone.replace(/[^+0-9]/g, '')}`}>{c.phone}</a></dd>
        <dt>Email</dt><dd><a href={`mailto:${c.email}`}>{c.email}</a></dd>
      </dl>
    </Card>
  );
}

// ---------------------------------------------------------------- workspace, region and tax
function Region({ d, meta, region, card, onSaved }) {
  const c = d.clinic;
  const { values, set, bind, errors, setErrors } = useForm({
    timezone: c.timezone, taxRegistered: !!c.taxRegistered, taxId: c.taxId ?? '', invoicePrefix: c.invoicePrefix ?? '',
  });
  const { busy, error, save } = useSave(c.id, 'region', onSaved);
  const country = meta.worldCountry[c.country];
  const tax = region?.tax;
  const zone = region?.timezones.find((t) => t.value === c.timezone);
  const typedTaxId = values.taxId.replace(/\s+/g, '');
  const taxIdCheck = !tax?.pattern || !typedTaxId ? null : new RegExp(tax.pattern).test(typedTaxId) ? 'ok' : 'bad';
  const taxText = !tax ? (c.taxRegistered ? c.taxId : 'Not registered')
    : tax.none ? `No sales tax in ${country?.name ?? c.country}`
      : c.taxRegistered ? `${tax.name} registered · ${c.taxId}` : `Not registered for ${tax.name}`;

  return (
    <Card id="region" icon="globe" tone="violet" title="Workspace, region and tax" desc="Workspace name, regional settings and invoice tax" {...card} form={(
      <form onSubmit={(e) => { e.preventDefault(); save(values, setErrors); }} noValidate>
        <p className="form-note info">
          <Icon name="lock" size={15} />
          <span>
            The workspace name ({c.slug}), country and currency are locked after creation.
          </span>
        </p>
        <div className="form-grid mt-16">
          <Field
            label="Time zone *"
            htmlFor="timezone"
            error={errors.timezone}
            hint={region && region.timezones.length < 2 ? `${country?.name ?? c.country} has one time zone.` : undefined}
          >
            <select id="timezone" className="select" value={values.timezone} onChange={(e) => set('timezone', e.target.value)} disabled={!region || region.timezones.length < 2}>
              {(region?.timezones ?? [{ value: c.timezone, label: c.timezone }]).map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </Field>
          <Field label="Invoice number prefix (optional)" htmlFor="invoicePrefix" error={errors.invoicePrefix} hint={`Example: ${values.invoicePrefix || ''}0001`}>
            <input className="input" {...bind('invoicePrefix')} onChange={(e) => set('invoicePrefix', e.target.value.toUpperCase())} maxLength={12} />
          </Field>
        </div>
        {tax && !tax.none && (
          <fieldset className="profile-fieldset mt-16">
            <legend>Tax: {tax.name}</legend>
            <div className="radio-row">
              <label><input type="radio" name="taxRegistered" checked={values.taxRegistered} onChange={() => set('taxRegistered', true)} /> {tax.registeredLabel}</label>
              <label><input type="radio" name="taxRegistered" checked={!values.taxRegistered} onChange={() => set('taxRegistered', false)} /> Not registered</label>
            </div>
            {values.taxRegistered && (
              <div className="form-grid mt-16">
                <Field label={`${tax.idLabel} *`} htmlFor="taxId" error={errors.taxId}>
                  <input
                    className="input"
                    {...bind('taxId')}
                    onChange={(e) => set('taxId', e.target.value.toUpperCase())}
                    placeholder={tax.example ? `e.g. ${tax.example}` : tax.idLabel}
                    autoComplete="off"
                  />
                  {!errors.taxId && taxIdCheck === 'ok' && <span className="field-ok"><Icon name="check" size={14} strokeWidth={2.6} /> Valid format</span>}
                  {!errors.taxId && taxIdCheck === 'bad' && <span className="field-warn">Doesn't match the {tax.idLabel} format{tax.example ? `, e.g. ${tax.example}` : ''}</span>}
                </Field>
              </div>
            )}
          </fieldset>
        )}
        {tax?.none && (
          <p className="form-note info mt-16"><Icon name="info" size={15} /><span>{country?.name} has no VAT, GST or sales tax, so the clinic's invoices carry no tax.</span></p>
        )}
        <FormActions busy={busy} error={error} onCancel={card.onCancel} />
      </form>
    )}>
      <dl className="profile-kv">
        <dt>Workspace name</dt><dd><span className="nowrap">{workspaceAddress(meta, c.slug)}</span> <Locked /></dd>
        <dt>Country</dt><dd>{country && <Flag code={country.code} />} {country?.name ?? c.country} <Locked /></dd>
        <dt>Currency</dt><dd>{c.currency}{region?.currency?.symbol ? ` (${region.currency.symbol})` : ''} <Locked /></dd>
        <dt>Time zone</dt><dd>{c.timezone.replace(/_/g, ' ')}{zone?.abbr ? ` (${zone.abbr})` : ''}</dd>
        <dt>Tax</dt><dd>{taxText}</dd>
        <dt>Invoice prefix</dt><dd>{c.invoicePrefix ? `${c.invoicePrefix} (e.g. ${c.invoicePrefix}0001)` : notGiven}</dd>
      </dl>
    </Card>
  );
}

// ---------------------------------------------------------------- owner
function Owner({ d, meta, card, onSaved }) {
  const c = d.clinic;
  const owner = d.users.find((u) => u.role === 'owner');
  const [mobileCountry, setMobileCountry] = useState(() => countryOfNumber(owner?.mobile, meta.worldCountries, c.country));
  const dial = meta.worldCountry[mobileCountry];
  const { values, set, bind, errors, setErrors } = useForm({
    fullName: owner?.name ?? '', email: owner?.email ?? '', mobile: localNumber(owner?.mobile ?? '', dial),
    practitionerType: c.specialties.includes(owner?.practitionerKey) ? owner.practitionerKey : '',
  });
  const { busy, error, save } = useSave(c.id, 'owner', onSaved);
  if (!owner) return null;
  const active = owner.status === 'active';
  const options = c.specialties.map((k) => meta.specialty[k]).filter(Boolean);
  const invite = owner.invite.acceptedAt
    ? `Accepted ${fmtDate(owner.invite.acceptedAt)}`
    : owner.invite.sentAt
      ? `Sent ${fmtDate(owner.invite.sentAt)} · ${new Date(owner.invite.expiresAt) < new Date() ? 'expired' : `expires ${fmtDate(owner.invite.expiresAt)}`}`
      : 'Not sent';

  return (
    <Card id="owner" icon="user" tone="warn" title="Owner account" desc="The clinic's first admin" {...card} form={(
      <form onSubmit={(e) => { e.preventDefault(); save({ ...values, mobile: fullNumber(values.mobile, dial), mobileCountry }, setErrors); }} noValidate>
        <div className="form-grid">
          <Field label="Full name *" htmlFor="fullName" error={errors.fullName}>
            <input className="input" {...bind('fullName')} autoFocus autoComplete="off" />
          </Field>
          <Field
            label="Work email *"
            htmlFor="ownerEmail"
            error={errors.email}
            hint={active ? 'The owner signs in with this email; they change it themselves.' : 'Changing it cancels the invite already sent; send a new one after saving.'}
          >
            <input id="ownerEmail" className="input" type="email" value={values.email} onChange={(e) => set('email', e.target.value)} disabled={active} autoComplete="off" />
          </Field>
          <Field label="Mobile *" htmlFor="mobile" error={errors.mobile}>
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
          <Field
            label="Also a practitioner?"
            htmlFor="practitionerType"
            error={errors.practitionerType}
            hint={`A practitioner uses a seat: ${d.subscription.seatsUsed} of ${d.subscription.seats} in use.`}
          >
            <select className="select" {...bind('practitionerType')}>
              <option value="">No</option>
              {options.map((s) => <option key={s.key} value={s.key}>Yes · {s.practitioner}</option>)}
            </select>
          </Field>
        </div>
        <FormActions busy={busy} error={error} onCancel={card.onCancel} />
      </form>
    )}>
      <dl className="profile-kv">
        <dt>Name</dt><dd>{owner.name}</dd>
        <dt>Work email</dt><dd><a href={`mailto:${owner.email}`}>{owner.email}</a></dd>
        <dt>Mobile</dt><dd>{owner.mobile ? <a href={`tel:${owner.mobile.replace(/[^+0-9]/g, '')}`}>{owner.mobile}</a> : notGiven}</dd>
        <dt>Also a practitioner?</dt><dd>{owner.practitionerType ? `Yes · ${owner.practitionerType}` : 'No'}</dd>
        <dt>Two-factor sign-in</dt><dd>{owner.twoFactor ? 'On' : 'Required; set when they accept the invite'}</dd>
        <dt>Status</dt><dd><Badge tone={active ? 'active' : 'warn'}>{active ? 'Active' : 'Invited'}</Badge></dd>
        <dt>Invite</dt><dd>{invite}</dd>
      </dl>
    </Card>
  );
}

// ---------------------------------------------------------------- all sections
export default function ClinicProfile({ d, reload }) {
  const meta = useMeta();
  const c = d.clinic;
  const [editing, setEditing] = useState(null);
  // Each edit starts from the saved values: the forms are remounted, so a cancelled edit leaves nothing behind.
  const [session, setSession] = useState(0);
  const [notice, setNotice] = useState(null);
  const [region, setRegion] = useState(null);
  const stateCode = c.address.stateCode;
  useEffect(() => {
    let live = true;
    api(`/geo/${c.country}/region${stateCode ? `?state=${encodeURIComponent(stateCode)}` : ''}`).then(
      (r) => live && setRegion(r.region),
      () => live && setRegion(null),
    );
    return () => { live = false; };
  }, [c.country, stateCode]);

  const card = (key) => ({
    editing: editing === key,
    onEdit: () => { setEditing(key); setSession((n) => n + 1); setNotice(null); },
    onCancel: () => setEditing(null),
    notice: notice?.key === key ? notice : null,
  });
  const onSaved = (key) => (r) => {
    setEditing(null);
    const text = !r.changed.length
      ? 'No changes to save.'
      : `Saved: ${r.changed.join(', ')}.${r.inviteRevoked ? ' The invite sent to the old email no longer works: send a new one with "Send owner invite".' : ''}`;
    setNotice({ key, text, tone: r.inviteRevoked ? 'warn' : 'success' });
    reload();
  };

  return (
    <section aria-labelledby="profile-heading">
      <div className="profile-section-head">
        <h2 id="profile-heading">Clinic details</h2>
        <p className="small muted">Set up when the clinic was created. Every change is recorded in the activity log.</p>
      </div>
      <div className="profile-grid">
        <Identity key={`identity-${session}`} d={d} meta={meta} card={card('identity')} onSaved={onSaved('identity')} reload={reload} />
        <Contact key={`contact-${session}`} d={d} meta={meta} card={card('contact')} onSaved={onSaved('contact')} />
        <Region key={`region-${session}`} d={d} meta={meta} region={region} card={card('region')} onSaved={onSaved('region')} />
        <Owner key={`owner-${session}`} d={d} meta={meta} card={card('owner')} onSaved={onSaved('owner')} />
      </div>
    </section>
  );
}
