// Everything in the database that points at a patient, and what merging two patients does with it
// (services/patientMerge.js). A new column that references patients(id) must be added here: the test in
// e2e/api/desk-lists.spec.js compares this list with the database and fails when one is missing.

// The rows simply go to the patient who is kept. [table, column, what the desk calls them (one, many), or null].
export const MOVED = [
  ['visits', 'patient_id', null],
  ['invoices', 'patient_id', ['invoice', 'invoices']],
  ['credit_notes', 'patient_id', ['credit note or refund', 'credit notes and refunds']],
  ['payment_links', 'patient_id', null],
  ['treatment_plans', 'patient_id', ['treatment plan', 'treatment plans']],
  ['patient_documents', 'patient_id', ['document', 'documents']],
  ['patient_letters', 'patient_id', ['letter', 'letters']],
  ['lab_orders', 'patient_id', ['lab order', 'lab orders']],
  ['prescriptions', 'patient_id', ['prescription', 'prescriptions']],
  ['referrals', 'patient_id', ['referral', 'referrals']],
  ['patient_charges', 'patient_id', null],
  ['patient_form_responses', 'patient_id', ['form', 'forms']],
  ['patient_recalls', 'patient_id', ['follow-up', 'follow-ups']],
  // Moved without a word: a task's own page shows whose it is.
  ['clinic_tasks', 'patient_id', null],
  ['clinic_task_schedules', 'patient_id', null],
  ['clinic_task_repeats', 'patient_id', null],
  ['urgent_requests', 'patient_id', null],
  ['patient_self_registrations', 'patient_id', null],
  ['message_log', 'patient_id', ['message', 'messages']],
  ['message_queue', 'patient_id', null],
  ['patient_messages', 'patient_id', ['question', 'questions']],
  ['visit_feedback', 'patient_id', null],
  ['patient_notifications', 'patient_id', null],
];

// Handled one by one in patientMerge.js.
export const SPECIAL = [
  ['appointments', 'patient_id'], // also shown in the kept patient's portal account
  ['waitlist_entries', 'patient_id'], // the same, without waiting twice for one thing
  ['clinic_patients', 'patient_id'], // alerts are joined, then the removed one's row goes
  ['patients', 'guardian_id'], // the family of the removed one
  ['patients', 'merged_into'], // earlier duplicates merged into the removed one
];
