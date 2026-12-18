-- Audit & data (A05): a patient's request to close their portal account (P10) reaches every clinic that sees them;
-- each clinic records how it handled it. Security and retention settings are in clinics.settings.security and
-- clinics.settings.retention. The audit trail itself is audit_log, which the clinic app can only read.
CREATE TABLE IF NOT EXISTS clinic_data_requests (
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES patient_accounts(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'close',
  handled_at timestamptz NOT NULL DEFAULT now(),
  handled_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  note text NOT NULL,
  PRIMARY KEY (clinic_id, account_id, kind)
);
CREATE INDEX IF NOT EXISTS audit_log_clinic_action ON audit_log (clinic_id, action, created_at DESC);
