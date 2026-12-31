// A payment receipt as a PDF: attached to the email the patient gets, and downloaded from the portal (a bill's receipt
// or a booking deposit's). The same page the desk prints
// (client/src/clinic/visit/ReceiptSheet.jsx): keep the two alike.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { SERVER_ROOT } from '../config.js';
import { query } from '../db.js';
import { HttpError } from '../lib/http.js';
import { letterhead } from './letters.js';
import { regionFor } from './region.js';
import { invoicingOf } from './taxInvoices.js';
import { invoiceJson } from './visits.js';

const FONTS = path.join(path.dirname(fileURLToPath(import.meta.url)), '../assets/fonts');
const FONT_FILES = { regular: 'Poppins-Regular.ttf', bold: 'Poppins-SemiBold.ttf' };
const INK = '#1b2430';
const SOFT = '#4b5565';
const FAINT = '#667085';
const TEAL = '#0f7570';
const LINE = '#e4e7ec';
const LEFT = 48;
const RIGHT = 595.28 - 48;
const cents = (n) => Math.round(n * 100) / 100;

/** Text on the page, wrapped to `width`. */
function writer(doc) {
  for (const [name, file] of Object.entries(FONT_FILES)) doc.registerFont(name, path.join(FONTS, file));
  // A character the font doesn't have (it has Latin and Hindi) is left out: it would print as an empty box.
  const known = (text, font) => {
    const face = doc.font(font)._font.font;
    return [...String(text)].filter((ch) => /\s/.test(ch) || face.hasGlyphForCodePoint(ch.codePointAt(0))).join('');
  };
  const widthOf = (text, font, size) => doc.font(font).fontSize(size).widthOfString(text);
  /** Writes `text` with its first line's top at `y`; returns where the next line starts. */
  return function put(text, x, y, { font = 'regular', size = 9, color = SOFT, width = 230, align = 'left', gap = 1.5 } = {}) {
    const lines = [];
    for (const word of known(text, font).split(/\s+/).filter(Boolean)) {
      const joined = lines.length ? `${lines.at(-1)} ${word}` : word;
      if (lines.length && widthOf(joined, font, size) <= width) lines[lines.length - 1] = joined;
      else lines.push(word);
    }
    let top = y;
    for (const line of lines) {
      const w = widthOf(line, font, size);
      const at = align === 'right' ? x + width - w : align === 'center' ? x + (width - w) / 2 : x;
      doc.font(font).fontSize(size).fillColor(color).text(line, at, top + size * 1.08, { lineBreak: false, baseline: 'alphabetic' });
      top += size * 1.4 + gap;
    }
    return top;
  };
}

/** The clinic's logo, when it is one a PDF can hold (a PNG; an SVG can't be). */
function logoOf(doc, clinic) {
  if (!/\.png$/i.test(clinic.logo_path ?? '')) return null;
  try {
    const img = doc.openImage(fs.readFileSync(path.join(SERVER_ROOT, 'uploads', clinic.logo_path)));
    const scale = Math.min(110 / img.width, 46 / img.height);
    return { img, w: img.width * scale, h: img.height * scale };
  } catch (err) {
    console.warn('[receipt pdf] logo left out:', err.message);
    return null;
  }
}

/** How this clinic writes a day, a time and an amount. */
function wording(clinic, currency = clinic.currency || 'INR') {
  const tz = clinic.timezone || 'UTC';
  return {
    day: (at) => new Date(at).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: tz }),
    time: (at) => new Date(at).toLocaleTimeString('en-GB', { timeStyle: 'short', timeZone: tz }),
    money: (n) => new Intl.NumberFormat('en-IN', { style: 'currency', currency, maximumFractionDigits: Number(n) % 1 ? 2 : 0 }).format(n).replace(/\u00a0/g, ' '),
  };
}

const MARKS = {
  full: { text: 'Paid in full', color: '#15803d', w: 68 }, part: { text: 'Part paid', color: '#b45309', w: 58 },
  paid: { text: 'Paid', color: '#15803d', w: 40 }, refunded: { text: 'Refunded', color: SOFT, w: 60 },
};

/**
 * The page. `who`: two of { label, name, lines }; `pays`: { method, reference, amount } received with it; `sums`:
 * [label, amount] lines under the total, the last one (what is left to pay) in bold when `due`.
 */
function draw(doc, { clinic, head, taxId, number, when, mark: markKey, who, pays, total, sums, due, note, by, footer }) {
  const put = writer(doc);
  const rule = (y, color = LINE, w = 0.75, from = LEFT, to = RIGHT) => doc.moveTo(from, y).lineTo(to, y).lineWidth(w).strokeColor(color).stroke();

  // The clinic, and beside it what this is
  const logo = logoOf(doc, clinic);
  if (logo) doc.image(logo.img, LEFT, 48, { width: logo.w, height: logo.h });
  const cx = LEFT + (logo ? logo.w + 14 : 0);
  const cw = 325 - (cx - LEFT);
  let y = put(head.clinic, cx, 46, { font: 'bold', size: 15, color: INK, width: cw });
  for (const line of [head.address, [head.phone, head.email].filter(Boolean).join(' · '), taxId && `${taxId.label}: ${taxId.number}`]) {
    if (line) y = put(line, cx, y, { width: cw });
  }
  const side = { width: 170, align: 'right' };
  let ry = put('Payment receipt', RIGHT - 170, 47, { ...side, font: 'bold', size: 13, color: TEAL });
  ry = put(number, RIGHT - 170, ry, side);
  ry = put(when, RIGHT - 170, ry, side) + 4;
  const mark = MARKS[markKey];
  doc.roundedRect(RIGHT - mark.w, ry, mark.w, 18, 4).lineWidth(0.75).strokeColor(mark.color).stroke();
  put(mark.text, RIGHT - mark.w, ry + 2.8, { font: 'bold', size: 8.5, color: mark.color, width: mark.w, align: 'center' });
  y = Math.max(y, ry + 18, 48 + (logo?.h ?? 0)) + 12;
  rule(y, TEAL, 1.5);

  // Who paid, and for what
  y += 15;
  y = Math.max(y, ...who.map(({ label, name, lines }, i) => {
    const x = LEFT + i * 260;
    let t = put(label, x, y, { size: 8.5, color: FAINT });
    t = put(name, x, t, { font: 'bold', size: 10.5, color: INK });
    for (const line of lines.filter(Boolean)) t = put(line, x, t);
    return t;
  })) + 14;

  // How it was paid
  const reference = pays.some((x) => x.reference);
  const row = (cells, opts) => { cells.forEach(([text, x, more]) => text && put(text, x, y + 8, { ...opts, ...more })); };
  const num = { width: 110, align: 'right' };
  const cols = (a, b, c) => [[a, LEFT + 10], [reference ? b : '', LEFT + 190], [c, RIGHT - 120, num]];
  doc.rect(LEFT, y, RIGHT - LEFT, 28).fill('#e8f5f4');
  row(cols('Payment method', 'Reference', 'Amount'), { font: 'bold', size: 9, color: TEAL });
  y += 28;
  for (const x of pays) {
    row(cols(x.method, x.reference || '—', x.amount), { size: 10, color: INK });
    y += 31;
    rule(y);
  }

  // What it leaves to pay
  y += 13;
  const sx = RIGHT - 225;
  doc.roundedRect(sx, y, 225, 36, 6).fill(TEAL);
  put('Amount received', sx + 11, y + 10.5, { size: 10, color: '#ffffff' });
  put(total, sx + 95, y + 7.5, { font: 'bold', size: 14, color: '#ffffff', width: 120, align: 'right' });
  y += 41;
  sums.forEach(([label, value], i) => {
    const last = i === sums.length - 1;
    const bold = due && last;
    // An invoice paid in very many parts goes on to another page.
    if (y > 720) { doc.addPage(); y = 48; }
    put(label, sx + 11, y + 5, bold ? { font: 'bold', size: 10.5, color: INK } : { size: 9.5, width: 120 });
    put(value, sx + 115, y + 5, { font: bold ? 'bold' : 'regular', size: bold ? 10.5 : 9.5, color: INK, width: 100, align: 'right' });
    y += 24;
    if (!last) rule(y, LINE, 0.75, sx + 11, RIGHT - 10);
  });

  if (y > 700) { doc.addPage(); y = 48; }
  y += 26;
  if (note) y = put(note, LEFT, y, { width: RIGHT - LEFT, align: 'right' });
  if (by) y = put(`Received by ${by}`, LEFT, y, { width: RIGHT - LEFT, align: 'right' });
  y += 18;
  if (footer) {
    rule(y);
    put(footer, LEFT, y + 10, { width: RIGHT - LEFT, align: 'center' });
  }
}

/** The page as a file: { filename, content, contentType }. */
async function fileOf(page) {
  const doc = new PDFDocument({ size: 'A4', margin: 48, font: null, info: { Title: `Receipt ${page.number}`, Author: page.clinic.display_name } });
  const chunks = [];
  const done = new Promise((resolve, reject) => { doc.on('data', (c) => chunks.push(c)); doc.on('end', resolve); doc.on('error', reject); });
  draw(doc, page);
  doc.end();
  await done;
  return { filename: `Receipt-${page.number.replace(/[^\w.-]+/g, '-')}.pdf`, content: Buffer.concat(chunks), contentType: 'application/pdf' };
}

/** The receipt of a payment on an invoice. */
async function receiptFile(receiptId) {
  const { clinic_id: clinicId, invoice_id: invoiceId } = (await query('SELECT clinic_id, invoice_id FROM receipts WHERE id = $1', [receiptId])).rows[0];
  const [clinic, invoice] = (await Promise.all([
    query('SELECT * FROM clinics WHERE id = $1', [clinicId]), query('SELECT * FROM invoices WHERE id = $1', [invoiceId]),
  ])).map((x) => x.rows[0]);
  const patient = (await query('SELECT name, patient_no FROM patients WHERE id = $1', [invoice.patient_id])).rows[0];
  const inv = await invoiceJson(clinic, invoice);
  const r = inv.receipts.find((x) => x.id === receiptId);
  const { day, time, money } = wording(clinic);
  const earlier = r.payments.filter((x) => x.receiptId !== r.id);
  // What a credit note or a refund changed, so the figures always add up to the balance.
  const other = cents(inv.total - earlier.reduce((t, x) => t + x.amount, 0) - r.total - r.balance);
  const items = inv.items.length > 3 ? `${inv.items.length} items` : inv.items.map((x) => x.name).join(', ');
  return fileOf({
    clinic, head: await letterhead(clinic), taxId: inv.clinicTaxId, number: r.number, when: `${day(r.createdAt)}, ${time(r.createdAt)}`, mark: r.balance > 0 ? 'part' : 'full',
    who: [
      { label: 'Received from', name: patient.name, lines: [patient.patient_no, inv.billToTaxId && `Tax ID: ${inv.billToTaxId}`] },
      { label: 'For invoice', name: inv.number, lines: [inv.issuedAt && day(inv.issuedAt), items] },
    ],
    pays: r.payments.filter((x) => x.receiptId === r.id).map((x) => ({ method: x.methodLabel, reference: x.reference, amount: money(x.amount) })),
    total: money(r.total),
    sums: [
      ['Invoice total', money(inv.total)],
      ...earlier.map((x) => [x.method === 'deposit' ? x.methodLabel : `Paid earlier, ${x.methodLabel}`, `− ${money(x.amount)}`]),
      ...(other !== 0 ? [[other > 0 ? 'Credit notes' : 'Refunded', `${other > 0 ? '−' : '+'} ${money(Math.abs(other))}`]] : []),
      ['This receipt', `− ${money(r.total)}`],
      ['Balance due', money(Math.max(0, r.balance))],
    ],
    due: true, by: r.by, footer: inv.footer,
  });
}

/**
 * The receipt named in `text` (its number, or a message that has it) of this patient or someone on the same account
 * (bills of a family can be paid together), as email attachments. Empty when there is none or it can't be made: the
 * email still goes.
 */
export async function receiptFiles(clinicId, patientId, text) {
  try {
    const found = (await query(
      `SELECT r.id FROM receipts r JOIN invoices i ON i.id = r.invoice_id JOIN patients p ON p.id = i.patient_id JOIN patients me ON me.id = $2
        WHERE r.clinic_id = $1 AND (p.id = me.id OR p.account_id = me.account_id) AND position(r.number IN $3) > 0 ORDER BY length(r.number) DESC, r.created_at DESC LIMIT 1`,
      [clinicId, patientId, text],
    )).rows[0];
    return found ? [await receiptFile(found.id)] : [];
  } catch (err) {
    console.error('[receipt pdf] not attached:', err.message);
    return [];
  }
}

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id));
const notFound = () => new HttpError(404, 'NOT_FOUND', 'That receipt couldn’t be found.');

/** GET /portal/receipts/:id/pdf: the receipt of one of the account's bills. */
export async function portalReceiptPdf(account, id) {
  const own = isUuid(id) && (await query(
    'SELECT r.id FROM receipts r JOIN invoices i ON i.id = r.invoice_id JOIN patients p ON p.id = i.patient_id WHERE r.id = $1 AND p.account_id = $2', [id, account.id],
  )).rows[0];
  if (!own) throw notFound();
  return receiptFile(own.id);
}

/** GET /portal/payments/:id/receipt?format=pdf: the receipt of a deposit the account paid. */
export async function depositReceiptPdf(account, id) {
  const p = isUuid(id) && (await query(
    `SELECT p.*, a.ref, a.starts_at, coalesce(a.service_label, s.name) AS service, pt.name AS patient, pt.patient_no
       FROM patient_payments p LEFT JOIN appointments a ON a.id = p.appointment_id LEFT JOIN clinic_services s ON s.id = a.service_id LEFT JOIN patients pt ON pt.id = a.patient_id
      WHERE p.id = $1 AND p.account_id = $2 AND p.kind = 'deposit' AND p.receipt_no IS NOT NULL`,
    [id, account.id],
  )).rows[0];
  if (!p) throw notFound();
  const clinic = (await query('SELECT * FROM clinics WHERE id = $1', [p.clinic_id])).rows[0];
  const { day, time, money } = wording(clinic, p.currency);
  const refunded = p.status === 'refunded';
  return fileOf({
    clinic, head: await letterhead(clinic), taxId: clinic.tax_id ? { label: (await regionFor(clinic.country)).tax.idLabel, number: clinic.tax_id } : null,
    number: p.receipt_no, when: `${day(p.paid_at)}, ${time(p.paid_at)}`, mark: refunded ? 'refunded' : 'paid',
    who: [
      ...(p.patient ? [{ label: 'Received from', name: p.patient, lines: [p.patient_no] }] : []),
      ...(p.ref ? [{ label: 'For booking', name: p.ref, lines: [p.service, `${day(p.starts_at)}, ${time(p.starts_at)}`] }] : []),
    ],
    pays: [{ method: 'Booking deposit, paid online', amount: money(p.amount) }], total: money(p.amount),
    sums: refunded ? [['Refunded', `− ${money(p.amount)}`]] : [], note: refunded && p.refunded_at && [`Refunded on ${day(p.refunded_at)}`, p.refund_reason].filter(Boolean).join(': '),
    footer: invoicingOf(clinic).footer,
  });
}
