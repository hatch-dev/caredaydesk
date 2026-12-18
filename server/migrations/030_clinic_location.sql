-- Where the clinic is on the map, so patients who share their location see the nearest clinics first.
-- Optional: clinics without it are listed after those with it.
ALTER TABLE clinics ADD COLUMN IF NOT EXISTS latitude double precision;
ALTER TABLE clinics ADD COLUMN IF NOT EXISTS longitude double precision;
DO $$ BEGIN
  ALTER TABLE clinics ADD CONSTRAINT clinics_location_check CHECK (
    (latitude IS NULL AND longitude IS NULL)
    OR (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180)
  );
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
