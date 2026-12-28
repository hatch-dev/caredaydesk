// A payment reminder: the desk asks the patient to pay what is left on an issued invoice. Sent only when someone
// presses "Send reminder", at most once a day per invoice, on the channels chosen for the message (payment_due) in
// Messages that the patient agreed to.
import { config } from '../config.js';
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/http.js';
import { channelStatus } from '../lib/messaging.js';
import { dueOf } from './billing.js';
import { onlinePaymentsOn } from './clinicPayments.js';
import { mayTouchInvoice } from './invoiceList.js';
import { CHANNEL_LABEL, messageSettings, recipientOf, sendChosen } from './messages.js';

const KEY = 'payment_due';
const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id ?? ''));

/** The channels that reach this patient, in order; or an error that says why there is none. */
function channelsTo(settings, to) {
  if (!to?.mobile && !to?.email) throw new HttpError(409, 'NO_CONTACT', 'This patient has no mobile number or email address. Add one on their record first.');
  const ready = channelStatus();
  const usable = settings.auto[KEY].channels.filter((c) => ready[c] !== 'off' && (c === 'email' ? to.email : to.mobile));
  if (!usable.length) {
    const names = settings.auto[KEY].channels.map((c) => CHANNEL_LABEL[c]).join(', ');
    throw new HttpError(409, 'NO_CONTACT', `Payment reminders go by ${names}, and that doesn’t reach this patient. Add the missing contact detail, or choose other channels in Messages.`);
  }
  const agreed = settings.optedOnly ? usable.filter((c) => to.prefs?.[c]) : usable;
  if (!agreed.length) throw new HttpError(409, 'NO_CONSENT', 'This patient hasn’t agreed to get messages this way. Call them instead, or change it on their record if they agree.');
  return agreed;
}

/** Where to pay, in words: the bills page of the patient portal for someone with an account, else the clinic. */
async function whereToPay(clinic, patientId) {
  const has = (await query('SELECT 1 FROM patients p JOIN patient_accounts a ON a.id = p.account_id WHERE p.id = $1 AND a.closed_at IS NULL', [patientId])).rows.length > 0;
  if (!has) return 'You can pay at the clinic.';
  const url = `${config.clinicAppUrl}/my/bills`;
  return onlinePaymentsOn(clinic) ? `You can pay online at ${url} or at the clinic.` : `You can see the bill at ${url} and pay at the clinic.`;
}

/** POST /invoices/:id/reminder. Returns { sent: 'SMS', at }. */
export async function sendReminder({ clinic, user, ip }, id) {
  if (user.permissions?.['billing.invoices'] !== 'full') throw new HttpError(403, 'FORBIDDEN', 'Your role can’t send payment reminders.');
  const inv = isUuid(id) ? (await query('SELECT * FROM invoices WHERE id = $1 AND clinic_id = $2', [id, clinic.id])).rows[0] : null;
  if (!inv) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that invoice.');
  if (!(await mayTouchInvoice(clinic, user, inv.id))) throw new HttpError(403, 'FORBIDDEN', 'You can send reminders for your own patients’ invoices only.');
  const due = inv.status === 'issued' ? Math.max(0, dueOf(inv)) : 0;
  if (due <= 0.005) throw new HttpError(409, 'NOTHING_DUE', 'There is nothing left to pay on this invoice.');
  const busy = (await query(`SELECT 1 FROM patient_payments WHERE status = 'pending' AND allocations @> $1::jsonb LIMIT 1`, [JSON.stringify([{ invoiceId: inv.id }])])).rows[0];
  if (busy) throw new HttpError(409, 'PAYMENT_PENDING', 'The bank is still confirming an online payment for this invoice.');
  const settings = messageSettings(clinic);
  if (!settings.auto[KEY].on) throw new HttpError(409, 'MESSAGE_OFF', 'Payment reminders are turned off. The owner or a manager can turn them on in Messages.');
  const channels = channelsTo(settings, await recipientOf(clinic, inv.patient_id));
  // Claimed first, so two people pressing at once send one.
  const claimed = (await query(
    `UPDATE invoices SET reminded_at = now() WHERE id = $1 AND (reminded_at IS NULL OR reminded_at <= now() - interval '24 hours') RETURNING reminded_at`,
    [inv.id],
  )).rows[0];
  if (!claimed) throw new HttpError(409, 'REMINDED', 'A reminder for this invoice was sent in the last 24 hours. Try again tomorrow.');
  const vars = {
    amount: `${clinic.currency || 'INR'} ${due.toFixed(2)}`, invoice_number: inv.number, where_to_pay: await whereToPay(clinic, inv.patient_id),
  };
  let via = null;
  try {
    for (const channel of channels) {
      if ((await sendChosen(clinic, KEY, { patientId: inv.patient_id, channel, vars, sentBy: user.id })).status !== 'failed') {
        via = channel;
        break;
      }
    }
  } finally {
    // It reached nobody: the invoice keeps the reminder it had, and can be tried again.
    if (!via) await query('UPDATE invoices SET reminded_at = $2 WHERE id = $1', [inv.id, inv.reminded_at]);
  }
  if (!via) throw new HttpError(502, 'NOT_SENT', 'The reminder couldn’t be sent. Try again.');
  await query('UPDATE invoices SET reminded_via = $2 WHERE id = $1', [inv.id, CHANNEL_LABEL[via]]);
  await audit({
    actorType: 'clinic_user', actorId: user.id, action: 'invoice.reminded', clinicId: clinic.id, targetType: 'invoice', targetId: inv.id, ip,
    meta: { invoice: inv.number, amount: due, by: CHANNEL_LABEL[via] },
  });
  return { sent: CHANNEL_LABEL[via], at: claimed.reminded_at };
}
