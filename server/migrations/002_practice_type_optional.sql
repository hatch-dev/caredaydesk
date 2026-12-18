-- The create-clinic wizard no longer asks for a practice type. New clinics store none;
-- clinics created before this keep the value they were given.
ALTER TABLE clinics ALTER COLUMN practice_type DROP NOT NULL;
