// A first online booking makes an account from the email typed on the form, so the email is checked first: a 6-digit
// code is sent to it and typed back. The code belongs to the booking in progress (its hold token), so someone else's
// code, or one for another address, doesn't count.
import crypto from 'node:crypto';
import { query, tx } from '../db.js';
import { hmac } from '../lib/crypto.js';
import { renderEmail } from '../lib/emailTemplate.js';
import { HttpError, validationError } from '../lib/http.js';
import { sendEmail } from '../lib/messaging.js';

const CODE_MINUTES = 10;
const RESEND_SECONDS = 30;
const MAX_TRIES = 5;
const MAX_PER_ADDRESS = 5; // an hour, whoever asks
const MAX_PER_BOOKING = 8; // an hour, to any address
const VERIFIED_HOURS = 2;

const codeHash = (id, code) => hmac(`booking-email:${id}:${code}`);

/** Did this booking confirm this email? `proof` is the hold's token hash. */
export async function emailVerified(proof, email) {
  if (!proof) return false;
  return (await query(
    `SELECT 1 FROM patient_otps WHERE proof_hash = $1 AND destination = $2 AND consumed_at > now() - make_interval(hours => $3) LIMIT 1`,
    [proof, email, VERIFIED_HOURS],
  )).rows.length > 0;
}

/** Sends a code to the email. Returns { sentTo, resendAfter }, or { verified: true } when it was confirmed already. */
export async function sendBookingCode(proof, email, clinic, ip = null) {
  if (await emailVerified(proof, email)) return { verified: true };
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const id = crypto.randomUUID();
  await tx(async (t) => {
    // One at a time per address, so two quick presses don't both pass the limits.
    await t.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`booking-email:${email}`]);
    // Codes are of no use after a day.
    await t.query(`DELETE FROM patient_otps WHERE proof_hash IS NOT NULL AND created_at < now() - interval '1 day'`);
    const n = (await t.query(
      `SELECT count(*) FILTER (WHERE destination = $2)::int AS address, count(*) FILTER (WHERE proof_hash = $1)::int AS booking,
              extract(epoch FROM now() - max(created_at) FILTER (WHERE proof_hash = $1 AND destination = $2)) AS since
         FROM patient_otps WHERE proof_hash IS NOT NULL AND (destination = $2 OR proof_hash = $1) AND created_at > now() - interval '1 hour'`,
      [proof, email],
    )).rows[0];
    if (n.since != null && Number(n.since) < RESEND_SECONDS) {
      const wait = Math.ceil(RESEND_SECONDS - Number(n.since));
      throw new HttpError(429, 'TOO_SOON', `Wait ${wait} seconds before asking for another code.`, { resendAfter: wait });
    }
    if (n.address >= MAX_PER_ADDRESS || n.booking >= MAX_PER_BOOKING) {
      throw new HttpError(429, 'TOO_MANY', `We’ve sent several codes already. Check your inbox and spam folder, try again in an hour, or call ${clinic.phone || 'the clinic'} to book.`);
    }
    await t.query(
      `INSERT INTO patient_otps (id, channel, destination, code_hash, expires_at, ip, proof_hash) VALUES ($1, 'email', $2, $3, now() + make_interval(mins => $4), $5, $6)`,
      [id, email, codeHash(id, code), CODE_MINUTES, ip, proof],
    );
  });
  const subject = `${code} is your code to book with ${clinic.display_name}`;
  const sent = await sendEmail({
    to: email,
    subject,
    ...renderEmail({
      subject,
      preheader: `Type it on the booking page. It works for ${CODE_MINUTES} minutes.`,
      eyebrow: clinic.display_name,
      heading: 'Confirm your email',
      greeting: 'Hello,',
      paragraphs: [`Type this code on the booking page to confirm your email and finish booking with ${clinic.display_name}.`],
      highlight: { label: 'Your code', value: code },
      details: [['Code works for', `${CODE_MINUTES} minutes`]],
      note: 'If you didn’t ask for this, ignore this email. Nobody can book with your email without the code.',
      footer: 'You’re getting this because someone typed this email on a CareDayDesk booking page.',
    }),
    template: 'patient_booking_code',
  });
  if (sent.status === 'failed') {
    await query('DELETE FROM patient_otps WHERE id = $1', [id]);
    throw validationError({ email: 'We couldn’t send a code to this email. Check it and try again.' });
  }
  return { sentTo: email, resendAfter: RESEND_SECONDS };
}

/** Checks the last code sent for this booking and email: five tries per code. */
export async function checkBookingCode(proof, email, typed) {
  if (await emailVerified(proof, email)) return { verified: true };
  const wrong = (message) => validationError({ code: message });
  const code = String(typed ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(code)) throw wrong('Enter the 6-digit code');
  const last = (await query(
    `SELECT id, attempts, expires_at < now() AS expired FROM patient_otps WHERE proof_hash = $1 AND destination = $2 ORDER BY created_at DESC LIMIT 1`,
    [proof, email],
  )).rows[0];
  if (!last || last.expired) throw wrong('That code has expired. Send a new one.');
  // The try is counted before the code is compared, so tries sent at the same time can't get past the limit.
  const row = (await query(
    `UPDATE patient_otps SET attempts = attempts + 1 WHERE id = $1 AND attempts < $2 AND expires_at > now() RETURNING code_hash`,
    [last.id, MAX_TRIES],
  )).rows[0];
  if (!row) throw wrong('Too many tries. Send a new code.');
  if (!crypto.timingSafeEqual(Buffer.from(row.code_hash), Buffer.from(codeHash(last.id, code)))) {
    throw wrong('That code doesn’t match. Check the email and try again.');
  }
  await query('UPDATE patient_otps SET consumed_at = now() WHERE id = $1', [last.id]);
  return { verified: true };
}
