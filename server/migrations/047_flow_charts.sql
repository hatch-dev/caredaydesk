-- The rules of the flow charts that the database itself must hold, and the columns the charts' missing steps need.

-- ---------------------------------------------------------------- bookings never overlap (charts 5, 8)
CREATE EXTENSION IF NOT EXISTS btree_gist;
-- overlap_ok: a walk-in or an urgent squeeze-in the desk put over another visit on purpose.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS overlap_ok boolean NOT NULL DEFAULT false;
-- urgent: tagged Urgent in the queue and the calendar (chart 6).
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS urgent boolean NOT NULL DEFAULT false;
-- The cancellation and rescheduling rules the booking was made under: { freeCancellationHours, lateCancel, rescheduleLimit }.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS terms jsonb;

-- Visits that already overlap (walk-ins before this rule) stay as they are.
UPDATE appointments a SET overlap_ok = true
 WHERE a.status IN ('confirmed', 'arrived', 'in_treatment') AND NOT a.overlap_ok
   AND EXISTS (SELECT 1 FROM appointments b WHERE b.id <> a.id AND b.practitioner_id = a.practitioner_id
                AND b.status IN ('confirmed', 'arrived', 'in_treatment') AND b.starts_at < a.busy_until AND b.busy_until > a.starts_at);

-- Checked when the transaction ends, so moving a booking to a time next to its old one works.
ALTER TABLE appointments DROP CONSTRAINT IF EXISTS appointments_no_overlap;
ALTER TABLE appointments ADD CONSTRAINT appointments_no_overlap
  EXCLUDE USING gist (practitioner_id WITH =, tstzrange(starts_at, busy_until) WITH &&)
  WHERE (status IN ('confirmed', 'arrived', 'in_treatment') AND NOT overlap_ok)
  DEFERRABLE INITIALLY DEFERRED;

-- Rooms and equipment: no more bookings at once than the room takes. Counted under the clinic's booking lock.
CREATE OR REPLACE FUNCTION appointment_rooms_free() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  busy text[] := ARRAY['confirmed', 'arrived', 'in_treatment'];
  now_row appointments;
  room record;
BEGIN
  SELECT * INTO now_row FROM appointments WHERE id = NEW.id;
  IF NOT FOUND OR now_row.overlap_ok OR NOT now_row.status = ANY(busy) OR cardinality(now_row.resource_ids) = 0 THEN RETURN NULL; END IF;
  -- Only a new booking, or one whose time or rooms changed, can take a room.
  IF TG_OP = 'UPDATE' AND OLD.status = ANY(busy) AND OLD.starts_at = now_row.starts_at AND OLD.busy_until = now_row.busy_until
     AND OLD.resource_ids = now_row.resource_ids THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('booking:' || now_row.clinic_id));
  FOR room IN SELECT id, name, CASE WHEN category = 'room' THEN greatest(1, coalesce(capacity, 1)) ELSE 1 END AS takes
                FROM clinic_rooms WHERE id = ANY(now_row.resource_ids) LOOP
    IF (SELECT count(*) FROM appointments o WHERE o.clinic_id = now_row.clinic_id AND o.id <> now_row.id AND NOT o.overlap_ok AND o.status = ANY(busy)
          AND room.id = ANY(o.resource_ids) AND o.starts_at < now_row.busy_until AND o.busy_until > now_row.starts_at) >= room.takes THEN
      RAISE EXCEPTION 'room % is taken', room.name USING ERRCODE = 'exclusion_violation', CONSTRAINT = 'appointments_room_free';
    END IF;
  END LOOP;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS appointments_room_free ON appointments;
CREATE CONSTRAINT TRIGGER appointments_room_free AFTER INSERT OR UPDATE ON appointments
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION appointment_rooms_free();

-- ---------------------------------------------------------------- billing (charts 10, 11)
-- An invoice is owing, or part-paid, while money is still due after refunds and credit notes.
UPDATE invoices SET payment_state = CASE WHEN paid - refunded > 0.005 THEN 'partially_paid' ELSE 'unpaid' END, updated_at = now()
 WHERE status = 'issued' AND payment_state IN ('refunded', 'part_refunded') AND total - credited - (paid - refunded) > 0.005;

-- ---------------------------------------------------------------- the visit (chart 9)
-- Signing the note locks it before the procedures are recorded; signing the visit (signed_at) completes it.
ALTER TABLE visits ADD COLUMN IF NOT EXISTS notes_signed_at timestamptz;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS notes_signed_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL;
UPDATE visits SET notes_signed_at = signed_at, notes_signed_by = signed_by WHERE signed_at IS NOT NULL AND notes_signed_at IS NULL;
-- A lab test or scan: from check-in straight to the procedure, where the report is attached (CL-18).
ALTER TABLE clinic_services ADD COLUMN IF NOT EXISTS test_only boolean NOT NULL DEFAULT false;

-- ---------------------------------------------------------------- messages (chart 12)
-- Every patient message waits here until it is sent: written with the booking it is about, held through the clinic's
-- quiet hours, and tried again when it fails.
CREATE TABLE IF NOT EXISTS message_queue (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  key text NOT NULL,
  patient_id uuid REFERENCES patients(id) ON DELETE CASCADE,
  appointment_id uuid REFERENCES appointments(id) ON DELETE CASCADE,
  vars jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'skipped', 'failed')),
  attempts int NOT NULL DEFAULT 0,
  send_after timestamptz NOT NULL DEFAULT now(),
  log_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS message_queue_due ON message_queue (send_after) WHERE status IN ('queued', 'sending');
CREATE INDEX IF NOT EXISTS message_queue_appointment ON message_queue (appointment_id, key) WHERE status = 'queued';

-- ---------------------------------------------------------------- urgent requests (chart 6)
-- "Need to be seen today?": the patient asks the clinic to call back; the desk handles it from Today.
CREATE TABLE IF NOT EXISTS urgent_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  account_id uuid REFERENCES patient_accounts(id) ON DELETE SET NULL,
  patient_id uuid REFERENCES patients(id) ON DELETE SET NULL,
  name text NOT NULL,
  mobile text NOT NULL,
  problem text NOT NULL,
  description text NOT NULL DEFAULT '',
  pain int NOT NULL CHECK (pain BETWEEN 0 AND 10),
  red_flags text[] NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'called', 'booked', 'emergency', 'closed')),
  due_at timestamptz NOT NULL,
  called_at timestamptz,
  called_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  handled_at timestamptz,
  handled_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  outcome text,
  appointment_id uuid REFERENCES appointments(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS urgent_requests_open ON urgent_requests (clinic_id, created_at) WHERE status IN ('waiting', 'called');

-- ---------------------------------------------------------------- payment links (charts 8 and 10: FD-17, BL-11)
-- A link the clinic sends for a deposit or an invoice; it opens without an account. Paid only by the gateway's event.
CREATE TABLE IF NOT EXISTS payment_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('deposit', 'invoice')),
  appointment_id uuid REFERENCES appointments(id) ON DELETE CASCADE,
  invoice_id uuid REFERENCES invoices(id) ON DELETE CASCADE,
  amount numeric(12, 2),                              -- the deposit; an invoice link takes what is due when it is paid
  sent_via text,
  sent_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  replaced_at timestamptz,                            -- a newer link was sent for the same thing
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS payment_links_invoice ON payment_links (invoice_id, created_at);
CREATE INDEX IF NOT EXISTS payment_links_appointment ON payment_links (appointment_id, created_at);
ALTER TABLE patient_payments ADD COLUMN IF NOT EXISTS link_id uuid REFERENCES payment_links(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS patient_payments_link ON patient_payments (link_id) WHERE link_id IS NOT NULL;

-- ---------------------------------------------------------------- support access (chart 2, PA-23)
-- With the owner's permission and for a limited time, a CareDayDesk admin opens the clinic's setup and staff pages, view only.
ALTER TABLE support_access_requests ADD COLUMN IF NOT EXISTS decided_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL;
ALTER TABLE clinic_sessions ADD COLUMN IF NOT EXISTS support_request_id uuid REFERENCES support_access_requests(id) ON DELETE CASCADE;

-- ---------------------------------------------------------------- the waiting list without an account (chart 5, PB-13)
ALTER TABLE waitlist_entries ADD COLUMN IF NOT EXISTS contact_name text;
ALTER TABLE waitlist_entries ADD COLUMN IF NOT EXISTS contact_mobile text;
ALTER TABLE waitlist_entries ADD COLUMN IF NOT EXISTS contact_email text;

-- ---------------------------------------------------------------- closing a patient account (chart 7, PP-13)
-- Closed once every clinic has handled the request: no sign-in, no contact details; the clinics keep their records.
ALTER TABLE patient_accounts ADD COLUMN IF NOT EXISTS closed_at timestamptz;
