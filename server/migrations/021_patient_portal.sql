-- Patient portal (P01–P10): patients sign in with their mobile (or email), book for themselves or family,
-- and see their bookings. A slot is held while they finish booking; a hold is an appointment with a timer.

-- One account per mobile number across CareDayDesk. The people it books for are in `patients`.
CREATE TABLE IF NOT EXISTS patient_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mobile text UNIQUE,                     -- "+919845012345"
  email text,
  -- How we contact them: { whatsapp, sms, email, followups }. Booking confirmations are always sent.
  prefs jsonb NOT NULL DEFAULT '{"whatsapp": true, "sms": false, "email": true, "followups": true}',
  close_requested_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS patient_accounts_email ON patient_accounts (lower(email)) WHERE mobile IS NULL;

CREATE SEQUENCE IF NOT EXISTS patient_no_seq START 231;

-- The account holder ("self") and the family members they book for.
CREATE TABLE IF NOT EXISTS patients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES patient_accounts(id) ON DELETE CASCADE,
  patient_no text NOT NULL UNIQUE DEFAULT ('CDD-P-' || lpad(nextval('patient_no_seq')::text, 5, '0')),
  relation text NOT NULL DEFAULT 'self',  -- self | child | parent | spouse | sibling | other
  name text NOT NULL,
  date_of_birth date,
  gender text,
  address text,
  allergies text,
  conditions text,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS patients_one_self ON patients (account_id) WHERE relation = 'self';
CREATE INDEX IF NOT EXISTS patients_account ON patients (account_id);

-- One-time sign-in codes, sent by SMS or email.
CREATE TABLE IF NOT EXISTS patient_otps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL,                  -- sms | email
  destination text NOT NULL,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  ip text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS patient_otps_destination ON patient_otps (destination, created_at DESC);

CREATE TABLE IF NOT EXISTS patient_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  account_id uuid NOT NULL REFERENCES patient_accounts(id) ON DELETE CASCADE,
  ip text,
  user_agent text,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Appointments, including slots held while someone books (status 'held' until hold_expires_at).
CREATE SEQUENCE IF NOT EXISTS appointment_ref_seq START 48213;
CREATE TABLE IF NOT EXISTS appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  ref text NOT NULL UNIQUE DEFAULT ('CDD-' || nextval('appointment_ref_seq')::text),
  account_id uuid REFERENCES patient_accounts(id) ON DELETE SET NULL,
  patient_id uuid REFERENCES patients(id) ON DELETE SET NULL,
  service_id uuid NOT NULL REFERENCES clinic_services(id),
  practitioner_id uuid NOT NULL REFERENCES clinic_users(id),
  chose_practitioner boolean NOT NULL DEFAULT false,   -- false: "any available", assigned by the system
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  busy_until timestamptz NOT NULL,                     -- ends_at plus the service's buffer
  resource_ids uuid[] NOT NULL DEFAULT '{}',           -- the room and equipment it uses
  status text NOT NULL DEFAULT 'held',                 -- held | confirmed | cancelled | released | completed | no_show
  hold_expires_at timestamptz,
  hold_token_hash text,                                -- who may continue a hold made before signing in
  price numeric(12, 2),
  deposit numeric(12, 2) NOT NULL DEFAULT 0,
  reason text,
  intake jsonb,
  reminders jsonb,
  rescheduled_from uuid REFERENCES appointments(id),
  reschedules integer NOT NULL DEFAULT 0,
  confirmed_at timestamptz,
  cancelled_at timestamptz,
  cancelled_by text,                                   -- patient | clinic | system
  cancel_reason text,
  deposit_outcome text,                                -- refunded | kept (when cancelled)
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS appointments_busy ON appointments (clinic_id, starts_at) WHERE status IN ('held', 'confirmed');
CREATE INDEX IF NOT EXISTS appointments_account ON appointments (account_id, starts_at);

-- Deposits (and later bills) paid online through the payment provider's hosted checkout.
CREATE TABLE IF NOT EXISTS patient_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  account_id uuid REFERENCES patient_accounts(id) ON DELETE SET NULL,
  appointment_id uuid REFERENCES appointments(id) ON DELETE SET NULL,
  kind text NOT NULL DEFAULT 'deposit',
  amount numeric(12, 2) NOT NULL,
  currency text NOT NULL,
  status text NOT NULL DEFAULT 'created',              -- created | pending | paid | failed | refunded
  provider text NOT NULL,
  provider_ref text,
  receipt_no text UNIQUE,
  paid_at timestamptz,
  refunded_at timestamptz,
  refund_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS patient_payments_appointment ON patient_payments (appointment_id);
CREATE SEQUENCE IF NOT EXISTS payment_receipt_seq START 1001;

-- "No time that works?": the clinic contacts them if a time opens.
CREATE TABLE IF NOT EXISTS waitlist_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES patient_accounts(id) ON DELETE CASCADE,
  patient_id uuid REFERENCES patients(id) ON DELETE SET NULL,
  service_id uuid NOT NULL REFERENCES clinic_services(id),
  practitioner_id uuid REFERENCES clinic_users(id),
  status text NOT NULL DEFAULT 'waiting',              -- waiting | left | booked
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS waitlist_clinic ON waitlist_entries (clinic_id, status);

-- What a patient agreed to when booking: the clinic's terms, privacy notice and cancellation policy.
CREATE TABLE IF NOT EXISTS patient_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES patient_accounts(id) ON DELETE CASCADE,
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  kind text NOT NULL,                                  -- terms | privacy | cancellation
  detail text,
  given_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS patient_consents_account ON patient_consents (account_id, given_at DESC);
