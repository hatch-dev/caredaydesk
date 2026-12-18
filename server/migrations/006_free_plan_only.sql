-- Only the Free plan is offered for new clinics. The other plans stay (existing clinics and drafts refer to them)
-- but can't be chosen any more. Set available = true again to offer a plan.
ALTER TABLE plans ADD COLUMN available boolean NOT NULL DEFAULT true;
UPDATE plans SET available = (code = 'free');
