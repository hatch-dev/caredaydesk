-- Clinic addresses anywhere in the world: a country of its own, a second line, a state/province/region,
-- and a postal code that is optional because many countries don't use one.
ALTER TABLE clinics ADD COLUMN address_country text;
ALTER TABLE clinics ADD COLUMN address_line2 text;
ALTER TABLE clinics ADD COLUMN state text;
ALTER TABLE clinics ALTER COLUMN postal_code DROP NOT NULL;
