-- The Free plan covers 2 practitioners (was 1). Clinics and open drafts already on Free move to 2 seats.
UPDATE plans
   SET audience = '2 practitioners', min_practitioners = 2, max_practitioners = 2
 WHERE code = 'free';

UPDATE clinic_subscriptions SET practitioner_seats = 2
 WHERE plan_code = 'free' AND practitioner_seats < 2;

UPDATE clinic_drafts SET data = jsonb_set(data, '{plan,seats}', '2')
 WHERE status <> 'completed' AND data #>> '{plan,planCode}' = 'free';
