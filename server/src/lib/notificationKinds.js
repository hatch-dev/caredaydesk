// Every kind of staff notification: its category and how pressing it is. A category is shown to people whose role
// covers it (checked when it is sent and again when it is read, so a changed role stops seeing it), and each person
// sets how much of it they want.
import { granted, roleKeyOf } from './clinicRoles.js';

const any = (...keys) => (s) => keys.some((k) => granted(s[k]));
/** In the order of the settings list. `may`: which roles it is for (their permissions); always: it is addressed to the person. */
export const CATEGORIES = [
  { key: 'tasks', label: 'Tasks', hint: 'Given to you, reminders, overdue, to check', may: () => true },
  { key: 'attendance', label: 'Attendance', hint: 'Missed check-outs and corrections', may: () => true },
  { key: 'hr', label: 'HR', hint: 'Leave, shifts, payslips, reviews and announcements', may: () => true },
  { key: 'appointments', label: 'Appointments', hint: 'Bookings, moves, cancellations, waiting list, urgent requests', may: any('appointments.manage', 'calendar.view') },
  { key: 'arrivals', label: 'Arrivals', hint: 'Checked in, on the way, ready for the practitioner', may: any('calendar.view') },
  { key: 'messages', label: 'Patient messages', hint: 'Questions and documents patients send', may: any('messages.reply', 'clinical.view') },
  { key: 'lab', label: 'Lab', hint: 'Orders, samples and results', may: any('lab.orders', 'lab.verify', 'clinical.view') },
  { key: 'pharmacy', label: 'Prescriptions', hint: 'To dispense, changed or swapped', may: any('pharmacy.dispense', 'clinical.view') },
  { key: 'stock', label: 'Stock', hint: 'Running low, expiring', may: any('pharmacy.stock') },
  { key: 'referrals', label: 'Referrals', hint: 'Sent to you, or answered', may: any('clinical.view') },
  { key: 'billing', label: 'Billing', hint: 'Bills to make, payments, differences at closing', may: any('billing.invoices') },
  { key: 'approvals', label: 'Approvals', hint: 'Refunds, expenses and purchase orders', may: () => true },
  { key: 'operations', label: 'Running the clinic', hint: 'Low ratings, new staff, support access', may: any('setup.manage') },
];
const KEYS = new Set(CATEGORIES.map((c) => c.key));
export const PRIORITIES = ['normal', 'high', 'urgent'];
export const LEVELS = ['all', 'important', 'off'];

const KINDS = {
  'online.booked': ['appointments', 'normal'], 'online.moved': ['appointments', 'normal'], 'online.cancelled': ['appointments', 'normal'],
  'appointment.assigned': ['appointments', 'normal'], 'appointment.moved': ['appointments', 'normal'], 'appointment.cancelled': ['appointments', 'normal'],
  'appointment.no_show': ['appointments', 'normal'], 'waitlist.joined': ['appointments', 'normal'], urgent: ['appointments', 'urgent'],
  'arrival.checked_in': ['arrivals', 'high'], 'arrival.said': ['arrivals', 'normal'], visit: ['arrivals', 'high'],
  question: ['messages', 'normal'], document: ['messages', 'normal'],
  lab: ['lab', 'high'], 'lab.ordered': ['lab', 'normal'], 'lab.to_check': ['lab', 'normal'],
  pharmacy: ['pharmacy', 'high'], 'prescription.new': ['pharmacy', 'high'],
  'stock.low': ['stock', 'high'], 'stock.expiring': ['stock', 'normal'],
  referral: ['referrals', 'high'],
  'billing.ready': ['billing', 'normal'], 'invoice.due': ['billing', 'normal'], 'payment.received': ['billing', 'normal'],
  'payment.mismatch': ['billing', 'high'], 'day.difference': ['billing', 'high'], 'day.unclosed': ['billing', 'high'],
  approval: ['approvals', 'high'],
  'task.given': ['tasks', 'normal'], 'task.changed': ['tasks', 'normal'], 'task.taken': ['tasks', 'normal'], 'task.done': ['tasks', 'normal'], 'task.accepted': ['tasks', 'normal'],
  'task.cancelled': ['tasks', 'normal'], 'task.to_check': ['tasks', 'high'], 'task.cant': ['tasks', 'high'], 'task.sent_back': ['tasks', 'high'],
  'task.reminder': ['tasks', 'normal'], 'task.late': ['tasks', 'high'], 'task.still_late': ['tasks', 'high'], 'task.missed': ['tasks', 'high'], 'task.moved': ['tasks', 'normal'],
  'attendance.request': ['attendance', 'high'], 'attendance.corrected': ['attendance', 'normal'], 'attendance.declined': ['attendance', 'high'],
  'attendance.no_check_out': ['attendance', 'high'], 'attendance.yesterday': ['attendance', 'normal'],
  leave: ['hr', 'high'], 'leave.cancelled': ['hr', 'normal'], 'shift.changed': ['hr', 'high'], 'shift.request': ['hr', 'high'], 'shift.decided': ['hr', 'high'],
  'payroll.to_approve': ['hr', 'high'], 'payroll.sent_back': ['hr', 'high'], payslip: ['hr', 'normal'], review: ['hr', 'high'], goal: ['hr', 'normal'], 'staff.feedback': ['hr', 'normal'],
  interview: ['hr', 'high'], notice: ['hr', 'normal'], 'notice.confirm': ['hr', 'high'], onboarding: ['hr', 'normal'], 'hr.expiring': ['hr', 'high'], 'hr.probation': ['hr', 'normal'],
  'feedback.low': ['operations', 'high'], 'staff.joined': ['operations', 'normal'], 'support.requested': ['operations', 'high'],
};
export const kindOf = (kind) => {
  const [category, priority] = KINDS[kind] ?? ['operations', 'normal'];
  return { category, priority };
};

/** The categories a person's role covers. `settings`: personSettings. */
export const categoriesFor = (settings) => CATEGORIES.filter((c) => c.may(settings)).map((c) => c.key);

// Owners and managers may see everything; unless they ask for more, they hear only what is important or theirs.
const BUSY = ['appointments', 'arrivals', 'lab', 'pharmacy', 'stock', 'billing'];
export function levelOf(role, prefs, category) {
  const own = prefs?.categories?.[category];
  if (LEVELS.includes(own)) return own;
  return ['owner', 'manager'].includes(roleKeyOf(role)) && BUSY.includes(category) ? 'important' : 'all';
}

/** Does this person want it? Urgent ones always arrive. `personal`: addressed to them, not to everyone in their role. */
export function wants(person, { category, priority, personal }) {
  if (priority === 'urgent') return true;
  const level = levelOf(person.role, person.notify_prefs, category);
  if (level === 'off') return false;
  return level !== 'important' || priority !== 'normal' || !!personal;
}
export const isCategory = (k) => KEYS.has(k);

/** What patients are told in the portal, by group (they can turn a group off; high ones still arrive). */
export const PATIENT_GROUPS = [
  { key: 'bookings', label: 'Appointments' },
  { key: 'records', label: 'Results and documents' },
  { key: 'bills', label: 'Bills and payments' },
  { key: 'messages', label: 'Replies from the clinic' },
];
