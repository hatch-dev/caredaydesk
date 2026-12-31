// Clinic staff roles and what each may do (A03.8–A03.10). Every clinic has the system roles below in clinic_roles and
// may add its own ("custom") roles. A role's `settings` hold one value per permission; system roles start from the
// defaults here and can be changed or reset, the owner role never changes.
//
// Kinds of permission:
//   scope    'all' | 'own' | 'none' (own: their own patients or appointments, or those of the practitioners they assist)
//   bool     true | false
//   level    one of `options`, lowest first
//   percent  0–100 (the discount limit)

export const ROLE_LABELS = {
  owner: 'Owner', manager: 'Clinic manager', admin: 'Clinic admin', reception: 'Reception', practitioner: 'Practitioner', nurse: 'Nurse / assistant',
  lab: 'Lab / diagnostics', pharmacy: 'Pharmacy and stock', finance: 'Finance / accounts', hr: 'HR', staff: 'Other staff',
};

const SCOPE = (own = 'Own patients') => [
  { value: 'none', label: 'Not allowed' },
  { value: 'own', label: own },
  { value: 'all', label: 'All' },
];

/** Every permission, grouped as on the role editor. `sensitive`: health or money data, marked on the editor. */
export const PERMISSIONS = [
  {
    group: 'Patients',
    items: [
      { key: 'patients.view', label: 'View patients', hint: 'Names, contact, demographics', kind: 'scope', options: SCOPE() },
      { key: 'patients.edit', label: 'Register and edit patients', hint: 'Including family links', kind: 'bool' },
      { key: 'messages.reply', label: 'Reply to patient messages', hint: '“Ask the clinic” in the patient portal', kind: 'scope', options: SCOPE() },
    ],
  },
  {
    group: 'Appointments',
    items: [
      { key: 'calendar.view', label: 'Calendar', hint: 'Whose appointments they see', kind: 'scope', options: SCOPE() },
      { key: 'appointments.manage', label: 'Book, reschedule, cancel', hint: 'Including walk-ins and the waiting list', kind: 'scope', options: SCOPE('Own appointments') },
      { key: 'appointments.late_move', label: 'Move bookings inside the cutoff', hint: 'After the free-cancellation time; it is logged', kind: 'bool' },
      { key: 'appointments.urgent', label: 'Fit in urgent patients', hint: 'Handle urgent requests and squeeze someone in over another booking; it is logged', kind: 'bool' },
    ],
  },
  {
    group: 'Clinical',
    items: [
      { key: 'clinical.view', label: 'Clinical notes and documents', hint: 'History, attachments, consent. Opening the note of a patient they aren’t treating is logged', kind: 'scope', options: SCOPE(), sensitive: true },
      { key: 'clinical.write', label: 'Write notes and treatment plans', hint: 'Sign visit notes', kind: 'bool' },
      { key: 'clinical.vitals', label: 'Record vitals and intake', hint: 'Before the practitioner sees the patient', kind: 'bool' },
      {
        key: 'clinical.restricted', label: 'Restricted notes', hint: 'e.g. mental health session notes', kind: 'level', sensitive: true,
        options: [{ value: 'none', label: 'Not allowed' }, { value: 'author', label: 'Author only' }, { value: 'all', label: 'All clinicians' }],
      },
      { key: 'records.share', label: 'Share records with the patient', hint: 'Visible in the patient portal', kind: 'scope', options: SCOPE() },
    ],
  },
  {
    group: 'Lab and pharmacy',
    items: [
      {
        key: 'lab.orders', label: 'Lab orders', hint: 'Practitioners order tests with “Write notes”; this is for the people who take samples and run them', kind: 'level', sensitive: true,
        options: [{ value: 'none', label: 'Not allowed' }, { value: 'collect', label: 'Collect samples' }, { value: 'full', label: 'Process orders and results' }],
      },
      { key: 'lab.verify', label: 'Check and release results', hint: 'The practitioner sees a result once it is released. Also corrects released results; the old version is kept', kind: 'bool', sensitive: true },
      { key: 'lab.finance', label: 'Lab finance', hint: 'What tests were charged, what patients paid and owe, and what the lab is due. With All expenses, also records payments to the lab', kind: 'bool', sensitive: true },
      { key: 'pharmacy.dispense', label: 'Dispense prescriptions', hint: 'Sees prescriptions and the patient’s allergies, not the clinical notes', kind: 'bool', sensitive: true },
      { key: 'pharmacy.stock', label: 'Medicines, stock and suppliers', hint: 'Batches, stock counts, purchase orders and deliveries', kind: 'bool' },
    ],
  },
  {
    group: 'Staff tasks',
    items: [
      {
        key: 'tasks.give', label: 'Give tasks to staff', hint: 'Everyone sees and does the tasks given to them. “Anyone” also sees every task in the clinic', kind: 'scope',
        options: [{ value: 'none', label: 'Not allowed' }, { value: 'own', label: 'Those who assist them' }, { value: 'all', label: 'Anyone' }],
      },
    ],
  },
  {
    group: 'Billing',
    items: [
      {
        key: 'billing.invoices', label: 'Invoices and payments', hint: 'Create invoices and take payments', kind: 'level',
        options: [{ value: 'none', label: 'Not allowed' }, { value: 'view', label: 'View only' }, { value: 'full', label: 'Create and collect' }],
      },
      { key: 'billing.discount', label: 'Discount limit', hint: 'Above this needs approval', kind: 'percent' },
      { key: 'billing.refunds', label: 'Approve refunds', hint: 'Including deposits outside the cancellation policy', kind: 'bool', sensitive: true },
      {
        key: 'finance.expenses', label: 'Clinic expenses', hint: 'Rent, supplies, repairs, with the bill attached', kind: 'level',
        options: [{ value: 'none', label: 'Not allowed' }, { value: 'submit', label: 'Submit their own' }, { value: 'all', label: 'All expenses' }],
      },
      { key: 'finance.approve', label: 'Approve expenses and purchase orders', hint: 'Never their own, except the owner', kind: 'bool', sensitive: true },
    ],
  },
  {
    group: 'HR',
    items: [
      {
        key: 'hr.people', label: 'Employee records', hint: 'Details, documents, onboarding, and inviting staff. Bank details are for payroll only', kind: 'level', sensitive: true,
        options: [{ value: 'none', label: 'Not allowed' }, { value: 'view', label: 'View' }, { value: 'manage', label: 'View and change' }],
      },
      { key: 'hr.leave', label: 'Approve leave', hint: 'Everyone’s requests and balances, and the types of leave. Never their own, except the owner', kind: 'bool' },
      { key: 'hr.shifts', label: 'Plan shifts', hint: 'Working hours, the weekly schedule and shift changes', kind: 'bool' },
      { key: 'hr.payroll', label: 'Payroll', hint: 'Salaries, bank details and payslips. Payroll is approved by someone other than who prepared it, except the owner', kind: 'bool', sensitive: true },
      { key: 'hr.reviews', label: 'Everyone’s performance', hint: 'Reviews, goals and feedback. A reviewer always sees the reviews given to them', kind: 'bool', sensitive: true },
      { key: 'hr.hiring', label: 'Recruitment', hint: 'Job openings, candidates and interviews', kind: 'bool', sensitive: true },
      { key: 'hr.notices', label: 'Post announcements', hint: 'Notices, policies and holidays for the staff', kind: 'bool' },
    ],
  },
  {
    group: 'Admin',
    items: [
      { key: 'reports.view', label: 'Reports and exports', hint: 'Numbers and downloads', kind: 'scope', options: SCOPE('Own only'), sensitive: true },
      {
        key: 'attendance.staff', label: 'Staff attendance', hint: 'Everyone checks in and out and sees their own. Nobody corrects their own times, except the owner', kind: 'level',
        options: [{ value: 'none', label: 'Own only' }, { value: 'view', label: 'See everyone' }, { value: 'manage', label: 'See and correct everyone' }],
      },
      { key: 'setup.manage', label: 'Clinic setup, staff and roles', hint: 'Prices, hours, inviting staff, these permissions', kind: 'bool' },
      { key: 'audit.view', label: 'Audit log and privacy requests', hint: 'Patient data download and account closing', kind: 'bool', sensitive: true },
    ],
  },
];
export const PERMISSION_ITEMS = PERMISSIONS.flatMap((g) => g.items);
const ITEM = Object.fromEntries(PERMISSION_ITEMS.map((i) => [i.key, i]));
export const PERMISSION_KEYS = PERMISSION_ITEMS.map((i) => i.key);

const NONE = Object.fromEntries(PERMISSION_ITEMS.map((i) => [i.key, i.kind === 'bool' ? false : i.kind === 'percent' ? 0 : 'none']));
const ALL = Object.fromEntries(PERMISSION_ITEMS.map((i) => [i.key, i.kind === 'bool' ? true : i.kind === 'percent' ? 100 : i.options.at(-1).value]));

/** The roles every clinic has, in the order they are listed. */
export const SYSTEM_ROLES = [
  {
    key: 'owner', name: 'Owner', description: 'Everything, including ownership', require2fa: true, bookable: false,
    settings: ALL,
  },
  {
    key: 'manager', name: 'Clinic manager', description: 'Day-to-day running: prices, staff, reports, refund approvals', require2fa: true, bookable: false,
    settings: {
      ...NONE, 'patients.view': 'all', 'patients.edit': true, 'messages.reply': 'all', 'calendar.view': 'all', 'appointments.manage': 'all', 'appointments.late_move': true, 'appointments.urgent': true,
      'clinical.view': 'all', 'billing.invoices': 'full', 'billing.discount': 100, 'billing.refunds': true, 'reports.view': 'all', 'setup.manage': true, 'audit.view': true,
      'lab.finance': true, 'pharmacy.stock': true, 'finance.expenses': 'all', 'finance.approve': true, 'tasks.give': 'all', 'attendance.staff': 'manage',
      'hr.people': 'manage', 'hr.leave': true, 'hr.shifts': true, 'hr.reviews': true, 'hr.hiring': true, 'hr.notices': true,
    },
  },
  {
    key: 'practitioner', name: 'Practitioner', description: 'Own calendar, patients, notes and treatment plans. Bookable by patients.', require2fa: true, bookable: true,
    settings: {
      ...NONE, 'patients.view': 'all', 'patients.edit': true, 'messages.reply': 'own', 'calendar.view': 'own', 'appointments.manage': 'own',
      'appointments.urgent': true,
      'clinical.view': 'all', 'clinical.write': true, 'clinical.vitals': true, 'clinical.restricted': 'author', 'records.share': 'own',
      'billing.invoices': 'full', 'billing.discount': 10, 'reports.view': 'own', 'tasks.give': 'own',
    },
  },
  {
    key: 'reception', name: 'Reception', description: 'Registration, bookings, check-in, invoices and payments', require2fa: true, bookable: false,
    settings: {
      ...NONE, 'patients.view': 'all', 'patients.edit': true, 'messages.reply': 'all', 'calendar.view': 'all', 'appointments.manage': 'all', 'appointments.late_move': true, 'appointments.urgent': true,
      'billing.invoices': 'full', 'billing.discount': 5,
    },
  },
  {
    key: 'nurse', name: 'Nurse / assistant', description: 'Assigned appointments, vitals and intake', require2fa: true, bookable: false,
    settings: { ...NONE, 'patients.view': 'own', 'calendar.view': 'own', 'clinical.view': 'own', 'clinical.vitals': true, 'lab.orders': 'collect' },
  },
  {
    key: 'lab', name: 'Lab / diagnostics', description: 'Lab orders, samples and results. No clinical notes', require2fa: true, bookable: false,
    settings: { ...NONE, 'lab.orders': 'full', 'lab.verify': true, 'lab.finance': true },
  },
  {
    key: 'pharmacy', name: 'Pharmacy and stock', description: 'Dispensing, medicines, stock and purchase orders. No clinical notes', require2fa: true, bookable: false,
    settings: { ...NONE, 'pharmacy.dispense': true, 'pharmacy.stock': true, 'finance.expenses': 'submit' },
  },
  {
    key: 'finance', name: 'Finance / accounts', description: 'Invoices, payments, refunds, expenses and reports. No clinical records', require2fa: true, bookable: false,
    settings: { ...NONE, 'billing.invoices': 'full', 'billing.refunds': true, 'reports.view': 'all', 'finance.expenses': 'all', 'lab.finance': true },
  },
  {
    key: 'hr', name: 'HR', description: 'Employees, attendance, leave, shifts, payroll, reviews and hiring. No patient records', require2fa: true, bookable: false,
    settings: {
      ...NONE, 'tasks.give': 'all', 'attendance.staff': 'manage', 'hr.people': 'manage', 'hr.leave': true, 'hr.shifts': true, 'hr.payroll': true, 'hr.reviews': true, 'hr.hiring': true, 'hr.notices': true,
    },
  },
  {
    key: 'staff', name: 'Other staff', description: 'Drivers, cleaners, security and others: their own tasks, attendance and HR pages only', require2fa: false, bookable: false,
    settings: { ...NONE },
  },
];
export const SYSTEM_ROLE = Object.fromEntries(SYSTEM_ROLES.map((r) => [r.key, r]));

/** Roles whose people must use 2-step sign-in whatever the role's setting says. */
export const ALWAYS_2FA = ['owner', 'manager'];

/** The clinic_roles key a person's role uses: clinic admins (set up by CareDayDesk) work as managers. */
export const roleKeyOf = (role) => (role === 'admin' ? 'manager' : role);

/** The full settings of a role: its stored values over its defaults (system roles) or over "nothing" (custom roles). */
export function effectiveSettings(key, stored) {
  if (key === 'owner') return { ...ALL };
  const base = SYSTEM_ROLE[key]?.settings ?? NONE;
  const out = { ...base };
  for (const k of PERMISSION_KEYS) if (stored && stored[k] !== undefined && valid(k, stored[k])) out[k] = stored[k];
  return out;
}

/**
 * What one person may do: their role's settings. An owner or manager with a practitioner profile also has everything the
 * clinic's Practitioner role gives; an owner without one doesn't write clinical notes.
 * `u`: { role, is_practitioner, role_settings, practitioner_settings } (see PERSON_SETTINGS).
 */
export function personSettings(u) {
  const key = roleKeyOf(u.role);
  const own = effectiveSettings(key, u.role_settings);
  if (key !== 'owner' && key !== 'manager') return own;
  if (!u.is_practitioner) return key === 'owner' ? { ...own, 'clinical.write': false, 'clinical.vitals': false } : own;
  const also = effectiveSettings('practitioner', u.practitioner_settings);
  return Object.fromEntries(PERMISSION_KEYS.map((k) => [k, rank(k, also[k]) > rank(k, own[k]) ? also[k] : own[k]]));
}
/** SQL for personSettings: the settings of the person's role, and of the clinic's Practitioner role. `u`: clinic_users. */
export const PERSON_SETTINGS = `(SELECT r.settings FROM clinic_roles r WHERE r.clinic_id = u.clinic_id AND r.key = CASE WHEN u.role = 'admin' THEN 'manager' ELSE u.role END) AS role_settings,
  (SELECT r.settings FROM clinic_roles r WHERE r.clinic_id = u.clinic_id AND r.key = 'practitioner') AS practitioner_settings`;

export const defaultSettings = (key) => (SYSTEM_ROLE[key] ? { ...SYSTEM_ROLE[key].settings } : null);

function valid(key, v) {
  const i = ITEM[key];
  if (!i) return false;
  if (i.kind === 'bool') return typeof v === 'boolean';
  if (i.kind === 'percent') return Number.isInteger(v) && v >= 0 && v <= 100;
  return i.options.some((o) => o.value === v);
}
export const validSetting = valid;

/** How much a value gives, to compare two values of one permission (higher gives more). */
export function rank(key, v) {
  const i = ITEM[key];
  if (i.kind === 'bool') return v ? 1 : 0;
  if (i.kind === 'percent') return v;
  return i.options.findIndex((o) => o.value === v);
}

/** Is the permission granted at all (anything above "not allowed")? */
export const granted = (v) => v !== false && v !== 'none' && v !== 0 && v != null;

/** A value in words: "All", "Own patients", "Allowed", "10%". */
export function valueLabel(key, v) {
  const i = ITEM[key];
  if (i.kind === 'bool') return v ? 'Allowed' : 'Not allowed';
  if (i.kind === 'percent') return `${v}%`;
  return i.options.find((o) => o.value === v)?.label ?? String(v);
}

/** What a role lets someone do, in words, for the staff detail page: ["View patients: All", "Approve refunds", ...]. */
export function accessLines(settings) {
  return PERMISSION_ITEMS.filter((i) => granted(settings[i.key])).map((i) =>
    i.kind === 'bool' ? i.label : i.kind === 'percent' ? `${i.label}: up to ${settings[i.key]}%` : `${i.label}: ${valueLabel(i.key, settings[i.key])}`,
  );
}

/** The same, grouped as on the role editor: [{ group, items: [{ label, value }] }] (value: null for yes/no ones). Empty groups are left out. */
export function accessGroups(settings) {
  return PERMISSIONS.map((g) => ({
    group: g.group,
    items: g.items.filter((i) => granted(settings[i.key])).map((i) => {
      const v = settings[i.key];
      return { label: i.label, value: i.kind === 'bool' ? null : i.kind === 'percent' ? `Up to ${v}%` : valueLabel(i.key, v) };
    }),
  })).filter((g) => g.items.length);
}

export const permissionLabel = (key) => ITEM[key]?.label ?? key;
