// Email and SMS delivery. Without SMTP / an SMS provider (development), messages are written to
// server/.outbox and printed to the console so invite links can be opened locally.
import fs from 'node:fs';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { config, SERVER_ROOT } from '../config.js';
import { query } from '../db.js';

const { outboxDir } = config;

const transporter = config.smtp.host
  ? nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
      // Fail fast (defaults are 30 s to 2 min): sending happens while the admin waits, e.g. creating a clinic.
      dnsTimeout: 10_000,
      connectionTimeout: 15_000,
      greetingTimeout: 15_000,
    })
  : null;

export const deliveryModes = () => ({
  email: transporter ? 'smtp' : config.isProd ? 'not configured' : 'dev-log',
  sms: config.smsProvider,
  whatsapp: config.whatsappProvider,
});

/** Per channel: 'connected' (a real provider), 'test' (development: written to server/.outbox) or 'off'. */
export function channelStatus() {
  const devLog = (mode) => (mode === 'dev-log' ? (config.isProd ? 'off' : 'test') : 'off');
  return { whatsapp: devLog(config.whatsappProvider), sms: devLog(config.smsProvider), email: transporter ? 'connected' : devLog('dev-log') };
}

// Patient messages (patientId given, or someone on the waiting list) keep their subject and text, for the patient's record and for sending again.
async function logMessage({ clinicId, channel, recipient, template, status, error = null, patientId = null, subject = null, body = null, retryOf = null, sentBy = null }) {
  const keep = patientId != null || template === 'waitlist_offer';
  return (await query(
    `INSERT INTO message_log (clinic_id, channel, recipient, template, status, error, patient_id, subject, body, retry_of, sent_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
    [clinicId, channel, recipient, template, status, error, patientId, keep ? subject : null, keep ? body : null, retryOf, sentBy],
  ).catch((e) => console.error('[messaging] could not write message_log', e.message)))?.rows?.[0]?.id;
}

function writeToOutbox(channel, to, content, attachments = []) {
  fs.mkdirSync(outboxDir, { recursive: true });
  const safeTo = to.replace(/[^a-z0-9@.+-]/gi, '_');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = path.join(outboxDir, `${stamp}-${channel}-${safeTo}.txt`);
  fs.writeFileSync(file, `To: ${to}\n\n${content}\n${attachments.map((a) => `\nAttached: ${a.filename}\n`).join('')}`);
  for (const a of attachments) fs.writeFileSync(path.join(outboxDir, `${stamp}-attached-${a.filename}`), a.content);
  console.log(`[dev ${channel}] to ${to} -> ${path.relative(SERVER_ROOT, file)}`);
}

// Network hiccups (DNS lookup, dropped or timed-out connection) are worth one more try; a refused login or address isn't.
const TRANSIENT = new Set(['EDNS', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ESOCKET', 'ECONNECTION']);
async function sendWithRetry(message) {
  try {
    return await transporter.sendMail(message);
  } catch (err) {
    if (!TRANSIENT.has(err.code)) throw err;
    console.warn(`[email] ${err.code} sending to ${message.to}; retrying once`);
    await new Promise((r) => setTimeout(r, 2000));
    return transporter.sendMail(message);
  }
}

/** Returns { status: 'sent' | 'logged' | 'failed', error? } and never throws. */
export async function sendEmail({ to, subject, text, html, attachments = [], clinicId = null, template, ...more }) {
  const log = (status, error) => logMessage({ clinicId, channel: 'email', recipient: to, template, status, error, subject, body: text, ...more });
  try {
    if (transporter) {
      await sendWithRetry({ from: config.mailFrom, to, subject, text, html, attachments });
      return { status: 'sent', id: await log('sent') };
    }
    if (config.isProd) throw new Error('Email is not configured (SMTP_HOST is empty).');
    writeToOutbox('email', to, `Subject: ${subject}\n\n${text}`, attachments);
    return { status: 'logged', id: await log('logged') };
  } catch (err) {
    console.error(`[email] to ${to} failed:`, err.message);
    return { status: 'failed', error: err.message, id: await log('failed', err.message) };
  }
}

// SMS and WhatsApp: only the development log so far (no provider is connected); a real provider goes here.
async function sendText(channel, provider, { to, body, clinicId = null, template, ...more }) {
  const log = (status, error) => logMessage({ clinicId, channel, recipient: to, template, status, error, body, ...more });
  const name = channel === 'sms' ? 'SMS' : 'WhatsApp';
  try {
    if (provider === 'dev-log') {
      if (config.isProd) throw new Error(`No ${name} provider is connected.`);
      writeToOutbox(channel, to, body);
      return { status: 'logged', id: await log('logged') };
    }
    throw new Error(`Unknown ${name} provider "${provider}".`);
  } catch (err) {
    console.error(`[${channel}] to ${to} failed:`, err.message);
    return { status: 'failed', error: err.message, id: await log('failed', err.message) };
  }
}

export const sendSms = (msg) => sendText('sms', config.smsProvider, msg);
export const sendWhatsApp = (msg) => sendText('whatsapp', config.whatsappProvider, msg);
