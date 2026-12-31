// Audit & data (A05): the clinic's audit trail (read-only: who did what, to which record, and what changed), the
// security and retention settings, and patients' requests to close their portal account (P10).
// audit.view to open it; clinic setup (owner, managers) to change the settings.
import { z } from 'zod';
import { query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, parse, validationError } from '../lib/http.js';
import { addDays, zonedInstant } from '../lib/zonedTime.js';
import { idleMinutesOf } from '../middleware/clinicAuth.js';
import { supportRequests } from './supportAccess.js';
import { backupStatus } from '../lib/backups.js';
import { require2faOf } from './roles.js';
import { clinicToday } from './staff.js';
import { closeIfHandled } from './patientAccount.js';
import { sharedChange, sharedLabel } from './auditLabels.js';

const isUuid = (id) => /^[0-9a-f-]{36}$/i.test(String(id ?? ''));

export const mayAudit = (user) => user.permissions?.['audit.view'] === true;
const requireAudit = (user) => {
  if (!mayAudit(user)) throw new HttpError(403, 'FORBIDDEN', 'Your role doesn’t include the audit log.');
};

// ---------------------------------------------------------------- what each action means
export const AREAS = {
  sign_in: 'Sign-ins', clinical: 'Clinical records', patients: 'Patients', appointments: 'Appointments', billing: 'Billing', stock: 'Medicines and stock',
  messages: 'Messages', tasks: 'Staff tasks', attendance: 'Attendance', hr: 'HR', settings: 'Settings', permissions: 'Staff and permissions',
};
const AREA_PREFIX = [
  ['clinic_auth.', 'sign_in'], ['visit.', 'clinical'], ['document.', 'clinical'], ['plan.', 'clinical'], ['patient.form_captured', 'clinical'], ['patient.form_viewed', 'clinical'], ['patient.', 'patients'],
  ['lab.payout_', 'billing'], ['lab.', 'clinical'], ['prescription.', 'clinical'], ['referral.', 'clinical'], ['medicine.', 'stock'], ['stock.', 'stock'], ['supplier.', 'stock'], ['purchase_order.', 'stock'], ['expense.', 'billing'],
  ['waitlist.', 'patients'], ['portal.', 'patients'], ['appointment.', 'appointments'], ['urgent.', 'appointments'], ['invoice.', 'billing'], ['payment', 'billing'], ['credit_note.', 'billing'],
  ['day.', 'billing'], ['receipt.', 'billing'], ['message.', 'messages'], ['task.', 'tasks'], ['attendance.', 'attendance'], ['hr.', 'hr'], ['task_', 'tasks'], ['team.', 'permissions'], ['department.', 'permissions'], ['staff.', 'permissions'], ['leave.', 'hr'], ['role.', 'permissions'],
  ['clinic.invite', 'permissions'], ['data_request.', 'settings'], ['audit.', 'settings'], ['clinic.', 'settings'],
];
const areaOf = (action) => AREA_PREFIX.find(([p]) => action.startsWith(p))?.[1] ?? 'settings';
// The same, in SQL (the prefixes are constants), so the area filter pages correctly.
const AREA_SQL = `(CASE ${AREA_PREFIX.map(([p, a]) => `WHEN l.action LIKE '${p}%' THEN '${a}'`).join(' ')} ELSE 'settings' END)`;

const STATUS = { confirmed: 'Scheduled', arrived: 'Arrived', in_treatment: 'In treatment', completed: 'Completed', no_show: 'No-show', cancelled: 'Cancelled' };
// Workspace, staff, role, sign-in and support-access entries are named in auditLabels.js (the platform admin shows them too).
const LABELS = {
  'hr.employee_updated': 'Employee record changed', 'hr.bank_updated': 'Bank details changed', 'hr.department_saved': 'Department saved', 'hr.department_deleted': 'Department deleted', 'hr.document_added': 'Staff document added',
  'hr.document_opened': 'Staff document opened', 'hr.document_deleted': 'Staff document deleted', 'hr.settings_saved': 'HR settings changed', 'hr.onboarding_started': 'Onboarding started', 'hr.onboarding_done': 'Onboarding finished',
  'hr.shifts_planned': 'Shifts planned', 'hr.shift_saved': 'Shift saved', 'hr.shift_removed': 'Shift removed', 'hr.shift_asked': 'Shift change asked for', 'hr.shift_approved': 'Shift change approved', 'hr.shift_declined': 'Shift change declined',
  'hr.salary_set': 'Salary set', 'hr.payroll_started': 'Payroll started', 'hr.payslip_changed': 'Payslip changed', 'hr.payroll_submitted': 'Payroll submitted', 'hr.payroll_approved': 'Payroll approved', 'hr.payroll_sent_back': 'Payroll sent back',
  'hr.payroll_paid': 'Payroll paid', 'hr.bank_list': 'Bank payment list downloaded', 'hr.payroll_deleted': 'Payroll draft deleted', 'hr.goal_saved': 'Goal saved', 'hr.feedback_given': 'Feedback given', 'hr.review_started': 'Review started', 'hr.review_shared': 'Review shared', 'hr.review_removed': 'Review removed',
  'hr.job_saved': 'Job opening saved', 'hr.candidate_added': 'Candidate added', 'hr.candidate_moved': 'Candidate moved', 'hr.candidate_removed': 'Candidate removed', 'hr.candidate_hired': 'Candidate hired', 'hr.interview_planned': 'Interview planned',
  'hr.notice_posted': 'Announcement posted', 'hr.notice_removed': 'Announcement removed', 'hr.exported': 'HR report exported',
  'attendance.corrected': 'Attendance corrected', 'attendance.requested': 'Attendance correction asked for', 'attendance.declined': 'Attendance correction declined', 'attendance.exported': 'Attendance report exported',
  'visit.addendum': 'Addendum to signed notes', 'invoice.line_added': 'Invoice item added', 'invoice.line_removed': 'Invoice item removed',
  'portal.profile_updated': 'Patient updated their profile',
  'portal.prefs_updated': 'Patient changed contact preferences', 'portal.family_added': 'Patient added a family member',
  'portal.family_updated': 'Patient updated a family member', 'portal.family_removed': 'Patient removed a family member',
  'portal.password_changed': 'Patient changed their password', 'portal.data_downloaded': 'Patient downloaded their data', 'portal.close_requested': 'Patient asked to close their account',
  'appointment.booked': 'Appointment booked', 'appointment.walk_in': 'Walk-in added', 'appointment.squeezed_in': 'Urgent visit squeezed in',
  'urgent.requested': 'Urgent request from a patient', 'urgent.called': 'Urgent request: patient called back', 'urgent.sent_to_emergency': 'Urgent request: sent to an emergency department', 'urgent.closed': 'Urgent request closed', 'appointment.rescheduled': 'Appointment rescheduled',
  'appointment.check_in': 'Checked in', 'appointment.send_in': 'Sent in', 'appointment.complete': 'Completed', 'appointment.no_show': 'Marked no-show',
  'appointment.cancel': 'Appointment cancelled', 'appointment.reassigned': 'Appointment moved to another practitioner',
  'patient.registered': 'Patient registered', 'patient.registration_link_sent': 'Self-registration link sent', 'patient.self_registered': 'Patient registered themselves', 'patient.updated': 'Patient details changed', 'patient.form_captured': 'Form filled at the desk', 'patient.form_viewed': 'Signed form opened',
  'waitlist.added': 'Added to the waiting list', 'waitlist.removed': 'Taken off the waiting list', 'appointment.undo_no_show': 'No-show undone', 'day.reopened': 'Day reopened', 'waitlist.offered': 'Waiting-list offer sent', 'waitlist.offer_declined': 'Waiting-list offer turned down',
  'document.letter_issued': 'Letter issued', 'document.letter_withdrawn': 'Letter withdrawn', 'visit.rx_set_saved': 'Prescription set saved', 'visit.rx_set_removed': 'Prescription set removed',
  'desk.queue_screen': 'Waiting-room screen link',
  'visit.viewed_not_treating': 'Clinical record viewed', 'visit.summary_shared': 'Visit summary shared', 'visit.summary_unshared': 'Visit summary unshared',
  'document.uploaded': 'Document added', 'document.viewed': 'Document opened', 'document.shared': 'Document shared with the patient',
  'document.unshared': 'Document no longer shared', 'document.removed': 'Document removed', 'document.blocked': 'Upload blocked (virus)', 'visit.signed': 'Visit signed', 'visit.closed': 'Visit closed', 'plan.revised': 'Treatment plan revised',
  'plan.propose': 'Treatment plan proposed', 'plan.accept': 'Treatment plan accepted', 'plan.decline': 'Treatment plan declined', 'plan.estimate_sent': 'Estimate sent to the patient', 'payment.online': 'Paid online', 'payment.link_sent': 'Payment link sent', 'payment.event_rejected': 'Gateway event rejected', 'visit.notes_changed': 'Clinical note changed', 'payment.late_booked': 'Late deposit: booked', 'payment.late_refunded': 'Late deposit: refunded',
  'invoice.issued': 'Invoice issued', 'invoice.discount': 'Discount changed', 'payment.recorded': 'Payment recorded', 'payments.reconciled': 'Payments reconciled',
  'payment.mismatch': 'Payment mismatch flagged', 'day.closed': 'Day closed', 'receipt.sent': 'Receipt sent',
  'credit_note.requested': 'Refund requested', 'credit_note.approved': 'Refund approved', 'credit_note.rejected': 'Refund rejected', 'credit_note.paid_out': 'Refund paid out',
  'message.question_asked': 'Question from a patient', 'message.question_answered': 'Question answered', 'message.question_done': 'Question marked done', 'message.questions_switched': 'Patient questions',
  'appointment.patient_said': 'Patient said they’re here or late', 'appointment.rated': 'Visit rated by the patient',
  'message.resent': 'Message sent again', 'invoice.reminded': 'Payment reminder sent', 'invoice.exported': 'Invoices downloaded', 'day.summary_sent': 'End-of-day summary emailed',
  'leave.requested': 'Leave requested', 'leave.approved': 'Leave approved', 'leave.approved_by_lead': 'Leave approved by the practitioner', 'leave.rejected': 'Leave turned down', 'leave.cancelled': 'Leave cancelled',
  'task.seen': 'Task seen', 'task.to_check': 'Task done, to be checked', 'task.accepted': 'Task checked and accepted', 'task.sent_back': 'Task sent back',
  // Teams, departments, schedules and templates were removed from the app; what was done with them stays readable.
  'task.created': 'Task given', 'task.updated': 'Task changed', 'task.done': 'Task done', 'task.reopened': 'Task reopened', 'task.cancelled': 'Task cancelled',
  'task.assigned': 'Task given', 'task.reassigned': 'Task passed to someone else', 'task.started': 'Task started', 'task.not_done': 'Task couldn’t be done',
  'task.deadline': 'Task deadline near', 'task.overdue': 'Task overdue', 'task.reminder': 'Task reminder sent', 'task.generated': 'Repeating task created',
  'task.missed': 'Repeating task missed', 'task.repeat_changed': 'Repeating task changed', 'task.repeat_stopped': 'Repeating task stopped', 'task.file_opened': 'File on a task opened',
  'task.file_added': 'File added to a task', 'task.file_removed': 'File removed from a task',
  'task_category.created': 'Task category added', 'task_category.updated': 'Task category changed',
  'task_schedule.created': 'Repeating task set up', 'task_schedule.updated': 'Repeating task changed', 'task_schedule.file_added': 'File added to a repeating task',
  'task_template.created': 'Task template added', 'task_template.updated': 'Task template changed', 'task_template.removed': 'Task template removed',
  'team.created': 'Team added', 'team.updated': 'Team changed', 'team.removed': 'Team removed',
  'department.created': 'Department added', 'department.updated': 'Department renamed', 'department.removed': 'Department removed',
  'appointment.note': 'Note on an appointment', 'appointment.exported': 'Appointments list downloaded', 'appointment.running_late': 'Patients told of a delay',
  'patient.merged': 'Duplicate patient merged', 'desk.note': 'Desk note changed', 'portal.account_closed': 'Patient account closed',
  'appointment.called': 'Patient called from the waiting room', 'visit.ready': 'Ready for the practitioner', 'visit.note_signed': 'Clinical note signed', 'invoice.charges_added': 'Lab tests and medicines added to an invoice',
  'lab.ordered': 'Lab tests ordered', 'lab.accepted': 'Lab order accepted', 'lab.rejected': 'Lab order rejected', 'lab.cancelled': 'Lab order cancelled', 'lab.collected': 'Samples collected', 'lab.sample_rejected': 'Sample rejected',
  'lab.results_entered': 'Results entered', 'lab.returned': 'Results sent back to check', 'lab.released': 'Results released', 'lab.amended': 'Released result corrected', 'lab.reviewed': 'Results reviewed', 'lab.viewed': 'Results opened',
  'lab.shared': 'Results shared with the patient', 'lab.unshared': 'Results no longer shared', 'lab.report_opened': 'Lab report opened', 'lab.report_removed': 'Lab report removed', 'lab.finance_exported': 'Lab financial report printed or downloaded', 'lab.payout_recorded': 'Payment to the lab recorded', 'lab.payout_removed': 'Payment to the lab removed', 'lab_test.added': 'Lab test added', 'lab_test.updated': 'Lab test changed',
  'prescription.signed': 'Prescription signed', 'prescription.viewed': 'Prescription opened', 'prescription.replaced': 'Prescription replaced', 'prescription.cancelled': 'Prescription cancelled', 'prescription.dispensed': 'Medicines handed out',
  'prescription.closed': 'Prescription not dispensed here', 'prescription.returned': 'Medicine taken back',
  'medicine.added': 'Medicine added', 'medicine.updated': 'Medicine changed', 'stock.received': 'Stock added', 'stock.adjusted': 'Stock count corrected', 'supplier.added': 'Supplier added', 'supplier.updated': 'Supplier changed',
  'purchase_order.saved': 'Purchase order saved', 'purchase_order.submitted': 'Purchase order sent for approval', 'purchase_order.approved': 'Purchase order approved', 'purchase_order.rejected': 'Purchase order rejected',
  'purchase_order.cancelled': 'Purchase order cancelled', 'purchase_order.finished': 'Purchase order closed', 'purchase_order.goods_received': 'Delivery received',
  'expense.submitted': 'Expense submitted', 'expense.updated': 'Expense changed', 'expense.approved': 'Expense approved', 'expense.rejected': 'Expense rejected', 'expense.clarify': 'Question about an expense', 'expense.file_added': 'Bill attached to an expense',
  'referral.sent': 'Referral sent', 'referral.accepted': 'Referral accepted', 'referral.declined': 'Referral declined', 'referral.completed': 'Referral completed', 'referral.cancelled': 'Referral cancelled',
  'data_request.handled': 'Data request handled', 'audit.exported': 'Audit log exported',
};
export const labelOf = (r) => sharedLabel(r.action, r.actor_type) ?? LABELS[r.action] ?? r.action;
const SIGN_IN = { password: 'Password only (2-step not required)', totp: '2-step code', backup: 'Backup code', recovery: 'Backup code' };

const shortDate = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
const list = (v) => (Array.isArray(v) ? v.join('; ') : v ?? '');
const money = (n, cur) => (n == null ? '' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: cur, maximumFractionDigits: 2 }).format(Number(n)));

/** The "Change" column: what changed, from the entry's details. */
export function changeOf(r, cur) {
  const m = r.meta ?? {};
  const a = r.action;
  const shared = sharedChange(a, m);
  if (shared != null) return shared;
  if (a === 'clinic_auth.sign_in') return SIGN_IN[m.method] ?? '';
  if (a === 'clinic_auth.failed' || a === 'clinic_auth.locked') return m.email ? `Email entered: ${m.email}` : '';
  if (a === 'appointment.rescheduled') return `${m.from} → ${m.when}${m.insideCutoff ? ' (inside the cancellation cutoff)' : ''}${m.reason ? ` · ${m.reason}` : ''}`;
  if (a === 'appointment.squeezed_in') return [m.service, m.when, m.delayed?.length ? `delays ${list(m.delayed)}` : 'nobody delayed', m.told ? `${m.told} told` : null].filter(Boolean).join(' · ');
  if (a.startsWith('urgent.')) return [m.name, m.pain != null ? `pain ${m.pain}/10` : null, m.flags ? `${m.flags} danger sign${m.flags === 1 ? '' : 's'}` : null, m.reason].filter(Boolean).join(' · ');
  if (a === 'appointment.booked' || a === 'appointment.walk_in') return [m.service, m.when, m.visits > 1 ? `${m.visits} visits` : null].filter(Boolean).join(' · ');
  if (a === 'appointment.exported') return `${m.rows} row${m.rows === 1 ? '' : 's'}${m.to ? ` · ${m.from ? `${shortDate(m.from)} to ` : 'up to '}${shortDate(m.to)}` : ''}`;
  if (a === 'appointment.running_late') return `${m.minutes} min late · ${m.patients} patient${m.patients === 1 ? '' : 's'}`;
  if (a.startsWith('appointment.')) return [m.from && m.to ? `${STATUS[m.from] ?? m.from} → ${STATUS[m.to] ?? m.to}` : null, m.reason, m.deposit ? `deposit ${m.deposit}` : null].filter(Boolean).join(' · ');
  if (a === 'visit.viewed_not_treating') return 'Read-only, not the treating practitioner';
  if (a.startsWith('document.')) return [m.title, m.by === 'patient' ? 'by the patient, in the portal' : null].filter(Boolean).join(' · ');
  if (a === 'visit.signed') return list(m.procedures) || 'Nothing done';
  if (a === 'visit.closed') return m.followUp ? `Follow-up: ${m.followUp}` : '';
  if (a === 'plan.revised') return `${m.title} → v${m.version}`;
  if (a === 'invoice.issued') return money(m.total, cur);
  if (a === 'invoice.discount') return list(m.lines);
  if (a === 'invoice.reminded') return `${money(m.amount, cur)} still to pay · by ${m.by}`;
  if (a === 'invoice.exported') return `${m.rows} invoice${m.rows === 1 ? '' : 's'}${m.from ? ` · from ${shortDate(m.from)}` : ''}${m.to ? ` · to ${shortDate(m.to)}` : ''}`;
  if (a.startsWith('lab.payout_')) return [m.number, money(m.amount, cur), m.reference, m.note].filter(Boolean).join(' · ');
  if (a === 'lab.finance_exported') return `${m.rows} test${m.rows === 1 ? '' : 's'}${m.from ? ` · ${shortDate(m.from)} to ${shortDate(m.to)}` : ' · all dates'}`;
  if (a === 'day.summary_sent') return `${shortDate(m.day)} · to ${m.to} ${m.to === 1 ? 'person' : 'people'}`;
  if (a === 'plan.accept' || a === 'plan.propose') return `${m.title} · v${m.version}${m.how ? ` · ${m.how === 'portal' ? 'in the patient portal' : m.how}` : ''}`;
  if (a === 'plan.estimate_sent') return `${m.title} · v${m.version} · ${m.channel === 'whatsapp' ? 'WhatsApp' : m.channel === 'sms' ? 'SMS' : 'email'}`;
  if (a === 'plan.decline') return `${m.title} · v${m.version}${m.reason ? ` · reason: ${m.reason}` : ''}`;
  if (a === 'payment.online') return `${money(m.amount, cur)} · ${list(m.invoices)} · receipt ${list(m.receipts)}`;
  if (a === 'payment.event_rejected') return [m.reason, m.outcome ? `event: ${m.outcome}` : null, m.status ? `payment was ${m.status}` : null].filter(Boolean).join(' · ');
  if (a === 'visit.notes_changed') return [m.ref, list(m.fields)].filter(Boolean).join(' · ');
  if (a === 'payment.recorded') return `${money(m.amount, cur)} · ${list(m.methods)} · receipt ${m.receipt}`;
  if (a === 'payments.reconciled') return `${m.count} payment${m.count === 1 ? '' : 's'}`;
  if (a === 'payment.mismatch') return `${money(m.amount, cur)} ${m.method} · ${m.note}`;
  if (a === 'day.closed') return `${m.day} · cash counted ${money(m.cashCounted, cur)}${m.cashOver ? ` (${m.cashOver > 0 ? 'over' : 'short'} ${money(Math.abs(m.cashOver), cur)})` : ''}`;
  if (a === 'receipt.sent') return `${m.receipt} by ${m.channel === 'sms' ? 'SMS' : m.channel}`;
  if (a === 'credit_note.requested') return `${m.number} · ${money(m.amount, cur)}${m.kind === 'credit' ? ' kept as advance' : ''} · reason: ${m.reason}`;
  if (a === 'credit_note.approved') return `${m.number} · ${money(m.amount, cur)}${m.method ? ` · ${m.method}` : ''}`;
  if (a === 'credit_note.rejected') return `${m.number} · reason: ${m.reason}`;
  if (a === 'credit_note.paid_out') return `${m.number} · reference ${m.reference}`;
  if (a === 'staff.role_changed') return `${m.from} → ${m.to}${m.reason ? ` · reason: ${m.reason}` : ''}`;
  if (a === 'staff.deactivated') return [m.reason ? `reason: ${m.reason}` : null, m.reset ? `reset ${m.reset}` : null].filter(Boolean).join(' · ');
  if (a === 'staff.ownership_transferred') return `${m.from} → ${m.to}`;
  if (a === 'appointment.reassigned') return `${m.ref} · ${m.from} → ${m.to}`;
  if (a === 'staff.signed_out') return `${m.sessions} session${m.sessions === 1 ? '' : 's'}`;
  if (a.startsWith('staff.') || a.startsWith('role.')) return list(m.changed) || m.role || (m.copiedFrom ? `Copied from ${m.copiedFrom}` : '');
  if (a === 'task.created') return [m.title, `to ${m.to}`, m.patient ? `patient ${m.patient}` : null, m.count > 1 ? `${m.count} tasks` : null].filter(Boolean).join(' · ');
  if (a.startsWith('task.')) return [m.title, m.to ? `for ${m.to}` : null, list(m.changed), m.note ? `note: ${m.note}` : null, m.count > 1 ? `${m.count} tasks` : null].filter(Boolean).join(' · ');
  if (a === 'attendance.exported') return `${m.what} · ${shortDate(m.from)} to ${shortDate(m.to)}`;
  if (a === 'attendance.declined') return `${shortDate(m.day)}: ${m.to} · reason: ${m.reason}`;
  if (a === 'attendance.corrected' || a === 'attendance.requested') return `${shortDate(m.day)}: ${m.from} → ${m.to} · reason: ${m.reason}`;
  if (a === 'team.updated') return list(m.changed);
  if (a === 'hr.exported') return `${m.what} · ${shortDate(m.from)} to ${shortDate(m.to)}`;
  if (a.startsWith('hr.')) {
    const more = [m.changed && list(m.changed), m.days && list(m.days), m.name, m.title, m.what, m.month, m.job, m.goal, m.period, m.stage, m.times, m.from && `from ${m.from}`, m.day && shortDate(m.day), m.wants, m.when, m.reviewer && `reviewer: ${m.reviewer}`, m.interviewer && `with ${m.interviewer}`, m.reason && `reason: ${m.reason}`, m.answer, m.note && `note: ${m.note}`];
    return [m.person, ...more].filter(Boolean).join(' · ');
  }
  if (a.startsWith('leave.')) return [m.person, m.leave, m.status === 'approved' ? 'no approval needed' : null, m.note ? `note: ${m.note}` : null, m.was ? `was ${m.was}` : null].filter(Boolean).join(' · ');
  if (a === 'message.resent') return `${m.message} by ${m.channel === 'sms' ? 'SMS' : m.channel}`;
  if (a === 'patient.updated') return list(m.changed);
  if (a === 'patient.registered') return m.patientNo ?? '';
  if (a === 'patient.merged') return [`${m.removedNo} into ${m.keptNo}`, m.moved].filter(Boolean).join(' · ');
  if (a === 'patient.registration_link_sent') return m.channel === 'sms' ? 'By SMS' : 'By email';
  if (a === 'patient.self_registered') return m.matched ? 'Matched a patient the clinic already has: nothing was changed' : m.patientNo ?? '';
  if (a === 'patient.form_captured' || a === 'patient.form_viewed') return `${m.form} ${m.version}`;
  if (a.startsWith('waitlist.')) return [m.service, m.when].filter(Boolean).join(' · ');
  if (a.startsWith('lab.')) return [m.number, list(m.tests), list(m.samples), m.sample, m.title, m.flag, m.reason ? `reason: ${m.reason}` : null, m.by === 'patient' ? 'by the patient, in the portal' : null].filter(Boolean).join(' · ');
  if (a.startsWith('prescription.')) return [m.number, list(m.medicines), m.medicine && `${m.medicine} × ${m.qty}`, m.result, m.reason ? `reason: ${m.reason}` : null, m.note].filter(Boolean).join(' · ');
  if (a === 'stock.received') return [`${m.qty} added`, `batch ${m.batch}`, m.reason].filter(Boolean).join(' · ');
  if (a === 'stock.adjusted') return `batch ${m.batch}: ${m.from} → ${m.to} · reason: ${m.reason}`;
  if (a.startsWith('purchase_order.')) return [m.supplier, m.total != null ? money(m.total, cur) : null, list(m.lines), m.note].filter(Boolean).join(' · ');
  if (a.startsWith('expense.')) return [m.vendor, m.amount != null ? money(m.amount, cur) : null, m.from != null && m.from !== m.amount ? `was ${money(m.from, cur)}` : null, m.note, m.file].filter(Boolean).join(' · ');
  if (a.startsWith('referral.')) return [m.number, m.to ? `to ${m.to}` : null, m.urgency === 'urgent' ? 'urgent' : null].filter(Boolean).join(' · ');
  if (a === 'medicine.added' || a === 'medicine.updated' || a.startsWith('lab_test.')) return m.price == null ? 'No price' : money(m.price, cur);
  if (a === 'data_request.handled') return m.note ?? '';
  if (a === 'audit.exported') return `${m.rows} entr${m.rows === 1 ? 'y' : 'ies'} · ${shortDate(m.from)} to ${shortDate(m.to)}`;
  // Anything else: its plain details.
  return Object.entries(m).filter(([, v]) => ['string', 'number', 'boolean'].includes(typeof v)).map(([k, v]) => `${k}: ${v}`).join(' · ');
}

const ENTRY_SELECT = `
  SELECT l.id, l.created_at, l.action, l.actor_type, l.actor_id, l.target_type, l.target_id, l.meta, l.ip,
         coalesce(u.display_name, u.name) AS actor_name,
         CASE l.target_type
           WHEN 'patient' THEN (SELECT name FROM patients WHERE id::text = l.target_id)
           WHEN 'appointment' THEN (SELECT coalesce(p.name, '') || ' · ' || a.ref FROM appointments a LEFT JOIN patients p ON p.id = a.patient_id WHERE a.id::text = l.target_id)
           WHEN 'invoice' THEN (SELECT coalesce(i.number, 'Draft invoice') || ' · ' || p.name FROM invoices i JOIN patients p ON p.id = i.patient_id WHERE i.id::text = l.target_id)
           WHEN 'clinic_user' THEN coalesce(l.meta->>'name', (SELECT name FROM clinic_users WHERE id::text = l.target_id))
           WHEN 'clinic_role' THEN l.meta->>'role'
           WHEN 'expense' THEN l.meta->>'number'
           WHEN 'purchase_order' THEN l.meta->>'number'
           WHEN 'medicine' THEN l.meta->>'name'
           WHEN 'supplier' THEN l.meta->>'name'
           WHEN 'lab_test' THEN l.meta->>'name'
           ELSE NULL END AS record
    FROM audit_log l LEFT JOIN clinic_users u ON l.actor_type = 'clinic_user' AND u.id = l.actor_id`;

const entryOf = (cur) => (r) => ({
  id: String(r.id), at: r.created_at, action: r.action, label: labelOf(r), area: areaOf(r.action), areaLabel: AREAS[areaOf(r.action)],
  who: r.actor_type === 'patient' ? `${r.meta?.by ?? 'Patient'} (patient portal)` : r.actor_type === 'system' ? 'System' : r.actor_type === 'admin' ? 'CareDayDesk admin' : r.actor_name ?? 'Former staff',
  record: r.record ?? (r.action.startsWith('clinic_auth.') ? r.actor_name ?? '' : r.target_type === 'clinic' ? 'Clinic' : ''),
  change: changeOf(r, cur), ip: r.ip ?? '',
});

const PERIODS = { today: 0, '7d': 6, '30d': 29, '90d': 89, '365d': 364 };

function auditFilters(clinic, q) {
  const today = clinicToday(clinic);
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  // AD-12: a custom range, From and To (inclusive, up to a year, nothing after today).
  const custom = q.period === 'custom' && DAY.test(q.from ?? '') && DAY.test(q.to ?? '') && q.from <= q.to && q.to <= today
    && Date.parse(q.to) - Date.parse(q.from) <= 365 * 86_400_000;
  const period = custom ? 'custom' : q.period in PERIODS ? q.period : '7d';
  const from = custom ? q.from : addDays(today, -PERIODS[period]);
  const to = custom ? q.to : today;
  const tz = clinic.timezone || 'UTC';
  const where = ['l.clinic_id = $1', 'l.created_at >= $2', 'l.created_at < $3'];
  const params = [clinic.id, zonedInstant(from, '00:00', tz), zonedInstant(addDays(to, 1), '00:00', tz)];
  // One patient's activity (the patient record's Activity log): about them, their appointments and their invoices.
  if (isUuid(q.patient)) {
    params.push(q.patient);
    const n = params.length;
    where.push(`((l.target_type = 'patient' AND (l.target_id = $${n}::text OR l.target_id IN (SELECT id::text FROM patients WHERE merged_into = $${n}::uuid)))
      OR (l.target_type = 'appointment' AND l.target_id IN (SELECT id::text FROM appointments WHERE clinic_id = $1 AND patient_id = $${n}::uuid))
      OR (l.target_type = 'invoice' AND l.target_id IN (SELECT id::text FROM invoices WHERE clinic_id = $1 AND patient_id = $${n}::uuid)))`);
  }
  if (q.who === 'system') where.push(`l.actor_type IN ('system', 'admin')`);
  else if (isUuid(q.who)) {
    params.push(q.who);
    where.push(`l.actor_type = 'clinic_user' AND l.actor_id = $${params.length}`);
  }
  if (q.area in AREAS) {
    params.push(q.area);
    where.push(`${AREA_SQL} = $${params.length}`);
  }
  return { period, from, to, where: where.join(' AND '), params };
}

/** One page of the trail, newest first (`before`: the last id of the previous page). */
export async function auditTrail(clinic, user, q = {}) {
  requireAudit(user);
  const f = auditFilters(clinic, q);
  const params = [...f.params];
  let where = f.where;
  if (/^\d+$/.test(q.before ?? '')) {
    params.push(q.before);
    where += ` AND l.id < $${params.length}`;
  }
  const limit = q.all === '1' ? 5000 : 100;
  const { rows } = await query(`${ENTRY_SELECT} WHERE ${where} ORDER BY l.id DESC LIMIT ${limit + 1}`, params);
  const cur = clinic.currency || 'INR';
  const staff = (await query(`SELECT id, coalesce(display_name, name) AS name FROM clinic_users WHERE clinic_id = $1 ORDER BY 2`, [clinic.id])).rows;
  return {
    period: f.period, from: f.from, to: f.to,
    rows: rows.slice(0, limit).map(entryOf(cur)), more: rows.length > limit,
    options: { staff, areas: Object.entries(AREAS).map(([key, label]) => ({ key, label })) },
  };
}

/** Export: every entry in the filter (up to 5000), and a note in the trail that it was exported. */
export async function exportTrail({ clinic, user, ip }, q = {}) {
  const out = await auditTrail(clinic, user, { ...q, all: '1', before: undefined });
  await audit({ actorType: 'clinic_user', actorId: user.id, action: 'audit.exported', clinicId: clinic.id, ip, meta: { rows: out.rows.length, from: out.from, to: out.to } });
  return out;
}

// ---------------------------------------------------------------- security, retention, data requests
const IDLE_OPTIONS = [15, 30, 60, 120];
const CLINICAL_YEARS = [3, 5, 7, 10, 15, 20, 25];
const FINANCIAL_YEARS = [6, 7, 8, 10, 12];
const retentionOf = (clinic) => ({ clinicalYears: 7, financialYears: 8, ...(clinic.settings?.retention ?? {}) });
const ANSWER_DAYS = 30;

async function dataRequests(clinic) {
  const { rows } = await query(
    `SELECT acc.id, coalesce(acc.mobile, self.mobile) AS mobile, coalesce(acc.email, self.email) AS email, acc.close_requested_at, d.handled_at, d.note, coalesce(u.display_name, u.name) AS handled_by,
            (SELECT string_agg(p.name, ', ' ORDER BY p.relation <> 'self', p.name) FROM patients p JOIN clinic_patients cp ON cp.patient_id = p.id AND cp.clinic_id = $1
              WHERE p.account_id = acc.id) AS patients
       FROM patient_accounts acc
       LEFT JOIN patients self ON self.account_id = acc.id AND self.relation = 'self'
       LEFT JOIN clinic_data_requests d ON d.clinic_id = $1 AND d.account_id = acc.id AND d.kind = 'close'
       LEFT JOIN clinic_users u ON u.id = d.handled_by
      WHERE acc.close_requested_at IS NOT NULL
        AND EXISTS (SELECT 1 FROM patients p JOIN clinic_patients cp ON cp.patient_id = p.id AND cp.clinic_id = $1 WHERE p.account_id = acc.id)
      ORDER BY d.handled_at IS NOT NULL, acc.close_requested_at`,
    [clinic.id],
  );
  return rows.map((r) => ({
    id: r.id, patients: r.patients, contact: r.mobile ?? r.email, requestedAt: r.close_requested_at,
    answerBy: new Date(new Date(r.close_requested_at).getTime() + ANSWER_DAYS * 86_400_000).toISOString(),
    handled: r.handled_at ? { at: r.handled_at, by: r.handled_by, note: r.note } : null,
  }));
}

/** AD-16: what the clinic sees of the platform's nightly backups. */
const backupsOf = (b) => (b.configured
  ? { configured: true, ok: !!b.ok, lastAt: b.lastAt, lastOk: !!b.lastOk, restoreTestAt: b.restoreTestOk ? b.restoreTestAt : null }
  : { configured: false });

export async function auditDataPage(clinic, user) {
  requireAudit(user);
  const [roles, sessions, requests, support] = await Promise.all([
    query('SELECT key, name, require_2fa FROM clinic_roles WHERE clinic_id = $1 ORDER BY is_system DESC, name', [clinic.id]),
    query(`SELECT count(*)::int AS n FROM clinic_sessions WHERE clinic_id = $1 AND stage = 'active' AND expires_at > now() AND last_seen_at > now() - make_interval(mins => $2)`, [
      clinic.id, idleMinutesOf(clinic),
    ]),
    dataRequests(clinic),
    supportRequests(clinic.id),
  ]);
  return {
    canManage: !!user.canManageSetup,
    security: {
      idleMinutes: idleMinutesOf(clinic), idleOptions: IDLE_OPTIONS, activeSessions: sessions.rows[0].n,
      twoStep: roles.rows.map((r) => ({ role: r.name, required: require2faOf(r) })),
      backups: backupsOf(backupStatus()),
    },
    retention: { ...retentionOf(clinic), clinicalOptions: CLINICAL_YEARS, financialOptions: FINANCIAL_YEARS },
    requests, answerDays: ANSWER_DAYS,
    support: { requests: support, canDecide: user.role === 'owner' },
  };
}

const dataSchema = z.object({
  idleMinutes: z.number().refine((n) => IDLE_OPTIONS.includes(n), 'Choose 15, 30, 60 or 120 minutes'),
  clinicalYears: z.number().refine((n) => CLINICAL_YEARS.includes(n), 'Choose a period from the list'),
  financialYears: z.number().refine((n) => FINANCIAL_YEARS.includes(n), 'Choose a period from the list'),
});

export async function saveDataSettings({ clinic, user, ip }, body) {
  const v = parse(dataSchema, body ?? {});
  const before = { idleMinutes: idleMinutesOf(clinic), ...retentionOf(clinic) };
  const changed = [];
  if (before.idleMinutes !== v.idleMinutes) changed.push(`Sign out after inactivity: ${before.idleMinutes} → ${v.idleMinutes} minutes`);
  if (before.clinicalYears !== v.clinicalYears) changed.push(`Keep clinical records: ${before.clinicalYears} → ${v.clinicalYears} years`);
  if (before.financialYears !== v.financialYears) changed.push(`Keep financial records: ${before.financialYears} → ${v.financialYears} years`);
  if (changed.length) {
    await tx(async (t) => {
      await t.query(
        `UPDATE clinics SET settings = jsonb_set(jsonb_set(coalesce(settings, '{}'), '{security}', coalesce(settings->'security', '{}') || $2::jsonb), '{retention}', $3::jsonb)
          WHERE id = $1`,
        [clinic.id, JSON.stringify({ idleMinutes: v.idleMinutes }), JSON.stringify({ clinicalYears: v.clinicalYears, financialYears: v.financialYears })],
      );
      await audit({ actorType: 'clinic_user', actorId: user.id, action: 'clinic.updated', clinicId: clinic.id, targetType: 'clinic', targetId: clinic.id, ip, meta: { section: 'Security and data', changed } }, t);
    });
  }
  return { changed };
}

/** Records how the clinic handled a patient's request to close their account. */
export async function handleDataRequest({ clinic, user, ip }, accountId, body) {
  requireAudit(user);
  const note = String(body?.note ?? '').trim();
  if (!note) throw validationError({ note: 'Say what was done (e.g. portal closed; records kept for the retention period)' });
  if (note.length > 300) throw validationError({ note: 'Use at most 300 characters' });
  const req = isUuid(accountId) && (await dataRequests(clinic)).find((r) => r.id === accountId);
  if (!req) throw new HttpError(404, 'NOT_FOUND', 'We couldn’t find that request.');
  if (req.handled) throw new HttpError(409, 'HANDLED', 'That request was already handled.');
  await tx(async (t) => {
    await t.query(`INSERT INTO clinic_data_requests (clinic_id, account_id, kind, handled_by, note) VALUES ($1, $2, 'close', $3, $4)`, [clinic.id, accountId, user.id, note]);
    await audit({ actorType: 'clinic_user', actorId: user.id, action: 'data_request.handled', clinicId: clinic.id, ip, meta: { request: 'Close account', patients: req.patients, note } }, t);
  });
  // The last clinic to answer closes it.
  return { ok: true, closed: await closeIfHandled(accountId) };
}

