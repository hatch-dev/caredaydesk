-- A first online booking confirms its email with a 6-digit code before the account is made. The code belongs to the
-- booking in progress (its hold token, which stays the same when the patient picks another time).
ALTER TABLE patient_otps ADD COLUMN IF NOT EXISTS proof_hash text;
CREATE INDEX IF NOT EXISTS patient_otps_proof ON patient_otps (proof_hash, created_at DESC) WHERE proof_hash IS NOT NULL;
