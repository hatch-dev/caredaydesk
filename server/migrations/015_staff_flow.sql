-- Staff flow (A03.3, A03.4, A03.7).

-- Invite sent (A03.3): people who manage staff can copy an open invite's link. The token is kept encrypted (its hash
-- still finds the invite); it is removed when the invite is used or replaced.
ALTER TABLE clinic_invites ADD COLUMN token_enc text;

-- Joining (A03.4): the new member of staff agrees to keep patient information confidential.
ALTER TABLE clinic_users ADD COLUMN confidentiality_agreed_at timestamptz;

-- Roles may leave 2-step sign-in optional. Someone whose role requires it but who hasn't set it up signs in to a
-- "set up 2-step" stage first, with the authenticator secret being set up kept on the session.
ALTER TABLE clinic_sessions DROP CONSTRAINT IF EXISTS clinic_sessions_stage_check;
ALTER TABLE clinic_sessions ADD CONSTRAINT clinic_sessions_stage_check CHECK (stage IN ('mfa_pending', 'mfa_setup', 'active'));
ALTER TABLE clinic_sessions ADD COLUMN pending_totp_secret_enc text;
