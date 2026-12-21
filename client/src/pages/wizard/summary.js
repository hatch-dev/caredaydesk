import { workspaceAddress } from '../../format.js';

export function regionText(w, meta) {
  const name = meta.worldCountry[w.country]?.name ?? w.country;
  const tax = w.taxName === null ? 'No sales tax' : w.taxRegistered ? `${w.taxName ?? 'Tax'} registered` : 'Not tax registered';
  return [name, w.currency, w.timezoneAbbr ?? w.timezone, tax].filter(Boolean).join(' · ');
}

/** "Clinic so far" lines; step is the wizard step that sets each line. */
export function summarize(data, meta) {
  const { details: d, workspace: w, plan: p, owner: o } = data;
  return [
    {
      step: 1,
      label: 'Clinic',
      value: d && `${d.displayName} · ${d.specialties.map((k) => `${meta.specialtyOf(k).short}${k === d.primarySpecialty ? ' (primary)' : ''}`).join(', ')}`,
    },
    { step: 2, label: 'Workspace', value: w && workspaceAddress(meta, w.slug) },
    { step: 2, label: 'Region', value: w && regionText(w, meta) },
    {
      step: 3,
      label: 'Plan',
      value: p && [meta.plan[p.planCode]?.name, meta.plan[p.planCode]?.audience].filter(Boolean).join(' · '),
    },
    { step: 4, label: 'Owner', value: o && `${o.fullName} · ${o.email}` },
  ];
}
