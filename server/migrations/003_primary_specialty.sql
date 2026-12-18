-- Step 1 of the create-clinic wizard now asks which of the selected specialties is the primary one.
-- Empty for clinics created before this.
ALTER TABLE clinics ADD COLUMN primary_specialty text;
