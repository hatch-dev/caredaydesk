-- The wizard no longer has a "Starter setup" step (old step 5): every clinic gets all the starter content.
-- Review moves from step 6 to 5, and choices saved on the old step are dropped.
UPDATE clinic_drafts
   SET max_step_completed = LEAST(max_step_completed, 4),
       data = data - 'starter'
 WHERE status <> 'completed';
