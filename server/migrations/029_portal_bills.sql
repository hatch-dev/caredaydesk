-- P09 Bills & records in the patient portal.

-- A balance payment made online can settle several bills at the same clinic: [{ invoiceId, amount }].
ALTER TABLE patient_payments ADD COLUMN IF NOT EXISTS allocations jsonb NOT NULL DEFAULT '[]';

-- One gateway payment may now be split across invoices (once per invoice).
DROP INDEX IF EXISTS invoice_payments_deposit;
CREATE UNIQUE INDEX IF NOT EXISTS invoice_payments_gateway ON invoice_payments (patient_payment_id, invoice_id) WHERE patient_payment_id IS NOT NULL;

-- Patients act too: accepting or declining a treatment plan in the portal is recorded in the clinic's audit trail.
ALTER TABLE audit_log DROP CONSTRAINT IF EXISTS audit_log_actor_type_check;
ALTER TABLE audit_log ADD CONSTRAINT audit_log_actor_type_check CHECK (actor_type IN ('admin', 'clinic_user', 'system', 'patient'));
