import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.js';
import { Field } from './ui.jsx';
import { limitPhoneDigits } from '../format.js';
import CountrySelect, { Flag } from './CountrySelect.jsx';
import SearchSelect from './SearchSelect.jsx';

/**
 * A clinic's address, phone and email, for any country: its own names for the state and postal code, states and
 * cities from the server, and the phone's code following the country. Used by create-clinic step 1 and by the clinic
 * page. Without `onCountryChange` the country is shown but can't be changed (it is locked after creation).
 *
 * values: { country, stateCode, state, city, postalCode, addressLine, addressLine2, phone, email }
 * With contact={false} the phone and email are left out (the clinic profile shows them with what patients see).
 */
export default function AddressFields({ meta, values, set, bind, errors, onCountryChange, contact = true }) {
  const country = meta.worldCountry[values.country];
  const postalLabel = country ? country.postal?.label : 'Postal code';
  const showState = !country || !!country.stateLabel;
  const showPostal = !country || !!country.postal;

  // States of the chosen country, and cities of the chosen state, come from the server.
  const [states, setStates] = useState({ country: null, list: [], label: '' });
  const [cities, setCities] = useState({ key: null, list: [] });
  useEffect(() => {
    let live = true;
    if (!values.country) return undefined;
    api(`/geo/${values.country}/states`).then(
      (r) => live && setStates({ country: values.country, list: r.states, label: r.label }),
      () => live && setStates({ country: values.country, list: [], label: country?.stateLabel ?? '' }),
    );
    return () => { live = false; };
  }, [values.country]); // eslint-disable-line react-hooks/exhaustive-deps
  const statesReady = states.country === values.country;
  const hasStateList = statesReady && states.list.length > 0;
  const stateLabel = (statesReady && states.label) || country?.stateLabel || 'State / province / region';

  // An address saved with the state's name only: find its code.
  useEffect(() => {
    if (!hasStateList || values.stateCode || !values.state) return;
    const match = states.list.find((s) => s.name.toLowerCase() === values.state.trim().toLowerCase());
    if (match) set('stateCode', match.code);
  }, [hasStateList, states.list]); // eslint-disable-line react-hooks/exhaustive-deps

  const cityKey = hasStateList && values.stateCode ? `${values.country}/${values.stateCode}` : null;
  useEffect(() => {
    let live = true;
    if (!cityKey) return undefined;
    api(`/geo/${cityKey.replace('/', '/states/')}/cities`).then(
      (r) => live && setCities({ key: cityKey, list: r.cities }),
      () => live && setCities({ key: cityKey, list: [] }),
    );
    return () => { live = false; };
  }, [cityKey]);
  const cityOptions = useMemo(
    () => (cities.key === cityKey ? cities.list.map((name) => ({ value: name, label: name })) : []),
    [cities, cityKey],
  );
  const stateOptions = useMemo(() => states.list.map((s) => ({ value: s.code, label: s.name })), [states.list]);

  const changeState = (code, option) => {
    if (code === values.stateCode) return;
    set('stateCode', code);
    set('state', option.label);
    set('city', '');
  };

  return (
    <div className="form-grid">
      <Field
        label={onCountryChange ? 'Country *' : 'Country'}
        htmlFor="country"
        error={errors.country}
        hint={onCountryChange ? undefined : 'Fixed after creation: currency and data region depend on it.'}
      >
        {onCountryChange ? (
          <CountrySelect id="country" countries={meta.worldCountries} value={values.country} onChange={onCountryChange} />
        ) : (
          <div id="country" className="input locked-value">
            {country && <Flag code={country.code} />} {country?.name ?? values.country}
          </div>
        )}
      </Field>
      {showState && (hasStateList || !statesReady ? (
        <Field label={`${stateLabel} *`} htmlFor="stateCode" error={errors.stateCode}>
          <SearchSelect
            id="stateCode"
            options={stateOptions}
            value={values.stateCode}
            onChange={changeState}
            loading={!statesReady}
            disabled={!statesReady}
            placeholder={`Choose the ${stateLabel.toLowerCase()}`}
            searchLabel={`Search ${stateLabel.toLowerCase()}`}
            listLabel={stateLabel}
            emptyText="Nothing matches"
          />
        </Field>
      ) : (
        <Field label={`${stateLabel} (optional)`} htmlFor="state" error={errors.state}>
          <input className="input" {...bind('state')} placeholder={stateLabel} />
        </Field>
      ))}
      <Field label="City / town *" htmlFor="city" error={errors.city}>
        {hasStateList ? (
          <SearchSelect
            id="city"
            options={cityOptions}
            value={values.city}
            onChange={(name) => set('city', name)}
            allowCustom
            loading={!!cityKey && cities.key !== cityKey}
            disabled={!values.stateCode}
            placeholder={values.stateCode ? 'Choose the city or town' : `Choose the ${stateLabel.toLowerCase()} first`}
            searchLabel="Search city or type a new one"
            listLabel="Cities"
            emptyText="No city matches"
          />
        ) : (
          <input className="input" {...bind('city')} placeholder="City or town" />
        )}
      </Field>
      {showPostal && (
        <Field label={`${postalLabel} *`} htmlFor="postalCode" error={errors.postalCode}>
          <input
            className="input"
            {...bind('postalCode')}
            placeholder={country?.postal?.example ? `e.g. ${country.postal.example}` : postalLabel}
            autoComplete="off"
          />
        </Field>
      )}
      <Field label="Address line 1 *" htmlFor="addressLine" className="full" error={errors.addressLine}>
        <input className="input" {...bind('addressLine')} placeholder="Building and street" />
      </Field>
      <Field label="Address line 2 (optional)" htmlFor="addressLine2" className="full" error={errors.addressLine2}>
        <input className="input" {...bind('addressLine2')} placeholder="Unit, floor, area or landmark" />
      </Field>
      {contact && (
        <>
          <Field label="Clinic phone *" htmlFor="phone" error={errors.phone}>
            <ClinicPhoneInput country={country} bind={bind} set={set} />
          </Field>
          <Field label="Clinic email *" htmlFor="email" error={errors.email}>
            <input className="input" type="email" {...bind('email')} placeholder="e.g. frontdesk@yourclinic.com" autoComplete="off" />
          </Field>
        </>
      )}
    </div>
  );
}

/** The clinic phone: the country's code in front, digits limited to what the country's numbers use. */
export function ClinicPhoneInput({ country, bind, set }) {
  return (
    <div className="input-prefix">
      <span title={country ? `Country code for ${country.name}` : 'Choose the country first'}>
        {country && <Flag code={country.code} />}
        {country?.dialCode ?? '+'}
      </span>
      <input type="tel" {...bind('phone')} onChange={(e) => set('phone', limitPhoneDigits(e.target.value, country))} placeholder={country ? (country.phoneExample ? `e.g. ${country.phoneExample}` : 'Phone number') : 'Choose the country first'} autoComplete="off" />
    </div>
  );
}
