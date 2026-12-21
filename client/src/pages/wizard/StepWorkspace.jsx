import { useEffect, useState } from 'react';
import { api } from '../../api.js';
import { Badge, CopyButton, ErrorBox, Field, Section, useForm } from '../../components/ui.jsx';
import Icon from '../../components/Icon.jsx';
import { Flag } from '../../components/CountrySelect.jsx';
import { shortUrl, slugify } from '../../format.js';
import StepFrame, { runSave } from './StepFrame.jsx';

const initials = (name) =>
  String(name ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 3)
    .map((w) => w[0].toUpperCase())
    .join('')
    .replace(/[^A-Z0-9]/g, '');

// S06 Step 2: Workspace & region
export default function StepWorkspace({ meta, data, save, go }) {
  const details = data.details;
  const saved = data.workspace;
  const sameCountry = !!saved && saved.country === details.country;
  const { values, set, bind, errors, setErrors } = useForm({
    slug: saved?.slug ?? slugify(details.displayName),
    // A time zone or tax number from another country (the address changed since) no longer applies.
    timezone: sameCountry ? saved.timezone ?? '' : '',
    taxRegistered: sameCountry ? saved.taxRegistered ?? false : false,
    taxId: sameCountry ? saved.taxId ?? '' : '',
    invoicePrefix: saved?.invoicePrefix ?? (initials(details.displayName) ? `${initials(details.displayName)}-INV-` : ''),
  });
  const [avail, setAvail] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  // Country, currency, time zone, data region and formats all follow the clinic's address from step 1.
  const [region, setRegion] = useState(null);
  const [regionError, setRegionError] = useState(null);
  useEffect(() => {
    if (!details.country) return undefined;
    let live = true;
    const state = details.stateCode ? `?state=${encodeURIComponent(details.stateCode)}` : '';
    api(`/geo/${details.country}/region${state}`).then((r) => live && setRegion(r.region), (e) => live && setRegionError(e));
    return () => { live = false; };
  }, [details.country, details.stateCode]);
  const timezone = region?.timezones.some((t) => t.value === values.timezone) ? values.timezone : region?.timezone ?? '';
  const zone = region?.timezones.find((t) => t.value === timezone);
  const tax = region?.tax;
  // Live format check of the tax number, the same rule the server applies.
  const typedTaxId = values.taxId.replace(/\s+/g, '');
  const taxIdCheck = !tax?.pattern || !typedTaxId ? null : new RegExp(tax.pattern).test(typedTaxId) ? 'ok' : 'bad';

  useEffect(() => {
    const slug = values.slug.trim().toLowerCase();
    if (!slug) return setAvail(null);
    const t = setTimeout(() => {
      api(`/workspace-availability?slug=${encodeURIComponent(slug)}&city=${encodeURIComponent(details.city)}`).then(setAvail, () => setAvail(null));
    }, 350);
    return () => clearTimeout(t);
  }, [values.slug, details.city]);

  const submit = () =>
    runSave(setBusy, setError, async () => {
      try {
        await save(2, { ...values, timezone });
        go(3);
      } catch (err) {
        setErrors(err.fields ?? {});
        throw err;
      }
    });

  const slugError = errors.slug || (avail && !avail.available ? avail.message : null);
  const stateName = details.state;

  return (
    <StepFrame
      title="Workspace & region"
      lead="Web address and tax. Regional settings follow the clinic's country."
      error={error}
      busy={busy}
      onSubmit={submit}
      onBack={() => go(1)}
    >
      <Section icon="globe" title="Workspace address" desc="The clinic's own web address. Lowercase letters, numbers and hyphens only.">
        <Field label="Workspace name *" htmlFor="slug">
          <div className={`input-suffix ${slugError ? 'bad' : avail?.available ? 'ok' : ''}`}>
            {meta.workspaceAddress?.before && <span className="input-before">{meta.workspaceAddress.before}</span>}
            <input id="slug" value={values.slug} onChange={(e) => set('slug', e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''))} maxLength={40} autoComplete="off" placeholder="e.g. smile-dental" />
            {meta.workspaceAddress?.after && <span>{meta.workspaceAddress.after}</span>}
          </div>
        </Field>
        {avail?.available && !errors.slug && (
          <div className="workspace-links mt-8">
            <p className="field-ok"><Icon name="check" size={15} strokeWidth={2.6} /> Available</p>
            <p className="workspace-links-note">The clinic's links. They start working once the clinic is created in the last step.</p>
            <dl>
              <div>
                <dt>Staff sign-in</dt>
                <dd><span className="workspace-url">{shortUrl(avail.signInUrl)}</span></dd>
                <CopyButton value={avail.signInUrl} label="Copy link" className="btn sm ghost" />
              </div>
              <div>
                <dt>Booking page</dt>
                <dd><span className="workspace-url">{shortUrl(avail.bookingUrl)}</span> <span className="muted small">once the owner publishes it</span></dd>
                <CopyButton value={avail.bookingUrl} label="Copy link" className="btn sm ghost" />
              </div>
            </dl>
          </div>
        )}
        {slugError && (
          <div className="alert error row mt-8">
            <Icon name="alert" size={17} />
            <span>
              {slugError}{' '}
              {avail?.suggestion && (
                <button type="button" className="linklike" onClick={() => set('slug', avail.suggestion)}>Use {avail.suggestion}</button>
              )}
            </span>
          </div>
        )}
      </Section>

      <Section
        icon="clock"
        title="Regional settings"
        desc="Country, currency and time zone of the clinic."
        className="regional"
      >
        {!details.country ? (
          <p className="form-note info">
            <Icon name="info" size={15} />
            <span>
              The clinic's address has no country yet.{' '}
              <button type="button" className="linklike" onClick={() => go(1)}>Add it in Clinic details</button>.
            </span>
          </p>
        ) : regionError ? (
          <ErrorBox error={regionError} />
        ) : !region ? (
          <p className="small muted">Working out the regional settings…</p>
        ) : (
          <>
            <dl className="region-strip">
              <div><dt>Country</dt><dd><Flag code={region.country.code} /> {region.country.name}</dd></div>
              <div><dt>Currency</dt><dd>{region.currency.code} ({region.currency.symbol})</dd></div>
              <div><dt>Time zone</dt><dd title={zone?.label}>{timezone.replace(/_/g, ' ')}</dd></div>
              {region.dataRegion && <div><dt>Data region</dt><dd>{region.dataRegion.label}</dd></div>}
              {region.dateFormat && <div><dt>Date format</dt><dd>{region.dateFormat}</dd></div>}
            </dl>
            {region.timezones.length > 1 && (
              <div className="region-choice">
                <Field
                  label="Time zone *"
                  htmlFor="timezone"
                  error={errors.timezone}
                  hint={region.timezoneFromState && timezone === region.timezone
                    ? `Suggested from the clinic's state, ${stateName}.`
                    : `${region.country.name} has ${region.timezones.length} time zones: choose the clinic's.`}
                >
                  <select id="timezone" className="select" value={timezone} onChange={(e) => set('timezone', e.target.value)}>
                    {region.timezones.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select>
                </Field>
              </div>
            )}
          </>
        )}
      </Section>

      {tax && (
        <Section
          icon="receipt"
          title="Tax"
          desc="Used on the clinic's invoices and receipts."
          aside={<Badge tone="info">{tax.none ? `No sales tax in ${region.country.name}` : `Tax type: ${tax.name}`}</Badge>}
        >
          {tax.none ? (
            <p className="form-note info">
              <Icon name="info" size={15} />
              <span>{region.country.name} has no VAT, GST or sales tax, so the clinic's invoices carry no tax.</span>
            </p>
          ) : (
            <div className="radio-row">
              <label><input type="radio" name="taxRegistered" checked={values.taxRegistered} onChange={() => set('taxRegistered', true)} /> {tax.registeredLabel}</label>
              <label><input type="radio" name="taxRegistered" checked={!values.taxRegistered} onChange={() => set('taxRegistered', false)} /> Not registered</label>
            </div>
          )}
          <div className="form-grid mt-16">
            {!tax.none && values.taxRegistered && (
              <Field label={`${tax.idLabel} *`} htmlFor="taxId" error={errors.taxId}>
                <input
                  className="input"
                  {...bind('taxId')}
                  onChange={(e) => set('taxId', e.target.value.toUpperCase())}
                  placeholder={tax.example ? `e.g. ${tax.example}` : tax.idLabel}
                  autoComplete="off"
                />
                {!errors.taxId && taxIdCheck === 'ok' && <span className="field-ok"><Icon name="check" size={14} strokeWidth={2.6} /> Valid format</span>}
                {!errors.taxId && taxIdCheck === 'bad' && (
                  <span className="field-warn">Doesn't match the {tax.idLabel} format{tax.example ? `, e.g. ${tax.example}` : ''}</span>
                )}
              </Field>
            )}
            <Field
              label="Invoice number prefix (optional)"
              htmlFor="invoicePrefix"
              className={!tax.none && values.taxRegistered ? '' : 'row-start'}
              error={errors.invoicePrefix}
              hint={`Example: ${values.invoicePrefix || ''}0001`}
            >
              <input className="input" {...bind('invoicePrefix')} onChange={(e) => set('invoicePrefix', e.target.value.toUpperCase())} maxLength={12} placeholder="e.g. SDC-INV-" />
            </Field>
          </div>
          <p className="form-note">
            <Icon name="info" size={15} />
            <span>
              {!tax.none && `The ${tax.idLabel} is asked for only when the clinic is registered. `}
              Tax rates for each service and whether prices include tax are set by the clinic owner later in Clinic setup.
            </span>
          </p>
        </Section>
      )}
    </StepFrame>
  );
}
