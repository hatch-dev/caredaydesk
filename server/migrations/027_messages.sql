-- Messages (A04): the delivery log keeps who a patient message was for and what it said, so the clinic can see it
-- on the patient's record and send a failed one again (on the same or another channel). Clinical details are never
-- put in messages. The clinic's automatic-message settings and templates are in clinics.settings.messages.
ALTER TABLE message_log ADD COLUMN IF NOT EXISTS patient_id uuid REFERENCES patients(id) ON DELETE SET NULL;
ALTER TABLE message_log ADD COLUMN IF NOT EXISTS subject text;
ALTER TABLE message_log ADD COLUMN IF NOT EXISTS body text;
ALTER TABLE message_log ADD COLUMN IF NOT EXISTS retry_of uuid REFERENCES message_log(id) ON DELETE SET NULL;
ALTER TABLE message_log ADD COLUMN IF NOT EXISTS sent_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS message_log_patient ON message_log (patient_id, created_at DESC) WHERE patient_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS message_log_retry ON message_log (retry_of) WHERE retry_of IS NOT NULL;

-- "Follow-up due" is sent once, 3 days before the date set at the end of the visit (V08).
ALTER TABLE patient_recalls ADD COLUMN IF NOT EXISTS reminded_at timestamptz;
