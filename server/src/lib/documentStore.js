// Patient documents on disk: checked by their first bytes (never by name or the browser's type), optionally scanned
// by ClamAV, and encrypted with AES-256-GCM before they are written. The key comes from APP_SECRET: keep APP_SECRET
// with the backups, or the backed-up documents can't be opened.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { config } from '../config.js';
import { HttpError } from './http.js';

const KEY = crypto.createHash('sha256').update(`cdd-documents:${config.appSecret}`).digest();

/** The file types a clinic may attach, by signature. */
export function sniffDocument(buf) {
  if (!buf || buf.length < 12) return null;
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: 'pdf' };
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString('latin1') === 'PNG') return { mime: 'image/png', ext: 'png' };
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}

/** 'clean' or 'not_scanned' (no scanner set up); throws when a virus is found or the scanner can't be reached. */
export async function scanDocument(buf) {
  if (!config.clamd) return 'not_scanned';
  const reply = await clamdInstream(buf).catch(() => null);
  if (reply == null) throw new HttpError(503, 'SCAN_UNAVAILABLE', 'We couldn’t check the file for viruses just now. Try again in a minute.');
  if (/FOUND/.test(reply)) throw new HttpError(422, 'FILE_INFECTED', 'This file contains a virus and wasn’t saved.', { fields: { file: 'This file contains a virus' } });
  if (!/\bOK\b/.test(reply)) throw new HttpError(503, 'SCAN_UNAVAILABLE', 'We couldn’t check the file for viruses just now. Try again in a minute.');
  return 'clean';
}

/** ClamAV's INSTREAM command: the file in length-prefixed chunks, then a zero length. */
export function clamdInstream(buf, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection(config.clamd);
    let out = '';
    sock.setTimeout(timeoutMs, () => sock.destroy(new Error('clamd timed out')));
    sock.on('error', reject);
    sock.on('data', (d) => { out += d.toString('utf8'); });
    sock.on('end', () => resolve(out.replace(/\0/g, '').trim()));
    sock.on('connect', () => {
      sock.write('zINSTREAM\0');
      for (let i = 0; i < buf.length; i += 64 * 1024) {
        const chunk = buf.subarray(i, i + 64 * 1024);
        const len = Buffer.alloc(4);
        len.writeUInt32BE(chunk.length);
        sock.write(len);
        sock.write(chunk);
      }
      sock.end(Buffer.alloc(4));
    });
  });
}

/** Is the scanner answering? For System health. */
export async function scannerStatus() {
  if (!config.clamd) return { mode: 'Not set up', ok: null };
  const pong = await new Promise((resolve) => {
    const sock = net.createConnection(config.clamd);
    let out = '';
    sock.setTimeout(3000, () => sock.destroy());
    sock.on('error', () => resolve(null));
    sock.on('close', () => resolve(out));
    sock.on('data', (d) => { out += d.toString('utf8'); });
    sock.on('connect', () => sock.end('zPING\0'));
  });
  return pong && /PONG/.test(pong) ? { mode: 'ClamAV', ok: true } : { mode: 'ClamAV not answering', ok: false };
}

const fileOf = (key) => {
  if (!/^[0-9a-f-]{36}\.bin$/.test(key)) throw new Error('bad storage key');
  return path.join(config.documentsDir, key);
};

/** Encrypts and writes the file; returns what the database keeps. */
export function storeDocument(buf) {
  const key = `${crypto.randomUUID()}.bin`;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const ct = Buffer.concat([cipher.update(buf), cipher.final()]);
  fs.mkdirSync(config.documentsDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(fileOf(key), ct, { mode: 0o600 });
  return { storageKey: key, iv: iv.toString('base64'), authTag: cipher.getAuthTag().toString('base64'), sha256: crypto.createHash('sha256').update(buf).digest('hex') };
}

/** Reads and decrypts a stored document (the tag check fails on any change to the file). */
export function readDocument(row) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(row.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(row.auth_tag, 'base64'));
  let ct;
  try {
    ct = fs.readFileSync(fileOf(row.storage_key));
  } catch {
    throw new HttpError(404, 'NOT_FOUND', 'That document’s file is missing.');
  }
  return Buffer.concat([decipher.update(ct), decipher.final()]);
}

export const discardDocument = (key) => fs.rm(fileOf(key), { force: true }, () => {});

/** Sends a document to the browser: shown in a sandbox (no scripts), never cached, never type-guessed. */
export function sendDocument(res, row, buf, download = false) {
  const name = row.file_name.replace(/[\r\n"]/g, '');
  const ascii = name.replace(/[^\x20-\x7e]/g, '_');
  res.setHeader('Content-Type', row.mime);
  res.setHeader('Content-Length', buf.length);
  res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Images can't run anything; a page-wide policy would stop the browser's own PDF viewer, so PDFs go without one.
  if (row.mime === 'application/pdf') res.removeHeader('Content-Security-Policy');
  else res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'");
  res.end(buf);
}
