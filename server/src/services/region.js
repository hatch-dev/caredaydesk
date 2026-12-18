// Regional settings worked out from the clinic's country (and state): currency, time zone, where the data is
// stored, date and number formats, and how tax is named. Nothing here is typed in by the admin except the
// time zone in countries that have several.
import { getCountryByCode, getStatesOfCountry } from '@countrystatecity/countries';
import { WORLD_COUNTRY_BY_CODE } from '../worldCountries.js';

/** Where clinic data can be stored. A country's data goes to its own region, else the nearest one. */
export const DATA_REGIONS = {
  'in-mumbai': { label: 'India (Mumbai)', short: 'India' },
  'me-uae': { label: 'UAE (Dubai)', short: 'UAE' },
  'eu-london': { label: 'UK (London)', short: 'United Kingdom' },
  'ap-singapore': { label: 'Singapore', short: 'Singapore' },
};

function dataRegionFor(code, info) {
  if (code === 'IN') return 'in-mumbai';
  if (code === 'AE') return 'me-uae';
  if (code === 'GB') return 'eu-london';
  if (code === 'SG') return 'ap-singapore';
  const sub = info?.subregion ?? '';
  const region = info?.region ?? '';
  if (sub === 'Southern Asia') return 'in-mumbai';
  if (sub === 'Western Asia' || sub === 'Northern Africa') return 'me-uae';
  if (region === 'Asia' || region === 'Oceania') return 'ap-singapore';
  return 'eu-london'; // Europe, the rest of Africa and the Americas until a closer region opens
}

// Month first in the United States and its territories; year first in East Asia and a few others.
const MONTH_FIRST = new Set(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM', 'FM', 'MH', 'PW', 'PH']);
const YEAR_FIRST = new Set(['CN', 'JP', 'KR', 'KP', 'TW', 'HU', 'LT', 'MN', 'IR', 'SE']);
const dateFormatFor = (code) => (MONTH_FIRST.has(code) ? 'MM/DD/YYYY' : YEAR_FIRST.has(code) ? 'YYYY-MM-DD' : 'DD/MM/YYYY');

// How each country taxes sales: the tax's name, the registration number's name and, where known, its format.
// Spaces are removed from a number before its format is checked.
const EU_VAT = ['AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU',
  'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE'];
const TAX = {
  IN: { name: 'GST', idLabel: 'GSTIN', pattern: '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$', example: '29ABCDE1234F1Z5' },
  SG: { name: 'GST', idLabel: 'GST reg. no.', pattern: '^([0-9]{8,9}[A-Z]|[MT][0-9]{8}[A-Z]|[0-9]{2}-?[0-9]{7}-?[A-Z])$', example: '200012345A' },
  AU: { name: 'GST', idLabel: 'ABN', pattern: '^[0-9]{11}$', example: '51824753556' },
  NZ: { name: 'GST', idLabel: 'GST number', pattern: '^[0-9]{2,3}-?[0-9]{3}-?[0-9]{3}$', example: '123-456-789' },
  CA: { name: 'GST/HST', idLabel: 'Business number (BN)', pattern: '^[0-9]{9}(RT[0-9]{4})?$', example: '123456789RT0001' },
  MY: { name: 'SST', idLabel: 'SST registration no.', pattern: '^[A-Z][0-9]{2}-?[0-9]{4}-?[0-9]{8}$', example: 'W10-1808-31000001' },
  US: { name: 'Sales tax', idLabel: 'EIN', pattern: '^[0-9]{2}-?[0-9]{7}$', example: '12-3456789' },
  JP: { name: 'Consumption tax', idLabel: 'Invoice registration no.', pattern: '^T[0-9]{13}$', example: 'T1234567890123' },
  GB: { name: 'VAT', idLabel: 'VAT number', pattern: '^GB([0-9]{9}|[0-9]{12})$', example: 'GB123456789' },
  AE: { name: 'VAT', idLabel: 'TRN', pattern: '^[0-9]{15}$', example: '100123456700003' },
  SA: { name: 'VAT', idLabel: 'VAT number', pattern: '^3[0-9]{13}3$', example: '310123456700003' },
  BH: { name: 'VAT', idLabel: 'VAT account number', pattern: '^[0-9]{15}$', example: '200012345600002' },
  OM: { name: 'VAT', idLabel: 'VATIN', pattern: '^OM[0-9]{10}$', example: 'OM1100012345' },
  EG: { name: 'VAT', idLabel: 'Tax registration no.', pattern: '^[0-9]{3}-?[0-9]{3}-?[0-9]{3}$', example: '123-456-789' },
  KE: { name: 'VAT', idLabel: 'KRA PIN', pattern: '^[AP][0-9]{9}[A-Z]$', example: 'P051234567X' },
  NG: { name: 'VAT', idLabel: 'TIN', pattern: '^[0-9]{8}-?[0-9]{4}$', example: '12345678-0001' },
  ZA: { name: 'VAT', idLabel: 'VAT number', pattern: '^4[0-9]{9}$', example: '4123456789' },
  GH: { name: 'VAT', idLabel: 'TIN', pattern: '^[CGPQV][0-9]{10}$', example: 'C0012345678' },
  TZ: { name: 'VAT', idLabel: 'VRN', example: '40-012345-A' },
  UG: { name: 'VAT', idLabel: 'TIN', pattern: '^[0-9]{10}$', example: '1000123456' },
  PK: { name: 'Sales tax', idLabel: 'NTN', pattern: '^[0-9]{7}-?[0-9]$', example: '1234567-8' },
  BD: { name: 'VAT', idLabel: 'BIN', pattern: '^[0-9]{9}(-?[0-9]{4})?$', example: '000123456-0101' },
  LK: { name: 'VAT', idLabel: 'VAT number', pattern: '^[0-9]{9}-?7000$', example: '123456789-7000' },
  NP: { name: 'VAT', idLabel: 'PAN', pattern: '^[0-9]{9}$', example: '123456789' },
  PH: { name: 'VAT', idLabel: 'TIN', pattern: '^[0-9]{3}-?[0-9]{3}-?[0-9]{3}(-?[0-9]{3,5})?$', example: '123-456-789-000' },
  TH: { name: 'VAT', idLabel: 'Tax ID', pattern: '^[0-9]{13}$', example: '0105512345678' },
  VN: { name: 'VAT', idLabel: 'Tax code (MST)', pattern: '^[0-9]{10}(-?[0-9]{3})?$', example: '0101234567' },
  ID: { name: 'VAT (PPN)', idLabel: 'NPWP', pattern: '^[0-9]{15,16}$', example: '0123456789012345' },
  CN: { name: 'VAT', idLabel: 'Unified social credit code', pattern: '^[0-9A-Z]{18}$', example: '91110000100000000X' },
  KR: { name: 'VAT', idLabel: 'Business registration no.', pattern: '^[0-9]{3}-?[0-9]{2}-?[0-9]{5}$', example: '123-45-67890' },
  TW: { name: 'Business tax', idLabel: 'Unified business no.', pattern: '^[0-9]{8}$', example: '12345678' },
  TR: { name: 'KDV (VAT)', idLabel: 'Tax ID (VKN)', pattern: '^[0-9]{10}$', example: '1234567890' },
  IL: { name: 'VAT', idLabel: 'VAT file number', pattern: '^[0-9]{9}$', example: '123456789' },
  CH: { name: 'VAT', idLabel: 'UID (VAT)', pattern: '^CHE-?[0-9]{3}\\.?[0-9]{3}\\.?[0-9]{3}(MWST|TVA|IVA)?$', example: 'CHE-123.456.789 MWST' },
  NO: { name: 'VAT (MVA)', idLabel: 'Organisation number', pattern: '^(NO)?[0-9]{9}(MVA)?$', example: 'NO123456789MVA' },
  RU: { name: 'VAT (НДС)', idLabel: 'INN', pattern: '^([0-9]{10}|[0-9]{12})$', example: '7707083893' },
  UA: { name: 'VAT', idLabel: 'Tax number', pattern: '^[0-9]{10,12}$', example: '1234567890' },
  MX: { name: 'IVA', idLabel: 'RFC', pattern: '^[A-Z&Ñ]{3,4}[0-9]{6}[A-Z0-9]{3}$', example: 'ABC010101AB1' },
  BR: { name: 'ICMS/ISS', idLabel: 'CNPJ', pattern: '^[0-9]{2}\\.?[0-9]{3}\\.?[0-9]{3}/?[0-9]{4}-?[0-9]{2}$', example: '12.345.678/0001-95' },
  AR: { name: 'IVA', idLabel: 'CUIT', pattern: '^[0-9]{2}-?[0-9]{8}-?[0-9]$', example: '30-12345678-9' },
  CL: { name: 'IVA', idLabel: 'RUT', pattern: '^[0-9]{7,8}-?[0-9K]$', example: '76123456-7' },
  CO: { name: 'IVA', idLabel: 'NIT', pattern: '^[0-9]{9,10}(-?[0-9])?$', example: '900123456-7' },
  PE: { name: 'IGV', idLabel: 'RUC', pattern: '^(10|15|17|20)[0-9]{9}$', example: '20123456789' },
  ...Object.fromEntries(EU_VAT.map((c) => [c, { name: 'VAT', idLabel: 'VAT number', pattern: `^${c === 'GR' ? 'EL' : c}[0-9A-Z+*]{2,12}$`, example: `${c === 'GR' ? 'EL' : c}123456789` }])),
};
// No VAT, GST or sales tax on invoices.
const NO_SALES_TAX = new Set(['HK', 'MO', 'KW', 'QA', 'BM', 'KY', 'BN', 'VG', 'TC']);

function taxFor(code) {
  if (NO_SALES_TAX.has(code)) return { none: true, name: null, registeredLabel: null, idLabel: null, pattern: null, example: null };
  const t = TAX[code] ?? { name: 'Tax', idLabel: 'Tax registration number' };
  return {
    none: false,
    registeredLabel: t.name === 'Tax' ? 'Registered for tax' : `Registered for ${t.name}`,
    pattern: null,
    example: null,
    ...t,
  };
}

const tzShort = (tzName) => (tzName ?? '').replace(/\s*\(.*$/, '').replace(/ (Standard |Daylight )?Time$/, '').trim();

const countryCache = new Map();
async function countryData(code) {
  if (!countryCache.has(code)) {
    const [info, states] = await Promise.all([
      getCountryByCode(code).catch(() => null),
      getStatesOfCountry(code).catch(() => []),
    ]);
    const timezones = (info?.timezones ?? []).map((t) => ({
      value: t.zoneName,
      label: `${t.zoneName.replace(/_/g, ' ')} (${tzShort(t.tzName) || t.abbreviation}, ${t.gmtOffsetName})`,
      abbr: t.abbreviation,
    }));
    const stateZones = Object.fromEntries(states.filter((s) => s.iso2 && s.timezone).map((s) => [s.iso2, s.timezone]));
    // Without a state, suggest the zone most of the country's states use.
    const counts = {};
    for (const z of Object.values(stateZones)) counts[z] = (counts[z] ?? 0) + 1;
    const common = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
    countryCache.set(code, { info, timezones, stateZones, commonZone: common });
  }
  return countryCache.get(code);
}

function currencyFor(code, info) {
  const currency = info?.currency;
  if (!currency) return null;
  let symbol = info.currency_symbol ?? currency;
  try {
    symbol = new Intl.NumberFormat(`en-${code}`, { style: 'currency', currency, currencyDisplay: 'narrowSymbol' })
      .formatToParts(0).find((p) => p.type === 'currency')?.value ?? symbol;
  } catch { /* unknown to Intl: keep the data's symbol */ }
  return { code: currency, symbol, name: info.currency_name ?? currency };
}

function numberExampleFor(code) {
  try {
    return new Intl.NumberFormat(`en-${code}`, { minimumFractionDigits: 2 }).format(123456.78);
  } catch {
    return '123,456.78';
  }
}

/**
 * Everything step 2 shows for a country. `stateCode` (from the clinic's address) picks the suggested time zone.
 * Returns null for an unknown country.
 */
export async function regionFor(countryCode, stateCode) {
  const country = WORLD_COUNTRY_BY_CODE[countryCode];
  if (!country) return null;
  const { info, timezones, stateZones, commonZone } = await countryData(countryCode);
  const fromState = stateCode && stateZones[stateCode];
  const suggested = [fromState, commonZone, timezones[0]?.value].find((z) => z && timezones.some((t) => t.value === z));
  const dataRegion = dataRegionFor(countryCode, info);
  return {
    country: { code: country.code, name: country.name },
    currency: currencyFor(countryCode, info),
    timezones,
    timezone: suggested ?? null,
    timezoneFromState: !!fromState && suggested === fromState,
    dataRegion: { value: dataRegion, ...DATA_REGIONS[dataRegion] },
    language: { value: 'en', label: 'English' },
    dateFormat: dateFormatFor(countryCode),
    numberExample: numberExampleFor(countryCode),
    tax: taxFor(countryCode),
  };
}
