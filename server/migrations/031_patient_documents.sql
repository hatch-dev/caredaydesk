-- Clinical documents on a patient's record (reports, scans, referral letters): the file is encrypted at rest
-- (AES-256-GCM) and kept outside the public uploads folder; only staff who can see the patient's clinical record can
-- open it. A document is shared with the patient (shown in the portal) only when someone with records.share says so.
-- Removing a document hides it from the record; the encrypted file is kept for the record's retention period.

CREATE TABLE IF NOT EXISTS patient_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  title text NOT NULL,
  file_name text NOT NULL,
  mime text NOT NULL,
  size_bytes int NOT NULL,
  sha256 text NOT NULL,                                -- of the original file
  storage_key text NOT NULL UNIQUE,                    -- file name under DOCUMENTS_DIR
  iv text NOT NULL,
  auth_tag text NOT NULL,
  scan text NOT NULL DEFAULT 'not_scanned' CHECK (scan IN ('clean', 'not_scanned')),
  uploaded_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  shared_at timestamptz,
  shared_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  removed_at timestamptz,
  removed_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS patient_documents_patient ON patient_documents (clinic_id, patient_id, created_at DESC) WHERE removed_at IS NULL;
CREATE INDEX IF NOT EXISTS patient_documents_shared ON patient_documents (patient_id, shared_at DESC) WHERE removed_at IS NULL AND shared_at IS NOT NULL;

-- Who shared a visit summary with the patient, and when (share_summary itself is on visits since 025).
ALTER TABLE visits ADD COLUMN IF NOT EXISTS summary_shared_at timestamptz;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS summary_shared_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL;
UPDATE visits SET summary_shared_at = coalesce(signed_at, updated_at) WHERE share_summary AND summary_shared_at IS NULL;
