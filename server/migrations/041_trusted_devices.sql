-- "Keep me signed in on this device" (A00): after the 2-step code, a browser can be trusted for 30 days, so the next
-- sign-ins there ask for the password only. The idle timeout still applies. A password reset or "sign out everywhere"
-- forgets every trusted device of the person.
CREATE TABLE IF NOT EXISTS clinic_trusted_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clinic_id uuid NOT NULL REFERENCES clinics(id) ON DELETE CASCADE,
  clinic_user_id uuid NOT NULL REFERENCES clinic_users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS clinic_trusted_devices_user ON clinic_trusted_devices (clinic_user_id);
