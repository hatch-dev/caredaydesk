-- Front desk (R01–R05): patients the clinic registers itself (walk-ins and phone bookings, no portal account), each
-- clinic's link to the patients it sees (its own medical alerts and reminder choices), and the visit day of an
-- appointment: booked at the desk or as a walk-in, arrived, in treatment, completed.

-- A patient no longer needs a portal account. clinic_id: the clinic that registered them (null for portal patients).
ALTER TABLE patients ALTER COLUMN account_id DROP NOT NULL;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS clinic_id uuid REFERENCES clinics(id) ON DELETE CASCADE;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS mobile text;            -- for clinic patients; portal patients use the account's
ALTER TABLE patients ADD COLUMN IF NOT EXISTS email text;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS gov_id text;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS language text;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS emergency_contact text;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS guardian_id uuid REFERENCES patients(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS patients_clinic ON patients (clinic_id);
CREATE INDEX IF NOT EXISTS patients_guardian ON patients (guardian_id);

-- The patients a clinic sees. Only these are visible to its staff.
CREATE TABLE IF NOT EXISTS clinic_patients (
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  alerts jsonb NOT NULL DEFAULT '[]',                -- [{ id, kind: allergy | condition | other, text }]
  prefs jsonb NOT NULL DEFAULT '{"whatsapp": true, "sms": false, "email": true, "marketing": false}',
  registered_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (clinic_id, patient_id)
);
CREATE INDEX IF NOT EXISTS clinic_patients_patient ON clinic_patients (patient_id);

-- Everyone who already booked online is one of the clinic's patients.
INSERT INTO clinic_patients (clinic_id, patient_id, created_at)
SELECT clinic_id, patient_id, min(created_at) FROM appointments
 WHERE patient_id IS NOT NULL AND status NOT IN ('held', 'released')
 GROUP BY clinic_id, patient_id
ON CONFLICT DO NOTHING;

-- Appointments: where they came from, who booked them, and the visit day.
-- status: held | confirmed (Scheduled) | arrived | in_treatment | completed | no_show | cancelled | released
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'online';   -- online | desk | walk_in
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS booked_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS desk_note text;                         -- note for the practitioner
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS arrived_at timestamptz;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS started_at timestamptz;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS completed_at timestamptz;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS series_id uuid;                          -- a repeat series booked together
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS series_no integer;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS series_of integer;
CREATE INDEX IF NOT EXISTS appointments_patient ON appointments (patient_id, starts_at);

-- Who on the staff captured a consent or form for the patient (at the desk or on a tablet); null when the patient
-- filled it in themselves in the portal.
ALTER TABLE patient_form_responses ADD COLUMN IF NOT EXISTS captured_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL;

-- The waiting list also takes patients without a portal account.
ALTER TABLE waitlist_entries ALTER COLUMN account_id DROP NOT NULL;
ALTER TABLE waitlist_entries ADD COLUMN IF NOT EXISTS offered_at timestamptz;
