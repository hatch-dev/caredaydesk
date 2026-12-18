import { createContext, useContext, useEffect, useState } from 'react';
import { api } from './api.js';
import { Loading, ErrorBox } from './components/ui.jsx';

const MetaContext = createContext(null);

/** Loads reference data (countries, modules, plans...) once for the signed-in admin panel. */
export function MetaProvider({ children }) {
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    api('/meta').then(setMeta, setError);
  }, []);
  if (error) return <div className="page"><ErrorBox error={error} /></div>;
  if (!meta) return <Loading />;
  const lookup = {
    ...meta,
    specialty: Object.fromEntries(meta.specialties.map((s) => [s.key, s])),
    module: Object.fromEntries(meta.modules.map((m) => [m.key, m])),
    worldCountry: Object.fromEntries(meta.worldCountries.map((c) => [c.code, c])),
    plan: Object.fromEntries(meta.plans.map((p) => [p.code, p])),
  };
  return <MetaContext.Provider value={lookup}>{children}</MetaContext.Provider>;
}

export const useMeta = () => useContext(MetaContext);
