-- Emergency booking and "Something else": each clinic has at most one service of each special kind, set up on the
-- booking rules page. Emergency visits only go in the clinic's emergency times, and regular bookings stay out of them.
-- Several services in one visit: the first is service_id, the rest extra_service_ids, and service_label names them all.
ALTER TABLE clinic_services ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'regular';
DO $$ BEGIN
  ALTER TABLE clinic_services ADD CONSTRAINT clinic_services_kind CHECK (kind IN ('regular', 'emergency', 'other'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS clinic_services_one_special ON clinic_services (clinic_id, kind) WHERE kind <> 'regular';

ALTER TABLE appointments ADD COLUMN IF NOT EXISTS extra_service_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS service_label text;
