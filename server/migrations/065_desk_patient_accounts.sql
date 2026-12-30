-- Registering a patient at the desk makes their portal account and emails its password, as a first online booking does.
-- Set until the patient first signs in: while it is, that clinic may still correct the email, mobile and reminders, and
-- the account goes if the clinic is deleted.
ALTER TABLE patient_accounts ADD COLUMN IF NOT EXISTS desk_clinic_id uuid REFERENCES clinics(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS patient_accounts_desk_clinic ON patient_accounts (desk_clinic_id) WHERE desk_clinic_id IS NOT NULL;
