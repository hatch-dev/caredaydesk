-- FD-23: the desk sends a patient a link to register themselves on their phone.
CREATE TABLE IF NOT EXISTS patient_self_registrations (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id    uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  token_hash   text NOT NULL UNIQUE,
  channel      text NOT NULL CHECK (channel IN ('sms', 'email')),
  sent_to      text NOT NULL,
  sent_by      uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  expires_at   timestamptz NOT NULL,
  completed_at timestamptz,
  patient_id   uuid REFERENCES patients(id) ON DELETE SET NULL,
  matched      boolean NOT NULL DEFAULT false,  -- the clinic already had this patient: nothing was changed
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS patient_self_registrations_clinic ON patient_self_registrations (clinic_id, created_at DESC);
