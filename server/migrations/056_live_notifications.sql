-- Live notifications for all portals: a priority and a category on each one, each person's own preferences, a list for
-- patients too, and a signal from the database when one is saved or read, which the server passes to open screens.

ALTER TABLE clinic_notifications ADD COLUMN IF NOT EXISTS priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'high', 'urgent'));
ALTER TABLE clinic_notifications ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'tasks';
-- For ones made by a daily check: once per person, however often the check runs.
ALTER TABLE clinic_notifications ADD COLUMN IF NOT EXISTS dedupe_key text;
CREATE UNIQUE INDEX IF NOT EXISTS clinic_notifications_once ON clinic_notifications (user_id, dedupe_key) WHERE dedupe_key IS NOT NULL;

-- The ones sent before: the category of their kind (server/src/lib/notificationKinds.js).
UPDATE clinic_notifications SET category = CASE
    WHEN kind = 'urgent' OR kind LIKE 'online.%' THEN 'appointments'
    WHEN kind = 'visit' THEN 'arrivals'
    WHEN kind IN ('question', 'document') THEN 'messages'
    WHEN kind = 'lab' THEN 'lab'
    WHEN kind = 'pharmacy' THEN 'pharmacy'
    WHEN kind = 'referral' THEN 'referrals'
    WHEN kind = 'approval' THEN 'approvals'
    ELSE 'tasks' END;
UPDATE clinic_notifications SET priority = 'urgent' WHERE kind = 'urgent';

-- { categories: { lab: 'all' | 'important' | 'off' }, department: true, popups: false }; what isn't set follows the role.
ALTER TABLE clinic_users ADD COLUMN IF NOT EXISTS notify_prefs jsonb NOT NULL DEFAULT '{}';
-- The groups a patient turned off in the portal's list.
ALTER TABLE patient_accounts ADD COLUMN IF NOT EXISTS notify_off text[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS patient_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES patient_accounts(id) ON DELETE CASCADE,
  patient_id uuid REFERENCES patients(id) ON DELETE CASCADE,
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  kind text NOT NULL,
  category text NOT NULL,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'high', 'urgent')),
  title text NOT NULL,
  body text NOT NULL DEFAULT '',
  -- Where it leads in the portal ("/my/bills").
  path text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS patient_notifications_account ON patient_notifications (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS patient_notifications_unread ON patient_notifications (account_id) WHERE read_at IS NULL;

-- The signal carries only whose list changed, never what it says. It goes out when the transaction commits, so a
-- change that is rolled back tells nobody.
CREATE OR REPLACE FUNCTION signal_notification() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'clinic_notifications' THEN
    PERFORM pg_notify('caredaydesk_live', 'staff:' || NEW.user_id);
  ELSE
    PERFORM pg_notify('caredaydesk_live', 'patient:' || NEW.account_id);
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS clinic_notifications_signal ON clinic_notifications;
CREATE TRIGGER clinic_notifications_signal AFTER INSERT OR UPDATE OF read_at ON clinic_notifications FOR EACH ROW EXECUTE FUNCTION signal_notification();
DROP TRIGGER IF EXISTS patient_notifications_signal ON patient_notifications;
CREATE TRIGGER patient_notifications_signal AFTER INSERT OR UPDATE OF read_at ON patient_notifications FOR EACH ROW EXECUTE FUNCTION signal_notification();
