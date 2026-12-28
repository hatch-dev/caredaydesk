-- Clinic expenses with their approval, referrals, and the waiting room (token numbers, "ready" and "called").

CREATE TABLE IF NOT EXISTS expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  number text NOT NULL,
  category text NOT NULL,
  vendor text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  amount numeric(12,2) NOT NULL CHECK (amount > 0),    -- with tax
  tax numeric(12,2) NOT NULL DEFAULT 0 CHECK (tax >= 0),
  spent_on date NOT NULL,
  method text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'clarify', 'approved', 'rejected')),
  submitted_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  decision_note text NOT NULL DEFAULT '',
  -- The bill or receipt, encrypted like patient documents (lib/documentStore.js).
  file jsonb,                                          -- { fileName, mime, size, storageKey, iv, authTag, sha256 }
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, number)
);
CREATE INDEX IF NOT EXISTS expenses_day ON expenses (clinic_id, spent_on DESC);
CREATE INDEX IF NOT EXISTS expenses_waiting ON expenses (clinic_id) WHERE status = 'submitted';

CREATE TABLE IF NOT EXISTS referrals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  number text NOT NULL,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id uuid REFERENCES visits(id) ON DELETE SET NULL,
  from_user_id uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  -- To a practitioner of this clinic, or to someone outside (name, clinic, contact as text).
  to_user_id uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  to_name text NOT NULL,
  to_place text NOT NULL DEFAULT '',
  specialty text NOT NULL DEFAULT '',
  urgency text NOT NULL DEFAULT 'routine' CHECK (urgency IN ('routine', 'urgent')),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'sent' CHECK (status IN ('sent', 'accepted', 'declined', 'completed', 'cancelled')),
  reply text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, number)
);
CREATE INDEX IF NOT EXISTS referrals_patient ON referrals (clinic_id, patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS referrals_status ON referrals (clinic_id, status, created_at DESC);

-- The waiting room: a number given at check-in, the nurse's "ready for the practitioner", and the last call.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS token int;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS called_at timestamptz;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS ready_at timestamptz;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS ready_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS ready_note text NOT NULL DEFAULT '';
