-- Staff tasks: a reminder before the task is due, an alert when it is overdue, and one to the owner and managers a day
-- later. Each is sent once (services/taskAlerts.js) and starts again when the due time changes or someone else gets the task.
ALTER TABLE clinic_tasks
  -- When to remind the person; empty once sent, or when the task was given after that moment.
  ADD COLUMN IF NOT EXISTS remind_at timestamptz,
  -- When the person and who gave it were told it is overdue.
  ADD COLUMN IF NOT EXISTS late_told_at timestamptz,
  -- When the owner and managers were told it still isn't done.
  ADD COLUMN IF NOT EXISTS escalated_at timestamptz;

-- Tasks given before this: an hour before a due time, or 08:00 on the day.
UPDATE clinic_tasks t SET remind_at = r.at
  FROM (SELECT x.id, CASE WHEN x.due_all_day THEN ((x.due_at AT TIME ZONE coalesce(c.timezone, 'UTC'))::date + time '08:00') AT TIME ZONE coalesce(c.timezone, 'UTC')
                          ELSE x.due_at - interval '1 hour' END AS at
          FROM clinic_tasks x JOIN clinics c ON c.id = x.clinic_id WHERE NOT x.archived AND x.status IN ('open', 'in_progress')) r
 WHERE r.id = t.id AND r.at > now();

CREATE INDEX IF NOT EXISTS clinic_tasks_todo_due ON clinic_tasks (due_at) WHERE NOT archived AND status IN ('open', 'in_progress');
