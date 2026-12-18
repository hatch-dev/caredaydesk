// Address reference data (states, cities, regional settings) for the admin panel and the clinic app.
// Public: it is the same for everyone and holds nothing private.
import { Router } from 'express';
import { WORLD_COUNTRY_BY_CODE } from '../worldCountries.js';
import { listCities, listStates, stateLabelFor } from '../services/geo.js';
import { regionFor } from '../services/region.js';
import { HttpError } from '../lib/http.js';

const router = Router();

// States and cities for address pickers. Long cache: the data only changes with a package upgrade.
const geoCountry = (req) => {
  const code = String(req.params.country).toUpperCase();
  if (!WORLD_COUNTRY_BY_CODE[code]) throw new HttpError(404, 'NOT_FOUND', 'Unknown country.');
  return code;
};
router.get('/geo/:country/states', async (req, res) => {
  const code = geoCountry(req);
  const country = WORLD_COUNTRY_BY_CODE[code];
  // Countries whose addresses don't use states (e.g. Singapore) get none.
  const states = country.stateLabel ? await listStates(code) : [];
  res.set('Cache-Control', 'private, max-age=86400').json({ states, label: stateLabelFor(country, states) });
});
// Regional settings that follow the clinic's country; the state suggests the time zone.
router.get('/geo/:country/region', async (req, res) => {
  const region = await regionFor(geoCountry(req), req.query.state ? String(req.query.state).toUpperCase() : undefined);
  res.set('Cache-Control', 'private, max-age=3600').json({ region });
});
router.get('/geo/:country/states/:state/cities', async (req, res) => {
  const country = geoCountry(req);
  const state = (await listStates(country)).find((s) => s.code === String(req.params.state).toUpperCase());
  if (!state) throw new HttpError(404, 'NOT_FOUND', 'Unknown state.');
  res.set('Cache-Control', 'private, max-age=86400').json({ cities: await listCities(country, state.code) });
});

export default router;
