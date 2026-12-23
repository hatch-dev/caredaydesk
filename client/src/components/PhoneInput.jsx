import CountrySelect from './CountrySelect.jsx';
import { limitPhoneDigits } from '../format.js';

// Phone numbers are stored in international format ("+91 98450 12345"); the box holds the number without the
// country code, which is shown in front of it. A number typed with its own leading + is kept as typed.
export const localNumber = (phone, country) => {
  const p = (phone ?? '').trim();
  if (country && p.startsWith(country.dialCode)) return p.slice(country.dialCode.length).trim();
  return p;
};
export const fullNumber = (local, country) => {
  const p = local.trim();
  if (!p || p.startsWith('+') || !country) return p;
  return `${country.dialCode} ${p}`;
};

/** The country a saved number belongs to: the preferred one if its code matches, else the longest matching code. */
export function countryOfNumber(phone, countries, preferred) {
  const p = (phone ?? '').trim();
  if (!p.startsWith('+')) return preferred;
  const pref = countries.find((c) => c.code === preferred);
  if (pref && p.startsWith(pref.dialCode)) return preferred;
  const match = countries.filter((c) => p.startsWith(c.dialCode)).sort((a, b) => b.dialCode.length - a.dialCode.length)[0];
  return match?.code ?? preferred;
}

/** A phone box with a flag and dialling code in front; the code can be changed for a number from another country. */
export default function PhoneInput({ id, countries, country, onCountryChange, value, onChange, placeholder = 'Phone number', mobile = false, invalid = false }) {
  // A sample number of the chosen country shows how many digits it takes, e.g. "81234 56789" for India; no more can be typed.
  const chosen = countries.find((c) => c.code === country);
  const example = chosen?.phoneExample;
  return (
    <div className="input-prefix phone-input">
      <CountrySelect id={`${id}-country`} compact ariaLabel="Country code" countries={countries} value={country} onChange={onCountryChange} />
      <input id={id} type="tel" value={value} onChange={(e) => onChange(limitPhoneDigits(e.target.value, chosen, { mobile }))} placeholder={example ? `e.g. ${example}` : placeholder} autoComplete="off" aria-invalid={invalid || undefined} />
    </div>
  );
}
