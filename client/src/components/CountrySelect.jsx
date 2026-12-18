import { useMemo } from 'react';
import SearchSelect from './SearchSelect.jsx';

// Flag images (flag-icons, MIT) bundled with the app: Windows doesn't draw flag emoji, so images are used.
const FLAG_URLS = Object.fromEntries(
  Object.entries(import.meta.glob('../../../node_modules/flag-icons/flags/4x3/*.svg', { eager: true, query: '?url&no-inline', import: 'default' }))
    .map(([path, url]) => [path.split('/').pop().replace('.svg', ''), url]),
);

export function Flag({ code, className = '' }) {
  const src = code && FLAG_URLS[code.toLowerCase()];
  if (!src) return null;
  return <img className={`flag ${className}`} src={src} alt="" width="20" height="15" loading="lazy" />;
}

const normalize = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// Search by name, two-letter code or dialling code ("+971" finds the UAE).
const matchCountry = (o, q) => {
  const digits = q.replace(/[^0-9]/g, '');
  return normalize(o.label).includes(q) || o.value.toLowerCase() === q || (digits && o.end.slice(1).startsWith(digits));
};

/** Country picker with flags, searchable by name, code or dialling code. */
export default function CountrySelect({ id, countries, value, onChange, placeholder = 'Choose a country', compact = false, ariaLabel }) {
  const options = useMemo(
    () => countries.map((c) => ({ value: c.code, label: c.name, end: c.dialCode, start: <Flag code={c.code} /> })),
    [countries],
  );
  return (
    <SearchSelect
      id={id}
      options={options}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      searchLabel="Search country or code"
      listLabel="Countries"
      emptyText="No country matches"
      matcher={matchCountry}
      compact={compact}
      ariaLabel={ariaLabel}
    />
  );
}
