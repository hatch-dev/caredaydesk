-- Leave requests (services/leave.js): anyone on the staff applies for leave; it waits for approval (their team lead,
-- then a manager, or a manager only, as the clinic sets for each role) before it counts. Requests live in
-- clinic_staff_leave next to leave a manager enters directly (approved at once), so only approved leave blocks
-- bookings. Leave types and their yearly allowance, and the approval levels per role, are in clinics.settings.leave.
ALTER TABLE clinic_staff_leave
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  ADD COLUMN IF NOT EXISTS leave_type text,
  -- Working days it takes, counted when it was asked for (the person's or the clinic's open days, without holidays).
  ADD COLUMN IF NOT EXISTS days integer,
  -- Approvals it needs: 0 entered by a manager or the owner's own, 1 a manager, 2 their team lead and then a manager.
  ADD COLUMN IF NOT EXISTS levels integer NOT NULL DEFAULT 0,
  -- Each decision: { level, by, name, decision: 'approved' | 'rejected', note, at }.
  ADD COLUMN IF NOT EXISTS approvals jsonb NOT NULL DEFAULT '[]',
  ADD COLUMN IF NOT EXISTS decided_at timestamptz;
CREATE INDEX IF NOT EXISTS clinic_staff_leave_status ON clinic_staff_leave (clinic_id, status, start_date);
