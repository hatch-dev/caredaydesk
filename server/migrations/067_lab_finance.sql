-- Lab finance: what the clinic owes the lab for one test, when it isn't the whole charge. NULL: the lab gets the full
-- charge, less discount and tax. Kept on the order as it was when the test was ordered, like the price.
ALTER TABLE lab_tests ADD COLUMN IF NOT EXISTS lab_amount numeric(12,2) CHECK (lab_amount >= 0);
ALTER TABLE lab_order_items ADD COLUMN IF NOT EXISTS lab_amount numeric(12,2) CHECK (lab_amount >= 0);
CREATE INDEX IF NOT EXISTS patient_charges_lab ON patient_charges (clinic_id, created_at) WHERE kind = 'lab';
