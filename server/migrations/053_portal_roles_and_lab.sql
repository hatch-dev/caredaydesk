-- Three more system roles (lab, pharmacy, finance), charges raised outside a procedure, and diagnostics: the clinic's
-- test list, orders, samples, results with their checks, and every earlier version of a result that was corrected.

ALTER TABLE clinic_users DROP CONSTRAINT IF EXISTS clinic_users_role_check;
ALTER TABLE clinic_users ADD CONSTRAINT clinic_users_role_check
  CHECK (role IN ('owner', 'manager', 'admin', 'reception', 'practitioner', 'nurse', 'lab', 'pharmacy', 'finance') OR role ~ '^c_[0-9a-f]{10}$');

-- ---------------------------------------------------------------- charges
-- A lab test done or a medicine handed out, waiting to go on an invoice. It is on at most one invoice line; taking the
-- line off a draft makes the charge "to bill" again.
CREATE TABLE IF NOT EXISTS patient_charges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id uuid REFERENCES visits(id) ON DELETE SET NULL,
  kind text NOT NULL CHECK (kind IN ('lab', 'pharmacy')),
  source_id uuid NOT NULL,                             -- lab_order_items.id or dispense_items.id
  name text NOT NULL,
  amount numeric(12,2) NOT NULL CHECK (amount >= 0),
  tax_rate_id uuid REFERENCES clinic_tax_rates(id) ON DELETE SET NULL,
  invoice_item_id uuid UNIQUE REFERENCES invoice_items(id) ON DELETE SET NULL,
  created_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kind, source_id)
);
CREATE INDEX IF NOT EXISTS patient_charges_to_bill ON patient_charges (clinic_id, patient_id) WHERE invoice_item_id IS NULL;

-- ---------------------------------------------------------------- diagnostics
CREATE TABLE IF NOT EXISTS lab_tests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  name text NOT NULL,
  category text NOT NULL DEFAULT 'lab' CHECK (category IN ('lab', 'imaging')),
  sample_type text NOT NULL DEFAULT '',                -- empty: nothing to collect (a scan)
  preparation text NOT NULL DEFAULT '',                -- told to the patient, e.g. "Fast for 8 hours"
  price numeric(12,2),
  tax_rate_id uuid REFERENCES clinic_tax_rates(id) ON DELETE SET NULL,
  -- What is reported: [{ key, name, unit, low, high, criticalLow, criticalHigh, normal }]. Numbers are flagged against
  -- low/high; text results against `normal`.
  components jsonb NOT NULL DEFAULT '[]',
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS lab_tests_name ON lab_tests (clinic_id, lower(name));

CREATE TABLE IF NOT EXISTS lab_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  number text NOT NULL,
  patient_id uuid NOT NULL REFERENCES patients(id) ON DELETE CASCADE,
  visit_id uuid REFERENCES visits(id) ON DELETE SET NULL,
  -- Whose patient it is: "own only" follows this practitioner.
  practitioner_id uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  ordered_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  priority text NOT NULL DEFAULT 'routine' CHECK (priority IN ('routine', 'urgent')),
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered', 'accepted', 'collected', 'entered', 'released', 'rejected', 'cancelled')),
  status_reason text NOT NULL DEFAULT '',              -- why rejected, cancelled or sent back
  accepted_at timestamptz,
  accepted_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  entered_at timestamptz,
  entered_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  released_at timestamptz,
  released_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  amended_at timestamptz,
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  review_note text NOT NULL DEFAULT '',
  shared_at timestamptz,                               -- shown in the patient portal
  shared_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (clinic_id, number)
);
CREATE INDEX IF NOT EXISTS lab_orders_status ON lab_orders (clinic_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS lab_orders_patient ON lab_orders (clinic_id, patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS lab_orders_shared ON lab_orders (patient_id, shared_at DESC) WHERE shared_at IS NOT NULL;

-- A test on an order. Its name, sample, price and components are kept as they were when it was ordered.
CREATE TABLE IF NOT EXISTS lab_order_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES lab_orders(id) ON DELETE CASCADE,
  test_id uuid REFERENCES lab_tests(id) ON DELETE SET NULL,
  name text NOT NULL,
  category text NOT NULL,
  sample_type text NOT NULL DEFAULT '',
  price numeric(12,2),
  tax_rate_id uuid REFERENCES clinic_tax_rates(id) ON DELETE SET NULL,
  components jsonb NOT NULL DEFAULT '[]',
  results jsonb NOT NULL DEFAULT '{}',                 -- { componentKey: { value, flag } }
  comment text NOT NULL DEFAULT '',
  version int NOT NULL DEFAULT 1,
  sort int NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS lab_order_items_order ON lab_order_items (order_id, sort);

CREATE TABLE IF NOT EXISTS lab_samples (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES lab_orders(id) ON DELETE CASCADE,
  code text NOT NULL,
  sample_type text NOT NULL,
  status text NOT NULL DEFAULT 'collected' CHECK (status IN ('collected', 'rejected')),
  note text NOT NULL DEFAULT '',
  collected_at timestamptz NOT NULL DEFAULT now(),
  collected_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  reject_reason text NOT NULL DEFAULT '',
  rejected_at timestamptz,
  rejected_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  UNIQUE (order_id, code)
);

-- A released result that was corrected: what it said before, who changed it and why. Rows are never changed.
CREATE TABLE IF NOT EXISTS lab_result_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  item_id uuid NOT NULL REFERENCES lab_order_items(id) ON DELETE CASCADE,
  version int NOT NULL,
  results jsonb NOT NULL,
  comment text NOT NULL DEFAULT '',
  reason text NOT NULL,
  replaced_at timestamptz NOT NULL DEFAULT now(),
  replaced_by uuid REFERENCES clinic_users(id) ON DELETE SET NULL,
  UNIQUE (item_id, version)
);

-- A report file of an order (the scanned report, the X-ray) is one of the patient's documents.
ALTER TABLE patient_documents ADD COLUMN IF NOT EXISTS lab_order_id uuid REFERENCES lab_orders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS patient_documents_lab_order ON patient_documents (lab_order_id) WHERE lab_order_id IS NOT NULL;

-- Rows that record what happened: added, never changed or removed. The foreign keys' own work still runs (a deleted
-- clinic takes its rows with it; a deleted person leaves the row without their name).
CREATE OR REPLACE FUNCTION rows_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF pg_trigger_depth() > 1 THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION '% is append-only (% refused)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'insufficient_privilege';
END;
$$;
DROP TRIGGER IF EXISTS lab_result_versions_no_change ON lab_result_versions;
CREATE TRIGGER lab_result_versions_no_change BEFORE UPDATE OR DELETE ON lab_result_versions FOR EACH ROW EXECUTE FUNCTION rows_append_only();
