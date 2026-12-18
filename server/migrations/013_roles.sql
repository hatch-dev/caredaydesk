-- Roles & permissions (A03.8–A03.10): each clinic's roles carry their own permissions, a description, whether their
-- people must use 2-step sign-in and whether patients can book them. System roles keep their key; custom roles get one
-- of their own. settings: {"patients.view": "all", "billing.discount": 10, ...}; empty means the role's defaults.

ALTER TABLE clinic_roles
  ADD COLUMN description text,
  ADD COLUMN settings    jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN require_2fa boolean NOT NULL DEFAULT true,
  ADD COLUMN bookable    boolean NOT NULL DEFAULT false,
  ADD COLUMN created_at  timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_at  timestamptz NOT NULL DEFAULT now();

-- The nurse role is "nurse" on clinic_users; use the same key here.
UPDATE clinic_roles SET key = 'nurse', name = 'Nurse / assistant' WHERE key = 'nurse_assistant';
UPDATE clinic_roles SET bookable = true WHERE key = 'practitioner';
UPDATE clinic_roles SET description = CASE key
  WHEN 'owner' THEN 'Everything, including ownership'
  WHEN 'manager' THEN 'Day-to-day running: prices, staff, reports, refund approvals'
  WHEN 'practitioner' THEN 'Own calendar, patients, notes and treatment plans. Bookable by patients.'
  WHEN 'reception' THEN 'Registration, bookings, check-in, invoices and payments'
  WHEN 'nurse' THEN 'Assigned appointments, vitals and intake'
END WHERE is_system;

CREATE UNIQUE INDEX clinic_roles_name_key ON clinic_roles (clinic_id, lower(name));
CREATE TRIGGER clinic_roles_updated BEFORE UPDATE ON clinic_roles FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Why someone was deactivated (A03.7).
ALTER TABLE clinic_users ADD COLUMN deactivation_reason text;
