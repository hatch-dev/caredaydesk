import { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api.js';
import { Loading, ErrorBox } from './components/ui.jsx';

const MetaContext = createContext(null);

/**
 * Loads reference data (countries, modules, plans...) once for the signed-in admin panel. Pages wait for it, unless
 * `optional`: a page that doesn't use it loads its own data straight away.
 */
export function MetaProvider({ optional = false, children }) {
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    api('/meta').then(setMeta, setError);
  }, []);
  if (!meta && optional) return <MetaContext.Provider value={null}>{children}</MetaContext.Provider>;
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!meta) return <Loading />;
  const specialty = Object.fromEntries(meta.specialties.map((s) => [s.key, s]));
  // A specialty the clinic typed in under "Other" is stored as its own name: that is its label and practitioner title.
  const specialtyOf = (k) => specialty[k] ?? { key: k, label: k, short: k, practitioner: k, custom: true };
  const lookup = {
    ...meta,
    specialty,
    specialtyOf,
    /** The chosen specialties described: listed ones in list order, then typed-in ones in the order added. */
    chosenSpecialties: (keys = []) => [...meta.specialties.filter((s) => keys.includes(s.key)), ...keys.filter((k) => !specialty[k]).map(specialtyOf)],
    /** Options for the specialties picker: every listed one, plus the typed-in ones chosen so far. */
    specialtyOptions: (keys = []) => [...meta.specialties, ...keys.filter((k) => !specialty[k]).map(specialtyOf)].map((s) => ({ value: s.key, label: s.label })),
    module: Object.fromEntries(meta.modules.map((m) => [m.key, m])),
    worldCountry: Object.fromEntries(meta.worldCountries.map((c) => [c.code, c])),
    plan: Object.fromEntries(meta.plans.map((p) => [p.code, p])),
  };
  return <MetaContext.Provider value={lookup}>{children}</MetaContext.Provider>;
}

export const useMeta = () => useContext(MetaContext);
