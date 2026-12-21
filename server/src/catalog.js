// Reference data for the create-clinic flow. Served to the client via GET /api/meta.

// Order is the order shown on step 1. Keys are stored on clinics and drafts: never rename one.
// The first seven come with starter services, consent forms and a specialty module (SERVICE_CATALOG, FORMS,
// MODULES below); the rest start empty and the clinic adds its own services.
export const SPECIALTIES = [
  { key: 'general', label: 'General medicine', short: 'General medicine', practitioner: 'General physician' },
  { key: 'dental', label: 'Dentistry', short: 'Dental', practitioner: 'Dentist' },
  { key: 'physiotherapy', label: 'Physiotherapy', short: 'Physio', practitioner: 'Physiotherapist' },
  { key: 'dermatology', label: 'Dermatology', short: 'Derm', practitioner: 'Dermatologist' },
  { key: 'mental_health', label: 'Psychiatry & psychology', short: 'Psychiatry & psychology', practitioner: 'Psychiatrist / psychologist' },
  { key: 'eye_care', label: 'Ophthalmology (eye care)', short: 'Eye care', practitioner: 'Ophthalmologist / optometrist' },
  { key: 'nutrition', label: 'Nutrition & wellness', short: 'Nutrition', practitioner: 'Nutritionist / dietitian' },
  { key: 'ent', label: 'ENT', short: 'ENT', practitioner: 'ENT specialist' },
  { key: 'paediatrics', label: 'Paediatrics', short: 'Paediatrics', practitioner: 'Paediatrician' },
  { key: 'obgyn', label: 'Obstetrics & gynaecology', short: 'OB/GYN', practitioner: 'Obstetrician / gynaecologist' },
  { key: 'orthopaedics', label: 'Orthopaedics', short: 'Ortho', practitioner: 'Orthopaedic surgeon' },
  { key: 'cardiology', label: 'Cardiology', short: 'Cardiology', practitioner: 'Cardiologist' },
  { key: 'neurology', label: 'Neurology', short: 'Neurology', practitioner: 'Neurologist' },
  { key: 'gastroenterology', label: 'Gastroenterology', short: 'Gastro', practitioner: 'Gastroenterologist' },
  { key: 'pulmonology', label: 'Pulmonology', short: 'Pulmonology', practitioner: 'Pulmonologist' },
  { key: 'nephrology', label: 'Nephrology', short: 'Nephrology', practitioner: 'Nephrologist' },
  { key: 'urology', label: 'Urology', short: 'Urology', practitioner: 'Urologist' },
  { key: 'endocrinology', label: 'Endocrinology & diabetes', short: 'Endocrinology', practitioner: 'Endocrinologist / diabetologist' },
  { key: 'oncology', label: 'Oncology', short: 'Oncology', practitioner: 'Oncologist' },
  { key: 'general_surgery', label: 'General surgery', short: 'Surgery', practitioner: 'General surgeon' },
  { key: 'ayush', label: 'AYUSH (Ayurveda, Homeopathy, Unani, Siddha)', short: 'AYUSH', practitioner: 'AYUSH practitioner' },
  { key: 'diagnostics', label: 'Diagnostics (lab & imaging)', short: 'Diagnostics', practitioner: 'Pathologist / radiologist' },
];

// A clinic can also add a specialty that isn't listed ("Other"). It is stored as its own name ("Speech therapy"), which
// is then its key, label and practitioner title; it has no starter services, forms or specialty module.
const SPECIALTY_BY_KEY = Object.fromEntries(SPECIALTIES.map((s) => [s.key, s]));
export const MAX_CUSTOM_SPECIALTIES = 10;
export const isCustomSpecialty = (key) => !SPECIALTY_BY_KEY[key];
/** A listed specialty, or a typed-in one described by its name. */
export const specialtyInfo = (key) => SPECIALTY_BY_KEY[key] ?? { key, label: key, short: key, practitioner: key, custom: true };
/** A clinic's specialties as described objects: the listed ones in list order, then its own in the order added. */
export const describeSpecialties = (keys = []) => [
  ...SPECIALTIES.filter((s) => keys.includes(s.key)),
  ...keys.filter(isCustomSpecialty).map(specialtyInfo),
];
/**
 * Cleans a typed-in specialty name: spaces tidied, a name that matches a listed specialty (or its key) becomes that
 * one. Returns the key to store.
 */
export function normalizeSpecialty(raw) {
  const name = String(raw ?? '').replace(/\s+/g, ' ').trim();
  const lower = name.toLowerCase();
  const listed = SPECIALTIES.find((s) => s.key === lower || s.label.toLowerCase() === lower || s.short.toLowerCase() === lower);
  return listed ? listed.key : name;
}

export const MODULES = [
  { key: 'booking', group: 'core', label: 'Booking & calendar', description: 'Public booking page, day/week calendar, waiting list' },
  { key: 'patients', group: 'core', label: 'Patients & records', description: 'Registration, CRM, visit notes, documents, consent' },
  { key: 'billing', group: 'core', label: 'Billing & payments', description: 'Invoices, deposits, offline payments, receipts' },
  { key: 'treatment_plans', group: 'optional', label: 'Treatment plans', description: 'Procedure catalog, estimates, acceptance' },
  { key: 'reports', group: 'optional', label: 'Reports & exports', description: 'Appointments, collections, receivables, revenue' },
  { key: 'dental', group: 'specialty', label: 'Dental', short: 'Dental', specialties: ['dental'], description: 'Dental exam forms and catalog (full odontogram later)' },
  { key: 'physiotherapy', group: 'specialty', label: 'Physiotherapy', short: 'Physio', specialties: ['physiotherapy'], description: 'Mobility assessment, session packages' },
  { key: 'general_derm', group: 'specialty', label: 'General practice / dermatology', short: 'GP', specialties: ['general', 'dermatology'], description: 'Vitals, exam templates, prescriptions where permitted' },
  { key: 'mental_health', group: 'specialty', label: 'Mental health', short: 'Mental health', specialties: ['mental_health'], description: 'Restricted notes, assessment forms' },
  { key: 'nutrition', group: 'specialty', label: 'Nutrition / wellness', short: 'Nutrition', specialties: ['nutrition'], description: 'Diet plans, body measurements' },
  { key: 'eye_care', group: 'specialty', label: 'Eye care', short: 'Eye care', specialties: ['eye_care'], description: 'Vision assessment templates' },
  { key: 'online_payments', group: 'channel', label: 'Online payments', short: 'online payments', description: 'Hosted checkout and payment links via the platform gateway' },
  { key: 'whatsapp', group: 'channel', label: 'WhatsApp messages', short: 'WhatsApp', description: 'Uses platform WhatsApp templates' },
  { key: 'sms', group: 'channel', label: 'SMS messages', short: 'SMS', description: 'Transactional SMS via platform provider' },
  { key: 'calendar_sync', group: 'channel', label: 'Calendar sync', short: 'calendar sync', description: 'Google / Microsoft, per practitioner' },
];

export const CORE_MODULE_KEYS = MODULES.filter((m) => m.group === 'core').map((m) => m.key);
export const OPTIONAL_MODULE_KEYS = MODULES.filter((m) => m.group !== 'core').map((m) => m.key);
export const MODULE_BY_KEY = Object.fromEntries(MODULES.map((m) => [m.key, m]));

export const LANGUAGES = [
  { value: 'en', label: 'English' },
  { value: 'hi', label: 'Hindi' },
  { value: 'mr', label: 'Marathi' },
  { value: 'ta', label: 'Tamil' },
  { value: 'kn', label: 'Kannada' },
  { value: 'ar', label: 'Arabic' },
];

export const DATE_FORMATS = ['DD/MM/YYYY', 'MM/DD/YYYY', 'YYYY-MM-DD'];
export const TRIAL_OPTIONS = [0, 7, 14, 30];
export const STORAGE_OPTIONS = [10, 25, 50, 100, 250];

export const ADMIN_ROLES = [
  { value: 'manager', label: 'Clinic manager' },
  { value: 'admin', label: 'Clinic admin' },
];

export const ONBOARDING_ITEMS = [
  { key: 'invite_accepted', label: 'Invite accepted, 2FA set' },
  { key: 'profile_hours', label: 'Clinic profile and hours' },
  { key: 'rooms', label: 'Rooms & equipment' },
  { key: 'service_prices', label: 'Service prices' },
  { key: 'schedules', label: 'Practitioner schedules' },
  { key: 'staff_invited', label: 'Staff invited' },
  { key: 'booking_published', label: 'Booking page published' },
];

export const STEP_LABELS = {
  1: 'Clinic details',
  2: 'Workspace & region',
  3: 'Plan & billing',
  4: 'Owner account',
  5: 'Review & create',
};

export const RESERVED_SLUGS = new Set([
  'admin', 'api', 'app', 'www', 'book', 'mail', 'support', 'help', 'status', 'docs', 'blog', 'static', 'cdn',
  'assets', 'login', 'signin', 'auth', 'billing', 'caredaydesk', 'test', 'demo', 'staging', 'dev',
]);

// ---------------------------------------------------------------- starter content
export const SERVICE_CATALOG = {
  dental: [
    ['Dental check-up', 20, 10], ['Scaling and polishing', 45, 10], ['Filling', 45, 15],
    ['Root canal treatment (RCT)', 90, 15], ['Extraction', 45, 15], ['Teeth whitening', 60, 10],
  ],
  physiotherapy: [
    ['Physio assessment', 45, 15], ['Physio session', 45, 10], ['Sports injury rehab', 60, 15], ['Post-operative rehab', 45, 15],
  ],
  general: [
    ['GP consultation', 15, 5], ['Follow-up consultation', 10, 5], ['Health check-up', 30, 10], ['Vaccination', 15, 5],
  ],
  dermatology: [
    ['Skin consultation', 20, 5], ['Acne treatment', 30, 10], ['Chemical peel', 45, 15], ['Mole check', 20, 5],
  ],
  mental_health: [
    ['Initial assessment', 60, 15], ['Therapy session', 50, 10], ['Follow-up session', 30, 10],
  ],
  nutrition: [
    ['Diet consultation', 45, 10], ['Nutrition follow-up', 20, 5], ['Body composition analysis', 20, 5],
  ],
  eye_care: [
    ['Comprehensive eye exam', 30, 10], ['Vision test', 20, 5], ['Contact lens fitting', 30, 10],
  ],
};

export const MESSAGE_TEMPLATES = {
  confirmation: 'Hi {{patient_name}}, your appointment at {{clinic_name}} is confirmed for {{date}} at {{time}}.',
  reminder: 'Reminder: {{clinic_name}} on {{date}} at {{time}}. Reply C to cancel.',
  cancellation: 'Your appointment at {{clinic_name}} on {{date}} has been cancelled. Book again: {{booking_link}}',
  follow_up: 'Hi {{patient_name}}, it is time for your follow-up at {{clinic_name}}. Book: {{booking_link}}',
  payment_link: 'Pay {{amount}} to {{clinic_name}} securely: {{payment_link}}',
  receipt: 'Thank you. {{clinic_name}} received {{amount}}. Receipt: {{receipt_link}}',
};

export const FORMS = {
  base: [
    { key: 'privacy_notice', title: 'Privacy notice', version: 'v3' },
    { key: 'general_intake', title: 'General intake form', version: 'v1' },
  ],
  dental: [{ key: 'dental_procedure_consent', title: 'Dental procedure consent', version: 'v1' }],
  physiotherapy: [{ key: 'physio_treatment_consent', title: 'Physiotherapy treatment consent', version: 'v1' }],
  dermatology: [{ key: 'aesthetic_procedure_consent', title: 'Aesthetic procedure consent', version: 'v1' }],
  mental_health: [{ key: 'therapy_consent', title: 'Therapy consent and confidentiality', version: 'v1' }],
};

// What the starter forms above say (A02.9). The clinic reviews them and marks each one ready.
const q = (label, type = 'text', required = false) => ({ label, type, required });
export const FORM_STARTERS = {
  privacy_notice: {
    kind: 'consent', specialty: null, timing: 'before_first_visit',
    body: 'We keep your contact details, health information and visit records to care for you, book and remind you of '
      + 'appointments, and bill you. Only our clinic team can see them. We don’t sell your data or share it with anyone else '
      + 'unless the law requires it or you ask us to (for example, to refer you to another doctor).\n\n'
      + 'You can ask to see, correct or delete your information at any time. We keep medical records for as long as the law requires.',
  },
  general_intake: {
    kind: 'intake', specialty: null, timing: 'before_first_visit',
    questions: [
      q('What brings you in?', 'long', true), q('Any allergies (medicines, food, latex)?', 'text', true), q('Medicines you take now', 'long'),
      q('Long-term conditions (e.g. diabetes, blood pressure, asthma)', 'long'), q('Are you pregnant or could you be?', 'yesno'),
      q('Emergency contact (name and phone)', 'text', true),
    ],
  },
  dental_procedure_consent: {
    kind: 'consent', specialty: 'dental', timing: 'before_procedures',
    body: 'My dentist has explained the treatment, why it is advised, what it costs, other options (including no treatment) '
      + 'and the usual risks, such as soreness, swelling, numbness from the anaesthetic, sensitivity, and the small chance that '
      + 'further treatment is needed.\n\nI have told the dentist about my health, medicines and allergies. I had the chance to '
      + 'ask questions, and I agree to the treatment. I can change my mind at any time before it starts.',
  },
  physio_treatment_consent: {
    kind: 'consent', specialty: 'physiotherapy', timing: 'first_session',
    body: 'My physiotherapist has explained the assessment and treatment plan, which may include hands-on techniques, exercise, '
      + 'and electrotherapy. Some soreness after a session is common and usually settles within a day or two.\n\nI will tell '
      + 'my physiotherapist about any pain or discomfort during treatment. I agree to the assessment and treatment, and I can '
      + 'stop at any time.',
  },
  aesthetic_procedure_consent: {
    kind: 'consent', specialty: 'dermatology', timing: 'before_procedures',
    body: 'My doctor has explained the procedure, the expected results, how many sessions it may take, the cost, and the risks, '
      + 'such as redness, swelling, bruising, changes in skin colour and, rarely, infection or scarring. Results vary from person '
      + 'to person and are not guaranteed.\n\nI have told the doctor about my health, medicines, allergies and pregnancy. I agree '
      + 'to the procedure and to before-and-after photos for my record.',
  },
  therapy_consent: {
    kind: 'consent', specialty: 'mental_health', timing: 'first_session',
    body: 'What I share in sessions is confidential. My therapist will only share it without my agreement if someone is at serious '
      + 'risk of harm or the law requires it.\n\nSessions start and end on time. If I can’t come, I will let the clinic know at least '
      + '24 hours before. I agree to take part in therapy and can stop at any time.',
  },
};

export const BOOKING_RULES = { minNoticeHours: 2, checkoutHoldMinutes: 10, freeCancellationHours: 24 };
