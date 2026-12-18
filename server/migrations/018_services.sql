-- A02.4 / A02.5 Services & prices: what patients read about a service, its tax, the deposit to book it online,
-- whether patients can book it online at all, and the rooms or equipment it needs (from clinic_rooms).

ALTER TABLE clinic_services ADD COLUMN IF NOT EXISTS description text NOT NULL DEFAULT '';
ALTER TABLE clinic_services ADD COLUMN IF NOT EXISTS tax_code text NOT NULL DEFAULT 'exempt' CHECK (tax_code IN ('exempt', 'standard'));
ALTER TABLE clinic_services ADD COLUMN IF NOT EXISTS deposit numeric(12, 2) CHECK (deposit IS NULL OR deposit >= 0);
ALTER TABLE clinic_services ADD COLUMN IF NOT EXISTS online_booking boolean NOT NULL DEFAULT true;
ALTER TABLE clinic_services ADD COLUMN IF NOT EXISTS resource_ids uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE clinic_services ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
