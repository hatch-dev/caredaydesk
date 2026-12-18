-- Clinic staff reset their own password (A01 "Forgot your password?"): a one-time link by email, valid for 1 hour.
-- Only the token's hash is stored. The authenticator code is still asked for at the next sign-in.
CREATE TABLE clinic_password_resets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_user_id uuid NOT NULL REFERENCES clinic_users (id) ON DELETE CASCADE,
  token_hash     text NOT NULL UNIQUE,
  expires_at     timestamptz NOT NULL,
  used_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX clinic_password_resets_user ON clinic_password_resets (clinic_user_id, created_at);
