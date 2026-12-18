-- A practitioner can have more than one of the clinic's specialties (e.g. a dentist who is also a physiotherapist).
-- clinic_users.specialty stays their main one (the first in the list), which gives their title ("Dentist").

ALTER TABLE clinic_users ADD COLUMN IF NOT EXISTS specialties text[] NOT NULL DEFAULT '{}';
UPDATE clinic_users SET specialties = ARRAY[specialty] WHERE specialty IS NOT NULL AND cardinality(specialties) = 0;

-- Code that sets only the main specialty (a role change, the owner at clinic creation) keeps the list in step:
-- a main specialty that isn't in the list becomes the whole list; no main specialty, no list.
CREATE OR REPLACE FUNCTION clinic_users_specialties() RETURNS trigger AS $$
BEGIN
  IF NEW.specialty IS NULL THEN
    NEW.specialties = '{}';
  ELSIF NOT (NEW.specialty = ANY(NEW.specialties)) THEN
    NEW.specialties = ARRAY[NEW.specialty];
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS clinic_users_specialties ON clinic_users;
CREATE TRIGGER clinic_users_specialties BEFORE INSERT OR UPDATE ON clinic_users FOR EACH ROW EXECUTE FUNCTION clinic_users_specialties();
