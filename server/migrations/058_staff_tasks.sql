-- Staff tasks, given to one person each: given → seen → started → done → checked by who gave it (when asked for).
-- Built on the tables of 043 and 045. Teams, departments, schedules, templates and medication tasks stay unused.

-- Tasks of the earlier version stay in the database but aren't shown.
ALTER TABLE clinic_tasks ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false;
UPDATE clinic_tasks SET archived = true;
-- Their notifications too: their links no longer lead anywhere.
UPDATE clinic_notifications SET category = 'old_tasks' WHERE category = 'tasks';

ALTER TABLE clinic_tasks ALTER COLUMN batch_id SET DEFAULT gen_random_uuid();
ALTER TABLE clinic_tasks
  -- When the person it is for first opened it.
  ADD COLUMN IF NOT EXISTS seen_at timestamptz,
  -- Who gave it looks at the work before it is closed.
  ADD COLUMN IF NOT EXISTS needs_check boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS checked_at timestamptz,
  ADD COLUMN IF NOT EXISTS checked_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  -- Why the work was sent back, until it is done again.
  ADD COLUMN IF NOT EXISTS sent_back_note text NOT NULL DEFAULT '';
-- to_check: done, waiting for the check. not_done: the person couldn't do it; who gave it decides what next.
ALTER TABLE clinic_tasks DROP CONSTRAINT IF EXISTS clinic_tasks_status_check;
ALTER TABLE clinic_tasks ADD CONSTRAINT clinic_tasks_status_check CHECK (status IN ('open', 'in_progress', 'to_check', 'done', 'not_done', 'cancelled'));
