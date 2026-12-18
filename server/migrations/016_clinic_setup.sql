-- A02.1 / A02.2: a line about the clinic for patients, and the clinic's holidays and closures.

ALTER TABLE clinics ADD COLUMN IF NOT EXISTS about text NOT NULL DEFAULT '';

-- One entry per date: closed all day (open_from and open_to empty) or open for shorter hours.
CREATE TABLE IF NOT EXISTS clinic_holidays (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id   uuid NOT NULL REFERENCES clinics (id) ON DELETE CASCADE,
  day         date NOT NULL,
  name        text NOT NULL,
  open_from   text,
  open_to     text,
  created_by  uuid REFERENCES clinic_users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, day),
  CHECK ((open_from IS NULL) = (open_to IS NULL))
);
