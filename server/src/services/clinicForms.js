// A02.9 Forms & consent: the clinic's intake and consent forms, and patients filling them in for a booking.
// A form is for one specialty (or all) and is due at a moment: before the first visit, at the first session (both
// once per patient, per version), or before procedures / every visit (once per booking). Only ready forms are due.
// Changing a ready form's content makes a new version; a filled-in copy keeps the text and version that was signed.
import crypto from 'node:crypto';
import { z } from 'zod';
import { FORM_STARTERS, SPECIALTIES } from '../catalog.js';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { localParts } from '../lib/zonedTime.js';
import { packFormStarter } from '../specialtyPacks.js';

export const TIMINGS = [
  { key: 'before_first_visit', label: 'Before first visit' },
  { key: 'first_session', label: 'First session' },
  { key: 'before_procedures', label: 'Before procedures' },
  { key: 'every_visit', label: 'Every visit' },
];
export const ONCE = ['before_first_visit', 'first_session'];
const ANSWER_TYPES = ['text', 'long', 'yesno', 'date'];
const SPECIALTY_LABEL = Object.fromEntries(SPECIALTIES.map((s) => [s.key, s.label]));
const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));

/** Gives forms made at clinic creation (key, title, version only) their starter content, once. */
export async function ensureStarterForms(clinicId) {
  const { rows } = await query('SELECT id, key FROM clinic_forms WHERE clinic_id = $1 AND NOT starter_applied', [clinicId]);
  for (const r of rows) {
    const s = FORM_STARTERS[r.key] ?? packFormStarter(r.key) ?? {};
    await query(
      `UPDATE clinic_forms SET kind = coalesce($2, kind), specialty = $3, timing = coalesce($4, timing), body = $5, questions = $6, starter_applied = true
        WHERE id = $1 AND NOT starter_applied`,
      [r.id, s.kind ?? null, s.specialty ?? null, s.timing ?? null, s.body ?? '', JSON.stringify(s.questions ?? [])],
    );
  }
}

const formJson = (f) => ({
  id: f.id, title: f.title, kind: f.kind, specialty: f.specialty, specialtyLabel: f.specialty ? SPECIALTY_LABEL[f.specialty] ?? f.specialty : 'All specialties',
  timing: f.timing, timingLabel: TIMINGS.find((t) => t.key === f.timing)?.label ?? f.timing, status: f.status, version: f.version,
  body: f.body, questions: f.questions ?? [],
});

export async function listForms(clinic) {
  await ensureStarterForms(clinic.id);
  const { rows } = await query(
    `SELECT * FROM clinic_forms WHERE clinic_id = $1 ORDER BY specialty IS NOT NULL, kind = 'consent', created_at, lower(title)`,
    [clinic.id],
  );
  return rows.map(formJson);
}

export async function getForm(clinic, id) {
  await ensureStarterForms(clinic.id);
  const f = isUuid(id) ? (await query('SELECT * FROM clinic_forms WHERE clinic_id = $1 AND id = $2', [clinic.id, id])).rows[0] : null;
  if (!f) throw new HttpError(404, 'NOT_FOUND', "That form doesn't exist.");
  return formJson(f);
}

/** One line for the setup overview, and whether the section counts as done (at least one ready form). */
export async function formsSummary(clinic) {
  const forms = await listForms(clinic);
  const ready = forms.filter((f) => f.status === 'ready').length;
  const drafts = forms.length - ready;
  return {
    done: ready > 0,
    detail: forms.length ? [`${ready} ready`, drafts && `${drafts} draft${drafts === 1 ? '' : 's'}`].filter(Boolean).join(' · ') : 'No forms yet',
  };
}

const formSchema = z.object({
  title: z.string().trim().min(1, 'Enter a name').max(80, 'Use at most 80 characters'),
  kind: z.enum(['intake', 'consent'], { error: 'Choose the type' }),
  specialty: z.string().nullable().default(null),
  timing: z.enum(TIMINGS.map((t) => t.key), { error: 'Choose when patients fill it' }),
  body: z.string().max(6000, 'Use at most 6,000 characters').default(''),
  questions: z.array(z.object({
    label: z.string().trim().min(1, 'Write the question').max(160, 'Use at most 160 characters'),
    type: z.enum(ANSWER_TYPES, { error: 'Choose the answer type' }),
    required: z.boolean().default(false),
  })).max(40, 'Use at most 40 questions').default([]),
  status: z.enum(['draft', 'ready'], { error: 'Choose the status' }),
});

async function checkForm(clinic, body, id = null) {
  const v = parse(formSchema, body);
  v.body = v.body.trim();
  const fields = {};
  if (v.specialty && !clinic.specialties.includes(v.specialty)) fields.specialty = 'Choose one of the clinic’s specialties';
  // A consent form is its text; an intake form is its questions. The other part is dropped.
  if (v.kind === 'consent') v.questions = [];
  else v.body = '';
  if (v.status === 'ready' && v.kind === 'consent' && !v.body) fields.body = 'Write the consent text before marking it ready';
  if (v.status === 'ready' && v.kind === 'intake' && !v.questions.length) fields.questions = 'Add at least one question before marking it ready';
  if ((await query('SELECT 1 FROM clinic_forms WHERE clinic_id = $1 AND lower(title) = lower($2) AND ($3::uuid IS NULL OR id <> $3)', [clinic.id, v.title, id])).rows.length) {
    fields.title = 'There is already a form with this name';
  }
  if (Object.keys(fields).length) throw validationError(fields);
  return v;
}

const logChange = (t, { clinic, user, ip, changed }) =>
  audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic.updated', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { section: 'Forms and consent', changed } }, t);

export async function addForm({ clinic, user, ip }, body) {
  const v = await checkForm(clinic, body);
  const id = await tx(async (t) => {
    const { rows: [f] } = await t.query(
      `INSERT INTO clinic_forms (clinic_id, key, title, version, kind, specialty, timing, status, body, questions, needs_review, starter_applied)
       VALUES ($1, $2, $3, 'v1', $4, $5, $6, $7, $8, $9, false, true) RETURNING id`,
      [clinic.id, `custom_${crypto.randomBytes(5).toString('hex')}`, v.title, v.kind, v.specialty, v.timing, v.status, v.body, JSON.stringify(v.questions)],
    );
    await logChange(t, { clinic, user, ip, changed: `${v.title} added` });
    return f.id;
  });
  return { form: await getForm(clinic, id) };
}

const FIELD_LABELS = [['title', 'Name'], ['kind', 'Type'], ['specialty', 'Specialty'], ['timing', 'When'], ['body', 'Consent text'], ['questions', 'Questions'], ['status', 'Status']];
const CONTENT = ['title', 'kind', 'body', 'questions'];
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export async function updateForm({ clinic, user, ip }, id, body) {
  const before = await getForm(clinic, id);
  const v = await checkForm(clinic, body, id);
  const changed = FIELD_LABELS.filter(([k]) => !same(before[k], v[k])).map(([, label]) => label);
  if (!changed.length) return { changed, form: before };
  const contentChanged = CONTENT.some((k) => !same(before[k], v[k]));
  // A new version once patients can have it: while it is ready, or when someone filled it in before it went back to draft.
  const used = before.status === 'ready' || (contentChanged && (await query(
    'SELECT 1 FROM patient_form_responses r JOIN clinic_forms f ON f.id = $1 AND f.key = r.form_key AND f.version = r.version WHERE r.clinic_id = $2 LIMIT 1', [id, clinic.id],
  )).rowCount > 0);
  const version = used && contentChanged ? `v${(Number(before.version.replace(/\D/g, '')) || 1) + 1}` : before.version;
  await tx(async (t) => {
    await t.query(
      `UPDATE clinic_forms SET title = $3, kind = $4, specialty = $5, timing = $6, status = $7, body = $8, questions = $9, version = $10,
              needs_review = false, updated_at = now() WHERE clinic_id = $1 AND id = $2`,
      [clinic.id, id, v.title, v.kind, v.specialty, v.timing, v.status, v.body, JSON.stringify(v.questions), version],
    );
    await logChange(t, { clinic, user, ip, changed: `${v.title}: ${changed.join(', ').toLowerCase()}${version !== before.version ? ` (now ${version})` : ''}` });
  });
  return { changed, form: await getForm(clinic, id) };
}

export async function deleteForm({ clinic, user, ip }, id) {
  const f = await getForm(clinic, id);
  await tx(async (t) => {
    await t.query('DELETE FROM clinic_forms WHERE id = $1', [id]);
    await logChange(t, { clinic, user, ip, changed: `${f.title} removed` });
  });
}

// ---------------------------------------------------------------- patients filling them in
/** The ready forms still to fill for these bookings: Map(appointmentId → [{ id, title, kind }]). */
export async function formsDueFor(appointmentIds) {
  const due = new Map(appointmentIds.map((id) => [id, []]));
  if (!appointmentIds.length) return due;
  const { rows } = await query(
    `SELECT a.id AS appointment_id, f.id, f.title, f.kind
       FROM appointments a
       JOIN clinic_forms f ON f.clinic_id = a.clinic_id AND f.status = 'ready'
        AND (f.specialty IS NULL OR f.specialty IN (SELECT s.specialty FROM clinic_services s WHERE s.id = a.service_id OR s.id = ANY(a.extra_service_ids)))
      WHERE a.id = ANY($1) AND a.patient_id IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM patient_form_responses r
           WHERE r.patient_id = a.patient_id AND r.clinic_id = a.clinic_id AND r.form_key = f.key
             AND CASE WHEN f.timing = ANY($2) THEN r.version = f.version ELSE r.appointment_id = a.id END)
      ORDER BY f.kind = 'consent', f.specialty IS NOT NULL, f.created_at`,
    [appointmentIds, ONCE],
  );
  for (const r of rows) due.get(r.appointment_id).push({ id: r.id, title: r.title, kind: r.kind });
  return due;
}

/** The patient's booking and one form due for it. */
async function bookingForm(account, bookingId, formId) {
  const a = isUuid(bookingId)
    ? (await query(
      `SELECT a.*, c.display_name AS clinic_name, c.slug, p.name AS patient FROM appointments a JOIN clinics c ON c.id = a.clinic_id
         LEFT JOIN patients p ON p.id = a.patient_id WHERE a.id = $1 AND a.account_id = $2`,
      [bookingId, account.id],
    )).rows[0]
    : null;
  // Also in the waiting room: a form can be filled in on the phone until the visit is over.
  if (!a || !['confirmed', 'arrived', 'in_treatment'].includes(a.status)) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that booking.');
  const due = (await formsDueFor([a.id])).get(a.id);
  const f = isUuid(formId) ? (await query('SELECT * FROM clinic_forms WHERE id = $1 AND clinic_id = $2', [formId, a.clinic_id])).rows[0] : null;
  if (!f || f.status !== 'ready') throw new HttpError(404, 'NOT_FOUND', 'That form isn’t available any more.');
  return { a, f, done: !due.some((d) => d.id === f.id), remaining: due };
}

export async function formToFill(account, bookingId, formId) {
  const { a, f, done } = await bookingForm(account, bookingId, formId);
  return {
    form: { id: f.id, title: f.title, kind: f.kind, version: f.version, body: f.body, questions: f.questions },
    booking: { id: a.id, ref: a.ref, clinic: a.clinic_name, patient: a.patient },
    done,
  };
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The answers to a form, checked: { answers, signedName } or a 422 with answers.N / agree / signedName. */
export function checkAnswers(f, body) {
  const given = Array.isArray(body?.answers) ? body.answers : [];
  const fields = {};
  const answers = (f.questions ?? []).map((q, i) => {
    let ans = given[i] == null ? '' : String(given[i]).trim();
    if (ans.length > 2000) fields[`answers.${i}`] = 'Use at most 2,000 characters';
    if (q.type === 'yesno' && ans && !['yes', 'no'].includes(ans)) fields[`answers.${i}`] = 'Choose yes or no';
    if (q.type === 'date' && ans && !DATE.test(ans)) fields[`answers.${i}`] = 'Enter a date';
    if (q.required && !ans) fields[`answers.${i}`] = q.type === 'yesno' ? 'Choose yes or no' : 'Answer this question';
    if (q.type !== 'long') ans = ans.replace(/\s+/g, ' ');
    return { label: q.label, type: q.type, answer: ans };
  });
  const signedName = String(body?.signedName ?? '').trim().replace(/\s+/g, ' ');
  if (f.kind === 'consent') {
    if (body?.agree !== true) fields.agree = 'Tick to agree';
    if (signedName.length < 2) fields.signedName = 'Type your full name to sign';
    else if (signedName.length > 80) fields.signedName = 'Use at most 80 characters';
  }
  if (Object.keys(fields).length) throw validationError(fields);
  return { answers, signedName };
}

/** A filled-in form as it was signed, for staff and for the patient. */
export async function signedFormJson(id, clause, params) {
  const f = isUuid(id) && (await query(
    `SELECT r.*, c.display_name AS clinic, c.timezone, p.name AS patient, u.name AS captured FROM patient_form_responses r
       JOIN patients p ON p.id = r.patient_id JOIN clinics c ON c.id = r.clinic_id LEFT JOIN clinic_users u ON u.id = r.captured_by
      WHERE r.id = $1 AND ${clause}`,
    [id, ...params],
  )).rows[0];
  if (!f) throw new HttpError(404, 'NOT_FOUND', 'That form couldn’t be found.');
  const at = localParts(f.signed_at, f.timezone || 'UTC');
  return {
    title: f.title, version: f.version, clinic: f.clinic, patient: f.patient, body: f.body, answers: f.answers ?? [],
    signedName: f.signed_name, date: at.date, time: at.time, capturedBy: f.captured ?? null,
  };
}

export async function submitForm(account, bookingId, formId, body) {
  const { a, f, done, remaining } = await bookingForm(account, bookingId, formId);
  if (done) throw new HttpError(409, 'ALREADY_DONE', 'This form is already filled in.');
  const { answers, signedName } = checkAnswers(f, body);
  await query(
    `INSERT INTO patient_form_responses (clinic_id, patient_id, appointment_id, form_id, form_key, title, version, kind, body, answers, signed_name, signed_by_account)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [a.clinic_id, a.patient_id, a.id, f.id, f.key, f.title, f.version, f.kind, f.body, JSON.stringify(answers), f.kind === 'consent' ? signedName : null, account.id],
  );
  return { remaining: remaining.filter((d) => d.id !== f.id) };
}
