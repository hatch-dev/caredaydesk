// A payment receipt as a PDF, attached to the email the patient gets. The same page the desk prints
// (client/src/clinic/visit/ReceiptSheet.jsx): keep the two alike.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import PDFDocument from 'pdfkit';
import { SERVER_ROOT } from '../config.js';
import { query } from '../db.js';
import { letterhead } from './letters.js';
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

function draw(doc, { clinic, head, inv, r, patient }) {
  const put = writer(doc);
  const tz = clinic.timezone || 'UTC';
  const day = (at) => new Date(at).toLocaleDateString('en-GB', { dateStyle: 'long', timeZone: tz });
  const time = (at) => new Date(at).toLocaleTimeString('en-GB', { timeStyle: 'short', timeZone: tz });
  const money = (n) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: clinic.currency || 'INR', maximumFractionDigits: Number(n) % 1 ? 2 : 0 }).format(n).replace(/\u00a0/g, ' ');
  const rule = (y, color = LINE, w = 0.75, from = LEFT, to = RIGHT) => doc.moveTo(from, y).lineTo(to, y).lineWidth(w).strokeColor(color).stroke();
  const now = r.payments.filter((x) => x.receiptId === r.id);
  const earlier = r.payments.filter((x) => x.receiptId !== r.id);
  const other = cents(inv.total - earlier.reduce((t, x) => t + x.amount, 0) - r.total - r.balance);
  const paidUp = r.balance <= 0;

  // The clinic, and beside it what this is
  const logo = logoOf(doc, clinic);
  if (logo) doc.image(logo.img, LEFT, 48, { width: logo.w, height: logo.h });
  const cx = LEFT + (logo ? logo.w + 14 : 0);
  const cw = 325 - (cx - LEFT);
  let y = put(head.clinic, cx, 46, { font: 'bold', size: 15, color: INK, width: cw });
  for (const line of [head.address, [head.phone, head.email].filter(Boolean).join(' · '), inv.clinicTaxId && `${inv.clinicTaxId.label}: ${inv.clinicTaxId.number}`]) {
    if (line) y = put(line, cx, y, { width: cw });
  }
  const side = { width: 170, align: 'right' };
  let ry = put('Payment receipt', RIGHT - 170, 47, { ...side, font: 'bold', size: 13, color: TEAL });
  ry = put(r.number, RIGHT - 170, ry, side);
  ry = put(`${day(r.createdAt)}, ${time(r.createdAt)}`, RIGHT - 170, ry, side) + 4;
  const mark = paidUp ? { text: 'Paid in full', color: '#15803d', w: 68 } : { text: 'Part paid', color: '#b45309', w: 58 };
  doc.roundedRect(RIGHT - mark.w, ry, mark.w, 18, 4).lineWidth(0.75).strokeColor(mark.color).stroke();
  put(mark.text, RIGHT - mark.w, ry + 2.8, { font: 'bold', size: 8.5, color: mark.color, width: mark.w, align: 'center' });
  y = Math.max(y, ry + 18, 48 + (logo?.h ?? 0)) + 12;
  rule(y, TEAL, 1.5);

  // Who paid, and for what
  y += 15;
  const who = (label, name, lines, x) => {
    let t = put(label, x, y, { size: 8.5, color: FAINT });
    t = put(name, x, t, { font: 'bold', size: 10.5, color: INK });
    for (const line of lines.filter(Boolean)) t = put(line, x, t);
    return t;
  };
  const items = inv.items.length > 3 ? `${inv.items.length} items` : inv.items.map((x) => x.name).join(', ');
  y = Math.max(
    who('Received from', patient.name, [patient.patient_no, inv.billToTaxId && `Tax ID: ${inv.billToTaxId}`], LEFT),
    who('For invoice', inv.number, [inv.issuedAt && day(inv.issuedAt), items], LEFT + 260),
  ) + 14;

  // How it was paid
  const reference = now.some((x) => x.reference);
  const row = (cells, opts) => { cells.forEach(([text, x, more]) => text && put(text, x, y + 8, { ...opts, ...more })); };
  const num = { width: 110, align: 'right' };
  const cols = (a, b, c) => [[a, LEFT + 10], [reference ? b : '', LEFT + 190], [c, RIGHT - 120, num]];
  doc.rect(LEFT, y, RIGHT - LEFT, 28).fill('#e8f5f4');
  row(cols('Payment method', 'Reference', 'Amount'), { font: 'bold', size: 9, color: TEAL });
  y += 28;
  for (const x of now) {
    row(cols(x.methodLabel, x.reference || '—', money(x.amount)), { size: 10, color: INK });
    y += 31;
    rule(y);
  }

  // What it leaves to pay
  y += 13;
  const sx = RIGHT - 225;
  doc.roundedRect(sx, y, 225, 36, 6).fill(TEAL);
  put('Amount received', sx + 11, y + 10.5, { size: 10, color: '#ffffff' });
  put(money(r.total), sx + 95, y + 7.5, { font: 'bold', size: 14, color: '#ffffff', width: 120, align: 'right' });
  y += 41;
  const sums = [
    ['Invoice total', money(inv.total)],
    ...earlier.map((x) => [x.method === 'deposit' ? x.methodLabel : `Paid earlier, ${x.methodLabel}`, `− ${money(x.amount)}`]),
    ...(other !== 0 ? [[other > 0 ? 'Credit notes' : 'Refunded', `${other > 0 ? '−' : '+'} ${money(Math.abs(other))}`]] : []),
    ['This receipt', `− ${money(r.total)}`],
    ['Balance due', money(Math.max(0, r.balance))],
  ];
  sums.forEach(([label, value], i) => {
    const due = i === sums.length - 1;
    // An invoice paid in very many parts goes on to another page.
    if (y > 720) { doc.addPage(); y = 48; }
    put(label, sx + 11, y + 5, due ? { font: 'bold', size: 10.5, color: INK } : { size: 9.5, width: 120 });
    put(value, sx + 115, y + 5, { font: due ? 'bold' : 'regular', size: due ? 10.5 : 9.5, color: INK, width: 100, align: 'right' });
    y += 24;
    if (!due) rule(y, LINE, 0.75, sx + 11, RIGHT - 10);
  });

  if (y > 700) { doc.addPage(); y = 48; }
  y += 26;
  if (r.by) y = put(`Received by ${r.by}`, LEFT, y, { width: RIGHT - LEFT, align: 'right' });
  y += 18;
  if (inv.footer) {
    rule(y);
    put(inv.footer, LEFT, y + 10, { width: RIGHT - LEFT, align: 'center' });
  }
}

/**
 * The receipt named in `text` (its number, or a message that has it) of this patient, as an email attachment:
 * [{ filename, content, contentType }]. Empty when there is none or it can't be made: the email still goes.
 */
export async function receiptFiles(clinicId, patientId, text) {
  try {
    const found = (await query(
      `SELECT r.id, r.invoice_id FROM receipts r JOIN invoices i ON i.id = r.invoice_id
        WHERE r.clinic_id = $1 AND i.patient_id = $2 AND position(r.number IN $3) > 0 ORDER BY length(r.number) DESC, r.created_at DESC LIMIT 1`,
      [clinicId, patientId, text],
    )).rows[0];
    if (!found) return [];
    const [clinic, invoice, patient] = (await Promise.all([
      query('SELECT * FROM clinics WHERE id = $1', [clinicId]),
      query('SELECT * FROM invoices WHERE id = $1', [found.invoice_id]),
      query('SELECT name, patient_no FROM patients WHERE id = $1', [patientId]),
    ])).map((x) => x.rows[0]);
    const inv = await invoiceJson(clinic, invoice);
    const r = inv.receipts.find((x) => x.id === found.id);
    const head = await letterhead(clinic);
    const doc = new PDFDocument({ size: 'A4', margin: 48, font: null, info: { Title: `Receipt ${r.number}`, Author: clinic.display_name } });
    const chunks = [];
    const done = new Promise((resolve, reject) => { doc.on('data', (c) => chunks.push(c)); doc.on('end', resolve); doc.on('error', reject); });
    draw(doc, { clinic, head, inv, r, patient });
    doc.end();
    await done;
    return [{ filename: `Receipt-${r.number.replace(/[^\w.-]+/g, '-')}.pdf`, content: Buffer.concat(chunks), contentType: 'application/pdf' }];
  } catch (err) {
    console.error('[receipt pdf] not attached:', err.message);
    return [];
  }
}
