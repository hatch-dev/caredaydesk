-- CareDayDesk: platform admin panel + clinic workspaces (tenants).
-- Every clinic-owned row carries clinic_id; platform staff never read clinical data.

CREATE OR REPLACE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END $$ LANGUAGE plpgsql;

-- ---------------------------------------------------------------- platform staff
CREATE TABLE admins (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             text NOT NULL,
  name              text NOT NULL,
  role              text NOT NULL DEFAULT 'super_admin' CHECK (role IN ('super_admin', 'support')),
  password_hash     text NOT NULL,
  totp_secret_enc   text,
  totp_enabled      boolean NOT NULL DEFAULT false,
  totp_last_counter bigint,
  is_active         boolean NOT NULL DEFAULT true,
  last_login_at     timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX admins_email_key ON admins (lower(email));
CREATE TRIGGER admins_updated BEFORE UPDATE ON admins FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE admin_backup_codes (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id   uuid NOT NULL REFERENCES admins (id) ON DELETE CASCADE,
  code_hash  text NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_backup_codes_admin ON admin_backup_codes (admin_id);

-- Server-side sessions. Cookie holds a random token; only its hash is stored.
CREATE TABLE admin_sessions (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash              text NOT NULL UNIQUE,
  admin_id                uuid NOT NULL REFERENCES admins (id) ON DELETE CASCADE,
  stage                   text NOT NULL CHECK (stage IN ('mfa_pending', 'active')),
  pending_totp_secret_enc text,
  mfa_failures            int NOT NULL DEFAULT 0,
  ip                      text,
  user_agent              text,
  created_at              timestamptz NOT NULL DEFAULT now(),
  last_seen_at            timestamptz NOT NULL DEFAULT now(),
  expires_at              timestamptz NOT NULL
);
CREATE INDEX admin_sessions_admin ON admin_sessions (admin_id);

-- Failed sign-ins are counted per email (existing or not) so responses don't reveal accounts.
CREATE TABLE login_throttle (
  email        text PRIMARY KEY,
  failed_count int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE admin_password_resets (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  admin_id   uuid NOT NULL REFERENCES admins (id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at    timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- ---------------------------------------------------------------- plans
CREATE TABLE plans (
  code                   text PRIMARY KEY,
  name                   text NOT NULL,
  price_label            text NOT NULL,
  audience               text NOT NULL,
  min_practitioners      int NOT NULL,
  max_practitioners      int,
  staff_logins_included  int NOT NULL,
  specialty_module_limit int,
  sms_per_month          int NOT NULL,
  whatsapp_per_month     int NOT NULL,
  storage_gb             int NOT NULL,
  features               text[] NOT NULL DEFAULT '{}',
  sort                   int NOT NULL DEFAULT 0
);

INSERT INTO plans VALUES
  ('solo',  'Solo',              '[Price] / month',                 '1 practitioner',       1,  1,    2,  1,    500,   250,  10,
   ARRAY['Booking and calendar', 'Billing and payments', '500 SMS / month'], 1),
  ('clinic','Clinic',            '[Price] / practitioner / month',  '2 to 10 practitioners', 2, 10,   5,  3,    2000,  1000, 25,
   ARRAY['Everything in Solo', 'Specialty modules', 'Reports and exports', '2,000 SMS / month'], 2),
  ('multi', 'Multi-specialty',   'Custom',                          '10+ practitioners',    10, NULL, 15, NULL, 10000, 5000, 100,
   ARRAY['Everything in Clinic', 'Priority support', 'Custom onboarding'], 3);

-- ---------------------------------------------------------------- create-clinic drafts (S05–S11)
CREATE TABLE clinic_drafts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by         uuid REFERENCES admins (id) ON DELETE SET NULL,
  data               jsonb NOT NULL DEFAULT '{}',
  max_step_completed int NOT NULL DEFAULT 0,
  status             text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'failed', 'completed')),
  last_error         text,
  clinic_id          uuid,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER clinic_drafts_updated BEFORE UPDATE ON clinic_drafts FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ---------------------------------------------------------------- clinics (tenants)
CREATE TABLE clinics (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug                       text NOT NULL UNIQUE,
  display_name               text NOT NULL,
  legal_name                 text,
  practice_type              text NOT NULL,
  registration_no            text,
  specialties                text[] NOT NULL DEFAULT '{}',
  phone                      text NOT NULL,
  email                      text NOT NULL,
  address_line               text NOT NULL,
  city                       text NOT NULL,
  postal_code                text NOT NULL,
  logo_path                  text,
  country                    text NOT NULL,
  currency                   text NOT NULL,
  timezone                   text NOT NULL,
  language                   text NOT NULL,
  date_format                text NOT NULL,
  data_region                text NOT NULL,
  tax_registered             boolean NOT NULL DEFAULT false,
  tax_id                     text,
  invoice_prefix             text,
  status                     text NOT NULL CHECK (status IN ('trial', 'active', 'past_due', 'suspended')),
  status_before_suspension   text,
  is_pilot                   boolean NOT NULL DEFAULT false,
  terms_accepted_at          timestamptz,
  migration_review_requested boolean NOT NULL DEFAULT false,
  settings                   jsonb NOT NULL DEFAULT '{}',
  onboarding                 jsonb NOT NULL DEFAULT '{}',
  suspended_at               timestamptz,
  created_by                 uuid REFERENCES admins (id) ON DELETE SET NULL,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER clinics_updated BEFORE UPDATE ON clinics FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- "Locked after creation": workspace name, country, currency and data region never change.
CREATE OR REPLACE FUNCTION clinics_lock_fields() RETURNS trigger AS $$
BEGIN
  IF NEW.slug IS DISTINCT FROM OLD.slug
     OR NEW.country IS DISTINCT FROM OLD.country
     OR NEW.currency IS DISTINCT FROM OLD.currency
     OR NEW.data_region IS DISTINCT FROM OLD.data_region THEN
    RAISE EXCEPTION 'Workspace name, country, currency and data region cannot change after creation'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER clinics_lock BEFORE UPDATE ON clinics FOR EACH ROW EXECUTE FUNCTION clinics_lock_fields();

CREATE TABLE clinic_subscriptions (
  clinic_id             uuid PRIMARY KEY REFERENCES clinics (id) ON DELETE CASCADE,
  plan_code             text NOT NULL REFERENCES plans (code),
  practitioner_seats    int NOT NULL CHECK (practitioner_seats > 0),
  staff_logins_included int NOT NULL,
  billing_cycle         text NOT NULL CHECK (billing_cycle IN ('monthly', 'yearly')),
  trial_days            int NOT NULL DEFAULT 0,
  start_date            date NOT NULL,
  trial_ends_at         date,
  renews_at             date,
  discount_code         text,
  storage_gb            int NOT NULL,
  sms_per_month         int NOT NULL,
  whatsapp_per_month    int NOT NULL,
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE TRIGGER clinic_subscriptions_updated BEFORE UPDATE ON clinic_subscriptions FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE clinic_modules (
  clinic_id  uuid NOT NULL REFERENCES clinics (id) ON DELETE CASCADE,
  module_key text NOT NULL,
  enabled_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, module_key)
);

-- Clinic staff accounts. The owner is created with the clinic; the rest are invited later (A03).
CREATE TABLE clinic_users (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id          uuid NOT NULL REFERENCES clinics (id) ON DELETE CASCADE,
  name               text NOT NULL,
  email              text NOT NULL,
  mobile             text,
  role               text NOT NULL CHECK (role IN ('owner', 'manager', 'admin', 'reception', 'practitioner', 'nurse')),
  is_practitioner    boolean NOT NULL DEFAULT false,
  practitioner_type  text,
  is_billing_contact boolean NOT NULL DEFAULT false,
  password_hash      text,
  totp_secret_enc    text,
  totp_enabled       boolean NOT NULL DEFAULT false,
  status             text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'disabled')),
  activated_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX clinic_users_email_key ON clinic_users (clinic_id, lower(email));
CREATE INDEX clinic_users_email ON clinic_users (lower(email));
CREATE TRIGGER clinic_users_updated BEFORE UPDATE ON clinic_users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE clinic_user_backup_codes (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_user_id uuid NOT NULL REFERENCES clinic_users (id) ON DELETE CASCADE,
  code_hash      text NOT NULL,
  used_at        timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- One-time invite links (valid 7 days). Only the token hash is stored.
CREATE TABLE clinic_invites (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_user_id          uuid NOT NULL REFERENCES clinic_users (id) ON DELETE CASCADE,
  token_hash              text NOT NULL UNIQUE,
  expires_at              timestamptz NOT NULL,
  accepted_at             timestamptz,
  revoked_at              timestamptz,
  pending_totp_secret_enc text,
  created_by              uuid REFERENCES admins (id) ON DELETE SET NULL,
  created_at              timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX clinic_invites_user ON clinic_invites (clinic_user_id);

-- ---------------------------------------------------------------- starter content (S10)
CREATE TABLE clinic_services (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id    uuid NOT NULL REFERENCES clinics (id) ON DELETE CASCADE,
  specialty    text NOT NULL,
  name         text NOT NULL,
  duration_min int NOT NULL,
  buffer_min   int NOT NULL DEFAULT 0,
  price        numeric(12, 2),
  is_active    boolean NOT NULL DEFAULT true,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX clinic_services_clinic ON clinic_services (clinic_id);

CREATE TABLE clinic_roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics (id) ON DELETE CASCADE,
  key         text NOT NULL,
  name        text NOT NULL,
  permissions text[] NOT NULL DEFAULT '{}',
  is_system   boolean NOT NULL DEFAULT true,
  UNIQUE (clinic_id, key)
);

CREATE TABLE clinic_message_templates (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics (id) ON DELETE CASCADE,
  key       text NOT NULL,
  channel   text NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp')),
  body      text NOT NULL,
  UNIQUE (clinic_id, key, channel)
);

CREATE TABLE clinic_forms (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id    uuid NOT NULL REFERENCES clinics (id) ON DELETE CASCADE,
  key          text NOT NULL,
  title        text NOT NULL,
  version      text NOT NULL,
  needs_review boolean NOT NULL DEFAULT true,
  UNIQUE (clinic_id, key)
);

-- ---------------------------------------------------------------- operations
CREATE TABLE message_log (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id  uuid REFERENCES clinics (id) ON DELETE SET NULL,
  channel    text NOT NULL CHECK (channel IN ('email', 'sms', 'whatsapp')),
  recipient  text NOT NULL,
  template   text NOT NULL,
  status     text NOT NULL CHECK (status IN ('sent', 'logged', 'failed')),
  error      text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX message_log_clinic ON message_log (clinic_id, created_at DESC);
CREATE INDEX message_log_created ON message_log (created_at DESC);

CREATE TABLE support_access_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id    uuid NOT NULL REFERENCES clinics (id) ON DELETE CASCADE,
  requested_by uuid REFERENCES admins (id) ON DELETE SET NULL,
  reason       text NOT NULL,
  hours        int NOT NULL CHECK (hours BETWEEN 1 AND 24),
  status       text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'approved', 'denied', 'expired', 'revoked')),
  approved_at  timestamptz,
  expires_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  actor_type  text NOT NULL CHECK (actor_type IN ('admin', 'clinic_user', 'system')),
  actor_id    uuid,
  action      text NOT NULL,
  clinic_id   uuid REFERENCES clinics (id) ON DELETE SET NULL,
  target_type text,
  target_id   text,
  meta        jsonb NOT NULL DEFAULT '{}',
  ip          text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_clinic ON audit_log (clinic_id, created_at DESC);
CREATE INDEX audit_log_created ON audit_log (created_at DESC);
