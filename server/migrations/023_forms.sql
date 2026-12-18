-- A02.9 Forms & consent: what each form is (intake questions or consent text), which specialty it is for, when
-- patients fill it, and whether it is ready. Changing a ready form bumps its version ('v1', 'v2', ...).
-- Rows made at clinic creation (key, title, version) get their starter content the first time forms are read.

ALTER TABLE clinic_forms ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'consent' CHECK (kind IN ('intake', 'consent'));
ALTER TABLE clinic_forms ADD COLUMN IF NOT EXISTS specialty text;                     -- null: all specialties
ALTER TABLE clinic_forms ADD COLUMN IF NOT EXISTS timing text NOT NULL DEFAULT 'before_first_visit'
  CHECK (timing IN ('before_first_visit', 'first_session', 'before_procedures', 'every_visit'));
ALTER TABLE clinic_forms ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ready'));
ALTER TABLE clinic_forms ADD COLUMN IF NOT EXISTS body text NOT NULL DEFAULT '';
ALTER TABLE clinic_forms ADD COLUMN IF NOT EXISTS questions jsonb NOT NULL DEFAULT '[]';
ALTER TABLE clinic_forms ADD COLUMN IF NOT EXISTS starter_applied boolean NOT NULL DEFAULT false;
ALTER TABLE clinic_forms ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE clinic_forms ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();

-- A patient's filled-in form: the answers, and for a consent the text they agreed to and the name they signed with.
-- Kept as signed even if the clinic later changes or removes the form.
CREATE TABLE IF NOT EXISTS patient_form_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  appointment_id uuid REFERENCES appointments(id) ON DELETE SET NULL,
  form_id uuid REFERENCES clinic_forms(id) ON DELETE SET NULL,
  form_key text NOT NULL,
  title text NOT NULL,
  version text NOT NULL,
  kind text NOT NULL,
  body text NOT NULL DEFAULT '',
  answers jsonb NOT NULL DEFAULT '[]',          -- [{ label, type, answer }]
  signed_name text,
  signed_by_account uuid REFERENCES patient_accounts(id) ON DELETE SET NULL,
  signed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS patient_form_responses_patient ON patient_form_responses (patient_id, form_key);
CREATE INDEX IF NOT EXISTS patient_form_responses_appointment ON patient_form_responses (appointment_id);
