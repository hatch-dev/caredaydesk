// The Lab, Pharmacy and Finance portals through the API, and what ties them to the visit: ordering tests to reviewed
// results, prescriptions to stock and charges, purchase orders, expenses and approvals, referrals, the waiting room,
// and that each role (and each other clinic) sees only its own part.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { P, makeBookable, removePatients, signInPatient } from '../support/portal.js';
import { startScanner, stopScanner } from '../support/scanner.js';

freshApiServerPerFile();
test.describe.configure({ mode: 'serial' });

const C = { name: 'QA Portals Clinic', slug: 'qa-e2e-portals', ownerEmail: 'qa-portals-owner@example.test' };
const OTHER = { name: 'QA Portals Other', slug: 'qa-e2e-portals-b', ownerEmail: 'qa-portals-other@example.test' };
const at = (path, slug = C.slug) => `/api/clinic/${slug}${path}`;
const MOBILE = '+91 98450 41001';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const EMAIL = { manager: 'qa-portals-manager@example.test', nurse: 'qa-portals-nurse@example.test', reception: 'qa-portals-reception@example.test', lab: 'qa-portals-lab@example.test', pharmacy: 'qa-portals-pharmacy@example.test', finance: 'qa-portals-finance@example.test' };
const who = {}; // a signed-in client per role
let c;
let svc;
let patient;

const ok = (res, status = 200) => { expect(res.status, JSON.stringify(res.json)).toBe(status); return res.json; };
const todayIn = (tz = 'Asia/Kolkata') => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function signInStaff(slug, email, password, secret, id) {
  const client = await AdminClient.create(E2E.apiUrl);
  ok(await client.post(at('/auth/login', slug), { email, password }));
  ok(await client.post(at('/auth/mfa', slug), { code: await freshClinicCode(secret, id) }));
  return client;
}
async function walkIn() {
  const res = ok(await who.reception.post(at('/appointments'), { patientId: patient, serviceId: svc.plain.id, mode: 'walk_in' }), 201);
  return res.appointments[0].id;
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await startScanner();
  await resetAuthState();
  await removeClinics([C.slug, OTHER.slug]);
  await removePatients([MOBILE]);
  const { secret } = await enrollAdmin();
  const admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  c = await clinicWithOwner(admin.ctx, C);
  const b = await clinicWithOwner(admin.ctx, OTHER);
  await admin.dispose();
  svc = await makeBookable(c);
  await q('UPDATE clinic_subscriptions SET staff_logins_included = 20 WHERE clinic_id = $1', [c.clinicId]);
  who.owner = await signInStaff(C.slug, C.ownerEmail, OWNER_PASSWORD, c.secret, c.ownerId);
  who.other = await signInStaff(OTHER.slug, OTHER.ownerEmail, OWNER_PASSWORD, b.secret, b.ownerId);
  for (const [i, [role, email]] of Object.entries(EMAIL).entries()) {
    const { staff } = ok(await who.owner.post(at('/staff'), { name: `QA ${role}`, email, role, mobile: `+91 98450 5100${i}`, mobileCountry: 'IN' }), 201);
    const fresh = await AdminClient.create(E2E.apiUrl);
    const { secret: s } = await acceptInvite(fresh.ctx, staff.id, 'Portal-Desk-2026');
    await fresh.dispose();
    who[role] = await signInStaff(C.slug, email, 'Portal-Desk-2026', s, staff.id);
    who[`${role}Id`] = staff.id;
  }
  patient = ok(await who.reception.post(at('/patients'), { firstName: 'Asha', lastName: 'Rao', dateOfBirth: '1988-02-03', gender: 'Female', mobile: '98450 41001', email: 'p9845041001@example.test' }), 201).patient.id;
});
test.afterAll(async () => {
  await stopScanner();
  for (const x of Object.values(who)) if (x?.dispose) await x.dispose();
  await removeClinics([C.slug, OTHER.slug]);
  await removePatients([MOBILE]);
});

test('each portal opens only for its role, and never for another clinic', async () => {
  const pages = {
    '/lab/orders': ['owner', 'nurse', 'lab', 'manager'], '/lab/tests': ['owner', 'lab', 'manager'], '/prescriptions': ['owner', 'pharmacy', 'manager', 'nurse'], '/stock': ['owner', 'pharmacy', 'manager'],
    '/suppliers': ['owner', 'pharmacy', 'manager'], '/purchase-orders': ['owner', 'pharmacy', 'manager'], '/expenses': ['owner', 'pharmacy', 'finance', 'manager'], '/finance/summary': ['owner', 'finance', 'manager'], '/referrals': ['owner', 'nurse', 'manager'],
  };
  for (const [path, allowed] of Object.entries(pages)) {
    for (const role of ['owner', ...Object.keys(EMAIL)]) {
      expect((await who[role].get(at(path))).status, `${role} ${path}`).toBe(allowed.includes(role) ? 200 : 403);
    }
    expect((await who.other.get(at(path))).status, `other clinic ${path}`).toBe(401);
  }
  // Lab, pharmacy and finance staff have no patients, calendar or notes.
  for (const role of ['lab', 'pharmacy', 'finance']) {
    for (const path of ['/patients', '/today', '/feedback', '/questions', '/appointments', '/prescribing', `/patients/${patient}`]) expect((await who[role].get(at(path))).status, `${role} ${path}`).toBe(403);
  }
  expect((await who.lab.get(at('/home/mine'))).json.kind).toBe('lab');
  expect((await who.pharmacy.get(at('/home/mine'))).json.kind).toBe('pharmacy');
});

test('a lab order from the visit to a reviewed, corrected and shared result, and its charge on the invoice', async ({ newClient }) => {
  // The test list, with ranges.
  expect((await who.lab.post(at('/lab/tests'), { name: '', components: [{ name: 'Hb', low: 17, high: 12 }] })).error.fields).toMatchObject({ name: 'Enter the test’s name', sampleType: 'Enter the sample (e.g. Blood)', 'components.0.high': 'The highest is below the lowest' });
  const cbc = ok(await who.lab.post(at('/lab/tests'), { name: 'Complete blood count', sampleType: 'Blood', price: 350, components: [{ name: 'Haemoglobin', unit: 'g/dL', low: 12, high: 15, criticalLow: 7 }, { name: 'Malaria', normal: 'Negative' }] }), 201).test;
  expect((await who.lab.post(at('/lab/tests'), { name: 'complete blood COUNT', sampleType: 'Blood' })).error.fields).toEqual({ name: 'A test with this name is on the list already' });
  const xray = ok(await who.lab.post(at('/lab/tests'), { name: 'Chest X-ray', category: 'imaging', price: 500 }), 201).test;

  const id = await walkIn();
  ok(await who.owner.post(at(`/visits/${id}/check-in`), { identityConfirmed: true }));
  ok(await who.owner.post(at(`/visits/${id}/notes`), { complaint: 'Tired for weeks' }));
  expect((await who.reception.post(at(`/patients/${patient}/lab-orders`), { tests: [cbc.id] })).status).toBe(403);
  expect((await who.owner.post(at(`/patients/${patient}/lab-orders`), { tests: [] })).error.fields).toEqual({ tests: 'Choose at least one test' });
  const order = ok(await who.owner.post(at(`/patients/${patient}/lab-orders`), { tests: [cbc.id, xray.id], priority: 'urgent', note: 'Rule out anaemia', appointmentId: id }), 201);
  expect(order.number).toBe('LAB-0001');
  // The lab was told: it is urgent.
  expect((await who.lab.get(at('/notifications'))).json.items[0]).toMatchObject({ title: 'Urgent lab order LAB-0001', path: `lab/orders/${order.id}` });
  const O = (p = '') => at(`/lab/orders/${order.id}${p}`);
  const wrongStep = await who.lab.post(O('/results'), { items: [], submit: true });
  expect(wrongStep.error.code).toBe('WRONG_STATUS');

  // The nurse takes the blood sample; a bad one is collected again.
  ok(await who.nurse.post(O('/samples'), { samples: [{ sampleType: 'Blood' }] }));
  let o = ok(await who.lab.get(O()));
  expect(o.order.status).toBe('collected');
  expect(o.samples.map((s) => s.code)).toEqual(['LAB-0001-1']);
  expect((await who.nurse.post(O(`/samples/${o.samples[0].id}/reject`), { reason: 'Haemolysed' })).status).toBe(403);
  ok(await who.lab.post(O(`/samples/${o.samples[0].id}/reject`), { reason: 'Haemolysed' }));
  ok(await who.nurse.post(O('/samples'), { samples: [{ sampleType: 'Blood' }] }));

  // Results: numbers where there is a range, everything filled before it is sent, a report file for the X-ray.
  o = ok(await who.lab.get(O()));
  const [blood, film] = o.items;
  const [hb, malaria] = blood.components.map((x) => x.key);
  expect((await who.lab.post(O('/results'), { items: [{ id: blood.id, values: { [hb]: 'low' } }] })).error.fields).toEqual({ [`${blood.id}.${hb}`]: 'Enter a number' });
  expect((await who.lab.post(O('/results'), { items: [{ id: blood.id, values: { [hb]: '6.5' } }], submit: true })).error.fields).toMatchObject({ [`${blood.id}.${malaria}`]: 'Enter the result', [`${film.id}.comment`]: 'Write the finding, or attach the report' });
  const up = await who.lab.ctx.fetch(O('/reports'), { method: 'POST', headers: { 'X-Requested-With': 'caredaydesk' }, multipart: { title: 'Chest film', file: { name: 'film.pdf', mimeType: 'application/pdf', buffer: PDF } } });
  expect(up.status()).toBe(201);
  ok(await who.lab.post(O('/results'), { items: [{ id: blood.id, values: { [hb]: '6.5', [malaria]: 'Negative' } }, { id: film.id, comment: 'Clear' }], submit: true }));

  // Until the release only the lab sees them: not the practitioner's page, nor the record's documents.
  o = ok(await who.nurse.get(O()));
  expect(o.items[0].components[0]).not.toHaveProperty('value');
  expect(o.reports).toEqual([]);
  expect(o.letterhead).toBeNull();
  expect(ok(await who.manager.get(at(`/patients/${patient}`))).documents.items).toEqual([]);

  expect((await who.lab.post(O('/check'), { action: 'return' })).error.fields).toEqual({ reason: 'Say what to check again' });
  ok(await who.lab.post(O('/check'), { action: 'return', reason: 'Repeat Hb' }));
  ok(await who.lab.post(O('/results'), { items: [], submit: true }));
  ok(await who.lab.post(O('/check'), { action: 'release' }));
  expect((await who.owner.get(at('/notifications'))).json.items[0].title).toBe('Critical result: Asha Rao');
  o = ok(await who.owner.get(O()));
  expect(o.items[0].components.map((x) => [x.value, x.flag, x.range])).toEqual([['6.5', 'critical', '12 – 15'], ['Negative', 'normal', 'Negative']]);
  expect(o.reports).toHaveLength(1);
  expect(o.letterhead).toMatchObject({ practitioner: o.order.practitioner });
  const docs = ok(await who.manager.get(at(`/patients/${patient}`))).documents.items;
  expect(docs.map((d) => d.title)).toEqual(['Chest film']);
  expect((await who.owner.del(at(`/patients/${patient}/documents/${docs[0].id}`))).error.code).toBe('LAB_REPORT');

  // Reviewed, then corrected: the earlier value is kept, and it waits for review again.
  ok(await who.owner.post(O('/review'), { note: 'Start iron' }));
  expect((await who.lab.post(O('/amend'), { items: [{ id: blood.id, values: { [hb]: '9.5', [malaria]: 'Negative' } }] })).error.fields).toEqual({ reason: 'Say why the result is corrected' });
  ok(await who.lab.post(O('/amend'), { items: [{ id: blood.id, values: { [hb]: '9.5', [malaria]: 'Negative' } }], reason: 'Typed wrong' }));
  o = ok(await who.owner.get(O()));
  expect(o.items[0]).toMatchObject({ version: 2, earlier: [{ version: 1, reason: 'Typed wrong', values: [{ name: 'Haemoglobin', value: '6.5' }, { name: 'Malaria', value: 'Negative' }] }] });
  expect(o.order.reviewedAt).toBeNull();
  await expect(q('UPDATE lab_result_versions SET reason = $1', ['x'])).rejects.toThrow();

  // The patient sees it only once it is shared.
  const portal = await newClient();
  await signInPatient(portal, '98450 41001');
  await q('UPDATE patients SET account_id = (SELECT id FROM patient_accounts WHERE mobile = $2) WHERE id = $1', [patient, MOBILE]);
  const labs = async () => ok(await portal.get(P('/bills'))).records.filter((r) => r.type === 'lab');
  expect(await labs()).toEqual([]);
  expect((await portal.get(P(`/records/lab/${order.id}`))).status).toBe(404);
  ok(await who.owner.post(O('/share'), { shared: true }));
  expect((await labs())[0].title).toBe('Results: Complete blood count, Chest X-ray');
  const { result: shared, report } = ok(await portal.get(P(`/records/lab/${order.id}`)));
  expect(shared.tests[0].results[0]).toMatchObject({ name: 'Haemoglobin', value: '9.5', flag: 'low', range: '12 – 15' });
  expect(shared).not.toHaveProperty('clinicId');
  // The report they download carries the letterhead and the results, not the clinic's own notes on the order.
  expect(report.letterhead.clinic).toBe(shared.clinic);
  expect(report.items[0].components[0]).toMatchObject({ name: 'Haemoglobin', value: '9.5', flag: 'low' });
  for (const k of ['note', 'reviewNote', 'reason']) expect(report.order).not.toHaveProperty(k);
  expect((await portal.get(P(`/records/documents/${shared.files[0].id}`))).status).toBe(200);

  // The consultation as one printed report; a referral's letter carries it without the clinical notes.
  ok(await who.owner.post(at(`/visits/${id}/notes`), { complaint: 'Tired for weeks', notes: 'For the clinic only', vitals: { bp: '118/76' }, diagnoses: ['Anaemia'] }));
  const ref = ok(await who.owner.post(at(`/patients/${patient}/referrals`), { toName: 'Dr Rao', reason: 'Please assess', appointmentId: id }), 201);
  const sheet = ok(await who.owner.get(at(`/visits/${id}/report`)));
  expect(sheet).toMatchObject({ complaint: 'Tired for weeks', notes: 'For the clinic only', vitals: [{ label: 'Blood pressure', value: '118/76 mmHg' }], diagnoses: ['Anaemia'], signedOn: null, referrals: [{ number: ref.number }] });
  expect(sheet.labs[0]).toMatchObject({ name: 'Complete blood count', released: true });
  const { consultation } = ok(await who.owner.get(at(`/referrals/${ref.id}/letter`)));
  expect(consultation).toMatchObject({ complaint: 'Tired for weeks', diagnoses: ['Anaemia'] });
  expect(consultation).not.toHaveProperty('notes');
  expect((await who.reception.get(at(`/visits/${id}/report`))).status).toBe(403);
  await q('DELETE FROM referrals WHERE id = $1', [ref.id]);
  await q("DELETE FROM clinic_counters WHERE clinic_id = $1 AND kind = 'referral'", [c.clinicId]);

  // Signing the visit puts the tests on its invoice, once.
  expect(ok(await who.owner.post(at(`/visits/${id}/sign`), { items: [] })).billed).toBe(2);
  const v = ok(await who.reception.get(at(`/visits/${id}`)));
  expect(v.invoice.items.map((i) => [i.name, i.price])).toEqual([['Complete blood count', 350], ['Chest X-ray', 500]]);
  expect(v.charges).toEqual([]);
  // Taken off the draft, a charge waits again, and can be added back.
  ok(await who.reception.post(at(`/visits/${id}/invoice/lines`), { remove: v.invoice.items[1].id }));
  const waiting = ok(await who.reception.get(at(`/visits/${id}`))).charges;
  expect(waiting.map((x) => x.name)).toEqual(['Chest X-ray']);
  ok(await who.reception.post(at(`/visits/${id}/invoice/lines`), { charges: [waiting[0].id] }));
  expect((await who.reception.post(at(`/visits/${id}/invoice/lines`), { charges: [waiting[0].id] })).error.code).toBe('ALREADY_BILLED');
  expect(ok(await who.reception.get(at(`/visits/${id}`))).invoice.items).toHaveLength(2);
});

test('stock: a purchase order approved by someone else, received in parts, counted, never below zero', async () => {
  const med = async (name, extra = {}) => ok(await who.pharmacy.post(at('/stock'), { name, form: 'Tablet', unit: 'tablet', price: 5, reorderLevel: 20, ...extra }), 201).id;
  who.amox = await med('Amoxicillin 500 mg');
  who.azi = await med('Azithromycin 500 mg', { price: 25, reorderLevel: 0 });
  expect((await who.pharmacy.post(at('/suppliers'), { name: 'MediSupply', email: 'nope', phone: '+91 123' })).error.fields).toEqual({
    contact: 'Enter who to ask for', phone: expect.stringContaining('phone number'), email: 'Enter a valid email address', address: 'Enter the address',
  });
  const sup = ok(await who.pharmacy.post(at('/suppliers'), { name: 'MediSupply', contact: 'Ravi Kumar', phone: '+91 80 4000 1000', email: 'orders@medisupply.test', address: '12 MG Road, Bengaluru' }), 201).id;
  expect(ok(await who.pharmacy.get(at('/stock?show=low'))).medicines.map((m) => m.name)).toEqual(['Amoxicillin 500 mg']);

  const po = ok(await who.pharmacy.post(at('/purchase-orders'), { supplierId: sup, items: [{ medicineId: who.amox, qty: 100, cost: 2.5 }], submit: true }), 201);
  const PO = (p = '') => at(`/purchase-orders/${po.id}${p}`);
  expect((await who.pharmacy.post(PO('/act'), { action: 'approve' })).status).toBe(403);
  expect((await who.pharmacy.post(PO('/receive'), { items: [] })).error.code).toBe('WRONG_STATUS');
  expect((await who.manager.get(at('/alerts'))).json.alerts.some((a) => a.key === 'spend:approve')).toBe(true);
  const inbox = ok(await who.manager.get(at('/approvals')));
  expect(inbox.orders).toMatchObject([{ number: 'PO-0001', total: 250, canDecide: true }]);
  ok(await who.manager.post(PO('/act'), { action: 'approve' }));
  const line = ok(await who.pharmacy.get(PO())).items[0];
  expect((await who.pharmacy.post(PO('/receive'), { items: [{ id: line.id, qty: 60, batchNo: 'A1', expiresOn: addDays(todayIn(), -1) }] })).error.fields).toEqual({ 'items.0.expiresOn': 'This has expired already' });
  expect((await who.pharmacy.post(PO('/receive'), { items: [{ id: line.id, qty: 101, batchNo: 'A1' }] })).error.fields).toEqual({ 'items.0.qty': 'Only 100 still to come' });
  ok(await who.pharmacy.post(PO('/receive'), { reference: 'INV-9', items: [{ id: line.id, qty: 60, damaged: 2, batchNo: 'A1', expiresOn: addDays(todayIn(), 300) }] }));
  expect(ok(await who.pharmacy.get(PO())).order.status).toBe('part_received');
  ok(await who.pharmacy.post(PO('/receive'), { items: [{ id: line.id, qty: 40, batchNo: 'A2', expiresOn: addDays(todayIn(), 30) }] }));
  expect(ok(await who.pharmacy.get(PO())).order.status).toBe('received');
  ok(await who.pharmacy.post(at(`/stock/${who.azi}/batches`), { batchNo: 'Z1', qty: 10, expiresOn: addDays(todayIn(), 200) }), 201);

  let m = ok(await who.pharmacy.get(at(`/stock/${who.amox}`)));
  expect(m.medicine).toMatchObject({ onHand: 100, expiringSoon: 40, low: false });
  const a1 = m.batches.find((b) => b.batchNo === 'A1');
  expect((await who.pharmacy.post(at(`/stock/batches/${a1.id}/adjust`), { counted: 58 })).error.fields).toEqual({ reason: 'Say why' });
  ok(await who.pharmacy.post(at(`/stock/batches/${a1.id}/adjust`), { counted: 58, reason: 'Damaged' }));
  m = ok(await who.pharmacy.get(at(`/stock/${who.amox}`)));
  expect(m.moves[0]).toMatchObject({ kind: 'adjusted', qty: -2, balance: 58, reason: 'Damaged' });
  // The history can't be rewritten, and stock can't go below zero whatever is asked.
  await expect(q('DELETE FROM stock_moves WHERE medicine_id = $1', [who.amox])).rejects.toThrow();
  await expect(q('UPDATE stock_batches SET qty = -1 WHERE id = $1', [a1.id])).rejects.toThrow();
  // Another clinic can't reach it by its id.
  expect((await who.other.get(at(`/stock/${who.amox}`, OTHER.slug))).status).toBe(404);
  expect((await who.other.post(at(`/stock/batches/${a1.id}/adjust`, OTHER.slug), { counted: 1, reason: 'x' })).status).toBe(404);
});

test('a prescription: signed with the note, dispensed from batches, a different medicine only with a reason, replaced, billed', async () => {
  const id = await walkIn();
  ok(await who.nurse.post(at(`/visits/${id}/check-in`), { identityConfirmed: true }));
  expect(ok(await who.pharmacy.get(at('/medicines/search?q=amox'))).medicines[0]).toMatchObject({ name: 'Amoxicillin 500 mg', onHand: 98 });
  const row = { medicine: 'Amoxicillin 500 mg', medicineId: who.amox, dose: '1 tablet', route: 'By mouth', frequency: '3 times a day', duration: '5 days', quantity: 15, instructions: 'After food' };
  expect((await who.owner.post(at(`/visits/${id}/notes`), { complaint: 'Cough', prescription: [{ ...row, quantity: 'many' }] })).error.fields).toEqual({ 'prescription.0.quantity': 'Enter a number' });
  ok(await who.owner.post(at(`/visits/${id}/notes`), { complaint: 'Cough', prescription: [row], sign: true }));
  const list = ok(await who.pharmacy.get(at('/prescriptions')));
  expect(list.counts.waiting).toBe(1);
  const rx = list.prescriptions[0];
  const R = (p = '') => at(`/prescriptions/${rx.id}${p}`);
  let x = ok(await who.pharmacy.get(R()));
  // First to expire first.
  expect(x.items[0].batches.map((b) => b.batchNo)).toEqual(['A2', 'A1']);
  const [a2] = x.items[0].batches;
  const item = x.items[0].id;
  expect((await who.pharmacy.post(R('/dispense'), { lines: [{ itemId: item, batchId: a2.id, qty: 16 }] })).error.fields).toEqual({ 'lines.0.qty': '15 still to hand out' });
  expect((await who.pharmacy.post(R('/dispense'), { lines: [{ itemId: item, batchId: a2.id, qty: 5 }] })).error.fields).toEqual({ note: 'Not everything is handed out: say why' });
  // Two people pressing at once: handed out once.
  const both = await Promise.all([1, 2].map(() => who.pharmacy.post(R('/dispense'), { lines: [{ itemId: item, batchId: a2.id, qty: 10 }], note: 'Rest tomorrow' })));
  expect(both.map((r) => r.status).sort()).toEqual([200, 422]);
  const azi = ok(await who.pharmacy.get(at(`/medicines/${who.azi}/batches`))).batches[0];
  expect((await who.pharmacy.post(R('/dispense'), { lines: [{ itemId: item, batchId: azi.id, qty: 5 }] })).error.fields).toEqual({ 'lines.0.substituteReason': 'Say why a different medicine is given' });
  expect(ok(await who.pharmacy.post(R('/dispense'), { lines: [{ itemId: item, batchId: azi.id, qty: 5, substituteReason: 'Out of stock' }] })).status).toBe('dispensed');
  expect((await who.owner.get(at('/notifications'))).json.items[0].title).toBe('Different medicine given to Asha Rao');

  // Given back: unopened tablets return to the shelf and the charge shrinks.
  x = ok(await who.pharmacy.get(R()));
  const out = x.dispensed.find((d) => d.batchNo === 'A2');
  ok(await who.pharmacy.post(R('/take-back'), { dispenseItemId: out.id, qty: 4, reason: 'Too many', restock: true }));
  expect((await who.pharmacy.post(R('/take-back'), { dispenseItemId: out.id, qty: 7, reason: 'x' })).error.fields).toEqual({ qty: 'Only 6 still out' });
  const m = ok(await who.pharmacy.get(at(`/stock/${who.amox}`)));
  expect(m.batches.find((b) => b.batchNo === 'A2').qty).toBe(34);
  expect(Number((await one('SELECT sum(qty) AS n FROM stock_moves WHERE medicine_id = $1', [who.amox])).n)).toBe(m.batches.reduce((s, b) => s + b.qty, 0));

  // Replaced after signing: the old one is kept and can't be dispensed.
  expect((await who.owner.post(at(`/visits/${id}/prescription`), { prescription: [row] })).error.fields).toEqual({ reason: 'Say why it changes' });
  const next = ok(await who.owner.post(at(`/visits/${id}/prescription`), { prescription: [{ ...row, quantity: 6 }], reason: 'Rash' }));
  expect((await who.pharmacy.post(R('/dispense'), { lines: [{ itemId: item, batchId: a2.id, qty: 1 }] })).error.message).toContain('was replaced');
  expect(ok(await who.owner.get(at(`/visits/${id}`))).prescriptions.map((p) => [p.number, p.status])).toEqual([[next.number, 'active'], [rx.number, 'replaced']]);
  ok(await who.pharmacy.post(at(`/prescriptions/${next.id}/close`), { reason: 'Buying elsewhere' }));

  // The charges join the invoice when the visit is signed; what stays open can be billed from the patient record.
  expect(ok(await who.owner.post(at(`/visits/${id}/sign`), { items: [{ serviceId: svc.plain.id, done: true }] })).billed).toBe(3);
  const v = ok(await who.reception.get(at(`/visits/${id}`)));
  expect(v.invoice.items.map((i) => [i.name, i.price])).toEqual([[svc.plain.name, 500], ['Amoxicillin 500 mg × 6', 30], ['Azithromycin 500 mg × 5', 125]]);
  ok(await who.reception.post(at(`/visits/${id}/invoice/lines`), { remove: v.invoice.items[2].id }));
  const form = ok(await who.reception.get(at(`/patients/${patient}/new-invoice`)));
  expect(form.charges.map((x2) => x2.name)).toEqual(['Azithromycin 500 mg × 5']);
  const inv = ok(await who.reception.post(at(`/patients/${patient}/invoices`), { items: [], charges: [form.charges[0].id] }), 201);
  expect(ok(await who.finance.get(at(`/invoices/${inv.id}`))).invoice).toMatchObject({ subtotal: 125 });

  // The next visit repeats the prescription in force, never the one it replaced; once cancelled there is nothing to repeat.
  const later = await walkIn();
  const before = async () => ok(await who.owner.get(at(`/visits/${later}`))).previous.flatMap((p) => p.prescription);
  expect(await before()).toEqual([{ ...row, quantity: 6 }]);
  ok(await who.owner.post(at(`/prescriptions/${next.id}/cancel`), { reason: 'Allergic' }));
  expect(await before()).toEqual([]);
});

test('expenses: submitted with a bill, decided by someone else, counted against collections', async () => {
  expect((await who.finance.post(at('/expenses'), { amount: 0 })).error.fields).toMatchObject({ category: 'Choose a category', vendor: 'Enter who was paid', amount: 'Enter the amount', spentOn: 'Choose a date' });
  const body = { category: 'Rent', vendor: 'City Estates', amount: 20000, tax: 0, spentOn: todayIn(), method: 'Bank transfer' };
  const e = ok(await who.finance.post(at('/expenses'), body), 201);
  const mine = ok(await who.pharmacy.post(at('/expenses'), { ...body, category: 'Other', vendor: 'Courier', amount: 300 }), 201);
  // "Submit their own" sees only theirs.
  expect(ok(await who.pharmacy.get(at('/expenses'))).expenses.map((x) => x.number)).toEqual([mine.number]);
  expect((await who.pharmacy.put(at(`/expenses/${e.id}`), body)).status).toBe(404);
  const up = await who.finance.ctx.fetch(at(`/expenses/${e.id}/file`), { method: 'POST', headers: { 'X-Requested-With': 'caredaydesk' }, multipart: { file: { name: 'rent.pdf', mimeType: 'application/pdf', buffer: PDF } } });
  expect(up.status()).toBe(201);
  expect((await who.pharmacy.get(at(`/expenses/${e.id}/file`))).status).toBe(404);
  expect((await who.finance.ctx.fetch(at(`/expenses/${e.id}/file`))).headers()['content-type']).toBe('application/pdf');
  expect((await who.finance.post(at(`/expenses/${e.id}/decide`), { action: 'approve' })).status).toBe(403);
  // A question goes back to whoever sent it; their answer sends it again.
  ok(await who.manager.post(at(`/expenses/${mine.id}/decide`), { action: 'clarify', note: 'Which parcel?' }));
  ok(await who.pharmacy.put(at(`/expenses/${mine.id}`), { ...body, category: 'Other', vendor: 'Courier', amount: 300, description: 'Lab samples' }));
  ok(await who.manager.post(at(`/expenses/${mine.id}/decide`), { action: 'approve' }));
  expect((await who.manager.post(at(`/expenses/${mine.id}/decide`), { action: 'reject', note: 'x' })).error.code).toBe('WRONG_STATUS');
  // Nobody approves their own, except the owner.
  const own = ok(await who.manager.post(at('/expenses'), { ...body, vendor: 'Manager’s own' }), 201);
  expect((await who.manager.post(at(`/expenses/${own.id}/decide`), { action: 'approve' })).error.code).toBe('OWN_REQUEST');
  ok(await who.owner.post(at(`/expenses/${own.id}/decide`), { action: 'reject', note: 'Not the clinic’s' }));
  const s = ok(await who.finance.get(at('/finance/summary')));
  expect(s).toMatchObject({ expenses: 300, waiting: { count: 1, total: 20000 }, categories: [{ name: 'Other', amount: 300 }] });
  expect(s.result).toBe(s.collected - s.refunds - 300);
});

test('referrals to a colleague and outside, the waiting room, and modules turned off', async () => {
  const doc = await one(`SELECT id FROM clinic_users WHERE clinic_id = $1 AND role = 'owner'`, [c.clinicId]);
  expect(ok(await who.owner.get(at(`/patients/${patient}/referral-form`))).colleagues).toEqual([]);
  expect((await who.owner.post(at(`/patients/${patient}/referrals`), { toUserId: doc.id, reason: 'x' })).error.fields).toEqual({ toUserId: 'Choose a colleague' });
  const r = ok(await who.owner.post(at(`/patients/${patient}/referrals`), { toName: 'Dr Mehta', toPlace: 'City Hospital', specialty: 'Cardiology', urgency: 'urgent', reason: 'Murmur' }), 201);
  expect((await who.nurse.post(at(`/referrals/${r.id}/act`), { action: 'cancel', reply: 'x' })).status).toBeGreaterThanOrEqual(403);
  // Its printed letter: the letterhead, who signs and the patient's allergies.
  const letter = ok(await who.owner.get(at(`/referrals/${r.id}/letter`)));
  expect(letter.letterhead.practitioner).toBeTruthy();
  expect(letter.patient.alerts).toEqual(expect.any(Array));
  expect((await who.reception.get(at(`/referrals/${r.id}/letter`))).status).toBeGreaterThanOrEqual(403);
  expect((await who.owner.post(at(`/referrals/${r.id}/act`), { action: 'complete' })).error.fields).toEqual({ reply: 'Write the outcome' });
  ok(await who.owner.post(at(`/referrals/${r.id}/act`), { action: 'complete', reply: 'Echo normal' }));
  expect(ok(await who.owner.get(at('/referrals?tab=all'))).referrals[0]).toMatchObject({ number: 'REF-0001', status: 'completed', reply: 'Echo normal' });

  // Numbers in the order they arrive; the nurse says who is ready; a call is shown.
  const id = await walkIn();
  let a = ok(await who.reception.get(at('/today'))).queue.find((x) => x.id === id);
  expect(a.token).toBe(4);
  ok(await who.nurse.post(at(`/visits/${id}/check-in`), { identityConfirmed: true }));
  ok(await who.nurse.post(at(`/visits/${id}/notes`), { vitals: { spo2: '97', resp: '18', pain: '0', height: '165' } }));
  expect((await who.nurse.post(at(`/visits/${id}/notes`), { vitals: { spo2: '20', pain: '11' } })).error.fields).toEqual({ 'vitals.spo2': 'Enter 50 to 100', 'vitals.pain': 'Enter 0 to 10' });
  ok(await who.nurse.post(at(`/visits/${id}/ready`), { note: 'In room 1' }));
  expect((await who.owner.get(at('/notifications'))).json.items[0]).toMatchObject({ title: 'Ready for you: Asha Rao', body: 'In room 1' });
  ok(await who.reception.post(at(`/appointments/${id}/call`)));
  expect((await who.lab.post(at(`/appointments/${id}/call`))).status).toBe(403);
  a = ok(await who.reception.get(at('/today'))).queue.find((x) => x.id === id);
  expect(a).toMatchObject({ ready: true, calledAt: expect.stringMatching(/^\d\d:\d\d$/) });

  // Off: hidden and refused, whatever the role; on again with everything there.
  expect((await who.reception.put(at('/modules'), { lab: false })).status).toBe(403);
  ok(await who.owner.put(at('/modules'), { lab: false, pharmacy: false }));
  expect(ok(await who.lab.get(at('/meta'))).modules).toEqual({ lab: false, pharmacy: false, expenses: true, attendance: false, hr: true });
  expect((await who.lab.get(at('/lab/orders'))).error.code).toBe('MODULE_OFF');
  expect((await who.pharmacy.get(at('/stock'))).status).toBe(404);
  expect((await who.owner.get(at(`/visits/${id}`))).status).toBe(200);
  expect((await who.manager.get(at('/approvals'))).status).toBe(200);
  ok(await who.owner.put(at('/modules'), { lab: true, pharmacy: true }));
  expect(ok(await who.lab.get(at('/lab/orders?tab=all'))).orders).toHaveLength(1);
  // The audit trail names what was done.
  const log = ok(await who.manager.get(at('/audit?area=stock')));
  expect(JSON.stringify(log)).toContain('Purchase order approved');

  // Deleting a clinic still works, with its histories that can't be edited.
  await removeClinics([C.slug]);
  expect(await one('SELECT count(*)::int AS n FROM stock_moves WHERE clinic_id = $1', [c.clinicId])).toEqual({ n: 0 });
});
