// CL-17: key measurements across a patient's visits: blood pressure and weight, and what each specialty tracks (HbA1c, a
// child's growth, ...). Only for those who may read the notes; a restricted note's answers stay with its author.
import { query } from '../db.js';
import { localParts } from '../lib/zonedTime.js';
import { packTracks } from '../specialtyPacks.js';
import { ownIds } from './ownScope.js';

/** [{ label, unit, lines: [{ label, points: [{ date, value }] }] }], for what was recorded on two days or more. */
export async function measurementsOf(clinic, user, patientId) {
  const view = user.permissions?.['clinical.view'];
  if (!['own', 'all'].includes(view)) return [];
  const mine = view === 'own' ? await ownIds(user) : [];
  const level = user.permissions?.['clinical.restricted'] ?? 'none';
  const { rows } = await query(
    `SELECT v.vitals, v.assessment, v.restricted, v.author_id, v.notes_signed_at, a.starts_at, a.practitioner_id, s.specialty
       FROM visits v JOIN appointments a ON a.id = v.appointment_id JOIN clinic_services s ON s.id = a.service_id
      WHERE v.clinic_id = $1 AND v.patient_id = $2 AND a.status IN ('in_treatment', 'completed') ORDER BY a.starts_at DESC LIMIT 100`,
    [clinic.id, patientId],
  );
  const series = new Map();
  const put = (label, unit, line, date, value, order) => {
    const n = Number(value);
    if (value == null || value === '' || !Number.isFinite(n)) return;
    const s = series.get(label) ?? { label, unit, lines: new Map() };
    series.set(label, s);
    const points = s.lines.get(line) ?? new Map();
    s.lines.set(line, points);
    points.set(date, n); // the last one of a day
    s.order = order;
  };
  for (const v of rows.reverse()) {
    if (view === 'own' && !mine.includes(v.practitioner_id)) continue;
    const { date } = localParts(v.starts_at, clinic.timezone || 'UTC');
    const [upper, lower] = String(v.vitals?.bp ?? '').split('/');
    put('Blood pressure', 'mmHg', 'Upper', date, upper, 0);
    put('Blood pressure', 'mmHg', 'Lower', date, lower, 0);
    put('Weight', 'kg', 'Weight', date, v.vitals?.weight, 1);
    put('Oxygen level', '%', 'SpO₂', date, v.vitals?.spo2, 1);
    const hidden = v.restricted && !(level === 'all' || (level === 'author' && v.author_id === user.id));
    if (hidden || !v.notes_signed_at || v.assessment?.form !== 'pack') continue;
    for (const t of packTracks(v.specialty)) for (const l of t.lines) put(t.label, t.unit, l.label, date, v.assessment.answers?.[l.key], 2);
  }
  return [...series.values()].sort((a, b) => a.order - b.order)
    .map((s) => ({ label: s.label, unit: s.unit, lines: [...s.lines].map(([label, points]) => ({ label, points: [...points].map(([date, value]) => ({ date, value })) })) }))
    .filter((s) => s.lines.some((l) => l.points.length > 1));
}
