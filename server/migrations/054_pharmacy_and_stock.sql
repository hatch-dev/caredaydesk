-- Prescriptions as records of their own (made when the note is signed, never edited afterwards), the medicine list,
-- stock by batch with every movement, suppliers, purchase orders with what was received, and dispensing.

CREATE TABLE IF NOT EXISTS medicines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name text NOT NULL,                                  -- with its strength: "Amoxicillin 500 mg"
  generic_name text NOT NULL DEFAULT '',
  form text NOT NULL DEFAULT '',                       -- tablet, syrup, consumable...
  unit text NOT NULL DEFAULT 'unit',                   -- what is counted: tablet, ml, tube
  price numeric(12,2),                                 -- charged per unit; empty: not charged
  tax_rate_id uuid REFERENCES clinic_tax_rates(id) ON DELETE SET NULL,
  reorder_level numeric(12,2) NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS medicines_name ON medicines (clinic_id, lower(name));

CREATE TABLE IF NOT EXISTS prescriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  number text NOT NULL,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id uuid REFERENCES visits(id) ON DELETE SET NULL,
  practitioner_id uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  signed_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  signed_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled', 'replaced')),
  -- waiting and partial are in the pharmacy's queue; closed: collected elsewhere, or signed before the queue existed.
  dispense_status text NOT NULL DEFAULT 'waiting' CHECK (dispense_status IN ('waiting', 'partial', 'dispensed', 'closed')),
  close_reason text NOT NULL DEFAULT '',
  replaces_id uuid REFERENCES prescriptions(id) ON DELETE SET NULL,
  cancel_reason text NOT NULL DEFAULT '',
  cancelled_at timestamptz,
  cancelled_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, number)
);
-- One prescription in force per visit: changing a signed one replaces it.
CREATE UNIQUE INDEX IF NOT EXISTS prescriptions_active_visit ON prescriptions (visit_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS prescriptions_queue ON prescriptions (clinic_id, dispense_status, signed_at DESC);
CREATE INDEX IF NOT EXISTS prescriptions_patient ON prescriptions (clinic_id, patient_id, signed_at DESC);

CREATE TABLE IF NOT EXISTS prescription_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  prescription_id uuid NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
  medicine_id uuid REFERENCES medicines(id) ON DELETE SET NULL,
  medicine text NOT NULL,
  dose text NOT NULL DEFAULT '',
  route text NOT NULL DEFAULT '',
  frequency text NOT NULL DEFAULT '',
  duration text NOT NULL DEFAULT '',
  quantity numeric(12,2),                              -- how many units to hand out, when written
  instructions text NOT NULL DEFAULT '',
  dispensed numeric(12,2) NOT NULL DEFAULT 0,
  closed boolean NOT NULL DEFAULT false,               -- nothing more to hand out for this line
  sort int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS prescription_items_rx ON prescription_items (prescription_id, sort);

-- Prescriptions already signed: on the record, not in the pharmacy's queue.
WITH signed AS (
  SELECT v.*, coalesce(v.notes_signed_at, v.signed_at) AS at, a.practitioner_id AS pid,
         row_number() OVER (PARTITION BY v.clinic_id ORDER BY coalesce(v.notes_signed_at, v.signed_at), v.id) AS n
    FROM visits v JOIN appointments a ON a.id = v.appointment_id
   WHERE coalesce(v.notes_signed_at, v.signed_at) IS NOT NULL AND jsonb_typeof(v.prescription) = 'array' AND jsonb_array_length(v.prescription) > 0
), made AS (
  INSERT INTO prescriptions (clinic_id, number, patient_id, visit_id, practitioner_id, signed_by, signed_at, dispense_status, close_reason)
  SELECT clinic_id, 'RX-' || lpad(n::text, greatest(4, length(n::text)), '0'), patient_id, id, pid, coalesce(notes_signed_by, signed_by), at, 'closed', 'Signed before the pharmacy queue' FROM signed
  ON CONFLICT DO NOTHING RETURNING id, visit_id
)
INSERT INTO prescription_items (prescription_id, medicine, dose, frequency, duration, instructions, closed, sort)
SELECT m.id, coalesce(x.r->>'medicine', ''), coalesce(x.r->>'dose', ''), coalesce(x.r->>'frequency', ''), coalesce(x.r->>'duration', ''), coalesce(x.r->>'instructions', ''), true, x.i - 1
  FROM made m JOIN visits v ON v.id = m.visit_id CROSS JOIN LATERAL jsonb_array_elements(v.prescription) WITH ORDINALITY x(r, i);
INSERT INTO clinic_counters (clinic_id, kind, period, last)
SELECT clinic_id, 'prescription', 0, count(*) FROM prescriptions GROUP BY clinic_id
ON CONFLICT (clinic_id, kind, period) DO NOTHING;

CREATE TABLE IF NOT EXISTS suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name text NOT NULL,
  contact text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '',
  email text NOT NULL DEFAULT '',
  tax_id text NOT NULL DEFAULT '',
  address text NOT NULL DEFAULT '',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS suppliers_name ON suppliers (clinic_id, lower(name));

CREATE TABLE IF NOT EXISTS purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  number text NOT NULL,
  supplier_id uuid NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'approved', 'part_received', 'received', 'rejected', 'cancelled')),
  note text NOT NULL DEFAULT '',
  expected_on date,
  total numeric(12,2) NOT NULL DEFAULT 0,
  created_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  submitted_at timestamptz,
  decided_at timestamptz,
  decided_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  decision_note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, number)
);
CREATE TABLE IF NOT EXISTS purchase_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id uuid NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  medicine_id uuid NOT NULL REFERENCES medicines(id) ON DELETE CASCADE,
  qty numeric(12,2) NOT NULL CHECK (qty > 0),
  cost numeric(12,2) NOT NULL DEFAULT 0,               -- per unit
  received numeric(12,2) NOT NULL DEFAULT 0,
  sort int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS purchase_order_items_po ON purchase_order_items (purchase_order_id, sort);
-- A delivery against an order: what came, by batch, and what was damaged or missing.
CREATE TABLE IF NOT EXISTS goods_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_order_id uuid NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  reference text NOT NULL DEFAULT '',                  -- the supplier's delivery note or invoice
  note text NOT NULL DEFAULT '',
  lines jsonb NOT NULL DEFAULT '[]',                   -- [{ medicine, batchNo, expiresOn, qty, damaged }]
  received_at timestamptz NOT NULL DEFAULT now(),
  received_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS stock_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  medicine_id uuid NOT NULL REFERENCES medicines(id) ON DELETE CASCADE,
  batch_no text NOT NULL,
  expires_on date,
  qty numeric(12,2) NOT NULL DEFAULT 0 CHECK (qty >= 0),
  cost numeric(12,2) NOT NULL DEFAULT 0,
  supplier_id uuid REFERENCES suppliers(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS stock_batches_no ON stock_batches (medicine_id, lower(batch_no), coalesce(expires_on, 'infinity'::date));
CREATE INDEX IF NOT EXISTS stock_batches_clinic ON stock_batches (clinic_id, expires_on) WHERE qty > 0;

-- Every change to a batch's quantity, with what was left after it. Rows are never changed.
CREATE TABLE IF NOT EXISTS stock_moves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  medicine_id uuid NOT NULL REFERENCES medicines(id) ON DELETE CASCADE,
  batch_id uuid NOT NULL REFERENCES stock_batches(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('received', 'dispensed', 'returned', 'adjusted')),
  qty numeric(12,2) NOT NULL CHECK (qty <> 0),         -- in is positive, out negative
  balance numeric(12,2) NOT NULL,
  reason text NOT NULL DEFAULT '',
  ref_kind text,                                       -- purchase_order, dispense
  ref_id uuid,
  ref_label text NOT NULL DEFAULT '',
  created_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS stock_moves_medicine ON stock_moves (medicine_id, created_at DESC);
CREATE INDEX IF NOT EXISTS stock_moves_clinic ON stock_moves (clinic_id, created_at DESC);
DROP TRIGGER IF EXISTS stock_moves_no_change ON stock_moves;
CREATE TRIGGER stock_moves_no_change BEFORE UPDATE OR DELETE ON stock_moves FOR EACH ROW EXECUTE FUNCTION rows_append_only();

-- What was handed out, from which batch. A return points at the line it gives back.
CREATE TABLE IF NOT EXISTS dispenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  prescription_id uuid NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
  note text NOT NULL DEFAULT '',
  dispensed_at timestamptz NOT NULL DEFAULT now(),
  dispensed_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS dispenses_rx ON dispenses (prescription_id, dispensed_at);
CREATE TABLE IF NOT EXISTS dispense_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dispense_id uuid NOT NULL REFERENCES dispenses(id) ON DELETE CASCADE,
  prescription_item_id uuid NOT NULL REFERENCES prescription_items(id) ON DELETE CASCADE,
  medicine_id uuid NOT NULL REFERENCES medicines(id) ON DELETE CASCADE,
  batch_id uuid NOT NULL REFERENCES stock_batches(id) ON DELETE CASCADE,
  qty numeric(12,2) NOT NULL CHECK (qty > 0),
  returned numeric(12,2) NOT NULL DEFAULT 0 CHECK (returned >= 0 AND returned <= qty),
  substitute_reason text NOT NULL DEFAULT ''           -- when it isn't the medicine written
);
CREATE INDEX IF NOT EXISTS dispense_items_dispense ON dispense_items (dispense_id);
