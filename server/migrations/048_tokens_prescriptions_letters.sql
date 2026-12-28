-- Queue numbers, prescription sets and letters.
--
-- 1. A queue number ("token") for each patient who arrives: 1, 2, 3 ... per clinic and day, in the order they came.
--    Given by the database, so every way of arriving (check-in, walk-in, urgent visit) gets one, and two check-ins
--    at the same moment never share a number. Undoing a check-in keeps the number for when they are checked in again.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS token_no integer;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS token_day date;
CREATE UNIQUE INDEX IF NOT EXISTS appointments_token ON appointments (clinic_id, token_day, token_no) WHERE token_no IS NOT NULL;

CREATE OR REPLACE FUNCTION give_queue_token() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE d date;
BEGIN
  IF NEW.status IN ('arrived', 'in_treatment') AND NEW.arrived_at IS NOT NULL THEN
    SELECT (NEW.arrived_at AT TIME ZONE coalesce(c.timezone, 'UTC'))::date INTO d FROM clinics c WHERE c.id = NEW.clinic_id;
    IF NEW.token_no IS NULL OR NEW.token_day IS DISTINCT FROM d THEN
      PERFORM pg_advisory_xact_lock(hashtext('token:' || NEW.clinic_id::text || d::text));
      SELECT coalesce(max(token_no), 0) + 1 INTO NEW.token_no FROM appointments WHERE clinic_id = NEW.clinic_id AND token_day = d;
      NEW.token_day := d;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS appointments_give_token ON appointments;
CREATE TRIGGER appointments_give_token BEFORE INSERT OR UPDATE OF status, arrived_at ON appointments
  FOR EACH ROW EXECUTE FUNCTION give_queue_token();

-- The waiting-room screen is opened on a TV without signing in, by a link only the clinic knows. It shows numbers, never names.
ALTER TABLE clinics ADD COLUMN IF NOT EXISTS queue_key text;

-- 2. Saved prescriptions ("Fever, adult"): one practitioner's own, or shared with the clinic.
CREATE TABLE IF NOT EXISTS clinic_rx_sets (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id  uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  owner_id   uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  name       text NOT NULL,
  items      jsonb NOT NULL DEFAULT '[]',
  shared     boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS clinic_rx_sets_name ON clinic_rx_sets (clinic_id, owner_id, lower(name));

-- 3. Letters a practitioner writes for a patient: a medical certificate, a referral, or any other letter. A letter is
--    never edited once issued; a wrong one is withdrawn (kept, marked, out of the portal) and written again.
CREATE TABLE IF NOT EXISTS patient_letters (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id     uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  appointment_id uuid REFERENCES appointments(id) ON DELETE SET NULL,
  kind           text NOT NULL CHECK (kind IN ('certificate', 'referral', 'letter')),
  title          text NOT NULL,
  addressed_to   text,
  body           text NOT NULL,
  author_id      uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  shared_at      timestamptz,
  withdrawn_at   timestamptz,
  withdrawn_by   uuid REFERENCES clinic_users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS patient_letters_patient ON patient_letters (clinic_id, patient_id, created_at DESC);
