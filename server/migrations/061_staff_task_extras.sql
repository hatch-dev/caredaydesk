-- Staff tasks: repeating tasks, and a photo or file as proof (kept in clinic_task_files of 045, encrypted like patient
-- documents). 060 is staff attendance.
CREATE TABLE IF NOT EXISTS clinic_task_repeats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  title text NOT NULL,
  instructions text NOT NULL DEFAULT '',
  patient_id uuid REFERENCES patients(id) ON DELETE SET NULL,
  assigned_to uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  priority text NOT NULL DEFAULT 'medium',
  needs_check boolean NOT NULL DEFAULT false,
  needs_file boolean NOT NULL DEFAULT false,
  -- Empty: due by the end of the day.
  due_time text,
  every text NOT NULL CHECK (every IN ('day', 'week', 'month')),
  weekdays text[] NOT NULL DEFAULT '{}',
  month_day int CHECK (month_day BETWEEN 1 AND 31),
  until date,
  -- The day of the last task made, and the last day looked at (each clinic day is looked at once).
  last_made_on date,
  checked_on date,
  ended_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clinic_task_repeats_active ON clinic_task_repeats (clinic_id) WHERE ended_at IS NULL;

ALTER TABLE clinic_tasks
  ADD COLUMN IF NOT EXISTS repeat_id uuid REFERENCES clinic_task_repeats(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS needs_file boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS clinic_tasks_repeat ON clinic_tasks (repeat_id) WHERE repeat_id IS NOT NULL;
-- missed: a repeating task nobody started before the next one came.
ALTER TABLE clinic_tasks DROP CONSTRAINT IF EXISTS clinic_tasks_status_check;
ALTER TABLE clinic_tasks ADD CONSTRAINT clinic_tasks_status_check CHECK (status IN ('open', 'in_progress', 'to_check', 'done', 'not_done', 'missed', 'cancelled'));
