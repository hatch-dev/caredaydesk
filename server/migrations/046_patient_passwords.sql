-- Patients sign in with their email and a password (no more one-time codes by SMS or email). A first booking makes
-- the account and emails a temporary password, which the patient replaces with their own on first sign-in.
ALTER TABLE patient_accounts ADD COLUMN IF NOT EXISTS password_hash text;
ALTER TABLE patient_accounts ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false;
ALTER TABLE patient_accounts ADD COLUMN IF NOT EXISTS password_set_at timestamptz;
-- Wrong passwords in a row, and until when the account is locked after too many.
ALTER TABLE patient_accounts ADD COLUMN IF NOT EXISTS failed_logins int NOT NULL DEFAULT 0;
ALTER TABLE patient_accounts ADD COLUMN IF NOT EXISTS locked_until timestamptz;
-- An email signs in to one account only.
CREATE UNIQUE INDEX IF NOT EXISTS patient_accounts_login_email ON patient_accounts (lower(email)) WHERE password_hash IS NOT NULL;

-- "Forgot password?" links: one use, one hour.
CREATE TABLE IF NOT EXISTS patient_password_resets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES patient_accounts(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS patient_password_resets_account ON patient_password_resets (account_id, created_at DESC);
