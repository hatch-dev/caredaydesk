// States/provinces and cities for every country, from the Countries States Cities database
// (@countrystatecity/countries, ODbL-1.0: see README "Third-party data"). Loaded per country and
// per state on first use, then kept in memory.
import { getCitiesOfState, getStatesOfCountry } from '@countrystatecity/countries';

const stateCache = new Map();
const cityCache = new Map();
const MAX_CACHED_CITY_LISTS = 300;

const byName = (a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' });

/** States of a country: [{ code, name, type }], sorted by name. Empty when the country has none. */
export async function listStates(countryCode) {
  if (!stateCache.has(countryCode)) {
    const states = (await getStatesOfCountry(countryCode).catch(() => []))
      .filter((s) => s.iso2)
      .map((s) => ({ code: s.iso2, name: s.name, type: s.type ?? null }))
      .sort((a, b) => byName(a.name, b.name));
    stateCache.set(countryCode, states);
  }
  return stateCache.get(countryCode);
}

const GENERIC_STATE_LABEL = 'State / province / region';
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/**
 * What to call a country's states: its own wording where we set one (e.g. "County" in the UK),
 * otherwise the data's type when all of them share it (e.g. "County" in Kenya), otherwise the general wording.
 */
export function stateLabelFor(country, states) {
  if (country.stateLabel && country.stateLabel !== GENERIC_STATE_LABEL) return country.stateLabel;
  const types = new Set(states.map((s) => s.type).filter(Boolean));
  return types.size === 1 ? capitalize([...types][0]) : GENERIC_STATE_LABEL;
}

/** City names in a state, sorted and without duplicates. */
export async function listCities(countryCode, stateCode) {
  const key = `${countryCode}/${stateCode}`;
  if (!cityCache.has(key)) {
    const names = (await getCitiesOfState(countryCode, stateCode).catch(() => [])).map((c) => c.name);
    if (cityCache.size >= MAX_CACHED_CITY_LISTS) cityCache.delete(cityCache.keys().next().value);
    cityCache.set(key, [...new Set(names)].sort(byName));
  }
  return cityCache.get(key);
}
