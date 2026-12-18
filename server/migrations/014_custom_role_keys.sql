-- People can have a clinic's custom role (key c_ + 10 hex digits, see services/roles.js) besides the system roles.
ALTER TABLE clinic_users DROP CONSTRAINT IF EXISTS clinic_users_role_check;
ALTER TABLE clinic_users ADD CONSTRAINT clinic_users_role_check
  CHECK (role IN ('owner', 'manager', 'admin', 'reception', 'practitioner', 'nurse') OR role ~ '^c_[0-9a-f]{10}$');
