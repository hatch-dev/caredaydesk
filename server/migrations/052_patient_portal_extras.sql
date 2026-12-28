-- The patient portal: questions to the clinic, reports the patient sends, "I'm here" on the day, and how the visit was.

-- 1. "Ask the clinic": one conversation per patient and clinic. A patient's message waits until someone answers it or
--    marks it done (handled_at); a clinic's message is unread until the patient opens the conversation (read_at).
CREATE TABLE IF NOT EXISTS patient_messages (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id    uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id   uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  from_patient boolean NOT NULL,
  author_id    uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  body         text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  handled_at   timestamptz,
  handled_by   uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  read_at      timestamptz
);
CREATE INDEX IF NOT EXISTS patient_messages_thread ON patient_messages (clinic_id, patient_id, created_at);
CREATE INDEX IF NOT EXISTS patient_messages_patient ON patient_messages (patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS patient_messages_open ON patient_messages (clinic_id, created_at) WHERE from_patient AND handled_at IS NULL;

-- 2. A report the patient sent from the portal: on the record like any document, marked as theirs.
ALTER TABLE patient_documents ADD COLUMN IF NOT EXISTS from_patient boolean NOT NULL DEFAULT false;

-- 3. On the day: the patient says they are here, or running late. The desk still checks them in.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS arrival_said text CHECK (arrival_said IN ('here', 'late'));
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS arrival_late_min integer;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS arrival_said_at timestamptz;

-- 4. How the visit was: one answer per visit, seen by the clinic only.
CREATE TABLE IF NOT EXISTS visit_feedback (
  appointment_id uuid PRIMARY KEY REFERENCES appointments(id) ON DELETE CASCADE,
  clinic_id      uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id     uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  rating         integer NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment        text,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS visit_feedback_clinic ON visit_feedback (clinic_id, created_at DESC);
