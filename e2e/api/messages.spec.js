// Messages (A04) through the API: the settings and their checks, a template with its placeholders, a booking
// confirmation sent once on the patient's first channel with the clinic's wording, reminders 24 h and 2 h before
// (once each, on the channels set for them), quiet hours, the follow-up due message, a cancellation, the delivery
// log with a failed message sent again by SMS, the patient's messages on their record, and what reception may do.
import { test, expect, freshApiServerPerFile } from '../support/fixtures.js';
import { one, q, resetAuthState } from '../support/db.js';
import { enrollAdmin, signIn } from '../support/flows.js';
import { OWNER_PASSWORD, acceptInvite, clinicWithOwner, freshClinicCode, removeClinics } from '../support/clinic.js';
import { AdminClient } from '../support/client.js';
import { E2E } from '../support/env.js';
import { makeBookable } from '../support/portal.js';

freshApiServerPerFile();

const C = { name: 'QA Messages Dental', slug: 'qa-e2e-messages', ownerEmail: 'qa-messages-owner@example.test' };
const at = (path) => `/api/clinic/${C.slug}${path}`;
let adminSecret;
let c;
let svc;

const todayIn = (tz) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date());
const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const hourIn = (tz) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
const hh = (h) => `${String((h + 24) % 24).padStart(2, '0')}:00`;

test.beforeAll(async () => {
  await resetAuthState();
  ({ secret: adminSecret } = await enrollAdmin());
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
});
test.afterAll(() => removeClinics([C.slug]));

async function owner(newClient) {
  const client = await newClient();
  expect((await client.post(at('/auth/login'), { email: C.ownerEmail, password: OWNER_PASSWORD })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(c.secret, c.ownerId) })).status).toBe(200);
  return client;
}

async function reception(newClient, ownerClient) {
  const res = await ownerClient.post(at('/staff'), { name: 'Anita R', email: 'qa-messages-desk@example.test', role: 'reception', mobile: '+91 98450 24444', mobileCountry: 'IN' });
  expect(res.status, JSON.stringify(res.json)).toBe(201);
  const client = await newClient();
  const { secret } = await acceptInvite(client.ctx, res.json.staff.id, 'Messages-Desk-2026');
  expect((await client.post(at('/auth/login'), { email: 'qa-messages-desk@example.test', password: 'Messages-Desk-2026' })).status).toBe(200);
  expect((await client.post(at('/auth/mfa'), { code: await freshClinicCode(secret, res.json.staff.id) })).status).toBe(200);
  return client;
}

const logOf = (template) => q(`SELECT channel, recipient, status, body, subject FROM message_log WHERE clinic_id = $1 AND template = $2 ORDER BY created_at`, [c.clinicId, template]);

test('automatic messages: settings, wording, channels, reminders, quiet hours, the log and sending a failed one again', async ({ newClient }) => {
  const desk = await owner(newClient);
  const tz = (await one('SELECT timezone FROM clinics WHERE id = $1', [c.clinicId])).timezone || 'UTC';

  // Defaults: everything on but the intake form request; patients' own channels; quiet 21:00–08:00.
  const page = (await desk.get(at('/messages'))).json;
  expect(page.channels).toEqual({ whatsapp: 'test', sms: 'test', email: 'test' });
  expect(page.canManage).toBe(true);
  expect(page.auto.booking_confirmed).toEqual({ on: true, channels: ['whatsapp', 'sms', 'email'] });
  expect(page.auto.reminder_2h).toEqual({ on: true, channels: ['sms'], timing: 2 });
  expect(page.auto.intake_form.on).toBe(false);
  expect(page).toMatchObject({ optedOnly: true, quiet: { on: true, from: '21:00', to: '08:00' } });
  expect(page.messages.find((m) => m.key === 'receipt')).toMatchObject({ manual: true });

  // Checks: every message needs a channel; quiet hours need two different times.
  const settings = (over = {}) => ({ auto: page.auto, optedOnly: true, quiet: page.quiet, ...over });
  const bad = await desk.put(at('/messages/settings'), settings({
    auto: { ...page.auto, reminder_2h: { on: true, channels: [] } }, quiet: { on: true, from: '21:00', to: '21:00' },
  }));
  expect(bad.status).toBe(422);
  expect(bad.json.error.fields).toEqual({ 'auto.reminder_2h': 'Choose at least one channel', 'quiet.to': 'Use a different time from the start' });

  // The 2-hour reminder by SMS or email; quiet hours off for now.
  const saved = await desk.put(at('/messages/settings'), settings({
    auto: { ...page.auto, reminder_2h: { on: true, channels: ['email', 'sms'] }, booking_confirmed: { on: false, channels: ['whatsapp', 'sms', 'email'] } },
    quiet: { ...page.quiet, on: false },
  }));
  expect(saved.status, JSON.stringify(saved.json)).toBe(200);
  expect(saved.json.changed).toEqual(['Reminder 2 hours before: SMS, email', 'Quiet hours off']);
  const after = (await desk.get(at('/messages'))).json;
  expect(after.auto.booking_confirmed.on).toBe(true); // always sent
  expect(after.quiet).toEqual({ on: false, from: '21:00', to: '08:00' });
  const audit = await one(`SELECT meta FROM audit_log WHERE clinic_id = $1 AND action = 'clinic.updated' ORDER BY created_at DESC LIMIT 1`, [c.clinicId]);
  expect(audit.meta).toMatchObject({ section: 'Messages', changed: 'Reminder 2 hours before: SMS, email; Quiet hours off' });

  // When the timed messages go out (AD-02).
  expect(page.messages.find((m) => m.key === 'followup_due').timing.options.map((o) => o.label)).toEqual(['1 day before', '2 days before', '3 days before', '7 days before']);
  const timed = (n) => desk.put(at('/messages/settings'), settings({ auto: { ...after.auto, reminder_24h: { ...after.auto.reminder_24h, timing: n } }, quiet: after.quiet }));
  expect((await timed(5)).json.error.fields).toEqual({ 'auto.reminder_24h': 'Choose when it is sent' });
  expect((await timed(48)).json.changed).toEqual(['Reminder 24 hours before: sent 48 hours before']);
  expect((await desk.get(at('/messages'))).json.auto.reminder_24h.timing).toBe(48);
  expect((await timed(24)).json.changed).toEqual(['Reminder 24 hours before: sent 24 hours before']);

  // Wording: only the message's own placeholders.
  const tpl = after.templates.booking_confirmed;
  const wrong = await desk.put(at('/messages/templates/booking_confirmed'), { ...tpl, whatsapp: 'Hi {patient_first_name}, your result is {diagnosis}' });
  expect(wrong.status).toBe(422);
  expect(wrong.json.error.fields.whatsapp).toMatch(/^\{diagnosis\} can’t be used here\. Use: \{patient_first_name\}/);
  const own = await desk.put(at('/messages/templates/booking_confirmed'), { ...tpl, whatsapp: 'Hi {patient_first_name}! {service} on {date} at {time}. Ref {ref}. {manage_link}' });
  expect(own.json).toEqual({ changed: true });
  expect((await desk.put(at('/messages/templates/nope'), tpl)).status).toBe(404);

  // A patient who chose WhatsApp and email. The confirmation goes once, on WhatsApp, in the clinic's words.
  const reg = await desk.post(at('/patients'), {
    firstName: 'Priya', lastName: 'Sharma', dateOfBirth: '1990-04-12', gender: 'Female', mobile: '98450 31009', email: 'qa-msg-priya@example.test',
    prefs: { whatsapp: true, sms: false, email: true },
  });
  expect(reg.status, JSON.stringify(reg.json)).toBe(201);
  const priya = reg.json.patient;
  const day = addDays(todayIn(tz), 3);
  const free = (await desk.get(at(`/desk/times?serviceId=${svc.plain.id}&practitionerId=any&date=${day}`))).json.times.find((t) => t.free);
  const booked = await desk.post(at('/appointments'), { patientId: priya.id, serviceId: svc.plain.id, practitionerId: 'any', date: day, time: free.time });
  expect(booked.status, JSON.stringify(booked.json)).toBe(201);
  expect(booked.json.sent).toEqual(['WhatsApp']);
  const apptId = booked.json.appointments[0].id;
  const ref = (await one('SELECT ref FROM appointments WHERE id = $1', [apptId])).ref;
  const [confirmation] = await logOf('booking_confirmed');
  expect(confirmation).toMatchObject({ channel: 'whatsapp', recipient: '+91 98450 31009', status: 'logged' });
  expect(confirmation.body).toMatch(new RegExp(`^Hi Priya! ${svc.plain.name} on \\w{3} \\d+ \\w{3} at ${free.time}\\. Ref ${ref}\\. call `));
  expect(await logOf('intake_form')).toEqual([]); // off

  // 24 h before: once, on WhatsApp (her first channel among WhatsApp and SMS).
  const run = async () => (await desk.post(at('/messages/run-due'))).json;
  await q(`UPDATE appointments SET starts_at = now() + interval '20 hours', ends_at = now() + interval '20 hours 30 minutes', confirmed_at = now() - interval '2 days' WHERE id = $1`, [apptId]);
  expect(await run()).toEqual({ sent: 1 });
  expect(await run()).toEqual({ sent: 0 });
  expect((await logOf('reminder_24h')).map((m) => m.channel)).toEqual(['whatsapp']);
  // 2 h before: SMS or email, and she didn't choose SMS, so email, with the default wording.
  await q(`UPDATE appointments SET starts_at = now() + interval '90 minutes', ends_at = now() + interval '2 hours' WHERE id = $1`, [apptId]);
  expect(await run()).toEqual({ sent: 1 });
  const [twoHours] = await logOf('reminder_2h');
  expect(twoHours).toMatchObject({ channel: 'email', recipient: 'qa-msg-priya@example.test' });
  expect(twoHours.subject).toMatch(/^Today at \d\d:\d\d: /);
  expect(twoHours.body).toMatch(/^Reminder: your .* at QA Messages Dental is today at \d\d:\d\d\. See you soon\.$/);

  // Quiet hours (now inside them): nothing scheduled goes out. Then the follow-up due in 2 days is sent.
  const hour = hourIn(tz);
  expect((await desk.put(at('/messages/settings'), settings({ auto: after.auto, quiet: { on: true, from: hh(hour - 1), to: hh(hour + 2) } }))).status).toBe(200);
  await q(`INSERT INTO patient_recalls (clinic_id, patient_id, service_id, label, remind_on) VALUES ($1, $2, $3, 'Check-up', $4)`, [c.clinicId, priya.id, svc.plain.id, addDays(todayIn(tz), 2)]);
  expect(await run()).toEqual({ sent: 0, quiet: true });
  expect((await desk.put(at('/messages/settings'), settings({ auto: after.auto, quiet: { on: false, from: '21:00', to: '08:00' } }))).status).toBe(200);
  expect(await run()).toEqual({ sent: 1 });
  expect(await run()).toEqual({ sent: 0 });
  const [followUp] = await logOf('followup_due');
  expect(followUp).toMatchObject({ channel: 'whatsapp' });
  expect(followUp.body).toMatch(new RegExp(`^Priya, your follow-up \\(${svc.plain.name}\\) at QA Messages Dental is due on `));
  // Turned off in the portal ("Follow-up reminders from my clinic"): not sent.
  const acc = await one(`INSERT INTO patient_accounts (mobile, prefs) VALUES ('+91 90000 00077', '{"whatsapp": true, "sms": false, "email": true, "followups": false}') RETURNING id`);
  await q('UPDATE patients SET account_id = $2 WHERE id = $1', [priya.id, acc.id]);
  await q(`INSERT INTO patient_recalls (clinic_id, patient_id, service_id, label, remind_on) VALUES ($1, $2, $3, 'Check-up', $4)`, [c.clinicId, priya.id, svc.plain.id, addDays(todayIn(tz), 1)]);
  expect(await run()).toEqual({ sent: 0 });
  await q('UPDATE patients SET account_id = NULL WHERE id = $1', [priya.id]);
  await q('DELETE FROM patient_accounts WHERE id = $1', [acc.id]);

  // Cancelled at the desk: she is told (WhatsApp).
  const cancel = await desk.post(at(`/appointments/${apptId}/status`), { action: 'cancel', reason: 'Clinic closed' });
  expect(cancel.json).toMatchObject({ status: 'cancelled', sent: ['WhatsApp'] });
  expect((await logOf('booking_cancelled'))[0].body).toMatch(/is cancelled\. To book again: call /);

  // A failed WhatsApp message (as a provider would report it), sent again by SMS.
  const failed = await one(
    `INSERT INTO message_log (clinic_id, channel, recipient, template, status, error, patient_id, body)
     VALUES ($1, 'whatsapp', '+91 98450 31009', 'reminder_24h', 'failed', 'Number not on WhatsApp', $2, 'Reminder: see you tomorrow') RETURNING id`,
    [c.clinicId, priya.id],
  );
  const failedOnly = (await desk.get(at('/messages/log?failed=1'))).json;
  expect(failedOnly.rows).toEqual([expect.objectContaining({
    id: failed.id, patient: { id: priya.id, name: 'Priya Sharma' }, message: 'Reminder (24 hours before)', channel: 'whatsapp', status: 'failed', error: 'Number not on WhatsApp', resent: false,
  })]);
  expect((await desk.post(at(`/messages/log/${failed.id}/resend`), { channel: 'fax' })).status).toBe(422);
  const again = await desk.post(at(`/messages/log/${failed.id}/resend`), { channel: 'sms' });
  expect(again.json).toEqual({ ok: true, channel: 'SMS' });
  expect((await desk.post(at(`/messages/log/${failed.id}/resend`), { channel: 'sms' })).json.error.code).toBe('ALREADY_SENT');
  const log = (await desk.get(at('/messages/log'))).json.rows;
  expect(log[0]).toMatchObject({ channel: 'sms', status: 'logged', result: 'Sent (test mode)', retry: true, by: expect.any(String) });
  expect(log.find((r) => r.id === failed.id).resent).toBe(true);
  expect(await one(`SELECT body FROM message_log WHERE retry_of = $1`, [failed.id])).toEqual({ body: 'Reminder: see you tomorrow' });
  // A message that went out can't be "retried".
  const sentId = (await one(`SELECT id FROM message_log WHERE clinic_id = $1 AND template = 'booking_confirmed'`, [c.clinicId])).id;
  expect((await desk.post(at(`/messages/log/${sentId}/resend`), {})).json.error.code).toBe('NOT_FAILED');

  // Everything sent to her is on her record.
  const record = (await desk.get(at(`/patients/${priya.id}`))).json;
  expect(record.messages.map((m) => m.message)).toEqual(expect.arrayContaining(['Booking confirmation', 'Reminder (24 hours before)', 'Reminder (2 hours before)', 'Follow-up due', 'Cancelled']));
  expect(record.messages).toHaveLength(7);

  // Reception sees the page and the log but can't change the settings or the wording.
  const anita = await reception(newClient, desk);
  expect((await anita.get(at('/messages'))).json.canManage).toBe(false);
  expect((await anita.get(at('/messages/log'))).status).toBe(200);
  expect((await anita.put(at('/messages/settings'), settings())).status).toBe(403);
  expect((await anita.put(at('/messages/templates/booking_confirmed'), tpl)).status).toBe(403);
});
