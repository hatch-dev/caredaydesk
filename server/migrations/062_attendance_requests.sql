-- Staff ask for a wrong day of attendance to be corrected; whoever corrects attendance accepts or declines it.
CREATE TABLE IF NOT EXISTS attendance_requests (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  day            date NOT NULL,
  -- The times it should have, in the clinic's time: [{ in, out }]. No out: they were still working when they asked.
  entries        jsonb NOT NULL,
  reason         text NOT NULL,
  status         text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'accepted', 'declined', 'withdrawn')),
  answer         text NOT NULL DEFAULT '',
  decided_by     uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  decided_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now()
);
-- One waiting request per person and day.
CREATE UNIQUE INDEX IF NOT EXISTS attendance_requests_one ON attendance_requests (clinic_user_id, day) WHERE status = 'waiting';
CREATE INDEX IF NOT EXISTS attendance_requests_waiting ON attendance_requests (clinic_id) WHERE status = 'waiting';
