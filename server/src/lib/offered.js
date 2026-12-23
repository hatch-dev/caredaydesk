// A regular service counts only while the clinic still offers its specialty. Removing a specialty (Clinic profile)
// leaves its services saved, so adding it back brings them back unchanged; until then patients, the desk and the
// setup checks don't see them. Emergency and "Others" bookings have no specialty tab and always count.

/** SQL: true when the service row (by its table alias) is still offered. */
export const OFFERED = (s = 'clinic_services') =>
  `(${s}.kind <> 'regular' OR EXISTS (SELECT 1 FROM clinics k WHERE k.id = ${s}.clinic_id AND ${s}.specialty = ANY(k.specialties)))`;
