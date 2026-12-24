// The specialty packs (src/data/specialty-packs.json): each specialty's assessment form, starter services, consent forms
// and what to chart over time. A pack is used once a practising clinician has checked it ("clinically_checked": true in
// the file), or on test systems, which load all of them (config.specialtyPacks). Otherwise the general forms are used.
import fs from 'node:fs';
import { FORMS, SERVICE_CATALOG, SPECIALTIES } from './catalog.js';
import { config } from './config.js';

const { specialties: PACKS } = JSON.parse(fs.readFileSync(new URL('./data/specialty-packs.json', import.meta.url), 'utf8'));
const KEY = Object.fromEntries(SPECIALTIES.map((s) => [s.label, s.key]));
const BY_KEY = new Map(PACKS.map((p) => [KEY[p.name], p]));

const slug = (text) => text.toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

/** The pack in use for a specialty, or null. */
export const packFor = (specialty) => {
  const p = BY_KEY.get(specialty);
  return p && (p.clinically_checked || config.specialtyPacks === 'all') ? p : null;
};

// Worked out from what else was recorded, never typed: BMI from height and weight, weeks from the last period.
const CALC = { bmi: 'bmi', weeks_of_pregnancy: 'weeks' };

/** The pack's assessment form: [{ key, label, type, options?, unit?, min?, max?, long?, calc? }]. Files are the visit's attachments. */
function formOf(pack) {
  return pack.fields.filter((f) => f.type !== 'file').map((f) => {
    const key = slug(f.label);
    const range = /^(\d+) to (\d+)$/.exec(f.unit ?? '');
    return {
      key, label: f.label, type: f.type, ...(f.options ? { options: f.options } : {}),
      ...(range ? { min: Number(range[1]), max: Number(range[2]) } : {}),
      ...(f.unit && f.unit !== 'calculated' ? { unit: f.unit } : {}),
      ...(CALC[key] ? { calc: CALC[key] } : {}),
      ...(f.type === 'text' && /^(findings|examination|session plan|typical day|side effects|diet and)/i.test(f.label) ? { long: true } : {}),
    };
  });
}
const FORM_CACHE = new Map();
export function packForm(specialty) {
  const p = packFor(specialty);
  if (!p) return null;
  if (!FORM_CACHE.has(p.key)) FORM_CACHE.set(p.key, formOf(p));
  return FORM_CACHE.get(p.key);
}

/** What to chart across visits: [{ label, unit, lines: [{ key, label }] }] from the form's number fields. */
export function packTracks(specialty) {
  const p = packFor(specialty);
  if (!p) return [];
  const numbers = packForm(specialty).filter((f) => f.type === 'number');
  return p.track_over_time.filter((t) => !['Blood pressure', 'Weight'].includes(t)).map((t) => {
    const low = t.toLowerCase();
    const exact = numbers.filter((f) => f.label.toLowerCase() === low);
    const found = exact.length ? exact : numbers.filter((f) => f.label.toLowerCase().includes(low) || (low === 'pain score' && /^pain /i.test(f.label)));
    return { label: t, unit: found[0]?.unit ?? '', min: found[0]?.min, max: found[0]?.max, lines: found.map((f) => ({ key: f.key, label: f.label })) };
  }).filter((t) => t.lines.length);
}

/** A new clinic's services for a specialty: [name, minutes, buffer]. */
export const starterServices = (specialty) => SERVICE_CATALOG[specialty] ?? packFor(specialty)?.services.map((x) => [x.name, x.minutes, 5]) ?? [];

/** Lab tests and scans go from check-in straight to the procedure, where the report is attached. */
export const isTestSpecialty = (specialty) => specialty === 'diagnostics';

/** The starter forms of a specialty. A pack's consent comes as a draft with no text: the clinic writes it before use. */
export const starterForms = (specialty) => FORMS[specialty]
  ?? packFor(specialty)?.consents.map((title) => ({ key: `pack_${slug(title)}`, title, version: 'v1' })) ?? [];
export const packFormStarter = (key) => (key.startsWith('pack_') ? {
  kind: 'consent', timing: 'before_procedures', specialty: [...BY_KEY].filter(([, p]) => p.consents.some((c) => `pack_${slug(c)}` === key)).map(([k]) => k).reduce((a, b, i) => (i ? null : b), null),
} : null);

/** Notes that only their author reads unless they say otherwise. */
export const restrictedByDefault = (specialty) => ['mental_health', 'oncology'].includes(specialty);
