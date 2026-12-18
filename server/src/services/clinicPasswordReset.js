// Password reset links for clinic staff (1 hour, works once). Asked for by the person on the forgot-password page,
// or sent to them by a clinic admin from Staff & roles.
import { clinicAppLink } from '../config.js';
import { query } from '../db.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { HttpError } from '../lib/http.js';
import { renderEmail } from '../lib/emailTemplate.js';
import { sendEmail } from '../lib/messaging.js';
import { audit } from '../lib/audit.js';

export const RESETS_PER_HOUR = 3; // links per person per hour, so the form can't be used to fill someone's inbox

/**
 * Emails `user` (an active clinic user: { id, name, email }) a reset link. `by` is the clinic user who sent it from
 * Staff & roles, if it wasn't the person themselves. Throws 429 after RESETS_PER_HOUR links in an hour.
 */
export async function sendClinicPasswordReset({ clinic, user, by = null, ip = null }) {
  const recent = (await query(`SELECT count(*)::int AS n FROM clinic_password_resets WHERE clinic_user_id = $1 AND created_at > now() - interval '1 hour'`, [user.id])).rows[0].n;
  if (recent >= RESETS_PER_HOUR) {
    throw new HttpError(429, 'TOO_MANY_RESETS', `We've already sent ${RESETS_PER_HOUR} reset links in the last hour. Use the latest one, or try again later.`);
  }
  const token = randomToken();
  await query(`INSERT INTO clinic_password_resets (clinic_user_id, token_hash, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, [user.id, sha256(token)]);
  const link = clinicAppLink(clinic.slug, `/reset-password/${token}`);
  const subject = `Reset your ${clinic.display_name} password`;
  const result = await sendEmail({
    to: user.email,
    subject,
    ...renderEmail({
      subject,
      preheader: 'Use this link within 1 hour to choose a new password.',
      heading: 'Choose a new password',
      greeting: `Hi ${user.name},`,
      paragraphs: [
        by
          ? `${by.name} sent you a link to choose a new password for ${clinic.display_name} on CareDayDesk. Use the button below within 1 hour.`
          : `We got a request to reset the password you use to sign in to ${clinic.display_name} on CareDayDesk. Use the button below within 1 hour to choose a new one.`,
        "You'll still need the 6-digit code from your authenticator app to sign in.",
      ],
      button: { label: 'Reset my password', url: link },
      details: [
        ['Clinic', clinic.display_name],
        ['Account', user.email],
        ['Link expires', 'In 1 hour, works once'],
      ],
      note: by
        ? "Your current password keeps working until you choose a new one. If you didn't expect this, ask your clinic admin."
        : "If you didn't ask for this, ignore this email: your password stays the same.",
      footer: `You receive this because a password reset was requested for your ${clinic.display_name} account on CareDayDesk.`,
    }),
    clinicId: clinic.id,
    template: 'clinic.password_reset',
  });
  await audit({
    actorType: 'clinic_user', actorId: by?.id ?? user.id, action: 'clinic_auth.password_reset_requested', clinicId: clinic.id,
    targetType: 'clinic_user', targetId: user.id, ip,
  });
  return result;
}
