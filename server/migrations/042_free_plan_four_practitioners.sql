-- The Free plan covers 4 practitioners (was 2). Clinics and open drafts already on Free move to 4 seats.
UPDATE plans
   SET audience = '4 practitioners', min_practitioners = 4, max_practitioners = 4
 WHERE code = 'free';

UPDATE clinic_subscriptions SET practitioner_seats = 4
 WHERE plan_code = 'free' AND practitioner_seats < 4;

UPDATE clinic_drafts SET data = jsonb_set(data, '{plan,seats}', '4')
 WHERE status <> 'completed' AND data #>> '{plan,planCode}' = 'free';
