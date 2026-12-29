-- Staff attendance: everyone checks in and out of work; the owner (and whoever has "Staff attendance") sees and corrects
-- it. Off for every clinic until it is turned on (clinics.settings.attendance = { on, since, graceMinutes }).

-- One row per person per day they worked, or were expected to. Until the day is closed its hours are worked out live;
-- closing keeps them as they were, so a later change of hours never changes the past.
CREATE TABLE IF NOT EXISTS attendance_days (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  day            date NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('work', 'leave', 'holiday', 'off')),
  -- The hours expected that day: [{ from, to }], empty unless it is a working day.
  expected       jsonb NOT NULL DEFAULT '[]',
  grace_minutes  integer NOT NULL DEFAULT 10,
  -- Whether they could be late or absent (clinic_users.attendance_counted at the time).
  counted        boolean NOT NULL DEFAULT true,
  -- A missed day a manager marked as leave afterwards.
  marked         text CHECK (marked IN ('leave')),
  closed_at      timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_user_id, day)
);
CREATE INDEX IF NOT EXISTS attendance_days_clinic ON attendance_days (clinic_id, day);

-- Each check-in with its check-out. A break or a split shift is a check-out and a new check-in.
CREATE TABLE IF NOT EXISTS attendance_entries (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  day_id         uuid NOT NULL REFERENCES attendance_days(id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  in_at          timestamptz NOT NULL,
  out_at         timestamptz,
  in_ip          text,
  in_device      text,
  out_ip         text,
  out_device     text,
  -- Never checked out: its hours aren't counted until someone corrects it.
  missed_out     boolean NOT NULL DEFAULT false,
  CHECK (out_at IS NULL OR out_at >= in_at),
  CHECK (NOT (missed_out AND out_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS attendance_entries_day ON attendance_entries (day_id);
-- At most one open check-in per person, however many devices they press the button on.
CREATE UNIQUE INDEX IF NOT EXISTS attendance_entries_open ON attendance_entries (clinic_user_id) WHERE out_at IS NULL AND NOT missed_out;

ALTER TABLE clinic_users
  -- Weekly hours of staff who aren't practitioners, NULL: the clinic's opening hours. Practitioners' are in
  -- weekly_schedule, which online booking reads; these never reach it.
  ADD COLUMN IF NOT EXISTS work_hours jsonb,
  -- Whether they can be late or absent. NULL: yes, except the owner.
  ADD COLUMN IF NOT EXISTS attendance_counted boolean;
-- The last day whose attendance was closed.
ALTER TABLE clinics ADD COLUMN IF NOT EXISTS attendance_closed_to date;
