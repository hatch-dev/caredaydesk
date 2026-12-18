// RFC 6238 time-based one-time passwords (Google Authenticator, Microsoft Authenticator, 1Password...).
import crypto from 'node:crypto';
import QRCode from 'qrcode';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;

export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = ((value << 8) | byte) & 0xffff;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = str.toUpperCase().replace(/[\s=]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = ALPHABET.indexOf(ch);
    if (idx < 0) throw new Error('Invalid base32 character');
    value = ((value << 5) | idx) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const generateTotpSecret = () => base32Encode(crypto.randomBytes(20));

function hotp(key, counter) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', key).update(buf).digest();
  const o = h[h.length - 1] & 0xf;
  const code = (((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3]) % 1_000_000;
  return String(code).padStart(6, '0');
}

/**
 * Checks a 6-digit code, allowing one step of clock drift either way.
 * Returns the matched time-step counter (store it to block replays) or null.
 */
export function verifyTotp(secret, code, { lastCounter = null } = {}) {
  const clean = String(code ?? '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(clean)) return null;
  const key = base32Decode(secret);
  const now = Math.floor(Date.now() / 1000 / STEP_SECONDS);
  for (let i = -1; i <= 1; i++) {
    const counter = now + i;
    if (lastCounter != null && counter <= Number(lastCounter)) continue;
    if (crypto.timingSafeEqual(Buffer.from(hotp(key, counter)), Buffer.from(clean))) return counter;
  }
  return null;
}

export async function totpEnrollment(secret, accountLabel, issuer) {
  const url =
    `otpauth://totp/${encodeURIComponent(`${issuer}:${accountLabel}`)}` +
    `?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP_SECONDS}`;
  const qr = await QRCode.toDataURL(url, { margin: 1, width: 200 });
  // issuer: the name the authenticator app lists the account under.
  return { qr, secret: secret.match(/.{1,4}/g).join(' '), issuer };
}
