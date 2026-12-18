-- Billing (B03 credit notes and refunds, B04 daily collections and close of day, the Invoices list).
-- Nothing is deleted: a refund or a credit kept as an advance is a credit note against an invoice, requested by staff
-- and approved by a manager. Reconciling a payment and closing a day are recorded on the payment and the day.

-- kind: refund (money back to the patient) | credit (kept on the patient's account as an advance)
-- method (refunds): gateway | cash | bank
-- status: pending → approved (an offline refund still to pay out) → refunded; credit → credited; or rejected
CREATE TABLE IF NOT EXISTS credit_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  payment_id uuid REFERENCES invoice_payments(id) ON DELETE SET NULL,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  number text NOT NULL,
  kind text NOT NULL,
  amount numeric(12, 2) NOT NULL CHECK (amount > 0),
  reason text NOT NULL,
  note text NOT NULL DEFAULT '',
  method text,
  status text NOT NULL DEFAULT 'pending',
  used numeric(12, 2) NOT NULL DEFAULT 0,             -- of a credit: how much later invoices have used
  requested_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  decided_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  reject_reason text,
  gateway_ref text,
  payout_ref text,
  paid_out_at timestamptz,
  paid_out_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS credit_notes_number ON credit_notes (clinic_id, number);
CREATE INDEX IF NOT EXISTS credit_notes_clinic ON credit_notes (clinic_id, status, created_at);

-- What credit notes took off an invoice: refunded (paid back) and credited (kept as an advance).
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS refunded numeric(12, 2) NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS credited numeric(12, 2) NOT NULL DEFAULT 0;

-- An advance (credit note) used on a later invoice; who reconciled a payment, or why it doesn't match.
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS credit_note_id uuid REFERENCES credit_notes(id) ON DELETE SET NULL;
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS recon_note text NOT NULL DEFAULT '';
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS reconciled_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL;
ALTER TABLE invoice_payments ADD COLUMN IF NOT EXISTS reconciled_at timestamptz;

-- A closed day: its payments are locked; corrections are new entries on another day.
CREATE TABLE IF NOT EXISTS clinic_day_closes (
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  day date NOT NULL,
  cash_counted numeric(12, 2) NOT NULL,
  totals jsonb NOT NULL,
  closed_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, day)
);
