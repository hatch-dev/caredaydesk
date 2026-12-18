-- The wizard no longer has a "Modules & limits" step (old step 4): modules follow the plan and specialties.
-- Steps after it move down one (Owner 5 -> 4, Starter 6 -> 5, Review 7 -> 6), and choices saved on it are dropped.
UPDATE clinic_drafts
   SET max_step_completed = CASE WHEN max_step_completed >= 4 THEN max_step_completed - 1 ELSE max_step_completed END,
       data = data - 'modules'
 WHERE status <> 'completed';
