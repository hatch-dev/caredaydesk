// One-time invite links (valid 7 days) through which clinic staff set their password and 2FA: the owner (sent by
// CareDayDesk when the clinic is created) and the team the clinic invites from Staff & roles.
import { clinicSignInUrl, config } from '../config.js';
import { ROLE_LABELS } from '../lib/clinicRoles.js';
import { query, tx } from '../db.js';
import { encrypt, randomToken, sha256 } from '../lib/crypto.js';
import { renderEmail } from '../lib/emailTemplate.js';
import { audit } from '../lib/audit.js';
import { sendEmail, sendSms } from '../lib/messaging.js';

const fmtDate = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });

/**
 * Revokes any open invite for the user, creates a fresh link and sends it by email (and SMS for owners).
 * Sent by a platform admin (`admin`) or, from Staff & roles, by a clinic user (`byUser`: { id, name }).
 * Returns { status: 'sent' | 'logged' | 'failed', link, expiresAt, email, sms, to }.
 */
export async function sendOwnerInvite(clinicUserId, admin, { ip = null, sms = true, byUser = null } = {}) {
  const user = (
    await query(
      `SELECT u.*, c.display_name AS clinic_name, c.slug, r.name AS role_name
         FROM clinic_users u JOIN clinics c ON c.id = u.clinic_id
         LEFT JOIN clinic_roles r ON r.clinic_id = u.clinic_id AND r.key = u.role
        WHERE u.id = $1`,
      [clinicUserId],
    )
  ).rows[0];
  const token = randomToken();
  const { expires_at: expiresAt } = await tx(async (c) => {
    await c.query(`UPDATE clinic_invites SET revoked_at = now(), token_enc = NULL WHERE clinic_user_id = $1 AND accepted_at IS NULL AND revoked_at IS NULL`, [clinicUserId]);
    return (
      await c.query(
        `INSERT INTO clinic_invites (clinic_user_id, token_hash, token_enc, expires_at, created_by, invited_by_user)
         VALUES ($1, $2, $3, now() + make_interval(days => $4), $5, $6) RETURNING expires_at`,
        [clinicUserId, sha256(token), encrypt(token), config.inviteValidDays, admin?.id ?? null, byUser?.id ?? null],
      )
    ).rows[0];
  });

  const link = `${config.clinicAppUrl}/invite/${token}`;
  const signIn = clinicSignInUrl(user.slug);
  const isOwner = user.role === 'owner';
  // Invited by their own clinic from Staff & roles (not the CareDayDesk team).
  const isStaff = !isOwner && user.role !== 'admin';
  const roleLabel = user.role === 'admin' ? ROLE_LABELS.admin : user.role_name ?? ROLE_LABELS[user.role] ?? user.role;
  const inviter = byUser?.name ?? `the ${user.clinic_name} team`;
  const subject = isStaff ? `Join ${user.clinic_name} on CareDayDesk` : `Set up ${user.clinic_name} on CareDayDesk`;
  const days = config.inviteValidDays;
  const { text, html } = renderEmail({
    subject,
    preheader: `Set your password to start using ${user.clinic_name}. The link expires on ${fmtDate(expiresAt)}.`,
    heading: isOwner ? `${user.clinic_name} is ready` : `You've been added to ${user.clinic_name}`,
    greeting: `Hi ${user.name},`,
    paragraphs: [
      isOwner
        ? `Your clinic workspace on CareDayDesk has been created and you're its owner. Set your password and two-step sign-in to get started.`
        : isStaff
          ? `${inviter} added you to ${user.clinic_name} on CareDayDesk as ${roleLabel.toLowerCase()}. Set your password and two-step sign-in to get started.`
          : `You've been added as an admin of ${user.clinic_name} on CareDayDesk. Set your password and two-step sign-in to get started.`,
    ],
    button: { label: 'Set up my account', url: link },
    details: [
      ['Clinic', user.clinic_name],
      ['Sign-in page', signIn.replace(/^https?:\/\//, ''), signIn],
      ['Your sign-in email', user.email],
      ...(isStaff ? [['Your role', roleLabel]] : []),
      ['Link expires', `${fmtDate(expiresAt)} (${days} days, works once)`],
    ],
    steps: isOwner
      ? {
          title: 'What happens next',
          items: [
            'Set your password and turn on two-step sign-in.',
            'Check your clinic profile, opening hours and services.',
            'Add your team from Staff & roles.',
            'Publish your online booking page when you are ready.',
          ],
        }
      : undefined,
    note: "If you weren't expecting this, you can ignore this email. Nobody can use the link without access to this inbox.",
    footer: isStaff
      ? `You're receiving this because ${inviter} added this email address to the staff of ${user.clinic_name}.`
      : `You're receiving this because a CareDayDesk administrator set up ${user.clinic_name} with this email address.`,
  });

  const emailResult = await sendEmail({ to: user.email, subject, text, html, clinicId: user.clinic_id, template: 'clinic.invite' });
  let smsResult = null;
  if (sms && user.mobile) {
    smsResult = await sendSms({
      to: user.mobile,
      body: isStaff
        ? `CareDayDesk: ${inviter} added you to ${user.clinic_name} as ${roleLabel.toLowerCase()}. Set up your account (link valid ${days} days): ${link}`
        : `CareDayDesk: ${user.clinic_name} is ready. Set your password (link valid 7 days): ${link}`,
      clinicId: user.clinic_id,
      template: 'clinic.invite',
    });
  }

  const results = [emailResult, smsResult].filter(Boolean);
  const status = results.every((r) => r.status === 'failed') ? 'failed' : results.some((r) => r.status === 'sent') ? 'sent' : 'logged';
  await audit({
    actorId: byUser?.id ?? admin?.id ?? null,
    actorType: byUser ? 'clinic_user' : admin ? 'admin' : 'system',
    action: 'clinic.invite_sent',
    clinicId: user.clinic_id,
    targetType: 'clinic_user',
    targetId: user.id,
    meta: { role: user.role, email: emailResult.status, sms: smsResult?.status ?? null },
    ip,
  });

  return { status, link, expiresAt, to: { name: user.name, email: user.email, mobile: user.mobile }, email: emailResult, sms: smsResult };
}
