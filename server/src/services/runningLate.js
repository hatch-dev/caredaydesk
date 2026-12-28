// Running late, from Today: the desk picks a practitioner and how many minutes, sees which of today's patients are still
// to come, and tells them with the "Running late" message (Messages). Patients already here are told by the desk. The
// booked times don't change. The same message can't go out twice within 10 minutes.
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { addDays, zonedInstant } from '../lib/zonedTime.js';
import { clinicNow } from './availability.js';
import { limitOf, manageScope, whenOf } from './desk.js';
import { messageSettings, queueMessage, recipientOf, sendForAppointment } from './messages.js';
import { tellPatient } from './notifyEvents.js';

export const LATE_MINUTES = [10, 15, 20, 30, 45, 60];
const AGAIN_AFTER = 10; // minutes before the same message can be sent again

/** Today's practitioners this person may message for: those with someone still to come. */
async function stillToCome(clinic, user, db = { query }) {
  const limit = await limitOf(user, manageScope(user));
  const tz = clinic.timezone || 'UTC';
  const { rows } = await db.query(
    `SELECT a.id, a.ref, a.starts_at, a.practitioner_id, a.patient_id, coalesce(p.name, 'Patient') AS patient, coalesce(a.service_label, s.name) AS service,
            coalesce(u.display_name, u.name) AS practitioner
       FROM appointments a JOIN clinic_services s ON s.id = a.service_id JOIN clinic_users u ON u.id = a.practitioner_id LEFT JOIN patients p ON p.id = a.patient_id
      WHERE a.clinic_id = $1 AND a.status = 'confirmed' AND a.starts_at > now() AND a.starts_at < $2 AND ($3::uuid[] IS NULL OR a.practitioner_id = ANY($3))
      ORDER BY a.starts_at, a.id`,
    [clinic.id, zonedInstant(addDays(clinicNow(clinic).date, 1), '00:00', tz), limit],
  );
  return rows;
}

const isOn = (clinic) => messageSettings(clinic).auto.running_late.on;

/** GET /running-late: who could be told, for each practitioner with patients still to come today. */
export async function runningLateForm(clinic, user) {
  const people = new Map();
  for (const a of await stillToCome(clinic, user)) {
    if (!people.has(a.practitioner_id)) people.set(a.practitioner_id, { id: a.practitioner_id, name: a.practitioner, patients: [] });
    const to = a.patient_id ? await recipientOf(clinic, a.patient_id) : null;
    people.get(a.practitioner_id).patients.push({ id: a.id, name: a.patient, time: whenOf(clinic, a.starts_at).time, service: a.service, noContact: !to?.mobile && !to?.email });
  }
  return { on: isOn(clinic), minutes: LATE_MINUTES, practitioners: [...people.values()].sort((x, y) => x.name.localeCompare(y.name)) };
}

/** POST /running-late { practitionerId, minutes }: tells them, and says who couldn't be reached. */
export async function sendRunningLate({ clinic, user, ip }, body) {
  manageScope(user);
  const minutes = Number(body?.minutes);
  const fields = {};
  if (!LATE_MINUTES.includes(minutes)) fields.minutes = 'Choose how many minutes';
  if (!body?.practitionerId) fields.practitionerId = 'Choose the practitioner';
  if (Object.keys(fields).length) throw validationError(fields);
  if (!isOn(clinic)) throw new HttpError(409, 'MESSAGE_OFF', 'The “Running late” message is turned off in Messages. Call the patients instead.');
  const list = await tx(async (t) => {
    // One at a time, so two people at the desk can't both send it.
    await t.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`running-late:${clinic.id}`]);
    const rows = (await stillToCome(clinic, user, t)).filter((a) => a.practitioner_id === body.practitionerId);
    if (!rows.length) throw new HttpError(409, 'NOBODY', 'No one is still to come today for that practitioner, so there is no one to tell.');
    const last = (await t.query(
      `SELECT ceil(extract(epoch FROM created_at + make_interval(mins => $4) - now()) / 60)::int AS wait FROM audit_log
        WHERE clinic_id = $1 AND action = 'appointment.running_late' AND created_at > now() - make_interval(mins => $4)
          AND target_id = $2 AND (meta->>'minutes')::int = $3 ORDER BY created_at DESC LIMIT 1`,
      [clinic.id, body.practitionerId, minutes, AGAIN_AFTER],
    )).rows[0];
    if (last) throw new HttpError(409, 'JUST_SENT', `The same message was sent less than ${AGAIN_AFTER} minutes ago. You can send it again in ${Math.max(1, last.wait)} min, or choose a different number of minutes.`);
    const ids = rows.map((a) => a.id);
    // An earlier one still waiting to be sent again would arrive after this one, with the wrong time.
    await t.query(`UPDATE message_queue SET status = 'skipped', updated_at = now() WHERE appointment_id = ANY($1) AND key = 'running_late' AND status = 'queued'`, [ids]);
    for (const a of rows) {
      a.newTime = whenOf(clinic, new Date(a.starts_at).getTime() + minutes * 60_000).time;
      await queueMessage(t, clinic.id, 'running_late', { appointmentId: a.id, vars: { minutes: String(minutes), new_time: a.newTime } });
      await tellPatient(t, a.id, 'late', { minutes, newTime: a.newTime });
    }
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: 'appointment.running_late', clinicId: clinic.id, targetType: 'clinic_user', targetId: body.practitionerId, ip,
      meta: { name: rows[0].practitioner, minutes, patients: rows.length, bookings: rows.map((a) => a.ref) },
    }, t);
    return rows;
  });
  let told = 0;
  const notReached = [];
  for (const a of list) {
    if ((await sendForAppointment(clinic, 'running_late', a.id)).sent.length) told++;
    else notReached.push({ id: a.id, name: a.patient, time: whenOf(clinic, a.starts_at).time, mobile: (a.patient_id && (await recipientOf(clinic, a.patient_id))?.mobile) || '' });
  }
  return { practitioner: list[0].practitioner, minutes, told, notReached };
}
