-- The platform admin's audit log, and the activity figures in its clinic list (counts only, for hundreds of clinics at once).

-- What the platform audit log shows. The same condition as PLATFORM_SQL in services/platformAudit.js: PostgreSQL uses
-- this index only while the two say the same (the page still works without it, only slower).
CREATE INDEX IF NOT EXISTS audit_log_platform ON audit_log (id DESC)
 WHERE actor_type = 'admin'
    OR action IN ('auth.failed', 'auth.locked', 'auth.mfa_reset', 'support_access.allowed', 'support_access.declined', 'support_access.ended', 'clinic_auth.two_step_reset')
    OR (action = 'clinic.invite_accepted' AND meta->>'role' = 'owner');

-- When a clinic's staff last did something.
CREATE INDEX IF NOT EXISTS audit_log_staff_activity ON audit_log (clinic_id, created_at DESC) WHERE actor_type = 'clinic_user';

-- Bookings made in the last 30 days, per clinic (and this month's, on the dashboard).
CREATE INDEX IF NOT EXISTS appointments_made ON appointments (created_at, clinic_id) WHERE status NOT IN ('held', 'released');

-- Document storage used, per clinic.
CREATE INDEX IF NOT EXISTS patient_documents_storage ON patient_documents (clinic_id) INCLUDE (size_bytes) WHERE removed_at IS NULL;
