-- Teams and tasks: a lead (a practitioner, a manager, a senior nurse…) keeps a team and gives its members tasks with
-- instructions, an optional patient and a due time ("Paracetamol 500 mg for Ravi at 14:00"). The member marks a task
-- done, with a note if needed; the lead sees what is done and what is overdue. Nurses who assist a practitioner are on
-- that practitioner's team without a row here (see services/tasks.js); this table holds everyone else a lead adds.
CREATE TABLE IF NOT EXISTS clinic_team_members (
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  lead_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (lead_id, member_id),
  CHECK (lead_id <> member_id)
);
CREATE INDEX IF NOT EXISTS clinic_team_members_member ON clinic_team_members (member_id);

CREATE TABLE IF NOT EXISTS clinic_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  -- Tasks made together (several times, several days) share a batch.
  batch_id uuid NOT NULL,
  title text NOT NULL,
  instructions text NOT NULL DEFAULT '',
  patient_id uuid REFERENCES patients(id) ON DELETE SET NULL,
  assigned_to uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  created_by uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  due_at timestamptz,
  -- Due on a day, with no time: overdue once that day is over.
  due_all_day boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done', 'cancelled')),
  done_at timestamptz,
  done_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  done_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS clinic_tasks_assignee ON clinic_tasks (assigned_to, status, due_at);
CREATE INDEX IF NOT EXISTS clinic_tasks_creator ON clinic_tasks (created_by, status, due_at);
CREATE INDEX IF NOT EXISTS clinic_tasks_clinic ON clinic_tasks (clinic_id, status, due_at);
