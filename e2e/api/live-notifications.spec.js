// Notifications across the portals: each event reaches the people it is for, by role, by whose patient it is and by
// department, and nobody else; they arrive on open screens at once; each person's preferences; the patient's own list.
import { execFileSync } from 'node:child_process';
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState, sha256 } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { clinicWithOwner, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E, SERVER_DIR, SERVER_ENV } from '../support/env.js';
import { P, freeTime, hold, makeBookable, publish, removePatients, signInPatient } from '../support/portal.js';

freshApiServerPerFile();
test.describe.configure({ mode: 'serial' });

const C = { name: 'QA Live Clinic', slug: 'qa-e2e-live', ownerEmail: 'qa-live-owner@example.test' };
const OTHER = { name: 'QA Live Other', slug: 'qa-e2e-live-b', ownerEmail: 'qa-live-other@example.test' };
const at = (path, slug = C.slug) => `/api/clinic/${slug}${path}`;
const MOBILE = '+91 98450 47001';
const ROLES = ['doctor', 'nurse', 'othernurse', 'reception', 'lab', 'pharmacy', 'finance', 'manager'];
const ids = {};
const tokens = {};
const seen = {}; // role → ids of the notifications already looked at
let c;
let svc;
let patient;
let priya;
let admin;

const cookie = (role) => ({ Cookie: role === 'patient' ? tokens.patient : `cdd_clinic=${tokens[role]}`, 'X-Requested-With': 'caredaydesk' });
async function call(role, method, path, body, slug) {
  const res = await fetch(`${E2E.apiUrl}${path.startsWith('/api') ? path : at(path, slug)}`, { method, headers: { ...cookie(role), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const ok = (res, status) => { expect(status ? res.status === status : res.status < 300, `${res.status} ${JSON.stringify(res.json)}`).toBe(true); return res.json; };
const post = async (role, path, body, status) => ok(await call(role, 'POST', path, body ?? {}), status);
const get = async (role, path) => ok(await call(role, 'GET', path));

/** What came for each role since the last look: { role: [title] }, roles with nothing left out. */
async function news(roles = ['owner', ...ROLES]) {
  const out = {};
  for (const r of roles) {
    const { items } = await get(r, '/notifications');
    seen[r] ??= new Set();
    const fresh = items.filter((n) => !seen[r].has(n.id));
    for (const n of fresh) seen[r].add(n.id);
    if (fresh.length) out[r] = fresh.map((n) => n.title).sort();
  }
  return out;
}
const last = async (role) => (await get(role, '/notifications')).items[0];
async function patientNews() {
  const { items } = ok(await priya.get(P('/notifications')));
  seen.patient ??= new Set();
  const fresh = items.filter((n) => !seen.patient.has(n.id));
  for (const n of fresh) seen.patient.add(n.id);
  return fresh;
}

/** An open stream: `next()` waits for the next signal and gives its name, or null after `ms`. */
async function stream(path, headers) {
  const stop = new AbortController();
  const res = await fetch(`${E2E.apiUrl}${path}`, { headers: { ...headers, 'X-Background': '1' }, signal: stop.signal });
  const events = [];
  let wake = () => {};
  let ended = false;
  (async () => {
    const dec = new TextDecoder();
    try {
      for await (const chunk of res.body) {
        for (const m of dec.decode(chunk).matchAll(/^event: (\w+)/gm)) events.push(m[1]);
        wake();
      }
    } catch { /* closed by the test */ }
    ended = true;
    wake();
  })();
  return {
    status: res.status, type: res.headers.get('content-type'), isOver: () => ended,
    async next(ms = 3000) {
      const until = Date.now() + ms;
      while (!events.length && !ended && Date.now() < until) await new Promise((r) => { wake = r; setTimeout(r, until - Date.now()); });
      return events.shift() ?? null;
    },
    close: () => stop.abort(),
  };
}

async function staffSession(clinicId, userId) {
  const token = `qa-live-${userId}-${Math.random()}`;
  await q(`INSERT INTO clinic_sessions (token_hash, clinic_id, clinic_user_id, stage, expires_at) VALUES ($1, $2, $3, 'active', now() + interval '2 hours')`, [sha256(token), clinicId, userId]);
  return token;
}
const walkIn = async (by = 'reception') => (await post(by, '/appointments', { patientId: patient, serviceId: svc.plain.id, practitionerId: ids.doctor, mode: 'walk_in' }, 201)).appointments[0].id;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  await resetAuthState();
  await removeClinics([C.slug, OTHER.slug]);
  await removePatients([MOBILE]);
  const { secret } = await enrollAdmin();
  admin = await signIn(await AdminClient.create(E2E.apiUrl), secret);
  c = await clinicWithOwner(admin.ctx, C);
  const b = await clinicWithOwner(admin.ctx, OTHER);
  svc = await makeBookable(c);
  await publish(c);
  await q(`UPDATE clinic_subscriptions SET staff_logins_included = 20, practitioner_seats = 5 WHERE clinic_id = $1`, [c.clinicId]);
  ids.owner = c.ownerId;
  for (const r of ROLES) {
    const role = { doctor: 'practitioner', othernurse: 'nurse' }[r] ?? r;
    ids[r] = (await one(
      `INSERT INTO clinic_users (clinic_id, name, email, role, status, is_practitioner, practitioner_type, show_online, weekly_schedule, service_ids)
       SELECT $1, $2, $3, $4, 'active', $5, CASE WHEN $5 THEN 'dental' END, $5, o.weekly_schedule, CASE WHEN $5 THEN o.service_ids ELSE '{}' END FROM clinic_users o WHERE o.id = $6 RETURNING id`,
      [c.clinicId, `QA ${r}`, `qa-live-${r}@example.test`, role, r === 'doctor', c.ownerId],
    )).id;
  }
  // One nurse assists the doctor, the other the owner (who is a dentist too).
  await q('UPDATE clinic_users SET assists = $2 WHERE id = $1', [ids.nurse, [ids.doctor]]);
  await q('UPDATE clinic_users SET assists = $2 WHERE id = $1', [ids.othernurse, [ids.owner]]);
  for (const r of ['owner', ...ROLES]) tokens[r] = await staffSession(c.clinicId, ids[r]);
  tokens.other = await staffSession(b.clinicId, b.ownerId);
  priya = await AdminClient.create(E2E.apiUrl);
  await signInPatient(priya, '98450 47001');
  tokens.patient = (await priya.ctx.storageState()).cookies.map((x) => `${x.name}=${x.value}`).join('; ');
});
test.afterAll(async () => {
  await admin?.dispose();
  await priya?.dispose();
  await removeClinics([C.slug, OTHER.slug]);
  await removePatients([MOBILE]);
});

test('a patient books online: the desk and that practitioner hear it at once, on an open screen', async () => {
  await news();
  const desk = await stream(at('/notifications/stream'), cookie('reception'));
  const lab = await stream(at('/notifications/stream'), cookie('lab'));
  expect(desk.type).toContain('text/event-stream');
  expect([await desk.next(), await lab.next()]).toEqual(['ready', 'ready']);
  const slot = await freeTime(priya, C.slug, svc.plain.id, { practitioner: ids.doctor });
  const h = await hold(priya, C.slug, { serviceId: svc.plain.id, practitionerId: ids.doctor, ...slot });
  ok(await priya.post(P(`/holds/${h.hold.id}/details`), { agree: true, reason: 'Check', details: { name: 'Priya Nair', dateOfBirth: '1990-05-14', gender: 'Female', mobile: '98450 47001' } }, { headers: h.headers }));
  const started = Date.now();
  expect(await desk.next()).toBe('change');
  expect(Date.now() - started).toBeLessThan(2000);
  // The lab's screen isn't told: nothing came for them.
  expect(await lab.next(500)).toBeNull();
  desk.close(); lab.close();
  patient = (await one('SELECT patient_id FROM appointments WHERE id = $1', [h.hold.id])).patient_id;
  // A later day is normal: owners and managers hear only what is important unless they ask for more.
  expect(await news()).toEqual({ reception: ['Priya Nair booked online'], doctor: ['Priya Nair booked online'] });
  expect(await last('reception')).toMatchObject({ kind: 'online.booked', category: 'appointments', priority: 'normal', read: false, path: `calendar?date=${slot.date}` });
  // They did it themselves: nothing in their own list.
  expect(await patientNews()).toEqual([]);
  ids.booking = h.hold.id;
});

test('the desk books, moves and cancels: the practitioner it concerns, and the patient', async () => {
  const slot = await freeTime(priya, C.slug, svc.plain.id, { practitioner: ids.doctor, n: 2 });
  const a = (await post('reception', '/appointments', { patientId: patient, serviceId: svc.plain.id, practitionerId: ids.doctor, mode: 'scheduled', ...slot, notify: true }, 201)).appointments[0];
  expect(await news()).toEqual({ doctor: ['New appointment: Priya Nair'] });
  expect((await patientNews()).map((n) => [n.title, n.priority])).toEqual([['Your appointment is booked', 'normal']]);
  // Moved to the owner: both practitioners hear of it.
  const to = await freeTime(priya, C.slug, svc.plain.id, { practitioner: ids.owner, n: 3 });
  const m = (await post('reception', '/appointments', { patientId: patient, serviceId: svc.plain.id, practitionerId: ids.owner, mode: 'scheduled', ...to, rescheduleOf: a.id, rescheduleReason: 'Patient asked', notify: true }, 201)).appointments[0];
  expect(await news()).toEqual({ owner: ['New appointment: Priya Nair'], doctor: ['Priya Nair is now with Dr. QA Owner'] });
  expect((await patientNews()).map((n) => [n.title, n.priority])).toEqual([['Your appointment has changed', 'high']]);
  await post('reception', `/appointments/${m.id}/status`, { action: 'cancel', reason: 'Patient asked' });
  expect(await news()).toEqual({ owner: ['Cancelled: Priya Nair'] });
  expect((await patientNews()).map((n) => n.title)).toEqual(['Your appointment was cancelled']);
});

test('a patient arrives: the practitioner and only the nurse who assists them; then ready, and called', async () => {
  const id = await walkIn();
  expect(await news()).toEqual({ doctor: ['Priya Nair walked in'], nurse: ['Priya Nair walked in'] });
  expect(await last('nurse')).toMatchObject({ category: 'arrivals', priority: 'high', path: `visits/${id}` });
  // The nurse opening the check-in of someone already here is no second arrival.
  await post('nurse', `/visits/${id}/check-in`, { identityConfirmed: true });
  await post('nurse', `/visits/${id}/notes`, { vitals: { pulse: '70' } });
  await post('nurse', `/visits/${id}/ready`, {});
  expect(await news()).toEqual({ doctor: ['Ready for you: Priya Nair'] });
  await post('reception', `/appointments/${id}/call`);
  expect((await patientNews()).map((n) => [n.title, n.priority])).toEqual([['It’s your turn', 'urgent']]);
  ids.visit = id;
});

test('lab: ordered, to check, released to the practitioner; critical is urgent; shared with the patient', async () => {
  const lab = await post('lab', '/lab/tests', { name: 'Haemoglobin', sampleType: 'Blood', price: 200, components: [{ name: 'Hb', unit: 'g/dL', low: 12, high: 15, criticalLow: 7 }] }, 201);
  const o = await post('doctor', `/patients/${patient}/lab-orders`, { tests: [lab.test.id], priority: 'routine', appointmentId: ids.visit }, 201);
  expect(await news()).toEqual({ lab: [`New lab order ${o.number}`], nurse: [`New lab order ${o.number}`] });
  await post('nurse', `/lab/orders/${o.id}/samples`, { samples: [{ sampleType: 'Blood' }] });
  const d = await get('lab', `/lab/orders/${o.id}`);
  await post('lab', `/lab/orders/${o.id}/results`, { items: [{ id: d.items[0].id, values: { [d.items[0].components[0].key]: '6.1' } }], submit: true });
  // The only one who can release is the one who entered them: nobody is told of their own action.
  expect(await news()).toEqual({});
  await post('lab', `/lab/orders/${o.id}/check`, { action: 'release' });
  expect(await news()).toEqual({ doctor: ['Critical result: Priya Nair'] });
  expect(await last('doctor')).toMatchObject({ category: 'lab', priority: 'urgent', path: `lab/orders/${o.id}` });
  await post('doctor', `/lab/orders/${o.id}/share`, { shared: true });
  const [n] = await patientNews();
  expect(n).toMatchObject({ title: 'Your test results are ready', path: `/my/records/lab/${o.id}` });
  expect(JSON.stringify(n)).not.toContain('6.1');
});

test('prescription to the pharmacy, stock running low, the bill, the payment and the refund', async () => {
  const med = (await post('pharmacy', '/stock', { name: 'Amoxicillin 500 mg', form: 'Tablet', unit: 'tablet', price: 5, reorderLevel: 20 }, 201)).id;
  await post('pharmacy', `/stock/${med}/batches`, { batchNo: 'A1', qty: 25, expiresOn: '2099-01-01' }, 201);
  await news();
  await post('doctor', `/visits/${ids.visit}/notes`, { complaint: 'Cough', shareSummary: false, prescription: [{ medicine: 'Amoxicillin 500 mg', medicineId: med, dose: '1', frequency: '3 times a day', duration: '3 days', quantity: 9 }], sign: true });
  expect(await news()).toEqual({ pharmacy: ['New prescription RX-0001'] });
  const { prescriptions: [rx] } = await get('pharmacy', '/prescriptions');
  const x = await get('pharmacy', `/prescriptions/${rx.id}`);
  await post('pharmacy', `/prescriptions/${rx.id}/dispense`, { lines: [{ itemId: x.items[0].id, batchId: x.items[0].batches[0].id, qty: 9 }] });
  // Falling to the reorder level is told once, also to whoever handed it out, and to those answerable for the clinic.
  const low = ['Running low: Amoxicillin 500 mg'];
  expect(await news()).toEqual({ pharmacy: low, manager: low, owner: low });
  const { batches } = await get('pharmacy', `/stock/${med}`);
  await post('pharmacy', `/stock/batches/${batches[0].id}/adjust`, { counted: 15, reason: 'Damaged' });
  expect(await news()).toEqual({});

  await post('doctor', `/visits/${ids.visit}/sign`, { items: [{ serviceId: svc.plain.id, done: true }] });
  expect(await news()).toEqual({ reception: ['Ready to bill: Priya Nair'], finance: ['Ready to bill: Priya Nair'] });
  await post('reception', `/visits/${ids.visit}/invoice/issue`);
  const inv = await one(`SELECT id, number, total FROM invoices WHERE clinic_id = $1 AND status = 'issued'`, [c.clinicId]);
  expect(await news()).toEqual({ finance: [`Payment due on ${inv.number}`] });
  expect((await patientNews()).map((n) => [n.title, n.path])).toEqual([['You have a new bill', '/my/bills']]);
  await post('reception', `/invoices/${inv.id}/payments`, { payments: [{ method: 'cash', amount: 100 }] });
  expect(await news()).toEqual({ finance: ['Payment received: INR 100.00'] });
  expect((await patientNews()).map((n) => n.title)).toEqual(['Payment received: INR 100.00']);
  // The rest online: reception wasn't there to see it, so they hear too.
  const paymentId = ok(await priya.post(P('/bills/pay'), { clinic: C.slug })).url.split('/').at(-1);
  ok(await priya.post(P(`/test-gateway/${paymentId}`), { outcome: 'paid' }));
  const online = [`Paid online: INR ${(Number(inv.total) - 100).toFixed(2)}`];
  expect(await news()).toEqual({ finance: online, reception: online });
  await patientNews();

  const pay = await one(`SELECT id FROM invoice_payments WHERE invoice_id = $1 AND method = 'cash'`, [inv.id]);
  const note = await post('reception', '/credit-notes', { invoiceId: inv.id, paymentId: pay.id, kind: 'refund', amount: 50, method: 'cash', reason: 'Other', note: 'Overcharged' }, 201);
  const ask = [`Refund ${note.number} to approve`];
  expect(await news()).toEqual({ finance: ask, manager: ask, owner: ask });
  await post('manager', `/credit-notes/${note.id}/decide`, { action: 'reject', reason: 'Price is right' });
  expect(await news()).toEqual({ reception: [`Refund ${note.number} was rejected`] });
  await post('finance', '/collections/mismatch', { id: pay.id, note: 'Drawer shows 90' });
  expect(await news()).toEqual({ manager: ['A payment of INR 100.00 doesn’t match'], owner: ['A payment of INR 100.00 doesn’t match'] });
});

test('leave: the approvers, then the person; cancelled, the approvers again', async () => {
  const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const { types } = await get('reception', '/leave');
  const { request } = await post('reception', '/leave', { type: types[0].key, startDate: day(20), endDate: day(21) }, 201);
  const asked = await news();
  expect(asked.manager).toEqual(['QA reception asked for leave']);
  expect(Object.keys(asked).every((r) => ['manager', 'owner'].includes(r))).toBe(true);
  await post('manager', `/leave/${request.id}/approve`, {});
  expect((await news()).reception).toEqual(['Your leave is approved']);
  await post('reception', `/leave/${request.id}/cancel`);
  expect((await news()).manager).toEqual(['QA reception cancelled their leave']);
});

test('waiting list, "I’m here", a low rating, support access and a question', async () => {
  ok(await priya.post(P(`/c/${C.slug}/waitlist`), { serviceId: svc.plain.id, practitionerId: 'any' }), 201);
  expect(await news()).toEqual({ reception: ['Priya Nair joined the waiting list'] });
  await q(`UPDATE appointments SET starts_at = now(), ends_at = now() + interval '30 minutes', busy_until = now() + interval '30 minutes' WHERE id = $1`, [ids.booking]);
  for (let i = 0; i < 2; i++) ok(await priya.post(P(`/bookings/${ids.booking}/arrival`), { status: 'here' }));
  expect(await news()).toEqual({ reception: ['Priya Nair says they’re here'], doctor: ['Priya Nair says they’re here'] });
  await post('reception', `/visits/${ids.booking}/check-in`, { identityConfirmed: true });
  expect(await news()).toEqual({ doctor: ['Priya Nair has arrived'], nurse: ['Priya Nair has arrived'] });
  ok(await priya.post(P(`/bookings/${ids.visit}/feedback`), { rating: 1, comment: 'Long wait' }));
  expect(await news()).toEqual({ owner: ['A visit was rated 1 of 5'], manager: ['A visit was rated 1 of 5'] });
  expect((await admin.post(`/api/clinics/${c.clinicId}/support-access`, { reason: 'Look at the setup', hours: 1 })).status).toBeLessThan(300);
  expect(await news()).toEqual({ owner: ['CareDayDesk support asks to open your workspace'] });
  await patientNews();
  ok(await priya.post(P('/messages'), { clinic: C.slug, patientId: patient, text: 'May I eat before?' }), 201);
  await news();
  await post('reception', `/questions/${patient}`, { text: 'Yes' });
  expect((await patientNews()).map((n) => [n.title, n.path])).toEqual([[`${C.name} answered your question`, `/my/messages?clinic=${C.slug}`]]);
});

test('the daily check tells of expiring stock and days never closed, once', async () => {
  await q(`UPDATE stock_batches SET expires_on = current_date + 20 WHERE clinic_id = $1`, [c.clinicId]);
  await q(`UPDATE invoice_payments SET collected_at = now() - interval '2 days' WHERE clinic_id = $1 AND method = 'cash'`, [c.clinicId]);
  const check = () => execFileSync(process.execPath, ['--input-type=module', '-e', `
    const { checkClinic } = await import('./src/services/dailyNotifications.js'); const { pool } = await import('./src/db.js');
    await checkClinic((await pool.query("SELECT * FROM clinics WHERE slug = '${C.slug}'")).rows[0]); await pool.end();`], { cwd: SERVER_DIR, env: SERVER_ENV });
  await news();
  check();
  const first = await news();
  expect(first.pharmacy).toEqual(['1 batch expires soon']);
  expect(first.finance).toEqual([expect.stringMatching(/^Collections of .* aren’t closed$/)]);
  expect(Object.keys(first).sort()).toEqual(['finance', 'manager', 'owner', 'pharmacy']);
  check();
  expect(await news()).toEqual({});
});

test('preferences: important only, urgent only, my department; a role change hides what it no longer covers', async () => {
  const s = await get('reception', '/notifications/settings');
  expect(s.categories.map((x) => x.key)).toEqual(['appointments', 'arrivals', 'messages', 'billing', 'approvals', 'leave', 'tasks']);
  expect((await get('lab', '/notifications/settings')).categories.map((x) => x.key)).toEqual(['lab', 'approvals', 'leave', 'tasks']);
  expect((await call('reception', 'PUT', '/notifications/settings', { categories: { lab: 'all' } })).status).toBe(422);
  expect((await call('reception', 'PUT', '/notifications/settings', { categories: { billing: 'loud' } })).status).toBe(422);

  // Off: only urgent ones still come.
  ok(await call('doctor', 'PUT', '/notifications/settings', { categories: { arrivals: 'off' }, popups: false }));
  ok(await call('nurse', 'PUT', '/notifications/settings', { categories: { lab: 'important' } }));
  expect(await get('doctor', '/notifications')).toMatchObject({ popups: false });
  await news();
  await walkIn();
  expect(await news()).toEqual({ nurse: ['Priya Nair walked in'] });
  const { tests } = await get('doctor', '/lab/tests/offered').catch(() => ({ tests: null }));
  const test1 = tests?.[0]?.id ?? (await one('SELECT id FROM lab_tests WHERE clinic_id = $1', [c.clinicId])).id;
  const o = await post('doctor', `/patients/${patient}/lab-orders`, { tests: [test1], priority: 'routine' }, 201);
  expect(await news()).toEqual({ lab: [`New lab order ${o.number}`] });
  const u = await post('doctor', `/patients/${patient}/lab-orders`, { tests: [test1], priority: 'urgent' }, 201);
  expect(await news()).toEqual({ lab: [`Urgent lab order ${u.number}`], nurse: [`Urgent lab order ${u.number}`] });

  // Reception of another department asks for its own patients only.
  const [mine, theirs] = await q(`INSERT INTO clinic_departments (clinic_id, name) VALUES ($1, 'Dental'), ($1, 'Physio') RETURNING id`, [c.clinicId]);
  await q('UPDATE clinic_users SET department_id = $2 WHERE id = ANY($1)', [[ids.reception, ids.owner], mine.id]);
  await q('UPDATE clinic_users SET department_id = $2 WHERE id = $1', [ids.doctor, theirs.id]);
  expect(ok(await call('reception', 'PUT', '/notifications/settings', { onlyDepartment: true }))).toMatchObject({ department: 'Dental', onlyDepartment: true });
  const book = async (who, n) => {
    const slot = await freeTime(priya, C.slug, svc.plain.id, { practitioner: who, n });
    const h = await hold(priya, C.slug, { serviceId: svc.plain.id, practitionerId: who, ...slot });
    ok(await priya.post(P(`/holds/${h.hold.id}/details`), { agree: true, patientId: 'self', reason: 'Check', details: { name: 'Priya Nair', dateOfBirth: '1990-05-14', gender: 'Female', mobile: '98450 47001' } }, { headers: h.headers }));
  };
  await book(ids.doctor, 5);
  expect(await news()).toEqual({ doctor: ['Priya Nair booked online'] });
  await book(ids.owner, 9);
  expect(await news()).toEqual({ owner: ['Priya Nair booked online'], reception: ['Priya Nair booked online'] });

  // The nurse becomes finance: arrivals and lab disappear from the list and the count.
  const before = await get('nurse', '/notifications');
  expect(before.items.some((n) => n.category === 'arrivals')).toBe(true);
  await q(`UPDATE clinic_users SET role = 'finance' WHERE id = $1`, [ids.nurse]);
  const after = await get('nurse', '/notifications');
  expect(after.items.filter((n) => ['arrivals', 'lab'].includes(n.category))).toEqual([]);
  expect(after.unread).toBeLessThan(before.unread);
  await q(`UPDATE clinic_users SET role = 'nurse' WHERE id = $1`, [ids.nurse]);
});

test('history, filter and reading; a second screen follows; nobody reaches another person’s or clinic’s', async () => {
  const all = await get('reception', '/notifications/all');
  expect(all.counts.all).toBeGreaterThan(5);
  const bills = await get('reception', '/notifications/all?category=billing');
  expect(new Set(bills.items.map((n) => n.category))).toEqual(new Set(['billing']));
  const s = await stream(at('/notifications/stream'), cookie('reception'));
  await s.next();
  const n = all.items.find((x) => !x.read);
  // Someone else marking it does nothing.
  expect((await post('lab', '/notifications/read', { ids: [n.id] })).marked).toBe(0);
  expect((await post('reception', '/notifications/read', { ids: [n.id] })).marked).toBe(1);
  expect(await s.next()).toBe('change');
  await post('reception', '/notifications/read', { all: true });
  expect((await get('reception', '/notifications')).unread).toBe(0);
  s.close();
  expect((await call('reception', 'GET', '/notifications', null, OTHER.slug)).status).toBe(401);
  expect((await get('other', at('/notifications', OTHER.slug))).items).toEqual([]);
  for (const path of [at('/notifications/stream'), P('/notifications/stream')]) expect((await fetch(`${E2E.apiUrl}${path}`)).status).toBe(401);
  // Staff can't open the patient's list with their session, nor the patient the clinic's.
  expect((await call('reception', 'GET', P('/notifications'))).status).toBe(401);
  expect((await call('patient', 'GET', '/notifications')).status).toBe(401);
});

test('the patient’s list: live, read, and groups turned off', async () => {
  const s = await stream(P('/notifications/stream'), cookie('patient'));
  expect(await s.next()).toBe('ready');
  await patientNews();
  ok(await priya.put(P('/notifications/settings'), { off: ['bookings', 'nonsense'] }));
  expect((await get('patient', P('/notifications'))).groups.filter((g) => !g.on).map((g) => g.key)).toEqual(['bookings']);
  const slot = await freeTime(priya, C.slug, svc.plain.id, { practitioner: ids.owner, n: 12 });
  const a = (await post('reception', '/appointments', { patientId: patient, serviceId: svc.plain.id, practitionerId: ids.owner, mode: 'scheduled', ...slot, notify: true }, 201)).appointments[0];
  expect(await patientNews()).toEqual([]);
  // A cancellation by the clinic always arrives.
  await post('reception', `/appointments/${a.id}/status`, { action: 'cancel', reason: 'Patient asked' });
  expect(await s.next()).toBe('change');
  expect((await patientNews()).map((n) => n.title)).toEqual(['Your appointment was cancelled']);
  ok(await priya.post(P('/notifications/read'), { all: true }));
  expect((await get('patient', P('/notifications'))).unread).toBe(0);
  s.close();
});

test('an open stream doesn’t keep anyone signed in, and closes when the session ends', async () => {
  test.setTimeout(60_000);
  const before = (await one('SELECT last_seen_at FROM clinic_sessions WHERE token_hash = $1', [sha256(tokens.finance)])).last_seen_at;
  const s = await stream(at('/notifications/stream'), cookie('finance'));
  expect(await s.next()).toBe('ready');
  expect((await one('SELECT last_seen_at FROM clinic_sessions WHERE token_hash = $1', [sha256(tokens.finance)])).last_seen_at).toEqual(before);
  await q('DELETE FROM clinic_sessions WHERE token_hash = $1', [sha256(tokens.finance)]);
  expect(await s.next(28_000)).toBe('ended');
  await expect.poll(() => s.isOver()).toBe(true);
});
