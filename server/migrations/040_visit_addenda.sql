-- Clinical notes after signing (V02): a signed note stays locked; anything added later is an addendum, with who
-- wrote it and when. Nothing here can be edited or removed.
CREATE TABLE IF NOT EXISTS visit_addenda (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  visit_id uuid NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  author_id uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS visit_addenda_visit ON visit_addenda (visit_id, created_at);

-- Attachments on a visit (V02, R05): a document on the patient's record can belong to the visit it was added in.
ALTER TABLE patient_documents ADD COLUMN IF NOT EXISTS visit_id uuid REFERENCES visits(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS patient_documents_visit ON patient_documents (visit_id) WHERE visit_id IS NOT NULL AND removed_at IS NULL;

-- Procedures a nurse or assistant recorded before the practitioner signs (V04): the sign-off starts from them.
ALTER TABLE visits ADD COLUMN IF NOT EXISTS procedure_draft jsonb;

-- Materials used on a procedure (V04), e.g. "Composite A2, 1 capsule".
ALTER TABLE visit_procedures ADD COLUMN IF NOT EXISTS materials text;
