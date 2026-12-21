-- Deposit refunds through the refund queue (P08, R01 cancel → B03): a credit note can be for a booking's online
-- deposit instead of an invoice payment. Nothing is deleted; approving it sends the refund through the gateway.
ALTER TABLE credit_notes ALTER COLUMN invoice_id DROP NOT NULL;
ALTER TABLE credit_notes ADD COLUMN IF NOT EXISTS deposit_payment_id uuid REFERENCES patient_payments(id) ON DELETE SET NULL;
ALTER TABLE credit_notes ADD COLUMN IF NOT EXISTS appointment_id uuid REFERENCES appointments(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS credit_notes_deposit ON credit_notes (deposit_payment_id);
