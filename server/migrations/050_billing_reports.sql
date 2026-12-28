-- Payment reminders on invoices, and the end-of-day summary email.

-- The last reminder the desk sent for what is still to pay (one a day at most).
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS reminded_at timestamptz;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS reminded_via text;

-- The Invoices list: newest first, by page and by date.
CREATE INDEX IF NOT EXISTS invoices_clinic_date ON invoices (clinic_id, (coalesce(issued_at, created_at)) DESC);

-- One end-of-day summary per clinic and day. A row without sent_at was tried and reached nobody; it is tried again.
CREATE TABLE IF NOT EXISTS clinic_day_summaries (
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  day date NOT NULL,
  why text NOT NULL CHECK (why IN ('closed', 'evening')),
  attempts int NOT NULL DEFAULT 1,
  tried_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  sent_to int NOT NULL DEFAULT 0,
  PRIMARY KEY (clinic_id, day)
);
