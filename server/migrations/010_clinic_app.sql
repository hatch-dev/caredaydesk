-- The clinic app (A01 sign-in, A02 setup checklist): clinic staff sessions, opening hours, rooms and
-- practitioner schedules.

-- Each authenticator time step is accepted once per user (blocks replaying a code someone saw).
ALTER TABLE clinic_users
  ADD COLUMN totp_last_counter bigint,
  ADD COLUMN last_login_at     timestamptz,
  -- Practitioners' weekly working hours: {"mon": [{"from": "09:00", "to": "13:00", "roomId": null}], ...}.
  -- NULL until set. A day with an empty list is a day off.
  ADD COLUMN weekly_schedule   jsonb;

-- Clinic staff sessions, like admin_sessions: "mfa_pending" after the password, "active" after the code.
CREATE TABLE clinic_sessions (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash     text NOT NULL UNIQUE,
  clinic_id      uuid NOT NULL REFERENCES clinics (id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users (id) ON DELETE CASCADE,
  stage          text NOT NULL CHECK (stage IN ('mfa_pending', 'active')),
  mfa_failures   int NOT NULL DEFAULT 0,
  ip             text,
  user_agent     text,
  last_seen_at   timestamptz NOT NULL DEFAULT now(),
  expires_at     timestamptz NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX clinic_sessions_user ON clinic_sessions (clinic_user_id);

-- Opening hours: {"mon": [{"from": "09:00", "to": "13:00"}, {"from": "17:00", "to": "20:00"}], "sun": [], ...}.
-- NULL until the clinic sets them.
ALTER TABLE clinics ADD COLUMN opening_hours jsonb;

CREATE TABLE clinic_rooms (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id  uuid NOT NULL REFERENCES clinics (id) ON DELETE CASCADE,
  name       text NOT NULL,
  kind       text NOT NULL,
  equipment  text[] NOT NULL DEFAULT '{}',
  is_active  boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX clinic_rooms_name_key ON clinic_rooms (clinic_id, lower(name));
