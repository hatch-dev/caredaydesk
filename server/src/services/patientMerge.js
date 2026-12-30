// Merging a duplicate patient into the record that is kept: everything that points at the duplicate moves to the kept
// patient in one transaction, their alerts are joined, empty details are filled in, and the duplicate stays in the
// database marked removed, pointing at the kept one (an old link leads there). It can't be undone, so it is for people
// who edit patients and manage the clinic. A patient's portal account always stays: that record is the one kept. Only an
// account the desk made and nobody has signed in to yet gives way to another account.
import crypto from 'node:crypto';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, validationError } from '../lib/http.js';
import { MOVED } from '../lib/patientLinks.js';
import { loadPatient, patientJson, requirePatientEdit } from './patients.js';
import { closeAccountAtDesk } from './patientAccount.js';
import { clinicToday } from './staff.js';

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id ?? ''));

export function requireMerge(user) {
  requirePatientEdit(user);
  if (user.support || user.permissions?.['setup.manage'] !== true) throw new HttpError(403, 'FORBIDDEN', 'Merging patients is for the owner and managers.');
}

/** The two records, or why they can't be compared. */
async function loadBoth(clinic, user, id, otherId, db) {
  if (!isUuid(otherId)) throw validationError({ otherId: 'Choose the other record' });
  if (String(otherId).toLowerCase() === String(id).toLowerCase()) throw validationError({ otherId: 'Choose a different record from this one' });
  return [await loadPatient(clinic, user, id, db), await loadPatient(clinic, user, otherId, db)];
}

/** 2: an account the patient uses; 1: one the desk made that nobody has signed in to yet; 0: none. */
const accountRank = (r) => (!r.has_account ? 0 : r.desk_managed ? 1 : 2);
/** The record that must be kept, for its account, or null when either may be. */
const mustKeep = (a, b) => (accountRank(a) === accountRank(b) ? null : accountRank(a) > accountRank(b) ? a : b);

/** Why these two can't be merged, in words, or null. */
async function refusal(clinic, a, b, db) {
  const ids = [a.id, b.id];
  if (accountRank(a) === 2 && accountRank(b) === 2) return 'Both have a patient portal account, so they can’t be merged.';
  const related = (await db.query(
    // Up the guardians of each: does one lead to the other?
    `WITH RECURSIVE up AS (
       SELECT id AS start, guardian_id AS id, 1 AS depth FROM patients WHERE id = ANY($1)
       UNION ALL SELECT up.start, p.guardian_id, up.depth + 1 FROM up JOIN patients p ON p.id = up.id WHERE up.depth < 10
     ) SELECT 1 FROM up WHERE id = ANY($1) AND id <> start LIMIT 1`,
    [ids],
  )).rowCount;
  if (related) return 'One is the guardian of the other. They are two people, so they can’t be merged.';
  const outside = (await db.query(
    `SELECT patient_id FROM clinic_patients WHERE patient_id = ANY($1) AND clinic_id <> $2
     UNION ALL SELECT patient_id FROM appointments WHERE patient_id = ANY($1) AND clinic_id <> $2 AND status <> 'released' LIMIT 1`,
    [ids, clinic.id],
  )).rows[0];
  if (outside) return `${(outside.patient_id === a.id ? a : b).name}’s record is also used outside this clinic, so it can’t be merged here.`;
  return null;
}

/** GET /patients/:id/merge?other=: the two side by side, which must be kept, or why they can't be merged. */
export async function mergePreview(clinic, user, id, otherId) {
  requireMerge(user);
  const db = { query };
  const [a, b] = await loadBoth(clinic, user, id, otherId, db);
  const today = clinicToday(clinic);
  const seesBilling = ['view', 'full'].includes(user.permissions?.['billing.invoices']);
  const counts = new Map((await query(
    `SELECT p.id,
            (SELECT count(*) FROM appointments x WHERE x.patient_id = p.id AND x.clinic_id = $2 AND x.status NOT IN ('held', 'released', 'cancelled'))::int AS visits,
            (SELECT max(x.starts_at) FROM appointments x WHERE x.patient_id = p.id AND x.clinic_id = $2 AND x.status IN ('completed', 'arrived', 'in_treatment')) AS last_visit,
            (SELECT count(*) FROM invoices x WHERE x.patient_id = p.id AND x.clinic_id = $2)::int AS invoices,
            (SELECT count(*) FROM patient_documents x WHERE x.patient_id = p.id AND x.clinic_id = $2 AND x.removed_at IS NULL)::int AS documents
       FROM patients p WHERE p.id = ANY($1)`,
    [[a.id, b.id], clinic.id],
  )).rows.map((r) => [r.id, r]));
  const side = (r) => {
    const p = patientJson(r, today);
    const n = counts.get(r.id);
    return {
      id: p.id, patientNo: p.patientNo, name: p.name, dateOfBirth: p.dateOfBirth, gender: p.gender, mobile: p.mobile, email: p.email, hasAccount: p.hasAccount,
      since: p.since, visits: n.visits, lastVisit: n.last_visit, invoices: seesBilling ? n.invoices : null, documents: n.documents,
    };
  };
  return {
    patients: [side(a), side(b)],
    refused: await refusal(clinic, a, b, db),
    mustKeep: mustKeep(a, b)?.id ?? null,
    dobDiffers: (a.dob ?? '') !== (b.dob ?? ''),
  };
}

const FILL = { date_of_birth: 'Date of birth', gender: 'Gender', address: 'Address', gov_id: 'Government ID', language: 'Language', emergency_contact: 'Emergency contact' };
const blank = (v) => v == null || String(v).trim() === '';

/** The kept record's empty details, filled from the removed one. Returns the labels of what was filled. */
async function fillDetails(t, keep, gone) {
  const set = {};
  const filled = [];
  for (const [k, label] of Object.entries(FILL)) {
    const v = k === 'date_of_birth' ? gone.dob : gone[k];
    if (blank(k === 'date_of_birth' ? keep.dob : keep[k]) && !blank(v)) { set[k] = v; filled.push(label); }
  }
  // Mobile and email: only when the kept patient has none at all (an account's own contact always wins).
  for (const [k, label] of [['mobile', 'Mobile'], ['email', 'Email']]) {
    const has = (await t.query(`SELECT coalesce(p.${k}, acc.${k}) AS v FROM patients p LEFT JOIN patient_accounts acc ON acc.id = p.account_id WHERE p.id = $1`, [keep.id])).rows[0].v;
    if (blank(has) && !blank(gone[`contact_${k}`])) { set[k] = gone[`contact_${k}`]; filled.push(label); }
  }
  if (!keep.account_id && !keep.guardian_id && gone.guardian_id) {
    set.guardian_id = gone.guardian_id;
    set.relation = gone.relation;
    filled.push('Guardian');
  }
  const keys = Object.keys(set);
  await t.query(`UPDATE patients SET ${keys.map((k, i) => `${k} = $${i + 2}, `).join('')}updated_at = now() WHERE id = $1`, [keep.id, ...keys.map((k) => set[k])]);
  return filled;
}

/** The clinic's alerts on both, without repeats; what the removed patient reported in a closed account is kept too. */
async function joinAlerts(t, clinic, keep, gone) {
  const today = clinicToday(clinic);
  const own = keep.alerts ?? [];
  const seen = new Set(patientJson(keep, today).alerts.map((a) => a.text.trim().toLowerCase()));
  const extra = [];
  for (const a of patientJson(gone, today).alerts) {
    const key = a.text.trim().toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    extra.push({ id: crypto.randomBytes(4).toString('hex'), kind: a.kind, text: a.text });
  }
  await t.query(
    `UPDATE clinic_patients k SET alerts = $3, created_at = least(k.created_at, g.created_at), registered_by = coalesce(k.registered_by, g.registered_by), updated_at = now()
       FROM clinic_patients g WHERE k.clinic_id = $1 AND k.patient_id = $2 AND g.clinic_id = $1 AND g.patient_id = $4`,
    [clinic.id, keep.id, JSON.stringify([...own, ...extra]), gone.id],
  );
  await t.query('DELETE FROM clinic_patients WHERE clinic_id = $1 AND patient_id = $2', [clinic.id, gone.id]);
  return extra.length;
}

/** POST /patients/:id/merge { otherId, keepId, dobConfirmed }: merges the other record and this one into keepId. */
export async function mergePatients({ clinic, user, ip }, id, body) {
  requireMerge(user);
  const otherId = body?.otherId;
  const done = await tx(async (t) => {
    // Both locked first (always in the same order), so nothing changes on them and they can't be merged twice at once.
    if (isUuid(id) && isUuid(otherId)) await t.query('SELECT 1 FROM patients WHERE id = ANY($1) ORDER BY id FOR UPDATE', [[id, otherId]]);
    const [a, b] = await loadBoth(clinic, user, id, otherId, t);
    const why = await refusal(clinic, a, b, t);
    if (why) throw new HttpError(409, 'CANT_MERGE', why);
    const keep = [a, b].find((p) => p.id === body?.keepId);
    if (!keep) throw validationError({ keepId: 'Choose which record to keep' });
    const gone = keep === a ? b : a;
    if (mustKeep(a, b) === gone) throw validationError({ keepId: `${gone.name} (${gone.patient_no}) has a patient portal account, so that record must be the one kept` });
    if ((a.dob ?? '') !== (b.dob ?? '') && body?.dobConfirmed !== true) throw validationError({ dobConfirmed: 'The dates of birth differ. Tick that they are the same person' });

    // Its password stops working; the kept record's account takes over.
    if (gone.has_account) await closeAccountAtDesk(t, gone.account_id, clinic.id);
    const said = [];
    const counts = {};
    const say = (n, words) => { if (n && words) said.push(`${n} ${words[n === 1 ? 0 : 1]}`); };
    // The portal shows an account's appointments: the moved ones join them.
    counts.appointments = (await t.query('UPDATE appointments SET patient_id = $2, account_id = coalesce($3, account_id), updated_at = now() WHERE patient_id = $1', [gone.id, keep.id, keep.account_id])).rowCount;
    say(counts.appointments, ['appointment', 'appointments']);
    await t.query(
      `UPDATE waitlist_entries g SET status = 'removed', updated_at = now() WHERE g.patient_id = $1 AND g.status = 'waiting'
          AND EXISTS (SELECT 1 FROM waitlist_entries k WHERE k.patient_id = $2 AND k.status = 'waiting' AND k.clinic_id = g.clinic_id AND k.service_id = g.service_id AND k.practitioner_id IS NOT DISTINCT FROM g.practitioner_id)`,
      [gone.id, keep.id],
    );
    counts.waitlist_entries = (await t.query('UPDATE waitlist_entries SET patient_id = $2, account_id = coalesce($3, account_id), updated_at = now() WHERE patient_id = $1', [gone.id, keep.id, keep.account_id])).rowCount;
    for (const [table, column, words] of MOVED) {
      counts[table] = (await t.query(`UPDATE ${table} SET ${column} = $2 WHERE ${column} = $1`, [gone.id, keep.id])).rowCount;
      say(counts[table], words);
    }
    counts.family = (await t.query('UPDATE patients SET guardian_id = $2, updated_at = now() WHERE guardian_id = $1', [gone.id, keep.id])).rowCount;
    say(counts.family, ['family member', 'family members']);
    await t.query('UPDATE patients SET merged_into = $2 WHERE merged_into = $1', [gone.id, keep.id]);

    const filled = await fillDetails(t, keep, gone);
    const alerts = await joinAlerts(t, clinic, keep, gone);
    say(alerts, ['alert', 'alerts']);
    await t.query('UPDATE patients SET removed_at = coalesce(removed_at, now()), merged_into = $2, merged_at = now(), updated_at = now() WHERE id = $1', [gone.id, keep.id]);
    const moved = said.join(', ');
    await audit({
      actorType: 'clinic_user', actorId: user.id, action: 'patient.merged', clinicId: clinic.id, targetType: 'patient', targetId: keep.id, ip,
      meta: {
        keptNo: keep.patient_no, removedNo: gone.patient_no, removedId: gone.id, removedName: gone.name, moved, filled,
        counts: Object.fromEntries(Object.entries(counts).filter(([, n]) => n)), ...((a.dob ?? '') !== (b.dob ?? '') ? { dobDiffered: true } : {}),
      },
    }, t);
    return { keep, gone, moved, filled };
  });
  return {
    patient: patientJson(await loadPatient(clinic, user, done.keep.id), clinicToday(clinic)),
    removed: { id: done.gone.id, name: done.gone.name, patientNo: done.gone.patient_no }, moved: done.moved, filled: done.filled,
  };
}
