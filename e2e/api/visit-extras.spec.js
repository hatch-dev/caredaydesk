// The visit, beyond the main path (V02–V07): medical history from the record, attachments on the visit, an addendum
// after signing, procedures a nurse records for the practitioner (with materials), intake forms a nurse fills,
// items added to or removed from a draft invoice, a manager's code for a discount above the limit, the POS approval
// code for card payments, and receipts by WhatsApp.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable } from '../support/portal.js';
import { startScanner, stopScanner } from '../support/scanner.js';

freshApiServerPerFile();

const C = { name: 'QA Visit Extras', slug: 'qa-e2e-visit-extras', ownerEmail: 'qa-vx-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n');
let adminSecret;
let c;
let svc;

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
  await startScanner();
});
test.beforeEach(async () => {
  await removeClinics([C.slug]);
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), adminSecret);
  try {
    c = await clinicWithOwner(admin.ctx, C);
  } finally {
    await admin.dispose();
  }
  svc = await makeBookable(c);
  await q(`UPDATE clinic_forms SET status = 'ready' WHERE clinic_id = $1`, [c.clinicId]);
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 10 WHERE clinic_id = $1', [c.clinicId]);
});
test.afterAll(async () => {
  await stopScanner();
  await removeClinics([C.slug]);
});

async function owner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}
let mobileNo = 40;
async function staff(newClient, ownerClient, role, email) {
  mobileNo += 1;
  const res = await ownerClient.post(at('/staff'), { name: `QA ${role}`, email, role, mobile: `+91 98450 410${mobileNo}`, mobileCountry: 'IN' });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, res.json.staff.id, 'Visit-Extra-2026');
  expect((await client.post(at('/auth/login'), { email, password: 'Visit-Extra-2026' })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, res.json.staff.id) })).status).toBe(200);
  return { client, secret, id: res.json.staff.id };
}
async function arrivedToday(desk, service, mobile = '98450 32001') {
  const p = await desk.post(at('/patients'), { firstName: 'Asha', lastName: 'Rao', dateOfBirth: '1988-02-03', gender: 'Female', mobile, email: 'asha@example.test' });
  expect(p.status, JSON.stringify(p.json)).toBe(201);
  const walk = await desk.post(at('/appointments'), { patientId: p.json.patient.id, serviceId: service.id, mode: 'walk_in' });
  expect(walk.status, JSON.stringify(walk.json)).toBe(201);
  return { id: walk.json.appointments[0].id, patientId: p.json.patient.id };
}
const upload = (client, patientId, fields) =>
  client.ctx.fetch(at(`/patients/${patientId}/documents`), {
    method: 'POST', failOnStatusCode: false, headers: { 'X-Requested-With': 'caredaydesk' },
    multipart: { ...fields, file: { name: 'xray_46.pdf', mimeType: 'application/pdf', buffer: PDF } },
  }).then(async (r) => ({ status: r.status(), json: await r.json().catch(() => null) }));

test('history from the record, attachments, autosaved drafts and an addendum after signing', async ({ newClient }) => {
  const doc = await owner(newClient);
  // An earlier signed visit with a history, and an alert on the record.
  const first = await arrivedToday(doc, svc.plain);
  const V1 = (path = '') => at(`/visits/${first.id}${path}`);
  expect((await doc.post(V1('/check-in'), { identityConfirmed: true })).status).toBe(200);
  expect((await doc.post(V1('/notes'), { complaint: 'Check-up', history: 'Asthma, uses an inhaler' })).status).toBe(200);
  expect((await doc.post(V1('/sign'), { items: [{ serviceId: svc.plain.id, done: false }] })).status).toBe(200);

  // Before signing there is nothing to add to: the notes are changed directly.
  const second = await doc.post(at('/appointments'), { patientId: first.patientId, serviceId: svc.plain.id, mode: 'walk_in' });
  expect(second.status, JSON.stringify(second.json)).toBe(201);
  const id = second.json.appointments[0].id;
  const V = (path = '') => at(`/visits/${id}${path}`);
  expect((await doc.post(V('/check-in'), { identityConfirmed: true })).status).toBe(200);
  let v = (await doc.get(V())).json;
  expect(v.historyFromRecord).toBe('Asthma, uses an inhaler');
  expect(v.addenda).toEqual([]);
  expect(v.attachments).toMatchObject({ items: [], canUpload: true });
  expect((await doc.post(V('/addendum'), { text: 'Too early' })).json.error.code).toBe('NOT_SIGNED');

  // An attachment on the visit is on the record too, and listed with the visit.
  const up = await upload(doc, first.patientId, { title: 'X-ray 46', visitId: v.visit.id });
  expect(up.status, JSON.stringify(up.json)).toBe(201);
  expect(up.json.document).toMatchObject({ title: 'X-ray 46', visitId: v.visit.id });
  expect((await upload(doc, first.patientId, { visitId: '00000000-0000-0000-0000-000000000000' })).json.error.fields).toEqual({ visitId: 'That visit isn’t on this record' });
  v = (await doc.get(V())).json;
  expect(v.attachments.items.map((d) => d.title)).toEqual(['X-ray 46']);
  expect((await doc.get(V1())).json.attachments.items).toEqual([]);
  expect((await doc.get(at(`/patients/${first.patientId}`))).json.documents.items.map((d) => d.title)).toEqual(['X-ray 46']);

  // Saving the history (as the autosave does) means it is no longer offered from the record.
  expect((await doc.post(V('/notes'), { complaint: 'Sensitivity', history: 'Asthma, uses an inhaler. No new conditions.' })).status).toBe(200);
  expect((await doc.get(V())).json.historyFromRecord).toBeUndefined();

  // Signed: the note is locked; an addendum is added with who and when, and logged.
  expect((await doc.post(V('/sign'), { items: [{ serviceId: svc.plain.id, done: false }] })).status).toBe(200);
  expect((await doc.post(V('/notes'), { complaint: 'Changed' })).json.error.code).toBe('LOCKED');
  expect((await doc.post(V('/addendum'), { text: '' })).json.error.fields).toEqual({ text: 'Write the addendum' });
  const add = await doc.post(V('/addendum'), { text: 'Patient called: sensitivity gone after 2 days.' });
  expect(add.status, JSON.stringify(add.json)).toBe(200);
  v = (await doc.get(V())).json;
  expect(v.notes.complaint).toBe('Sensitivity');
  expect(v.addenda).toEqual([expect.objectContaining({ text: 'Patient called: sensitivity gone after 2 days.', by: expect.any(String) })]);
  expect(await one(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'visit.addendum' AND target_id = $1`, [id])).toEqual({ n: 1 });

  // Reception can't add to clinical notes.
  const desk = await staff(newClient, doc, 'reception', 'qa-vx-reception@example.test');
  expect((await desk.client.post(V('/addendum'), { text: 'Not allowed here' })).status).toBe(403);
});

test('a nurse fills intake forms and records procedures (with materials) for the practitioner to sign', async ({ newClient }) => {
  const doc = await owner(newClient);
  const { id, patientId } = await arrivedToday(doc, svc.plain, '98450 32002');
  const V = (path = '') => at(`/visits/${id}${path}`);
  expect((await doc.post(V('/check-in'), { identityConfirmed: true })).status).toBe(200);
  const nurse = await staff(newClient, doc, 'nurse', 'qa-vx-nurse@example.test');
  await q('UPDATE clinic_users SET assists = ARRAY[$1::uuid] WHERE id = $2', [c.ownerId, nurse.id]);

  // Intake at check-in ("Record vitals and intake").
  const intake = (await nurse.client.get(V())).json.checklist.find((r) => r.state === 'missing' && r.formId);
  expect(intake).toBeTruthy();
  const f = (await nurse.client.get(at(`/patients/${patientId}/forms/${intake.formId}`))).json;
  expect(f.form, JSON.stringify(f)).toBeTruthy();
  const answers = f.form.questions.map((qq) => (qq.type === 'yesno' ? 'no' : qq.type === 'date' ? '2026-01-01' : 'None'));
  const signed = await nurse.client.post(at(`/patients/${patientId}/forms/${intake.formId}`), { answers, signedName: 'Asha Rao' });
  expect(signed.status, JSON.stringify(signed.json)).toBe(200);

  // Procedures: the nurse saves what they did; nothing is signed or billed.
  const nv = (await nurse.client.get(V())).json;
  expect(nv.me.id).toBe(nurse.id);
  const items = [{ serviceId: svc.plain.id, name: svc.plain.name, area: '', notes: 'Scaling', materials: 'Prophy paste', performedBy: nurse.id, done: true, price: '' }];
  expect((await nurse.client.post(V('/sign'), { items })).status).toBe(403);
  const saved = await nurse.client.post(V('/procedures'), { items });
  expect(saved.status, JSON.stringify(saved.json)).toBe(200);
  let v = (await doc.get(V())).json;
  expect(v.visit.signedAt).toBeNull();
  expect(v.procedureDraft).toMatchObject({ by: 'QA nurse', items: [expect.objectContaining({ materials: 'Prophy paste', performedBy: nurse.id })] });

  // The practitioner signs from that list: materials and who did it are kept; the draft is cleared.
  expect((await doc.post(V('/sign'), { items: v.procedureDraft.items })).json.billed).toBe(1);
  v = (await doc.get(V())).json;
  expect(v.procedures).toEqual([expect.objectContaining({ materials: 'Prophy paste', by: 'QA nurse', done: true })]);
  expect(v.procedureDraft).toBeNull();
  expect((await nurse.client.post(V('/procedures'), { items })).json.error.code).toBe('LOCKED');
});

test('draft invoice items, a manager’s code above the discount limit, card approval codes and WhatsApp receipts', async ({ newClient }) => {
  const doc = await owner(newClient);
  const { id } = await arrivedToday(doc, svc.plain, '98450 32003');
  const V = (path = '') => at(`/visits/${id}${path}`);
  expect((await doc.post(V('/check-in'), { identityConfirmed: true })).status).toBe(200);
  expect((await doc.post(V('/sign'), { items: [{ serviceId: svc.plain.id, done: true, price: 1000 }] })).json.billed).toBe(1);
  const desk = await staff(newClient, doc, 'reception', 'qa-vx-desk@example.test');
  const manager = await staff(newClient, doc, 'manager', 'qa-vx-manager@example.test');

  // Add a product and another service; remove one again. Only drafts change, and each change is logged.
  expect((await desk.client.post(V('/invoice/lines'), { name: '', price: 50 })).json.error.fields).toEqual({ name: 'Enter what it is' });
  expect((await desk.client.post(V('/invoice/lines'), { name: 'Toothbrush', price: 150, qty: 2 })).status).toBe(200);
  expect((await desk.client.post(V('/invoice/lines'), { serviceId: svc.withDeposit.id })).status).toBe(200);
  let inv = (await desk.client.get(V())).json.invoice;
  expect(inv.items.map((i) => [i.name, i.qty])).toEqual([[svc.plain.name, 1], ['Toothbrush', 2], [svc.withDeposit.name, 1]]);
  expect((await desk.client.post(V('/invoice/lines'), { remove: inv.items[2].id })).status).toBe(200);
  inv = (await desk.client.get(V())).json.invoice;
  expect(inv.items.map((i) => i.name)).toEqual([svc.plain.name, 'Toothbrush']);
  expect(inv.subtotal).toBe(1300);
  expect((await one(`SELECT count(*)::int AS n FROM audit_log WHERE action IN ('invoice.line_added', 'invoice.line_removed') AND clinic_id = $1`, [c.clinicId])).n).toBe(3);

  // Reception (limit 5%): 20% needs a manager; the manager is offered, and their code is checked.
  const v = (await desk.client.get(V())).json;
  expect(v.discountApprovers.map((u) => u.id)).toEqual(expect.arrayContaining([manager.id, c.ownerId]));
  const line = (pct, approval) => desk.client.post(V('/invoice'), { items: [{ id: inv.items[0].id, qty: 1, discountPct: pct }, { id: inv.items[1].id, qty: 2, discountPct: 0 }], ...(approval ? { approval } : {}) });
  expect((await line(20)).json.error.fields).toEqual({ 'items.0.discountPct': 'Your discount limit is 5%. Ask a manager for more.' });
  expect((await line(20, { by: manager.id, code: '000000' })).json.error.fields).toEqual({ 'approval.code': "That code didn't work. Codes change every 30 seconds." });
  const ok = await line(20, { by: manager.id, code: await freshClinicCode(manager.secret, manager.id) });
  expect(ok.status, JSON.stringify(ok.json)).toBe(200);
  expect((await desk.client.get(V())).json.invoice.discount).toBe(200);
  const logged = await one(`SELECT meta FROM audit_log WHERE action = 'invoice.discount' AND clinic_id = $1 ORDER BY created_at DESC LIMIT 1`, [c.clinicId]);
  expect(logged.meta).toMatchObject({ approvedBy: 'QA manager', limit: 5 });

  // Issue; a card payment needs the POS approval code; the receipt goes by WhatsApp.
  expect((await desk.client.post(V('/invoice/issue'))).status).toBe(200);
  expect((await desk.client.post(V('/invoice/lines'), { name: 'Late item', price: 10 })).json.error.code).toBe('ISSUED');
  const pay = (p) => desk.client.post(V('/payments'), { payments: [p] });
  expect((await pay({ method: 'card', amount: 100 })).json.error.fields).toEqual({ 'payments.0.reference': 'Enter the POS approval code' });
  const paid = await pay({ method: 'card', amount: 100, reference: 'APR123' });
  expect(paid.status, JSON.stringify(paid.json)).toBe(200);
  const sent = await desk.client.post(V(`/receipts/${paid.json.receiptId}/send`), { channel: 'whatsapp' });
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  expect((await one('SELECT sent_by FROM receipts WHERE id = $1', [paid.json.receiptId])).sent_by).toEqual(['whatsapp']);
});

test('the estimate is sent to the patient with a link to review it; a draft plan becomes proposed', async ({ newClient }) => {
  const doc = await owner(newClient);
  const v = await arrivedToday(doc, svc.plain, '98450 32009');
  const V = (path = '') => at(`/visits/${v.id}${path}`);
  expect((await doc.post(V('/check-in'), { identityConfirmed: true })).status).toBe(200);
  expect((await doc.post(V('/plan/send'), { channel: 'sms' })).json.error.code).toBe('NO_PLAN');
  expect((await doc.post(V('/plan'), { title: 'Crown 46', stages: [{ title: 'Stage 1' }], items: [{ stage: 1, area: '46', serviceId: svc.plain.id }] })).status).toBe(200);
  expect((await doc.post(V('/plan/send'), { channel: 'fax' })).json.error.fields).toEqual({ channel: 'Choose WhatsApp, SMS or email' });

  const sent = await doc.post(V('/plan/send'), { channel: 'sms' });
  expect(sent.status, JSON.stringify(sent.json)).toBe(200);
  expect(sent.json.status).toBe('proposed');
  const plan = (await doc.get(V())).json.plan;
  expect(plan.status).toBe('proposed');
  const msg = await one(`SELECT channel, template, body FROM message_log WHERE clinic_id = $1 AND template = 'estimate'`, [c.clinicId]);
  expect(msg).toMatchObject({ channel: 'sms', template: 'estimate' });
  expect(msg.body).toContain('"Crown 46" comes to INR 500.00');
  expect(msg.body).toContain(`/my/plans/${plan.id}`);
  expect((await one(`SELECT meta FROM audit_log WHERE clinic_id = $1 AND action = 'plan.estimate_sent'`, [c.clinicId])).meta).toMatchObject({ title: 'Crown 46', channel: 'sms' });
});

test('a practitioner keeps their own hours and leave without Staff & roles; the slots come from the booking engine', async ({ newClient }) => {
  const doc = await owner(newClient);
  const me = await staff(newClient, doc, 'reception', 'qa-vx-own-hours@example.test');
  // Staff & roles stays closed to them, and so does anyone else's schedule, until they are a practitioner.
  expect((await me.client.get(at(`/staff/${me.id}/hours`))).status).toBe(403);
  await q(`UPDATE clinic_users SET is_practitioner = true, show_online = true, service_ids = $2 WHERE id = $1`, [me.id, [svc.plain.id]]);
  expect((await me.client.get(at('/staff'))).status).toBe(403);
  expect((await me.client.get(at(`/staff/${c.ownerId}/hours`))).status).toBe(403);

  const page = (await me.client.get(at(`/staff/${me.id}/hours`))).json;
  expect(page.practitioner.schedule).toBeNull();
  const week = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ from: '09:00', to: '12:00' }]]));
  const saved = await me.client.put(at(`/staff/${me.id}/hours`), { schedule: week });
  expect(saved.status, JSON.stringify(saved.json)).toBe(200);
  const day = new Date(Date.parse(`${page.today}T00:00:00Z`) + 9 * 86_400_000).toISOString().slice(0, 10);
  // Their own leave is a request: the owner approves it.
  expect((await me.client.post(at(`/staff/${me.id}/leave`), { kind: 'leave', startDate: day, endDate: day })).status).toBe(403);
  const leave = await me.client.post(at('/leave'), { type: 'annual', startDate: day, endDate: day, note: 'Course' });
  expect(leave.status, JSON.stringify(leave.json)).toBe(201);
  expect((await doc.post(at(`/leave/${leave.json.request.id}/approve`), {})).status).toBe(200);

  // The slots: free until booked; a day on leave has none.
  const next = new Date(Date.parse(`${page.today}T00:00:00Z`) + 8 * 86_400_000).toISOString().slice(0, 10);
  const slots = async (date) => (await me.client.get(at(`/staff/${me.id}/slots?serviceId=${svc.plain.id}&date=${date}`))).json;
  const before = await slots(next);
  expect(before.times.length).toBeGreaterThan(1);
  expect(before.times.every((t) => t.free)).toBe(true);
  const p = await doc.post(at('/patients'), { firstName: 'Ravi', lastName: 'Menon', dateOfBirth: '1980-01-01', gender: 'Male', mobile: '98450 32077' });
  const booked = await doc.post(at('/appointments'), { patientId: p.json.patient.id, serviceId: svc.plain.id, practitionerId: me.id, date: next, time: before.times[0].time });
  expect(booked.status, JSON.stringify(booked.json)).toBe(201);
  expect((await slots(next)).times[0]).toEqual({ time: before.times[0].time, free: false });
  expect((await slots(day)).times).toEqual([]);
  expect((await me.client.get(at(`/staff/${me.id}/slots?serviceId=nope&date=${next}`))).status).toBe(404);
});
