-- Staff & roles in the clinic app: invite staff, practitioner profiles (what patients see), who a nurse assists,
-- deactivating people, and leave or changed hours on given dates.

ALTER TABLE clinic_users
  -- Practitioners: their specialty (one of the clinic's) and what patients see when they choose one.
  ADD COLUMN specialty          text,
  ADD COLUMN display_name       text,
  ADD COLUMN qualifications     text,
  ADD COLUMN registration_no    text,
  ADD COLUMN languages          text[] NOT NULL DEFAULT '{}',
  ADD COLUMN photo_path         text,
  -- The clinic's services this practitioner can be booked for.
  ADD COLUMN service_ids        uuid[] NOT NULL DEFAULT '{}',
  -- Shown on the patient booking page, and whether patients can pick them by name (else only "Any available").
  ADD COLUMN show_online        boolean NOT NULL DEFAULT true,
  ADD COLUMN choosable_by_name  boolean NOT NULL DEFAULT true,
  -- Nurses and assistants: the practitioners they assist.
  ADD COLUMN assists            uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN invited_by         uuid REFERENCES clinic_users (id) ON DELETE SET NULL,
  ADD COLUMN deactivated_at     timestamptz;

-- Staff invited from the clinic app are invited by a clinic user, not a platform admin.
ALTER TABLE clinic_invites ADD COLUMN invited_by_user uuid REFERENCES clinic_users (id) ON DELETE SET NULL;

-- Practitioners created so far (clinic owners) get the specialty that matches their practitioner type, the clinic's
-- services in it, and a display name.
UPDATE clinic_users u
   SET specialty = m.key
  FROM (VALUES
    ('General physician', 'general'), ('Dentist', 'dental'), ('Physiotherapist', 'physiotherapy'), ('Dermatologist', 'dermatology'),
    ('Psychiatrist / psychologist', 'mental_health'), ('Ophthalmologist / optometrist', 'eye_care'), ('Nutritionist / dietitian', 'nutrition'),
    ('ENT specialist', 'ent'), ('Paediatrician', 'paediatrics'), ('Obstetrician / gynaecologist', 'obgyn'), ('Orthopaedic surgeon', 'orthopaedics'),
    ('Cardiologist', 'cardiology'), ('Neurologist', 'neurology'), ('Gastroenterologist', 'gastroenterology'), ('Pulmonologist', 'pulmonology'),
    ('Nephrologist', 'nephrology'), ('Urologist', 'urology'), ('Endocrinologist / diabetologist', 'endocrinology'), ('Oncologist', 'oncology'),
    ('General surgeon', 'general_surgery'), ('AYUSH practitioner', 'ayush'), ('Pathologist / radiologist', 'diagnostics')
  ) AS m (label, key)
 WHERE u.is_practitioner AND u.specialty IS NULL AND u.practitioner_type = m.label;

UPDATE clinic_users u
   SET display_name = u.name,
       service_ids = COALESCE((SELECT array_agg(s.id ORDER BY s.created_at) FROM clinic_services s
                                WHERE s.clinic_id = u.clinic_id AND s.specialty = u.specialty AND s.is_active), '{}')
 WHERE u.is_practitioner AND u.display_name IS NULL;

-- Leave and changed hours on given dates. "leave": not bookable on those dates. "hours": only these sessions
-- ({"from": "09:00", "to": "13:00"} list) on those dates, instead of the weekly hours.
CREATE TABLE clinic_staff_leave (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id      uuid NOT NULL REFERENCES clinics (id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users (id) ON DELETE CASCADE,
  start_date     date NOT NULL,
  end_date       date NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('leave', 'hours')),
  sessions       jsonb NOT NULL DEFAULT '[]',
  note           text,
  created_by     uuid REFERENCES clinic_users (id) ON DELETE SET NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE INDEX clinic_staff_leave_user ON clinic_staff_leave (clinic_user_id, start_date);
