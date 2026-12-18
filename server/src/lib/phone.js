// Phone numbers checked against the rules of their own country (Google's libphonenumber data): the right number of
// digits and a real number range, e.g. 10 digits for India. Numbers are stored in international format.
import { Metadata, getExampleNumber, isSupportedCountry, parsePhoneNumberFromString, validatePhoneNumberLength } from 'libphonenumber-js/max';
import mobileExamples from 'libphonenumber-js/mobile/examples';

/** A sample number for the country without its code, e.g. "81234 56789" for India; null where there is no data. */
export function phoneExample(code) {
  if (!isSupportedCountry(code)) return null;
  const n = getExampleNumber(code, mobileExamples);
  return n ? n.formatInternational().replace(`+${n.countryCallingCode}`, '').trim() : null;
}

// "in India", "in the United Kingdom".
const THE = /^(United |Central African|Dominican Republic|Czech Republic|Netherlands|Philippines|Bahamas|Gambia|Maldives|Comoros|Seychelles)|Islands$/;
const inCountry = (name) => `in ${THE.test(name) ? 'the ' : ''}${name}`;

/**
 * How many digits a number without its country code takes, for limiting the phone box: the longest landline or mobile
 * number (other kinds, such as toll-free, run longer in some countries), and the trunk prefix typed in front of it at
 * home (India's 0), which adds one. Null where there is no data.
 */
export function phoneDigits(code) {
  if (!isSupportedCountry(code)) return null;
  const plan = new Metadata().selectNumberingPlan(code).numberingPlan;
  const lengths = (type) => plan.type(type)?.possibleLengths() ?? [];
  const usual = [...lengths('FIXED_LINE'), ...lengths('MOBILE')];
  const mobile = lengths('MOBILE');
  const all = plan.possibleLengths();
  return {
    max: Math.max(...(usual.length ? usual : all)),
    mobileMax: Math.max(...(mobile.length ? mobile : usual.length ? usual : all)),
    trunk: plan.nationalPrefix() ?? null,
  };
}

const MOBILE_TYPES = new Set(['MOBILE', 'FIXED_LINE_OR_MOBILE', 'PERSONAL_NUMBER']);

/**
 * Checks an international number ("+91 98450 12345") against a country: `country` is { code, name, dialCode }.
 * Without a country, the number is checked against the country its code belongs to.
 * Returns { phone } (cleaned, international format) or { error }. With `mobile`, a landline is refused.
 */
export function checkPhone(value, { country, mobile = false } = {}) {
  const v = value.trim();
  const own = country && isSupportedCountry(country.code) && v.startsWith(country.dialCode);
  // A number typed with the country's trunk 0 ("+91 080 …") is read as the country's own number.
  const p = own ? parsePhoneNumberFromString(v.slice(country.dialCode.length), country.code) : parsePhoneNumberFromString(v);
  const where = country ? ` ${inCountry(country.name)}` : '';
  const example = country ? phoneExample(country.code) : null;
  const eg = example ? `, e.g. ${example}` : '';

  if (country && !isSupportedCountry(country.code)) {
    // No numbering data for this country: only the overall length (E.164 allows 7 to 15 digits).
    const n = v.replace(/[^0-9]/g, '').length;
    return n >= 7 && n <= 15 ? { phone: v } : { error: 'Enter the full phone number' };
  }
  if (country && !own) return { error: `Enter a phone number${where}: it starts with ${country.dialCode}` };
  if (!p) return { error: `Enter a valid phone number${where}${eg}` };

  const length = validatePhoneNumberLength(p.number);
  if (length === 'TOO_SHORT') return { error: `Too few digits for a phone number${where}${eg}` };
  if (length === 'TOO_LONG') return { error: `Too many digits for a phone number${where}${eg}` };
  if (!p.isValid() || (country && p.country && p.country !== country.code)) {
    return { error: `That isn't a valid phone number${where}${eg}` };
  }
  if (mobile && p.getType() && !MOBILE_TYPES.has(p.getType())) {
    return { error: `That looks like a landline. Enter a mobile number${eg}` };
  }
  return { phone: p.formatInternational() };
}
