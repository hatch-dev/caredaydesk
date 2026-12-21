-- ST-06: the person accepting an invite confirms their mobile with a one-time code by SMS (when SMS is connected).
ALTER TABLE clinic_invites ADD COLUMN IF NOT EXISTS mobile_code_hash text;
ALTER TABLE clinic_invites ADD COLUMN IF NOT EXISTS mobile_code_sent_at timestamptz;
ALTER TABLE clinic_invites ADD COLUMN IF NOT EXISTS mobile_code_sends int NOT NULL DEFAULT 0;
ALTER TABLE clinic_invites ADD COLUMN IF NOT EXISTS mobile_code_attempts int NOT NULL DEFAULT 0;
ALTER TABLE clinic_invites ADD COLUMN IF NOT EXISTS mobile_verified_at timestamptz;
ALTER TABLE clinic_users ADD COLUMN IF NOT EXISTS mobile_verified_at timestamptz;
