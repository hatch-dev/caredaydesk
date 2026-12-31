-- What the clinic has handed over to the lab (Lab finance). One entered by mistake is taken back with a reason, never deleted.
CREATE TABLE IF NOT EXISTS lab_payouts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id     uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  number        text NOT NULL,
  amount        numeric(12,2) NOT NULL CHECK (amount > 0),
  paid_on       date NOT NULL,
  method        text NOT NULL CHECK (method IN ('bank', 'upi', 'cash', 'cheque')),
  reference     text NOT NULL DEFAULT '',
  note          text NOT NULL DEFAULT '',
  created_by    uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  removed_at    timestamptz,
  removed_by    uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  remove_reason text NOT NULL DEFAULT '',
  UNIQUE (clinic_id, number)
);
CREATE INDEX IF NOT EXISTS lab_payouts_clinic ON lab_payouts (clinic_id, paid_on);
