// An independent RFC 6238 implementation (not the server's), so the tests act like a real authenticator app.
import crypto from 'node:crypto';
import { ADMIN } from './env.js';
import { one } from './db.js';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32Decode(str) {
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of str.toUpperCase().replace(/[\s=]/g, '')) {
    value = (value << 5) | ALPHABET.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const timeStep = () => Math.floor(Date.now() / 30_000);

/** The 6-digit code for a given 30-second time step. */
export function totpAt(secret, step) {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac('sha1', base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1] & 0xf;
  const code = (((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000;
  return String(code).padStart(6, '0');
}

/**
 * A code the server will accept now: inside its ±1 step drift window and newer than the last step used
 * (the server refuses reused steps). Waits for the next step if the window is used up.
 *
 * The previous step's code is used only while the current step has 10+ seconds left: it stops being accepted
 * when the step ends, and typing it into the page and submitting takes a moment.
 */
export async function freshCode(secret) {
  for (;;) {
    const { totp_last_counter: last } = await one('SELECT totp_last_counter FROM admins WHERE lower(email) = $1', [ADMIN.email]);
    const now = timeStep();
    const msLeftInStep = 30_000 - (Date.now() % 30_000);
    const earliest = msLeftInStep >= 10_000 ? now - 1 : now;
    const step = Math.max(earliest, last == null ? earliest : Number(last) + 1);
    if (step <= now + 1) return totpAt(secret, step);
    await new Promise((r) => setTimeout(r, 2000));
  }
}

/** A 6-digit code that is not valid anywhere in the current drift window. */
export function wrongCode(secret) {
  const valid = new Set([-1, 0, 1].map((d) => totpAt(secret, timeStep() + d)));
  let code;
  do code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  while (valid.has(code));
  return code;
}
