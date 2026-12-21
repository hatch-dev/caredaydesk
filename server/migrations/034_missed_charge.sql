-- CS-23: with the "charge" rule, a no-show or a late cancel raises an invoice for the full price (the deposit counts
-- towards it). One per appointment.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS missed_appointment_id uuid REFERENCES appointments(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS invoices_missed_appointment ON invoices (missed_appointment_id) WHERE missed_appointment_id IS NOT NULL;
