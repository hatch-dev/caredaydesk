-- In-clinic visit (V01–V08): one visit per appointment, carried from check-in through charting, the treatment plan,
-- procedures done, the invoice, payments, the receipt and the follow-up. Invoice state and payment state are kept
-- apart; an issued invoice is never edited.

CREATE TABLE IF NOT EXISTS visits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  appointment_id uuid NOT NULL UNIQUE REFERENCES appointments(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  done jsonb NOT NULL DEFAULT '{}',                    -- { "1": iso time, ... "8": iso time } per finished step; "3": "skipped" allowed
  identity_confirmed boolean NOT NULL DEFAULT false,
  complaint text NOT NULL DEFAULT '',
  history text NOT NULL DEFAULT '',
  vitals jsonb NOT NULL DEFAULT '{}',                  -- { bp, pulse, temp, weight }
  assessment jsonb NOT NULL DEFAULT '{}',              -- { template, answers: { key: value } }
  notes text NOT NULL DEFAULT '',
  diagnoses jsonb NOT NULL DEFAULT '[]',               -- [ "Dental caries, 46" ]
  restricted boolean NOT NULL DEFAULT false,
  share_summary boolean NOT NULL DEFAULT false,
  prescription jsonb NOT NULL DEFAULT '[]',            -- [ { medicine, dose, frequency, duration } ]
  procedure_note text NOT NULL DEFAULT '',
  consent_on_file boolean NOT NULL DEFAULT false,
  aftercare_shared boolean NOT NULL DEFAULT false,
  author_id uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  signed_at timestamptz,                               -- signing (step 4) locks the clinical notes
  signed_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  follow_up jsonb,                                     -- { kind: booked | remind | none, appointmentId?, remindOn? }
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS visits_patient ON visits (patient_id, created_at);

-- Treatment plans: stages of procedures from the catalogue with estimates.
-- status: draft | proposed | accepted | in_progress | completed | declined
CREATE TABLE IF NOT EXISTS treatment_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id uuid REFERENCES visits(id) ON DELETE SET NULL,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'draft',
  version int NOT NULL DEFAULT 1,
  stages jsonb NOT NULL DEFAULT '[{"no": 1, "title": "Stage 1", "target": ""}]',
  accepted_at timestamptz,
  accepted_how text,                                   -- tablet | verbal | portal
  accepted_name text,
  recorded_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  declined_reason text,
  created_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS treatment_plans_patient ON treatment_plans (patient_id);

-- status: planned | today | done | cancelled
CREATE TABLE IF NOT EXISTS treatment_plan_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_id uuid NOT NULL REFERENCES treatment_plans(id) ON DELETE CASCADE,
  stage int NOT NULL DEFAULT 1,
  service_id uuid REFERENCES clinic_services(id) ON DELETE SET NULL,
  name text NOT NULL,
  area text NOT NULL DEFAULT '',
  practitioner_id uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  planned_on date,
  price numeric(12, 2) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'planned',
  done_visit_id uuid REFERENCES visits(id) ON DELETE SET NULL,
  sort int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS treatment_plan_items_plan ON treatment_plan_items (plan_id);

-- What was done in the visit (step 4). Only done items go to the invoice.
CREATE TABLE IF NOT EXISTS visit_procedures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  visit_id uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  plan_item_id uuid REFERENCES treatment_plan_items(id) ON DELETE SET NULL,
  service_id uuid REFERENCES clinic_services(id) ON DELETE SET NULL,
  name text NOT NULL,
  area text NOT NULL DEFAULT '',
  performed_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  notes text NOT NULL DEFAULT '',
  price numeric(12, 2) NOT NULL DEFAULT 0,
  done boolean NOT NULL DEFAULT true,
  sort int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS visit_procedures_visit ON visit_procedures (visit_id);

-- Invoices. status: draft | issued | cancelled; payment_state: unpaid | partially_paid | paid
CREATE TABLE IF NOT EXISTS invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id uuid UNIQUE REFERENCES visits(id) ON DELETE SET NULL,
  number text,
  status text NOT NULL DEFAULT 'draft',
  payment_state text NOT NULL DEFAULT 'unpaid',
  bill_to_tax_id text NOT NULL DEFAULT '',
  prices_include_tax boolean NOT NULL DEFAULT false,
  subtotal numeric(12, 2) NOT NULL DEFAULT 0,
  discount numeric(12, 2) NOT NULL DEFAULT 0,
  tax numeric(12, 2) NOT NULL DEFAULT 0,
  total numeric(12, 2) NOT NULL DEFAULT 0,
  paid numeric(12, 2) NOT NULL DEFAULT 0,
  issued_at timestamptz,
  issued_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS invoices_number ON invoices (clinic_id, number) WHERE number IS NOT NULL;
CREATE INDEX IF NOT EXISTS invoices_patient ON invoices (patient_id);

CREATE TABLE IF NOT EXISTS invoice_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  procedure_id uuid REFERENCES visit_procedures(id) ON DELETE SET NULL,
  service_id uuid REFERENCES clinic_services(id) ON DELETE SET NULL,
  name text NOT NULL,
  qty numeric(10, 2) NOT NULL DEFAULT 1,
  price numeric(12, 2) NOT NULL DEFAULT 0,
  discount_pct numeric(5, 2) NOT NULL DEFAULT 0,
  discount numeric(12, 2) NOT NULL DEFAULT 0,
  tax_name text NOT NULL DEFAULT '',
  tax_rate numeric(5, 2) NOT NULL DEFAULT 0,
  tax numeric(12, 2) NOT NULL DEFAULT 0,
  amount numeric(12, 2) NOT NULL DEFAULT 0,
  sort int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS invoice_items_invoice ON invoice_items (invoice_id);

-- Receipts: proof of what was paid at one time, with the balance after.
CREATE TABLE IF NOT EXISTS receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  number text NOT NULL,
  total numeric(12, 2) NOT NULL,
  balance numeric(12, 2) NOT NULL,
  sent_by jsonb NOT NULL DEFAULT '[]',
  created_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS receipts_number ON receipts (clinic_id, number);

-- Money received against an invoice. method: deposit | cash | card | upi | bank | online
-- state: recorded_offline | gateway_verified | reconciled | mismatch
CREATE TABLE IF NOT EXISTS invoice_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  receipt_id uuid REFERENCES receipts(id) ON DELETE SET NULL,
  patient_payment_id uuid REFERENCES patient_payments(id) ON DELETE SET NULL,
  method text NOT NULL,
  amount numeric(12, 2) NOT NULL CHECK (amount > 0),
  reference text NOT NULL DEFAULT '',
  state text NOT NULL DEFAULT 'recorded_offline',
  collected_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  collected_at timestamptz NOT NULL DEFAULT now(),
  seq bigserial                                        -- the order they were entered
);
CREATE INDEX IF NOT EXISTS invoice_payments_invoice ON invoice_payments (invoice_id);
CREATE UNIQUE INDEX IF NOT EXISTS invoice_payments_deposit ON invoice_payments (patient_payment_id) WHERE patient_payment_id IS NOT NULL;

-- "Remind to book later" (step 8): listed on Today's "Follow-ups to book" from the date. status: due | booked | cancelled
CREATE TABLE IF NOT EXISTS patient_recalls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id uuid REFERENCES visits(id) ON DELETE SET NULL,
  service_id uuid REFERENCES clinic_services(id) ON DELETE SET NULL,
  plan_item_id uuid REFERENCES treatment_plan_items(id) ON DELETE SET NULL,
  label text NOT NULL,
  remind_on date NOT NULL,
  status text NOT NULL DEFAULT 'due',
  created_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS patient_recalls_clinic ON patient_recalls (clinic_id, status, remind_on);
