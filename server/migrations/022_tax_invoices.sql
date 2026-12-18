-- A02.7 Tax & invoices: the clinic's tax rates (a service uses one), and running numbers for invoices and receipts.
-- The tax number, "prices include tax" and the number formats live on clinics (tax_id) and in settings.invoicing.

CREATE TABLE IF NOT EXISTS clinic_tax_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name text NOT NULL,
  rate numeric(5, 2) NOT NULL CHECK (rate >= 0 AND rate <= 100),
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS clinic_tax_rates_name ON clinic_tax_rates (clinic_id, lower(name));

-- Replaces clinic_services.tax_code ('exempt' / 'standard'), which is mapped onto the clinic's rates the first time
-- they are read and then no longer used.
ALTER TABLE clinic_services ADD COLUMN IF NOT EXISTS tax_rate_id uuid REFERENCES clinic_tax_rates(id) ON DELETE SET NULL;

-- Running numbers per clinic and kind ('invoice', 'receipt'). period is the year (or year*100+month) when the
-- number format has one, so numbering starts again at 1 each period; 0 for a number that never resets.
CREATE TABLE IF NOT EXISTS clinic_counters (
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  kind text NOT NULL,
  period int NOT NULL DEFAULT 0,
  last int NOT NULL DEFAULT 0,
  PRIMARY KEY (clinic_id, kind, period)
);

-- Receipt numbers now follow each clinic's own format, so they are unique per clinic.
ALTER TABLE patient_payments DROP CONSTRAINT IF EXISTS patient_payments_receipt_no_key;
CREATE UNIQUE INDEX IF NOT EXISTS patient_payments_receipt ON patient_payments (clinic_id, receipt_no);
