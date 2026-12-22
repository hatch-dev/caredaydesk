-- Teams and task management, built on 043: departments, named teams with a lead (a lead's team can include people who
-- lead their own teams, which makes the reporting line), task categories, priorities, deadlines, medication details,
-- "in progress" and "couldn't do" states, recurring schedules, reusable templates, attachments and in-app notifications.
-- A task's history is the audit log (target_type 'clinic_task'); there is no second log.

-- ---------------------------------------------------------------- departments, and each person's department and job title
CREATE TABLE IF NOT EXISTS clinic_departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS clinic_departments_name ON clinic_departments (clinic_id, lower(name));

ALTER TABLE clinic_users ADD COLUMN IF NOT EXISTS department_id uuid REFERENCES clinic_departments(id) ON DELETE SET NULL;
ALTER TABLE clinic_users ADD COLUMN IF NOT EXISTS job_title text NOT NULL DEFAULT '';

-- ---------------------------------------------------------------- teams: a name, a department and a lead
CREATE TABLE IF NOT EXISTS clinic_teams (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name text NOT NULL,
  department_id uuid REFERENCES clinic_departments(id) ON DELETE SET NULL,
  lead_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clinic_teams_clinic ON clinic_teams (clinic_id);
CREATE INDEX IF NOT EXISTS clinic_teams_lead ON clinic_teams (lead_id);

-- The people each lead added in 043 become that lead's team.
INSERT INTO clinic_teams (clinic_id, name, lead_id)
SELECT DISTINCT ON (tm.lead_id) tm.clinic_id, u.name || '''s team', tm.lead_id
  FROM clinic_team_members tm JOIN clinic_users u ON u.id = tm.lead_id
 ORDER BY tm.lead_id;

ALTER TABLE clinic_team_members ADD COLUMN IF NOT EXISTS team_id uuid REFERENCES clinic_teams(id) ON DELETE CASCADE;
UPDATE clinic_team_members tm SET team_id = t.id FROM clinic_teams t WHERE t.lead_id = tm.lead_id AND tm.team_id IS NULL;
DELETE FROM clinic_team_members WHERE team_id IS NULL;
ALTER TABLE clinic_team_members DROP CONSTRAINT IF EXISTS clinic_team_members_pkey;
ALTER TABLE clinic_team_members DROP COLUMN IF EXISTS lead_id;
ALTER TABLE clinic_team_members ALTER COLUMN team_id SET NOT NULL;
ALTER TABLE clinic_team_members ADD PRIMARY KEY (team_id, member_id);

-- ---------------------------------------------------------------- task categories (the clinic's own; four to start with)
CREATE TABLE IF NOT EXISTS clinic_task_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name text NOT NULL,
  -- Medication tasks carry a medicine, dose, route and frequency, and only clinical roles give or do them.
  is_medication boolean NOT NULL DEFAULT false,
  -- Optional: a category one department uses ("Physio exercises").
  department_id uuid REFERENCES clinic_departments(id) ON DELETE SET NULL,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS clinic_task_categories_name ON clinic_task_categories (clinic_id, lower(name));

-- ---------------------------------------------------------------- recurring schedules: each occurrence is its own task
CREATE TABLE IF NOT EXISTS clinic_task_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  title text NOT NULL,
  instructions text NOT NULL DEFAULT '',
  category_id uuid REFERENCES clinic_task_categories(id) ON DELETE SET NULL,
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
  medication jsonb,
  patient_id uuid REFERENCES patients(id) ON DELETE SET NULL,
  assigned_to uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  duration_min int CHECK (duration_min BETWEEN 5 AND 480),
  remind_min int CHECK (remind_min BETWEEN 0 AND 1440),
  -- daily: every day · weekly: on `weekdays` (1 Mon … 7 Sun) · monthly: on `month_day` (the last day in shorter months)
  -- interval: every `every_days` days from `starts_on`.
  freq text NOT NULL CHECK (freq IN ('daily', 'weekly', 'monthly', 'interval')),
  every_days int CHECK (every_days BETWEEN 2 AND 365),
  weekdays int[] NOT NULL DEFAULT '{}',
  month_day int CHECK (month_day BETWEEN 1 AND 31),
  -- Local times ("08:00"); none: due by the end of the day.
  times text[] NOT NULL DEFAULT '{}',
  starts_on date NOT NULL,
  ends_on date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'ended')),
  -- Occurrences exist up to this date; the scheduler makes the next ones a few days ahead.
  generated_through date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_on IS NULL OR ends_on >= starts_on)
);
CREATE INDEX IF NOT EXISTS clinic_task_schedules_clinic ON clinic_task_schedules (clinic_id, status);

-- ---------------------------------------------------------------- the task itself
ALTER TABLE clinic_tasks DROP CONSTRAINT IF EXISTS clinic_tasks_status_check;
ALTER TABLE clinic_tasks ADD CONSTRAINT clinic_tasks_status_check CHECK (status IN ('open', 'in_progress', 'done', 'not_done', 'cancelled'));
ALTER TABLE clinic_tasks
  ADD COLUMN IF NOT EXISTS category_id uuid REFERENCES clinic_task_categories(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
  -- When it must be finished by, if later than the time it is due to be done.
  ADD COLUMN IF NOT EXISTS deadline_at timestamptz,
  -- How long it takes: two tasks for one person may not overlap without saying so.
  ADD COLUMN IF NOT EXISTS duration_min int CHECK (duration_min BETWEEN 5 AND 480),
  -- {"name": "Paracetamol", "dose": "500 mg", "route": "By mouth", "frequency": "Three times a day"}
  ADD COLUMN IF NOT EXISTS medication jsonb,
  ADD COLUMN IF NOT EXISTS schedule_id uuid REFERENCES clinic_task_schedules(id) ON DELETE SET NULL,
  -- Remind the person this many minutes before it is due (0: at the time); null: no reminder.
  ADD COLUMN IF NOT EXISTS remind_min int CHECK (remind_min BETWEEN 0 AND 1440),
  ADD COLUMN IF NOT EXISTS reminded_at timestamptz,
  ADD COLUMN IF NOT EXISTS deadline_reminded_at timestamptz,
  ADD COLUMN IF NOT EXISTS overdue_notified_at timestamptz,
  ADD COLUMN IF NOT EXISTS started_at timestamptz,
  ADD COLUMN IF NOT EXISTS started_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL;
-- One task per schedule and time: making occurrences twice (two servers, a retry) adds nothing.
CREATE UNIQUE INDEX IF NOT EXISTS clinic_tasks_schedule_due ON clinic_tasks (schedule_id, due_at) WHERE schedule_id IS NOT NULL AND status <> 'cancelled';
CREATE INDEX IF NOT EXISTS clinic_tasks_patient ON clinic_tasks (patient_id) WHERE patient_id IS NOT NULL;
-- Tasks already overdue today are not announced as newly overdue.
UPDATE clinic_tasks SET overdue_notified_at = now() WHERE status = 'open' AND due_at < now();

-- ---------------------------------------------------------------- templates
CREATE TABLE IF NOT EXISTS clinic_task_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name text NOT NULL,
  title text NOT NULL,
  instructions text NOT NULL DEFAULT '',
  category_id uuid REFERENCES clinic_task_categories(id) ON DELETE SET NULL,
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high')),
  medication jsonb,
  duration_min int CHECK (duration_min BETWEEN 5 AND 480),
  remind_min int CHECK (remind_min BETWEEN 0 AND 1440),
  created_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS clinic_task_templates_name ON clinic_task_templates (clinic_id, lower(name));

-- ---------------------------------------------------------------- attachments (encrypted like patient documents)
CREATE TABLE IF NOT EXISTS clinic_task_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  task_id uuid REFERENCES clinic_tasks(id) ON DELETE CASCADE,
  schedule_id uuid REFERENCES clinic_task_schedules(id) ON DELETE CASCADE,
  -- brief: given with the task (a prescription) · result: added when it was done (a photo of the dressing)
  purpose text NOT NULL DEFAULT 'brief' CHECK (purpose IN ('brief', 'result')),
  file_name text NOT NULL,
  mime text NOT NULL,
  size_bytes int NOT NULL,
  sha256 text NOT NULL,
  storage_key text NOT NULL UNIQUE,
  iv text NOT NULL,
  auth_tag text NOT NULL,
  scan text NOT NULL DEFAULT 'not_scanned' CHECK (scan IN ('clean', 'not_scanned')),
  uploaded_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  removed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (task_id IS NOT NULL OR schedule_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS clinic_task_files_task ON clinic_task_files (task_id) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS clinic_task_files_schedule ON clinic_task_files (schedule_id) WHERE removed_at IS NULL;

-- ---------------------------------------------------------------- in-app notifications
CREATE TABLE IF NOT EXISTS clinic_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  kind text NOT NULL,
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  -- Where it leads in the clinic app ("tasks?task=…").
  path text,
  task_id uuid REFERENCES clinic_tasks(id) ON DELETE CASCADE,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clinic_notifications_user ON clinic_notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS clinic_notifications_unread ON clinic_notifications (user_id) WHERE read_at IS NULL;

-- A task's history comes from the audit log.
CREATE INDEX IF NOT EXISTS audit_log_target ON audit_log (target_type, target_id, created_at);
