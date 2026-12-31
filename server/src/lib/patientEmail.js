// The HTML of the clinic's automatic messages to patients (A04) when they go by email: the clinic's own wording as
// the message, with a heading, the booking's details and a button for its link. The plain text stays the clinic's
// wording, as WhatsApp and SMS get it (and as the patient's message record keeps it).
import { renderEmail } from './emailTemplate.js';

const APPOINTMENT = ['booking_confirmed', 'reminder_24h', 'reminder_2h', 'booking_moved', 'booking_cancelled', 'intake_form', 'followup_due', 'waitlist_offer'];

// [heading, button label, tone]
const LOOK = {
  booking_confirmed: ['Your booking is confirmed', 'Manage my booking'],
  reminder_24h: ['Your visit is coming up', 'Manage my booking'],
  reminder_2h: ['See you today', 'Manage my booking'],
  booking_moved: ['Your booking has moved', 'Manage my booking'],
  booking_cancelled: ['Your booking is cancelled', 'Book again'],
  intake_form: ['Forms to fill before your visit', 'Fill in my forms'],
  receipt: ['Thank you for your payment', null],
  payment_due: ['A bill is still to pay', null],
  estimate: ['Your treatment estimate', 'Review the estimate'],
  followup_due: ['Your follow-up is due', 'Book my follow-up'],
  waitlist_offer: ['A time opened up for you', 'Book this time'],
};

const isUrl = (v) => /^https?:\/\//.test(String(v ?? ''));

/**
 * The message without its link when the link ends it (the button carries it): "… Ref CDD-1. To change it: <link>"
 * becomes "… Ref CDD-1.". Inside a sentence it reads "book online": "… gets it: book online or call …".
 */
export function withoutTrailingLink(text, url) {
  const i = text.lastIndexOf(url);
  if (i < 0) return text;
  const after = text.slice(i + url.length).trim();
  if (after && after !== '.') return text.split(url).join('book online');
  let before = text.slice(0, i).trimEnd();
  if (before.endsWith(':')) {
    const cut = Math.max(before.lastIndexOf('. '), before.lastIndexOf('! '), before.lastIndexOf('? '));
    const last = before.slice(cut + 1).trim();
    before = cut >= 0 && last.length <= 32 ? before.slice(0, cut + 1) : `${before.slice(0, -1)}.`;
  }
  return before.trim();
}

function detailsOf(key, v) {
  const rows = [];
  const add = (label, value) => { if (value != null && String(value).trim()) rows.push([label, String(value).trim()]); };
  if (APPOINTMENT.includes(key)) {
    add('Service', v.service);
    add('Date', v.date);
    add('Time', v.time);
    if (v.practitioner && v.practitioner !== 'the clinic') add('With', v.practitioner);
    add('Booking ref', v.ref);
    if (key === 'waitlist_offer') add('Offer open for', v.offer_minutes);
  } else if (key === 'receipt') {
    add('Receipt', v.receipt_number);
    add('Invoice', v.invoice_number);
    add('Amount paid', v.amount);
  } else if (key === 'payment_due') {
    add('Invoice', v.invoice_number);
    add('Still to pay', v.amount);
  } else if (key === 'estimate') {
    add('Plan', v.plan_title);
    add('Total', v.amount);
  }
  return rows;
}

/**
 * @param {object} clinic  the clinics row (display_name, phone)
 * @param {string} key     the message (MESSAGES key), or anything else for a message sent again
 * @param {{ text: string, subject: string, vars?: object, note?: string }} m
 * @returns {string} the HTML
 */
export function patientEmailHtml(clinic, key, { text, subject, vars = {}, note }) {
  const [heading, buttonLabel, tone] = LOOK[key] ?? [subject || `Message from ${clinic.display_name}`, null];
  const url = [vars.plan_link, vars.manage_link].find(isUrl);
  const button = url && buttonLabel ? { label: buttonLabel, url } : undefined;
  const body = button ? withoutTrailingLink(text, url) : text;
  return renderEmail({
    subject,
    preheader: body.slice(0, 140),
    tone: tone ?? 'brand',
    eyebrow: clinic.display_name,
    heading,
    paragraphs: body.split(/\n+/).map((t) => t.trim()).filter(Boolean),
    button,
    details: detailsOf(key, vars),
    note,
    sender: [clinic.display_name, clinic.phone].filter(Boolean).join(' · '),
    footer: 'You’re getting this because you have a booking or an account with this clinic.',
    text,
  }).html;
}
