-- An emergency or "Others" visit isn't in anyone's list of services, so the kind of care the patient needs (one of the
-- practitioners' specialties) is asked and kept: "any available" then only goes to someone of that kind.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS care_specialty text;
ALTER TABLE urgent_requests ADD COLUMN IF NOT EXISTS care_specialty text;
