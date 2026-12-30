// Front desk lists through the API: the Appointments page (dates, filters, search, pages, "Not closed", what "own only"
// sees, the CSV rows and their audit entry), the Patients page's new filters and email search, merging duplicate
// patients (everything moves, what is refused), and telling patients that a practitioner is running late.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, makeBookable, removePatients, signInPatient } from '../support/portal.js';
import { MOVED, SPECIAL } from '../../server/src/lib/patientLinks.js';

freshApiServerPerFile();
// Several real 2-step codes in one test, each used once: more than the usual minute.
test.describe.configure({ timeout: 120_000 });

const C = { name: 'QA Lists Dental', slug: 'qa-e2e-desk-lists', ownerEmail: 'qa-lists-owner@example.test' };
const OTHER = { name: 'QA Lists Other', slug: 'qa-e2e-desk-lists-2', ownerEmail: 'qa-lists-other@example.test' };
const MOBILES = ['+91 98450 81001', '+91 98450 81002'];
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let c;
let svc;

const TZ = 'Asia/Kolkata';
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
});
test.beforeEach(async () => {
  await removeClinics([C.slug, OTHER.slug]);
  await removePatients(MOBILES);
  await q('DELETE FROM patients WHERE clinic_id IS NULL AND account_id IS NULL');
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  svc = await makeBookable(c);
});
test.afterAll(async () => {
  await removeClinics([C.slug, OTHER.slug]);
  await removePatients(MOBILES);
});

async function owner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}
async function reception(newClient, desk) {
  const res = await desk.post(at('/staff'), { name: 'Anita R', email: 'qa-lists-anita@example.test', role: 'reception', mobile: '+91 98450 22223', mobileCountry: 'IN' });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, res.json.staff.id, 'Front-Desk-2026');
  expect((await client.post(at('/auth/login'), { email: 'qa-lists-anita@example.test', password: 'Front-Desk-2026' })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, res.json.staff.id) })).status).toBe(200);
  return { client, id: res.json.staff.id };
}
const may = (settings) => q(`UPDATE clinic_roles SET settings = coalesce(settings, '{}'::jsonb) || $2::jsonb WHERE clinic_id = $1 AND key = 'reception'`, [c.clinicId, JSON.stringify(settings)]);

const ok = (res, status = 200) => {
  expect(res.status, JSON.stringify(res.json)).toBe(status);
  return res.json;
};
let nextMobile = 0; // each patient needs a number of their own
async function register(client, body) {
  const mobile = body.mobile ?? `98450 84${String((nextMobile += 1)).padStart(3, '0')}`;
  return ok(await client.post(at('/patients'), { dateOfBirth: '1990-04-12', gender: 'Female', mobile, email: body.guardianId ? '' : `p${mobile.replace(/\D/g, '')}@example.test`, notDuplicate: true, ...body }), 201).patient;
}
/** An appointment put straight in the database, at a clinic time on a day. */
async function visit(patientId, date, time, { status = 'confirmed', practitioner = c.ownerId, source = 'desk', reason = null } = {}) {
  return one(
    `INSERT INTO appointments (clinic_id, patient_id, service_id, practitioner_id, starts_at, ends_at, busy_until, status, confirmed_at, source, overlap_ok, cancel_reason)
     SELECT $1, $2, $3, $4, s, s + interval '30 minutes', s + interval '30 minutes', $6, now(), $7, true, $8 FROM (SELECT ($5::timestamp AT TIME ZONE '${TZ}') AS s) x RETURNING id, ref`,
    [c.clinicId, patientId, svc.plain.id, practitioner, `${date} ${time}`, status, source, reason],
  );
}
const list = async (client, qs = '') => ok(await client.get(at(`/appointments${qs}`)));
const refs = (r) => r.appointments.map((a) => a.ref);

test('the appointments list: dates, filters, search, pages, not closed, and marking a past one no-show', async ({ newClient }) => {
  const desk = await owner(newClient);
  const t = today();
  const priya = await register(desk, { name: 'Priya Sharma', mobile: '98450 82001' });
  const ravi = await register(desk, { name: 'Ravi Kumar', mobile: '98450 82002' });
  const now = await visit(priya.id, t, '00:05', { status: 'completed' });
  const late = await visit(ravi.id, t, '23:50', { source: 'online' });
  const tomorrow = await visit(priya.id, addDays(t, 1), '10:00');
  const week = await visit(priya.id, addDays(t, 6), '10:00');
  const after = await visit(priya.id, addDays(t, 7), '10:00');
  const missed = await visit(ravi.id, addDays(t, -2), '10:00');
  const left = await visit(priya.id, addDays(t, -3), '10:00', { status: 'in_treatment', source: 'walk_in' });
  const old = await visit(priya.id, addDays(t, -40), '10:00', { status: 'arrived' });
  await visit(priya.id, addDays(t, -4), '10:00', { status: 'cancelled', reason: 'Rescheduled' });
  const cancelled = await visit(priya.id, addDays(t, -5), '10:00', { status: 'cancelled', reason: 'Patient asked' });

  const first = await list(desk);
  expect(first).toMatchObject({ range: 'today', from: t, to: t, total: 2, page: 1, pages: 1, pageSize: 25, notClosed: 3, canExport: true });
  expect(refs(first)).toEqual([now.ref, late.ref]);
  expect(first.appointments[1]).toMatchObject({ time: '23:50', date: t, status: 'confirmed', source: 'online', patient: { name: 'Ravi Kumar', mobile: '+91 98450 82002' }, practitioner: 'Dr. QA Owner' });
  expect(first.practitioners).toEqual([{ id: c.ownerId, name: 'Dr. QA Owner' }]);
  expect(refs(await list(desk, '?range=tomorrow'))).toEqual([tomorrow.ref]);
  expect(refs(await list(desk, '?range=next7'))).toEqual([now.ref, late.ref, tomorrow.ref, week.ref]);
  // Past days: newest first; the old time of a moved booking isn't there.
  expect(refs(await list(desk, '?range=past30'))).toEqual([missed.ref, left.ref, cancelled.ref]);
  expect(refs(await list(desk, '?range=open'))).toEqual([missed.ref, left.ref, old.ref]);
  expect(refs(await list(desk, `?range=custom&from=${addDays(t, 7)}&to=${addDays(t, 1)}`))).toEqual([tomorrow.ref, week.ref, after.ref]);
  expect(await list(desk, '?range=custom&from=2026-02-31&to=nonsense')).toMatchObject({ range: 'custom', from: t, to: t });
  expect(await list(desk, '?range=rubbish')).toMatchObject({ range: 'today' });
  expect(await list(desk, '?range=any')).toMatchObject({ total: 9 });

  expect(refs(await list(desk, '?range=past30&status=confirmed'))).toEqual([missed.ref]);
  expect(refs(await list(desk, '?range=past30&source=walk_in'))).toEqual([left.ref]);
  expect((await list(desk, `?range=any&practitioner=${c.clinicId}`)).total).toBe(0);
  for (const [text, want] of [['ravi', 2], ['82002', 2], ['+91 98450 82002', 2], [ravi.patientNo.toLowerCase(), 2], [missed.ref.toLowerCase(), 1], ['%', 9], ['100%', 0]]) {
    expect((await list(desk, `?range=any&q=${encodeURIComponent(text)}`)).total, text).toBe(want);
  }

  // A past appointment never closed: the desk marks it no-show from the list, and it leaves "Not closed".
  const open = (await list(desk, '?range=open')).appointments[0];
  expect(open.actions).toContain('no_show');
  ok(await desk.post(at(`/appointments/${open.id}/status`), { action: 'no_show' }));
  expect(await list(desk, '?range=open')).toMatchObject({ total: 2, notClosed: 2 });

  // 25 a page, in one order across pages; a page past the end gives the last. Printing takes the whole list.
  for (let i = 0; i < 28; i += 1) await visit(priya.id, addDays(t, 20), `09:${String(i).padStart(2, '0')}`);
  const day = `?range=custom&from=${addDays(t, 20)}&to=${addDays(t, 20)}`;
  const one25 = await list(desk, day);
  expect(one25).toMatchObject({ total: 28, pages: 2 });
  expect(one25.appointments).toHaveLength(25);
  const two = await list(desk, `${day}&page=9`);
  expect(two).toMatchObject({ page: 2 });
  expect(two.appointments.map((a) => a.time)).toEqual(['09:25', '09:26', '09:27']);
  expect((await list(desk, `${day}&all=1`)).appointments).toHaveLength(28);
});

test('the appointments list follows the role, and the download is for those who see everyone’s, logged', async ({ newClient }) => {
  const desk = await owner(newClient);
  const { client: anita, id: anitaId } = await reception(newClient, desk);
  const t = today();
  const priya = await register(desk, { name: 'Priya Sharma', mobile: '98450 82001' });
  const mine = await visit(priya.id, t, '10:00', { practitioner: anitaId });
  const theirs = await visit(priya.id, t, '11:00');

  expect((await list(anita)).total).toBe(2);
  const out = ok(await anita.post(at('/appointments/export'), { range: 'today', status: 'confirmed' }));
  expect(refs(out)).toEqual([mine.ref, theirs.ref]);
  const log = await one(`SELECT * FROM audit_log WHERE clinic_id = $1 AND action = 'appointment.exported'`, [c.clinicId]);
  expect(log).toMatchObject({ actor_id: anitaId, meta: { rows: 2, from: t, to: t } });
  const trail = ok(await desk.get(at('/audit?period=today&area=appointments'))).rows.find((r) => r.action === 'appointment.exported');
  expect(trail).toMatchObject({ label: 'Appointments list downloaded', change: expect.stringMatching(/^2 rows · /) });

  // "Own only": theirs alone, whatever is asked for; no download.
  await may({ 'calendar.view': 'own', 'patients.view': 'none' });
  const own = await list(anita, `?practitioner=${c.ownerId}`);
  expect(own).toMatchObject({ total: 0, canExport: false });
  const seen = await list(anita);
  expect(refs(seen)).toEqual([mine.ref]);
  // Without patient records: no mobile numbers, and none found by one.
  expect(seen.appointments[0].patient.mobile).toBe('');
  expect((await list(anita, '?q=82001')).total).toBe(0);
  expect((await anita.post(at('/appointments/export'), {})).status).toBe(403);
  await may({ 'calendar.view': 'none' });
  expect((await anita.get(at('/appointments'))).status).toBe(403);
  expect((await (await newClient()).get(at('/appointments'))).status).toBe(401);
});

test('patients: found by email; owing, not seen for 6 months and follow-up due, each counted', async ({ newClient }) => {
  const desk = await owner(newClient);
  const { client: anita } = await reception(newClient, desk);
  const t = today();
  const owes = await register(desk, { name: 'Owes Money', email: 'accounts@owes.test' });
  const gone = await register(desk, { name: 'Long Gone', email: 'long.gone@mail.test' });
  const back = await register(desk, { name: 'Coming Back' });
  const recent = await register(desk, { name: 'Seen Lately' });
  const due = await register(desk, { name: 'Follow Up' });
  await visit(gone.id, addDays(t, -220), '10:00', { status: 'completed' });
  await visit(back.id, addDays(t, -220), '10:00', { status: 'completed' });
  await visit(back.id, addDays(t, 5), '10:00');
  await visit(recent.id, addDays(t, -220), '10:00', { status: 'completed' });
  await visit(recent.id, addDays(t, -20), '10:00', { status: 'completed' });
  await q(`INSERT INTO invoices (clinic_id, patient_id, number, status, total, paid) VALUES ($1, $2, 'T-1', 'issued', 500, 200), ($1, $3, 'T-2', 'issued', 500, 500)`, [c.clinicId, owes.id, recent.id]);
  await q(`INSERT INTO patient_recalls (clinic_id, patient_id, label, remind_on, status) VALUES ($1, $2, 'Check-up', $4, 'due'), ($1, $3, 'Later', $5, 'due')`, [c.clinicId, due.id, recent.id, t, addDays(t, 9)]);

  const show = async (client, qs) => ok(await client.get(at(`/patients?${qs}`)));
  const names = (r) => r.patients.map((p) => p.name);
  const all = await show(desk, 'show=owing');
  expect(all.counts).toEqual({ all: 5, booked: 1, new: 5, alerts: 0, owing: 1, lapsed: 1, followup: 1 });
  expect(names(all)).toEqual(['Owes Money']);
  expect(names(await show(desk, 'show=lapsed'))).toEqual(['Long Gone']);
  expect(names(await show(desk, 'show=followup'))).toEqual(['Follow Up']);
  // By email: its start, or any part once there is an @.
  expect(names(await show(desk, 'q=long.g'))).toEqual(['Long Gone']);
  expect(names(await show(desk, 'q=%40owes.test'))).toEqual(['Owes Money']);
  expect(names(await show(desk, 'q=mail.test'))).toEqual([]);
  expect(ok(await desk.get(at('/patients/search?q=accounts%40'))).patients.map((p) => p.name)).toEqual(['Owes Money']);

  // Who owes money is for those who may see invoices.
  await may({ 'billing.invoices': 'none' });
  const without = await show(anita, 'show=owing');
  expect(without).toMatchObject({ show: 'all', total: 5 });
  expect(without.counts).not.toHaveProperty('owing');
});

test('merging handles every table that points at a patient', async () => {
  const rows = await q(
    `SELECT con.conrelid::regclass::text AS table, att.attname AS column FROM pg_constraint con
       JOIN unnest(con.conkey) AS k(n) ON true JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = k.n
      WHERE con.contype = 'f' AND con.confrelid = 'patients'::regclass`,
  );
  const inDb = rows.map((r) => `${r.table}.${r.column}`).sort();
  const handled = [...MOVED, ...SPECIAL].map(([t, col]) => `${t}.${col}`).sort();
  expect(handled, 'add a new column that references patients(id) to server/src/lib/patientLinks.js').toEqual(inDb);
  // And no patient_id without a foreign key, which would be left behind without anyone noticing.
  const loose = (await q(`SELECT table_name || '.' || column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND column_name IN ('patient_id', 'guardian_id')`)).map((r) => r.c);
  expect(loose.filter((x) => !handled.includes(x))).toEqual([]);
});

test('merge two records of one patient: side by side first, then everything moves and the duplicate leads to the kept one', async ({ newClient }) => {
  const desk = await owner(newClient);
  const t = today();
  const keep = await register(desk, { name: 'Priya Sharma', mobile: '98450 82001', alerts: [{ kind: 'allergy', text: 'Penicillin' }] });
  const dup = await register(desk, {
    name: 'Priya S', mobile: '98450 82009', email: 'priya@example.test', address: '12 Lake Road', dateOfBirth: '1990-12-04',
    alerts: [{ kind: 'allergy', text: 'penicillin ' }, { kind: 'condition', text: 'Diabetic' }],
  });
  const child = await register(desk, { name: 'Aarav Sharma', dateOfBirth: addDays(t, -9 * 365), gender: 'Male', mobile: '', guardianId: dup.id, relation: 'child' });
  const v1 = await visit(keep.id, addDays(t, -10), '10:00', { status: 'completed' });
  const v2 = await visit(dup.id, addDays(t, -5), '10:00', { status: 'completed' });
  const next = await visit(dup.id, addDays(t, 5), '10:00');
  const vals = [c.clinicId, dup.id];
  await q(`INSERT INTO visits (clinic_id, appointment_id, patient_id) VALUES ($1, $3, $2)`, [...vals, v2.id]);
  await q(`INSERT INTO invoices (clinic_id, patient_id, number, status, total) VALUES ($1, $2, 'T-9', 'issued', 700)`, vals);
  await q(`INSERT INTO patient_recalls (clinic_id, patient_id, label, remind_on, status) VALUES ($1, $2, 'Check-up', $3, 'due')`, [...vals, t]);
  await q(`INSERT INTO patient_form_responses (clinic_id, patient_id, form_key, title, version, kind) VALUES ($1, $2, 'intake', 'Intake', 'v1', 'form')`, vals);
  // Both wait for the same thing: once is enough. The duplicate also waits for another service.
  await q(`INSERT INTO waitlist_entries (clinic_id, patient_id, service_id) VALUES ($1, $2, $4), ($1, $3, $4), ($1, $3, $5)`, [c.clinicId, keep.id, dup.id, svc.plain.id, svc.withDeposit.id]);

  const side = ok(await desk.get(at(`/patients/${keep.id}/merge?other=${dup.id}`)));
  expect(side).toMatchObject({ refused: null, mustKeep: null, dobDiffers: true });
  expect(side.patients).toEqual([
    expect.objectContaining({ id: keep.id, name: 'Priya Sharma', dateOfBirth: '1990-04-12', mobile: '+91 98450 82001', visits: 1, invoices: 0, documents: 0 }),
    expect.objectContaining({ id: dup.id, name: 'Priya S', dateOfBirth: '1990-12-04', visits: 2, invoices: 1, documents: 0 }),
  ]);

  const go = (body) => desk.post(at(`/patients/${dup.id}/merge`), { otherId: keep.id, ...body });
  expect((await go({})).json.error.fields).toHaveProperty('keepId');
  expect((await go({ keepId: c.ownerId })).json.error.fields).toHaveProperty('keepId');
  expect((await go({ keepId: keep.id })).json.error.fields.dobConfirmed).toMatch(/dates of birth differ/);
  expect(await one('SELECT patient_id FROM appointments WHERE id = $1', [v2.id])).toEqual({ patient_id: dup.id }); // nothing moved yet
  const done = ok(await go({ keepId: keep.id, dobConfirmed: true }));
  expect(done.removed).toEqual({ id: dup.id, name: 'Priya S', patientNo: dup.patientNo });
  expect(done.moved).toContain('2 appointments, 1 invoice');
  // The kept details stay; only the empty ones are filled.
  expect(done.patient).toMatchObject({ id: keep.id, name: 'Priya Sharma', dateOfBirth: '1990-04-12', mobile: '+91 98450 82001', email: 'p9845082001@example.test', address: '12 Lake Road', hasAccount: true });
  expect(done.filled).toEqual(['Address']);
  // The duplicate's own sign-in, never used, is closed.
  expect(await one(`SELECT 1 FROM patient_accounts WHERE email = 'priya@example.test'`)).toBeUndefined();
  expect(done.patient.alerts.map((a) => a.label)).toEqual(['Allergy: Penicillin', 'Condition: Diabetic']);

  const rec = ok(await desk.get(at(`/patients/${keep.id}`)));
  expect(rec.appointments.map((a) => a.ref)).toEqual([next.ref, v2.ref, v1.ref]);
  expect(rec.billing.due).toBe(700);
  expect(rec.family).toEqual([expect.objectContaining({ id: child.id, label: 'child' })]);
  expect((await q(`SELECT service_id FROM waitlist_entries WHERE patient_id = $1 AND status = 'waiting'`, [keep.id])).map((r) => r.service_id).sort()).toEqual([svc.plain.id, svc.withDeposit.id].sort());
  for (const [table, col] of [...MOVED, ...SPECIAL]) {
    expect(await q(`SELECT 1 FROM ${table} WHERE ${col} = $1`, [dup.id]), `${table}.${col}`).toEqual([]);
  }
  expect(await one('SELECT merged_into, removed_at IS NOT NULL AS removed, name FROM patients WHERE id = $1', [dup.id])).toEqual({ merged_into: keep.id, removed: true, name: 'Priya S' });

  // Gone from the lists; an old link says where it went. A duplicate of the duplicate still leads to the last one kept.
  expect(ok(await desk.get(at('/patients?q=priya'))).patients.map((p) => p.id)).toEqual([keep.id]);
  expect((await desk.get(at(`/patients/${dup.id}`))).json.error).toMatchObject({ code: 'MERGED', mergedInto: keep.id });
  expect((await go({ keepId: keep.id, dobConfirmed: true })).status).toBe(404);
  const last = await register(desk, { name: 'Priya Sharma K', mobile: '98450 82010' });
  ok(await desk.post(at(`/patients/${last.id}/merge`), { otherId: keep.id, keepId: last.id }));
  expect((await desk.get(at(`/patients/${dup.id}`))).json.error).toMatchObject({ code: 'MERGED', mergedInto: last.id });

  const log = await one(`SELECT meta FROM audit_log WHERE action = 'patient.merged' AND target_id = $1`, [keep.id]);
  expect(log.meta).toMatchObject({ keptNo: keep.patientNo, removedNo: dup.patientNo, removedId: dup.id, dobDiffered: true, counts: { appointments: 2, invoices: 1, visits: 1, family: 1 } });
  // What was done on the duplicate still shows in the kept patient's activity.
  const activity = ok(await desk.get(at(`/audit?patient=${last.id}&period=today`))).rows;
  expect(activity.filter((r) => r.action === 'patient.registered')).toHaveLength(3);
  expect(activity.find((r) => r.action === 'patient.merged').label).toBe('Duplicate patient merged');
});

test('a merge is refused for relatives, two portal accounts and patients of another clinic; the portal account is the one kept', async ({ newClient }) => {
  const desk = await owner(newClient);
  const { client: anita } = await reception(newClient, desk);
  const priya = await register(desk, { name: 'Priya Sharma', mobile: '98450 82001' });
  const kid = await register(desk, { name: 'Aarav Sharma', dateOfBirth: addDays(today(), -9 * 365), gender: 'Male', mobile: '', guardianId: priya.id, relation: 'child' });
  const merge = (client, a, b, extra = {}) => client.post(at(`/patients/${a}/merge`), { otherId: b, keepId: a, dobConfirmed: true, ...extra });

  // Reception edits patients but doesn't manage the clinic.
  expect((await merge(anita, priya.id, kid.id)).status).toBe(403);
  expect((await anita.get(at(`/patients/${priya.id}/merge?other=${kid.id}`))).status).toBe(403);
  expect((await merge(desk, priya.id, priya.id)).json.error.fields).toHaveProperty('otherId');
  expect((await merge(desk, priya.id, 'nope')).status).toBe(422);

  for (const [a, b] of [[priya.id, kid.id], [kid.id, priya.id]]) {
    const no = await merge(desk, a, b);
    expect(no.status).toBe(409);
    expect(no.json.error.message).toMatch(/guardian of the other/);
  }
  expect(ok(await desk.get(at(`/patients/${priya.id}/merge?other=${kid.id}`))).refused).toMatch(/guardian of the other/);

  // Two people with portal accounts, both known to the clinic.
  const portal = [];
  for (const [i, m] of MOBILES.entries()) {
    await signInPatient(await newClient(), m);
    const acc = await one('SELECT id FROM patient_accounts WHERE mobile = $1', [m]);
    const p = await one(`INSERT INTO patients (account_id, relation, name, date_of_birth) VALUES ($1, 'self', $2, '1990-04-12') RETURNING id`, [acc.id, `Portal ${i}`]);
    await q('INSERT INTO clinic_patients (clinic_id, patient_id) VALUES ($1, $2)', [c.clinicId, p.id]);
    portal.push({ ...p, account: acc.id });
  }
  expect((await merge(desk, portal[0].id, portal[1].id)).json.error.message).toMatch(/Both have a patient portal account/);

  // One account: that record stays, whichever is asked for, and its owner then sees the moved visits.
  const next = await visit(priya.id, addDays(today(), 4), '10:00');
  expect(ok(await desk.get(at(`/patients/${priya.id}/merge?other=${portal[0].id}`)))).toMatchObject({ mustKeep: portal[0].id, refused: null, dobDiffers: false });
  expect((await merge(desk, priya.id, portal[0].id)).json.error.fields.keepId).toMatch(/must be the one kept/);
  const done = ok(await merge(desk, priya.id, portal[0].id, { keepId: portal[0].id }));
  // The account's own mobile stays theirs.
  expect(done.patient).toMatchObject({ id: portal[0].id, mobile: MOBILES[0], hasAccount: true });
  expect(await one('SELECT mobile FROM patients WHERE id = $1', [portal[0].id])).toEqual({ mobile: null });
  const phone = await newClient();
  await signInPatient(phone, MOBILES[0]);
  expect(JSON.stringify(ok(await phone.get(P('/bookings'))))).toContain(next.ref);

  // Also a patient of another clinic: not this clinic's to merge. Another clinic's patient isn't found at all.
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  const c2 = await clinicWithOwner(admin.ctx, OTHER).finally(() => admin.dispose());
  const extra = await register(desk, { name: 'Portal One', mobile: '98450 82055' });
  await q('INSERT INTO clinic_patients (clinic_id, patient_id) VALUES ($1, $2)', [c2.clinicId, portal[1].id]);
  expect((await merge(desk, portal[1].id, extra.id)).json.error).toMatchObject({ code: 'CANT_MERGE', message: expect.stringMatching(/used outside this clinic/) });
  const far = await one(`INSERT INTO patients (clinic_id, name) VALUES ($1, 'Far Away') RETURNING id`, [c2.clinicId]);
  await q('INSERT INTO clinic_patients (clinic_id, patient_id) VALUES ($1, $2)', [c2.clinicId, far.id]);
  expect((await merge(desk, extra.id, far.id)).status).toBe(404);
});

test('running late: who is still to come is told once, and who can’t be reached is listed', async ({ newClient }) => {
  const desk = await owner(newClient);
  const { client: anita, id: anitaId } = await reception(newClient, desk);
  const soon = async (p, from, status = 'confirmed', practitioner = c.ownerId) => one(
    `INSERT INTO appointments (clinic_id, patient_id, service_id, practitioner_id, starts_at, ends_at, busy_until, status, confirmed_at, overlap_ok)
     SELECT $1, $2, $3, $4, s, s + interval '20 minutes', s + interval '20 minutes', $6, now(), true FROM (SELECT date_trunc('minute', now()) + make_interval(mins => $5) AS s) x RETURNING id, ref`,
    [c.clinicId, p, svc.plain.id, practitioner, from, status],
  );
  test.skip(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: TZ }).format(new Date()) === '23', 'nobody can be still to come today in the last hour of the day');
  const prefs = { sms: true };
  const ravi = await register(desk, { name: 'Ravi Kumar', mobile: '98450 82002', prefs });
  const asha = await register(desk, { name: 'Asha Iyer', mobile: '98450 82003', prefs });
  const quiet = await register(desk, { name: 'No Contact', mobile: '98450 82004' });
  await q('UPDATE patients SET mobile = NULL WHERE id = $1', [quiet.id]);

  expect(ok(await desk.get(at('/running-late')))).toEqual({ on: true, minutes: [10, 15, 20, 30, 45, 60], practitioners: [] });
  await soon(ravi.id, -5); // should have come already
  await soon(asha.id, 5, 'arrived'); // here: the desk tells them
  expect((await desk.post(at('/running-late'), { practitionerId: c.ownerId, minutes: 15 })).json.error.code).toBe('NOBODY');
  const a1 = await soon(ravi.id, 10);
  await soon(quiet.id, 30);
  await soon(asha.id, 30, 'confirmed', anitaId);
  const form = ok(await desk.get(at('/running-late')));
  expect(form.practitioners.map((p) => [p.name, p.patients.map((x) => [x.name, x.noContact])])).toEqual([['Anita R', [['Asha Iyer', false]]], ['Dr. QA Owner', [['Ravi Kumar', false], ['No Contact', true]]]]);

  expect(Object.keys((await desk.post(at('/running-late'), { minutes: 12 })).json.error.fields).sort()).toEqual(['minutes', 'practitionerId']);
  const sent = ok(await desk.post(at('/running-late'), { practitionerId: c.ownerId, minutes: 15 }));
  expect(sent).toMatchObject({ practitioner: 'Dr. QA Owner', minutes: 15, told: 1, notReached: [{ name: 'No Contact', mobile: '' }] });
  const msgs = await q(`SELECT patient_id, body FROM message_log WHERE clinic_id = $1 AND template = 'running_late'`, [c.clinicId]);
  expect(msgs).toHaveLength(1);
  expect(msgs[0].patient_id).toBe(ravi.id);
  // Nothing is said about an urgent visit: there is none.
  expect(msgs[0].body).toMatch(/^Ravi, Dr\. QA Owner is running about 15 minutes late today\. Your \d\d:\d\d /);
  expect((await one(`SELECT meta FROM audit_log WHERE clinic_id = $1 AND action = 'appointment.running_late'`, [c.clinicId])).meta).toMatchObject({ minutes: 15, patients: 2, bookings: [a1.ref, expect.any(String)] });
  expect((await one('SELECT status FROM appointments WHERE id = $1', [a1.id])).status).toBe('confirmed');

  // Not the same again so soon; a longer delay, or another practitioner, is fine.
  expect((await desk.post(at('/running-late'), { practitionerId: c.ownerId, minutes: 15 })).json.error).toMatchObject({ code: 'JUST_SENT', message: expect.stringMatching(/less than 10 minutes ago/) });
  expect(ok(await desk.post(at('/running-late'), { practitionerId: c.ownerId, minutes: 30 })).told).toBe(1);
  expect(ok(await desk.post(at('/running-late'), { practitionerId: anitaId, minutes: 15 })).told).toBe(1);

  // "Own only" sees and tells their own patients; turned off in Messages, nothing goes out.
  await may({ 'appointments.manage': 'own' });
  expect(ok(await anita.get(at('/running-late'))).practitioners.map((p) => p.id)).toEqual([anitaId]);
  expect((await anita.post(at('/running-late'), { practitionerId: c.ownerId, minutes: 45 })).json.error.code).toBe('NOBODY');
  await may({ 'appointments.manage': 'none' });
  expect((await anita.post(at('/running-late'), { practitionerId: anitaId, minutes: 45 })).status).toBe(403);
  await q(`UPDATE clinics SET settings = jsonb_set(settings, '{messages}', '{"auto": {"running_late": {"on": false}}}') WHERE id = $1`, [c.clinicId]);
  expect(ok(await desk.get(at('/running-late'))).on).toBe(false);
  expect((await desk.post(at('/running-late'), { practitionerId: c.ownerId, minutes: 45 })).json.error.code).toBe('MESSAGE_OFF');
});
