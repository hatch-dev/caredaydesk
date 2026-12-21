-- Waiting-list offers (P04, P08): a freed time offered to waiting patients for 30 minutes; the first to book it gets it.
ALTER TABLE waitlist_entries ADD COLUMN IF NOT EXISTS offer_at timestamptz;              -- the offered start time
ALTER TABLE waitlist_entries ADD COLUMN IF NOT EXISTS offer_practitioner_id uuid REFERENCES clinic_users(id) ON DELETE SET NULL;
ALTER TABLE waitlist_entries ADD COLUMN IF NOT EXISTS offer_expires_at timestamptz;      -- the offer is live until then
CREATE INDEX IF NOT EXISTS waitlist_offer ON waitlist_entries (clinic_id, service_id, status);
