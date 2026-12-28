-- Front desk lists: the Appointments page reads a clinic's appointments by date, and duplicate patients can be merged.

-- A merged patient's row stays, marked removed, and points at the record that was kept.
ALTER TABLE patients ADD COLUMN IF NOT EXISTS merged_into uuid REFERENCES patients(id) ON DELETE SET NULL;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS merged_at timestamptz;
CREATE INDEX IF NOT EXISTS patients_merged_into ON patients (merged_into) WHERE merged_into IS NOT NULL;

CREATE INDEX IF NOT EXISTS appointments_clinic_day ON appointments (clinic_id, starts_at);
